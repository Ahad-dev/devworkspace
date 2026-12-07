"use server"

import { revalidatePath } from "next/cache"
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod"

import { getMyProfile } from "@/features/profile/queries"
import { listProjectOptions } from "@/features/tasks/queries"
import { getAnthropic } from "@/lib/ai/anthropic"
import { claudeFailure } from "@/lib/ai/errors"
import { requireUser } from "@/lib/auth/session"
import { createClient } from "@/lib/supabase/server"
import { endOfDayInZone } from "@/lib/timezones"
import { normalizeDrafts } from "./describe"
import { buildUserMessage, DRAFT_MODEL, SYSTEM_PROMPT, todayIn } from "./prompt"
import {
  createDraftsSchema,
  draftOutputSchema,
  pasteInputSchema,
  type CreateDraftsInput,
  type TaskDraft,
} from "./schemas"

/**
 * "Paste from client" (Plan P13.1–P13.2; docs/SECURITY.md §9). Reading sends the pasted message, after
 * the secret guard, to the Claude API and returns drafts; nothing is saved. Creating saves the drafts the
 * owner kept, through the same validation as any task. Neither the message nor the reply is logged.
 */

export type ReadResult =
  { ok: true; drafts: TaskDraft[] } | { ok: false; error: string; notSetUp?: boolean }

export type CreateResult =
  { ok: true; count: number; projectIds: string[] } | { ok: false; error: string }

const FROM_CLIENT_LABEL = { name: "From client", color: "blue" } as const

export async function readClientMessage(input: { text: string }): Promise<ReadResult> {
  const parsed = pasteInputSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Paste a message first." }
  }
  await requireUser()
  const client = getAnthropic()
  if (!client) {
    return {
      ok: false,
      notSetUp: true,
      error: "Reading messages isn't set up yet: add ANTHROPIC_API_KEY on Vercel.",
    }
  }

  const [profile, projects] = await Promise.all([getMyProfile(), listProjectOptions()])
  const today = todayIn(profile.timezone)
  const original = parsed.data.text

  try {
    const response = await client.beta.messages.parse({
      model: DRAFT_MODEL,
      max_tokens: 16000,
      // A declined message is retried on another Claude model instead of failing.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low", format: betaZodOutputFormat(draftOutputSchema) },
      system: SYSTEM_PROMPT,
      messages: [
        {
          role: "user",
          content: buildUserMessage({
            text: original,
            today: today.date,
            weekday: today.weekday,
            timezone: profile.timezone,
            projects: projects.map((p) => p.name),
          }),
        },
      ],
    })

    if (response.stop_reason === "refusal") {
      return {
        ok: false,
        error: "Claude declined to read this message. Add the tasks by hand instead.",
      }
    }
    if (response.stop_reason === "max_tokens" || !response.parsed_output) {
      return { ok: false, error: "The reply was cut short. Try a shorter message." }
    }
    const drafts = normalizeDrafts(response.parsed_output, {
      original,
      today: today.date,
      pastedOn: today.label,
      projects,
    })
    if (!drafts.length) return { ok: false, error: "No tasks were found in this message." }
    return { ok: true, drafts }
  } catch (error) {
    return { ok: false, error: claudeFailure(error, "paste") }
  }
}

export async function createTasksFromDrafts(input: CreateDraftsInput): Promise<CreateResult> {
  const parsed = createDraftsSchema.safeParse(input)
  if (!parsed.success) {
    // Name the draft the problem is in: "Task 2: Enter a title".
    const issue = parsed.error.issues[0]
    const index = issue?.path[0] === "tasks" ? issue.path[1] : undefined
    const where = typeof index === "number" ? `Task ${index + 1}: ` : ""
    return { ok: false, error: `${where}${issue?.message ?? "Check the drafts."}` }
  }
  await requireUser()
  const { tasks } = parsed.data
  const [supabase, profile] = await Promise.all([createClient(), getMyProfile()])

  // One insert: all the kept drafts are created, each in its own project, or none are.
  const { data, error } = await supabase
    .from("tasks")
    .insert(
      tasks.map((t) => ({
        project_id: t.project_id,
        title: t.title,
        description: t.description,
        priority: t.priority,
        status: "inbox" as const,
        next_action: t.next_action,
        due_at: t.due_date ? endOfDayInZone(t.due_date, profile.timezone) : null,
      })),
    )
    .select("id")
  if (error || !data?.length) {
    return {
      ok: false,
      error:
        error?.code === "23503"
          ? "One of the projects isn't available. Pick another one."
          : "Couldn't create the tasks. Try again.",
    }
  }

  // Label them "From client" (created on first use). A label problem never undoes the tasks.
  let labelId: string | null = null
  const found = await supabase
    .from("task_labels")
    .select("id")
    .ilike("name", FROM_CLIENT_LABEL.name)
    .maybeSingle()
  labelId = found.data?.id ?? null
  if (!labelId) {
    const made = await supabase.from("task_labels").insert(FROM_CLIENT_LABEL).select("id").single()
    labelId = made.data?.id ?? null
  }
  if (labelId) {
    await supabase
      .from("task_label_links")
      .insert(data.map((t) => ({ task_id: t.id, label_id: labelId })))
  }

  const projectIds = [...new Set(tasks.map((t) => t.project_id))]
  revalidatePath("/my-work")
  for (const id of projectIds) revalidatePath(`/projects/${id}`, "layout")
  return { ok: true, count: data.length, projectIds }
}
