"use server"

import { revalidatePath } from "next/cache"
import { z } from "zod"

import { getMyProfile } from "@/features/profile/queries"
import { requireUser } from "@/lib/auth/session"
import { secretMessage } from "@/lib/security/secret-guard"
import { createClient } from "@/lib/supabase/server"
import { getLastFinished } from "./queries"
import {
  focusSettingsSchema,
  notesSchema,
  startFocusSchema,
  type FocusSettingsInput,
} from "./schemas"
import {
  nextPeriod,
  plannedSeconds,
  upcomingFocusCycle,
  type FocusKind,
  type FocusSettings,
} from "./utils"

/**
 * Focus timer actions (Plan P17.2). Thin wrappers over the focus RPCs, which hold the rules (one
 * timer per owner, counted time capped at the planned length, atomic auto-start). The header timer
 * is on every page, so changes refresh the whole layout.
 */

export type FocusResult = { ok: true } | { ok: false; error: string }
export type FinishResult =
  { ok: true; finished: boolean; nextKind: FocusKind | null } | { ok: false; error: string }

const FOCUS_ERRORS: Record<string, string> = {
  focus_running: "A focus timer is already running.",
  focus_not_running: "This timer isn't running any more.",
  focus_not_paused: "This timer isn't paused any more.",
  focus_not_found: "This timer no longer exists. Refresh the page.",
  task_not_found: "That task no longer exists.",
  task_archived: "Restore the task before focusing on it.",
}

const message = (error: { hint?: string } | null, fallback: string) =>
  (error?.hint && FOCUS_ERRORS[error.hint]) || fallback

const id = z.uuid()

function revalidateAll() {
  revalidatePath("/", "layout")
}

export async function startFocus(input: {
  kind: FocusKind
  taskId?: string | null
  intention?: string | null
}): Promise<FocusResult> {
  const parsed = startFocusSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Try again." }
  const leak = secretMessage(parsed.data.intention ?? "")
  if (leak) return { ok: false, error: leak }
  await requireUser()
  const [supabase, profile, last] = await Promise.all([
    createClient(),
    getMyProfile(),
    getLastFinished(),
  ])
  const { kind } = parsed.data
  const cycle =
    kind === "focus" ? upcomingFocusCycle(last, Date.now(), profile.focus) : (last?.cycle ?? 1)
  const { error } = await supabase.rpc("start_focus_period", {
    p_kind: kind,
    p_planned_seconds: plannedSeconds(kind, profile.focus),
    p_cycle: cycle,
    p_task_id: kind === "focus" ? (parsed.data.taskId ?? undefined) : undefined,
    p_intention: kind === "focus" ? (parsed.data.intention ?? undefined) : undefined,
  })
  if (error) return { ok: false, error: message(error, "Couldn't start the timer. Try again.") }
  revalidateAll()
  return { ok: true }
}

export async function pauseFocus(input: { id: string }): Promise<FocusResult> {
  if (!id.safeParse(input.id).success) return { ok: false, error: "Unknown timer." }
  await requireUser()
  const supabase = await createClient()
  const { error } = await supabase.rpc("pause_focus_period", { p_period_id: input.id })
  if (error) return { ok: false, error: message(error, "Couldn't pause. Try again.") }
  revalidateAll()
  return { ok: true }
}

export async function resumeFocus(input: { id: string }): Promise<FocusResult> {
  if (!id.safeParse(input.id).success) return { ok: false, error: "Unknown timer." }
  await requireUser()
  const supabase = await createClient()
  const { error } = await supabase.rpc("resume_focus_period", { p_period_id: input.id })
  if (error) return { ok: false, error: message(error, "Couldn't resume. Try again.") }
  revalidateAll()
  return { ok: true }
}

/** The task the next focus period continues on: the last focus period's, if it's still open. */
async function carryTask(supabase: Awaited<ReturnType<typeof createClient>>) {
  const { data } = await supabase
    .from("focus_periods")
    .select("task_id, task:tasks!focus_periods_task_owner_fkey(status, archived_at)")
    .eq("kind", "focus")
    .not("task_id", "is", null)
    .order("started_at", { ascending: false })
    .limit(1)
    .maybeSingle()
  const task = data?.task
  return task && !task.archived_at && task.status !== "done" ? data.task_id : null
}

