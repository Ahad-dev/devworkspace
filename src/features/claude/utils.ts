import { addDays } from "@/features/dashboard/utils"
import { endOfDayInZone, toZonedDateInput } from "@/lib/timezones"

/**
 * Pure helpers for Claude Code tracking (Plan P15.2–P15.3): the report ranges in the owner's
 * timezone (weeks start on Monday), adding up claude_time rows, and grouping running sessions.
 */

export const RANGES = ["today", "week", "last-week"] as const
export type RangeKey = (typeof RANGES)[number]

export const RANGE_LABELS: Record<RangeKey, string> = {
  today: "Today",
  week: "This week",
  "last-week": "Last week",
}

/** A session with no event for this long is idle, not "now". */
export const NOW_WINDOW_MS = 30 * 60_000

export function parseRange(value: string | string[] | undefined): RangeKey {
  const v = Array.isArray(value) ? value[0] : value
  return (RANGES as readonly string[]).includes(v ?? "") ? (v as RangeKey) : "week"
}

/** The first instant of a calendar day in a timezone. */
export function startOfDayInZone(date: string, timeZone: string) {
  return new Date(Date.parse(endOfDayInZone(addDays(date, -1), timeZone)) + 1000).toISOString()
}

export function rangeFor(key: RangeKey, nowMs: number, timeZone: string) {
  const today = toZonedDateInput(new Date(nowMs).toISOString(), timeZone)
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay() // 0 = Sunday
  const monday = addDays(today, -((weekday + 6) % 7))
  const first = key === "today" ? today : key === "week" ? monday : addDays(monday, -7)
  const count = key === "today" ? 1 : 7
  const days = Array.from({ length: count }, (_, i) => addDays(first, i))
  return {
    key,
    from: startOfDayInZone(first, timeZone),
    to: startOfDayInZone(addDays(first, count), timeZone),
    days,
  }
}

export type TimeRow = { day: string; project_id: string | null; seconds: number }

/** Totals per project (largest first) and per day, from claude_time rows. */
export function summarize(rows: TimeRow[]) {
  const totals = new Map<string | null, number>()
  const byDay = new Map<string, Map<string | null, number>>()
  for (const r of rows) {
    totals.set(r.project_id, (totals.get(r.project_id) ?? 0) + r.seconds)
    const day = byDay.get(r.day) ?? new Map<string | null, number>()
    day.set(r.project_id, (day.get(r.project_id) ?? 0) + r.seconds)
    byDay.set(r.day, day)
  }
  const ordered = [...totals.entries()].sort(
    (a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])),
  )
  return { totals: ordered, byDay }
}

type Running = {
  id: string
  project_id: string | null
  project: { id: string; name: string } | null
  folder_name: string
  branch: string | null
  started_at: string
  last_event_at: string
  busy: boolean
}

/** Sessions still "now" at `nowMs`: an event within the last 30 minutes (the server query's rule). */
export function stillWorking<T extends { last_event_at: string }>(sessions: T[], nowMs: number) {
  return sessions.filter((s) => Date.parse(s.last_event_at) >= nowMs - NOW_WINDOW_MS)
}

/** Running sessions grouped by project (unlinked folders each on their own), most recent first. */
export function groupWorkingNow<T extends Running>(sessions: T[]) {
  const groups = new Map<string, { key: string; project: T["project"]; sessions: T[] }>()
  for (const s of sessions) {
    const key = s.project_id ?? `folder:${s.id}`
    const g = groups.get(key) ?? { key, project: s.project, sessions: [] as T[] }
    g.sessions.push(s)
    groups.set(key, g)
  }
  return [...groups.values()].sort((a, b) =>
    (b.sessions[0]?.last_event_at ?? "").localeCompare(a.sessions[0]?.last_event_at ?? ""),
  )
}
