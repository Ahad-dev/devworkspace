import "server-only"

import { cache } from "react"

import { startOfDayInZone } from "@/features/claude/utils"
import { addDays } from "@/features/dashboard/utils"
import { requireUser } from "@/lib/auth/session"
import { createClient } from "@/lib/supabase/server"
import { toZonedDateInput } from "@/lib/timezones"
import { COUNTS_AT_SECONDS, dayStats, lastDays, streak } from "./utils"

/** Focus timer reads (Plan P17.2). RLS keeps everything to the signed-in owner. */

const PERIOD_COLUMNS =
  "id, kind, status, cycle, planned_seconds, started_at, paused_at, paused_seconds, ended_at, focused_seconds, intention, notes, task_id, project_id, task:tasks!focus_periods_task_owner_fkey(id, title)"

/** The running or paused period, if any (at most one per owner). */
export const getCurrentFocus = cache(async () => {
  await requireUser()
  const supabase = await createClient()
  const { data, error } = await supabase
    .from("focus_periods")
    .select(PERIOD_COLUMNS)
    .in("status", ["running", "paused"])
    .maybeSingle()
  if (error) throw new Error("Couldn't load the focus timer")
  return data
})

export type FocusPeriodView = NonNullable<Awaited<ReturnType<typeof getCurrentFocus>>>

/** The most recently finished period: decides the next focus number and whether a break is due. */
export async function getLastFinished() {
  await requireUser()
  const supabase = await createClient()
  const { data } = await supabase
    .from("focus_periods")
    .select("kind, cycle, ended_at, status")
    .in("status", ["completed", "cancelled"])
    .order("ended_at", { ascending: false })
    .limit(1)
    .maybeSingle()
  return data
}

/**
 * Today's completed focus periods (newest first), the last 7 days, today's totals and the streak, in
 * the owner's timezone. 60 days back is enough for the streak shown.
 */
export async function getFocusStats(nowMs: number, timeZone: string) {
  await requireUser()
  const supabase = await createClient()
  const today = toZonedDateInput(new Date(nowMs).toISOString(), timeZone)
  const todayStart = startOfDayInZone(today, timeZone)
  const [history, todayRows] = await Promise.all([
    supabase
      .from("focus_periods")
      .select("started_at, focused_seconds")
      .eq("kind", "focus")
      .eq("status", "completed")
      .gte("started_at", startOfDayInZone(addDays(today, -59), timeZone))
      .order("started_at", { ascending: true })
      .limit(2000),
    supabase
      .from("focus_periods")
      .select(PERIOD_COLUMNS)
      .eq("kind", "focus")
      .eq("status", "completed")
      .gte("started_at", todayStart)
      .order("started_at", { ascending: false })
      .limit(100),
  ])
  if (history.error || todayRows.error) throw new Error("Couldn't load your focus stats")

  const rows = history.data ?? []
  const days = dayStats(rows, timeZone, lastDays(today, 60))
  const withFocus = new Set(days.filter((d) => d.count > 0).map((d) => d.day))
  const todayStats = days.at(-1)!
  return {
    today,
    todayCount: todayStats.count,
    todaySeconds: todayStats.seconds,
    week: days.slice(-7),
    streak: streak(withFocus, today),
    periods: (todayRows.data ?? []).filter((p) => (p.focused_seconds ?? 0) > 0),
  }
}

export type FocusStats = Awaited<ReturnType<typeof getFocusStats>>

/** Total focused time on a task (completed focus periods). */
export async function getTaskFocus(taskId: string) {
  await requireUser()
  const supabase = await createClient()
  const { data } = await supabase
    .from("focus_periods")
    .select("focused_seconds")
    .eq("task_id", taskId)
    .eq("status", "completed")
    .limit(2000)
  const rows = data ?? []
  return {
    seconds: rows.reduce((n, r) => n + (r.focused_seconds ?? 0), 0),
    count: rows.filter((r) => (r.focused_seconds ?? 0) >= COUNTS_AT_SECONDS).length,
  }
}

/** Focused seconds in a project since `fromIso` (the project page's "This week"). */
export async function getProjectFocusSeconds(projectId: string, fromIso: string) {
  await requireUser()
  const supabase = await createClient()
  const { data } = await supabase
    .from("focus_periods")
    .select("focused_seconds")
    .eq("project_id", projectId)
    .eq("status", "completed")
    .gte("started_at", fromIso)
    .limit(2000)
  return (data ?? []).reduce((n, r) => n + (r.focused_seconds ?? 0), 0)
}