function nextJson(
  finished: { kind: FocusKind; cycle: number },
  settings: FocusSettings,
  force: boolean,
  taskId: string | null,
) {
  const n = nextPeriod(finished, settings)
  if (!force && !n.autoStart) return null
  return {
    kind: n.kind,
    planned_seconds: n.plannedSeconds,
    cycle: n.cycle,
    task_id: n.kind === "focus" ? taskId : null,
  }
}

/**
 * Ends the current period. `then`: "auto" starts the next period when the settings say so (time's
 * up, or Complete), "start" always starts it (Skip break), "none" never (Reset, or a late finish).
 */
export async function finishFocus(input: {
  id: string
  outcome: "completed" | "cancelled"
  then: "auto" | "start" | "none"
}): Promise<FinishResult> {
  if (!id.safeParse(input.id).success) return { ok: false, error: "Unknown timer." }
  if (input.outcome !== "completed" && input.outcome !== "cancelled") {
    return { ok: false, error: "Unknown outcome." }
  }
  await requireUser()
  const [supabase, profile] = await Promise.all([createClient(), getMyProfile()])
  const { data: period } = await supabase
    .from("focus_periods")
    .select("kind, cycle, status")
    .eq("id", input.id)
    .maybeSingle()
  if (!period) return { ok: false, error: FOCUS_ERRORS.focus_not_found! }

  let next: ReturnType<typeof nextJson> = null
  const live = period.status === "running" || period.status === "paused"
  if (live && input.outcome === "completed" && input.then !== "none") {
    const n = nextPeriod(period, profile.focus)
    const taskId = n.kind === "focus" ? await carryTask(supabase) : null
    next = nextJson(period, profile.focus, input.then === "start", taskId)
  }

  const { data, error } = await supabase.rpc("finish_focus_period", {
    p_period_id: input.id,
    p_outcome: input.outcome,
    p_next: next ?? undefined,
  })
  if (error) return { ok: false, error: message(error, "Couldn't stop the timer. Try again.") }
  const result = (data ?? {}) as { finished?: boolean; next_id?: string | null }
  revalidateAll()
  return {
    ok: true,
    finished: Boolean(result.finished),
    nextKind: result.finished && result.next_id && next ? next.kind : null,
  }
}

export async function saveFocusNotes(input: { id: string; notes: string }): Promise<FocusResult> {
  if (!id.safeParse(input.id).success) return { ok: false, error: "Unknown focus period." }
  const parsed = notesSchema.safeParse(input.notes ?? "")
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Try again." }
  const leak = secretMessage(parsed.data ?? "")
  if (leak) return { ok: false, error: leak }
  await requireUser()
  const supabase = await createClient()
  const { error } = await supabase
    .from("focus_periods")
    .update({ notes: parsed.data })
    .eq("id", input.id)
  if (error) return { ok: false, error: "Couldn't save the notes. Try again." }
  revalidatePath("/focus")
  return { ok: true }
}

export async function deleteFocusPeriod(input: { id: string }): Promise<FocusResult> {
  if (!id.safeParse(input.id).success) return { ok: false, error: "Unknown focus period." }
  await requireUser()
  const supabase = await createClient()
  const { error } = await supabase.from("focus_periods").delete().eq("id", input.id)
  if (error) return { ok: false, error: "Couldn't delete it. Try again." }
  revalidateAll()
  return { ok: true }
}

export type SettingsResult =
  { ok: true } | { ok: false; error: string; fieldErrors?: Record<string, string[]> }

export async function saveFocusSettings(input: FocusSettingsInput): Promise<SettingsResult> {
  const parsed = focusSettingsSchema.safeParse(input)
  if (!parsed.success) {
    return {
      ok: false,
      error: "Check the highlighted fields.",
      fieldErrors: z.flattenError(parsed.error).fieldErrors,
    }
  }
  const user = await requireUser()
  const supabase = await createClient()
  const { data } = await supabase
    .from("profiles")
    .select("preferences")
    .eq("id", user.id)
    .maybeSingle()
  const current =
    data?.preferences && typeof data.preferences === "object" && !Array.isArray(data.preferences)
      ? data.preferences
      : {}
  const { error } = await supabase
    .from("profiles")
    .update({ preferences: { ...current, focus: parsed.data } })
    .eq("id", user.id)
  if (error) return { ok: false, error: "Couldn't save. Try again." }
  revalidateAll()
  return { ok: true }
}
