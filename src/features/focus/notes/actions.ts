"use server"

import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod"
import { z } from "zod"

import { getMyProfile } from "@/features/profile/queries"
import { DRAFT_MODEL } from "@/features/tasks/paste/prompt"
import { getAnthropic } from "@/lib/ai/anthropic"
import { claudeFailure } from "@/lib/ai/errors"
import { requireUser } from "@/lib/auth/session"
import { secretMessage } from "@/lib/security/secret-guard"
import { createClient } from "@/lib/supabase/server"
import { focusNotesOutputSchema } from "../schemas"
import {
  buildFocusNotesMessage,
  cleanNotes,
  focusNotesText,
  type FocusNotesSource,
} from "./describe"
import { FOCUS_NOTES_SYSTEM_PROMPT } from "./prompt"

/**
 * Focus notes drafted by Claude (Plan P17.2; docs/SECURITY.md §9). Called when a completed focus
 * period on a task needs notes and the owner's "Draft notes with Claude" setting is on. Sends only
 * the fields in describe.ts, after the secret guard. Returns a draft; nothing is saved here, and
 * neither the text nor the reply is logged.
 */

export type NotesDraftResult = { ok: true; notes: string } | { ok: false; error: string }

const minutesBetween = (a: number, b: number) => Math.max(0, Math.round((b - a) / 60_000))

export async function draftFocusNotes(input: { periodId: string }): Promise<NotesDraftResult> {
  if (!z.uuid().safeParse(input.periodId).success) {
    return { ok: false, error: "Unknown focus period." }
  }
  await requireUser()
  const [supabase, profile] = await Promise.all([createClient(), getMyProfile()])
  if (!profile.focus.claudeNotes) return { ok: false, error: "Claude notes are turned off." }
  const client = getAnthropic()
  if (!client) return { ok: false, error: "Claude isn't set up, so write the notes yourself." }

  const { data: period } = await supabase
    .from("focus_periods")
    .select(
      "kind, status, started_at, ended_at, focused_seconds, intention, task_id, project_id, task_status_at_start",
    )
    .eq("id", input.periodId)
    .maybeSingle()
  if (!period || period.kind !== "focus" || period.status !== "completed" || !period.ended_at) {
    return { ok: false, error: "Notes can be drafted for a finished focus period." }
  }
  if (!period.task_id) return { ok: false, error: "Claude drafts notes for focus on a task." }

  const from = period.started_at
  const to = period.ended_at
  const [task, subtasks] = await Promise.all([
    supabase
      .from("tasks")
      .select("title, status, next_action")
      .eq("id", period.task_id)
      .maybeSingle(),
    supabase
      .from("tasks")
      .select("id, title, status")
      .eq("parent_task_id", period.task_id)
      .is("archived_at", null)
      .order("sort_order", { ascending: true })
      .limit(30),
  ])
  if (!task.data) return { ok: false, error: "The task no longer exists." }
  const taskIds = [period.task_id, ...(subtasks.data ?? []).map((s) => s.id)]

  const [activity, claude] = await Promise.all([
    supabase
      .from("activity_events")
      .select("summary, event_type")
      .in("task_id", taskIds)
      .neq("event_type", "task.focused")
      .gte("created_at", from)
      .lte("created_at", to)
      .order("created_at", { ascending: true })
      .limit(40),
    period.project_id
      ? supabase
          .from("claude_sessions")
          .select("branch, started_at, last_event_at")
          .eq("project_id", period.project_id)
          .lte("started_at", to)
          .gte("last_event_at", from)
          .limit(20)
      : Promise.resolve({
          data: [] as { branch: string | null; started_at: string; last_event_at: string }[],
        }),
  ])

  const fromMs = Date.parse(from)
  const toMs = Date.parse(to)
  const source: FocusNotesSource = {
    minutes: Math.round((period.focused_seconds ?? 0) / 60),
    intention: period.intention,
    task: {
      title: task.data.title,
      statusAtStart: period.task_status_at_start,
      statusNow: task.data.status,
      nextAction: task.data.next_action,
    },
    subtasks: (subtasks.data ?? []).map((s) => ({ title: s.title, status: s.status })),
    activity: (activity.data ?? []).map((a) => a.summary),
    claude: (claude.data ?? [])
      .map((c) => ({
        branch: c.branch,
        minutes: minutesBetween(
          Math.max(fromMs, Date.parse(c.started_at)),
          Math.min(toMs, Date.parse(c.last_event_at)),
        ),
      }))
      .filter((c) => c.minutes > 0),
  }

  const leak = secretMessage(focusNotesText(source))
  if (leak) return { ok: false, error: `Not sent to Claude: ${leak} Write the notes yourself.` }

  try {
    const response = await client.beta.messages.parse({
      model: DRAFT_MODEL,
      max_tokens: 4000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low", format: betaZodOutputFormat(focusNotesOutputSchema) },
      system: FOCUS_NOTES_SYSTEM_PROMPT,
      messages: [{ role: "user", content: buildFocusNotesMessage(source) }],
    })
    if (response.stop_reason === "refusal") {
      return { ok: false, error: "Claude declined to write these notes. Write them yourself." }
    }
    if (response.stop_reason === "max_tokens" || !response.parsed_output) {
      return { ok: false, error: "The reply was cut short. Write the notes yourself." }
    }
    const notes = cleanNotes(response.parsed_output.notes)
    if (!notes) return { ok: false, error: "Claude had nothing to add. Write the notes yourself." }
    return { ok: true, notes }
  } catch (error) {
    return { ok: false, error: claudeFailure(error, "focus-notes") }
  }
}
