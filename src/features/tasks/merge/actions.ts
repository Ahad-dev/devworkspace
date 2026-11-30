"use server"

import { revalidatePath } from "next/cache"
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod"

import { getMyProfile } from "@/features/profile/queries"
import { listTasksForMerge } from "@/features/tasks/queries"
import { getAnthropic } from "@/lib/ai/anthropic"
import { claudeFailure } from "@/lib/ai/errors"
import { requireUser } from "@/lib/auth/session"
import { secretMessage } from "@/lib/security/secret-guard"
import { createClient } from "@/lib/supabase/server"
import { endOfDayInZone } from "@/lib/timezones"
import { DRAFT_MODEL } from "../paste/prompt"
import { draftFromOutput, fallbackDraft, pickMain, type MergeSource } from "./describe"
import { buildMergeUserMessage, MERGE_SYSTEM_PROMPT, mergeTextLength } from "./prompt"
import {
  MAX_MERGE_CHARS,
  mergeIdsSchema,
  mergeInputSchema,
  mergeOutputSchema,
  type MergeDraft,
  type MergeInput,
} from "./schemas"

/**
 * "Merge tasks" (Plan P14.2; docs/SECURITY.md §9). Drafting sends the chosen tasks' text, after the
 * secret guard, to Claude (or joins it plainly without a key); nothing is saved. Merging runs
 * public.merge_tasks only when the owner confirms. Neither the text nor the reply is logged.
 */

export type DraftResult =
  | { ok: true; draft: MergeDraft; mainId: string; usedClaude: boolean }
  | { ok: false; error: string }

export type MergeResult =
  { ok: true; taskId: string; merged: number } | { ok: false; error: string }

const firstIssue = (issues: { message: string }[], fallback: string) =>
  issues[0]?.message ?? fallback

export async function draftMergedTask(input: {
  ids: string[]
  mainId?: string
}): Promise<DraftResult> {
  const ids = mergeIdsSchema.safeParse(input.ids)
  if (!ids.success) return { ok: false, error: firstIssue(ids.error.issues, "Choose the tasks.") }
  await requireUser()

  const rows = await listTasksForMerge(ids.data)
  if (rows.length !== ids.data.length) {
    return { ok: false, error: "One of the tasks no longer exists. Refresh and try again." }
  }
  if (new Set(rows.map((t) => t.project_id)).size > 1) {
    return { ok: false, error: "Only tasks from the same project can be merged." }
  }
  if (rows.some((t) => t.archived_at)) {
    return { ok: false, error: "Archived tasks can't be merged. Restore them first." }
  }

  const tasks: MergeSource[] = rows.map((t) => ({
    id: t.id,
    title: t.title,
    status: t.status,
    priority: t.priority,
    due_at: t.due_at,
    next_action: t.next_action,
    description: t.description,
    created_at: t.created_at,
  }))
  const mainId =
    input.mainId && tasks.some((t) => t.id === input.mainId) ? input.mainId : pickMain(tasks)!
  const { timezone } = await getMyProfile()

  const client = getAnthropic()
  if (!client) {
    return { ok: true, draft: fallbackDraft(tasks, mainId, timezone), mainId, usedClaude: false }
  }

  // Tasks are checked when saved, but nothing goes to Claude without checking again.
  for (const t of tasks) {
    const leak = secretMessage([t.title, t.next_action, t.description].filter(Boolean).join("\n"))
    if (leak) return { ok: false, error: `"${t.title}": ${leak} Edit that task first.` }
  }
  if (mergeTextLength(tasks) > MAX_MERGE_CHARS) {
    return { ok: false, error: "These tasks have too much text to merge at once. Merge fewer." }
  }

  try {
    const response = await client.beta.messages.parse({
      model: DRAFT_MODEL,
      max_tokens: 16000,
      // A declined request is retried on another Claude model instead of failing.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low", format: betaZodOutputFormat(mergeOutputSchema) },
      system: MERGE_SYSTEM_PROMPT,
      messages: [{ role: "user", content: buildMergeUserMessage(tasks) }],
    })
    if (response.stop_reason === "refusal") {
      return { ok: false, error: "Claude declined to combine these tasks. Merge them by hand." }
    }
    if (response.stop_reason === "max_tokens" || !response.parsed_output) {
      return { ok: false, error: "The reply was cut short. Try merging fewer tasks." }
    }
    return {
      ok: true,
      draft: draftFromOutput(response.parsed_output, tasks, mainId, timezone),
      mainId,
      usedClaude: true,
    }
  } catch (error) {
    return { ok: false, error: claudeFailure(error, "merge") }
  }
}

const MERGE_ERRORS: Record<string, string> = {
  task_not_found: "One of the tasks no longer exists. Refresh and try again.",
  different_projects: "Only tasks from the same project can be merged.",
  task_archived: "Archived tasks can't be merged. Restore them first.",
  bad_selection: "Choose a main task and at least one other task.",
}

export async function mergeTasks(input: MergeInput): Promise<MergeResult> {
  const parsed = mergeInputSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, error: firstIssue(parsed.error.issues, "Check the merged task.") }
  }
  await requireUser()
  const v = parsed.data
  const [supabase, profile] = await Promise.all([createClient(), getMyProfile()])

  const { data, error } = await supabase.rpc("merge_tasks", {
    p_main: v.mainId,
    p_others: v.otherIds,
    p_title: v.title,
    p_description: v.description,
    p_priority: v.priority,
    p_due_at: v.due_date ? endOfDayInZone(v.due_date, profile.timezone) : null,
    p_next_action: v.next_action,
  })
  if (error || !data) {
    return {
      ok: false,
      error: (error?.hint && MERGE_ERRORS[error.hint]) || "Couldn't merge the tasks. Try again.",
    }
  }

  revalidatePath("/my-work")
  revalidatePath(`/tasks/${data}`, "layout")
  for (const id of v.otherIds) revalidatePath(`/tasks/${id}`, "layout")
  const { data: task } = await supabase.from("tasks").select("project_id").eq("id", data).single()
  if (task) revalidatePath(`/projects/${task.project_id}`, "layout")
  return { ok: true, taskId: data, merged: v.otherIds.length }
}
