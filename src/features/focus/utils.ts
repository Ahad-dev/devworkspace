import { addDays } from "@/features/dashboard/utils"
import { formatClock } from "@/features/sessions/utils"
import { toZonedDateInput } from "@/lib/timezones"
import type { Database } from "@/types/database.types"

/**
 * Pure helpers for the focus timer (Plan P17.2): settings, the cycle (focus, short break, long
 * break), time left from saved timestamps, the tab-title prefix, and the daily stats and streak.
 */

export type FocusKind = Database["public"]["Enums"]["focus_kind"]

export type FocusSettings = {
  focusMinutes: number
  shortBreakMinutes: number
  longBreakMinutes: number
  /** A long break after this many focus periods. */
  longBreakEvery: number
  autoStartBreaks: boolean
  autoStartFocus: boolean
  dailyGoal: number
  sound: boolean
  notifications: boolean
  tabTitle: boolean
  /** Claude drafts the notes when a focus period on a task ends (docs/SECURITY.md §9). */
  claudeNotes: boolean
}

export const DEFAULT_FOCUS_SETTINGS: FocusSettings = {
  focusMinutes: 25,
  shortBreakMinutes: 5,
  longBreakMinutes: 15,
  longBreakEvery: 4,
  autoStartBreaks: true,
  autoStartFocus: true,
  dailyGoal: 8,
  sound: true,
  notifications: true,
  tabTitle: true,
  claudeNotes: true,
}

export const FOCUS_LIMITS = {
  focusMinutes: [5, 120],
  shortBreakMinutes: [1, 30],
  longBreakMinutes: [5, 60],
  longBreakEvery: [2, 8],
  dailyGoal: [1, 24],
} as const satisfies Partial<Record<keyof FocusSettings, readonly [number, number]>>

/** After this long without focus, the set starts again at 1. */
export const SET_RESET_MS = 60 * 60_000
/** A period that ran out longer ago than this (no tab open) ends quietly, without auto-start. */
export const LATE_FINISH_MS = 2 * 60_000

/** Reads preferences.focus, ignoring anything unexpected (same approach as the task view). */
export function parseFocusPreference(preferences: unknown): FocusSettings {
  const raw = (preferences as { focus?: Record<string, unknown> } | null)?.focus ?? {}
  const out = { ...DEFAULT_FOCUS_SETTINGS }
  for (const [key, [min, max]] of Object.entries(FOCUS_LIMITS)) {
    const v = raw[key]
    if (typeof v === "number" && Number.isInteger(v) && v >= min && v <= max) {
      ;(out as Record<string, unknown>)[key] = v
    }
  }
  for (const key of [
    "autoStartBreaks",
    "autoStartFocus",
    "sound",
    "notifications",
    "tabTitle",
    "claudeNotes",
  ] as const) {
    if (typeof raw[key] === "boolean") out[key] = raw[key] as boolean
  }
  return out
}

export function plannedSeconds(kind: FocusKind, s: FocusSettings) {
  const minutes =
    kind === "focus"
      ? s.focusMinutes
      : kind === "long_break"
        ? s.longBreakMinutes
        : s.shortBreakMinutes
  return minutes * 60
}

export const KIND_LABEL: Record<FocusKind, string> = {
  focus: "Focus",
  short_break: "Short break",
  long_break: "Long break",
}

/** What comes after a finished period, and whether it starts on its own. */
export function nextPeriod(
  finished: { kind: FocusKind; cycle: number },
  s: FocusSettings,
): { kind: FocusKind; cycle: number; plannedSeconds: number; autoStart: boolean } {
  if (finished.kind === "focus") {
    const kind: FocusKind = finished.cycle % s.longBreakEvery === 0 ? "long_break" : "short_break"
    return {
      kind,
      cycle: finished.cycle,
      plannedSeconds: plannedSeconds(kind, s),
      autoStart: s.autoStartBreaks,
    }
  }
  const cycle = finished.kind === "long_break" ? 1 : (finished.cycle % s.longBreakEvery) + 1
  return {
    kind: "focus",
    cycle,
    plannedSeconds: plannedSeconds("focus", s),
    autoStart: s.autoStartFocus,
  }
}

/** The number of the next focus period when starting by hand, from the last finished period. */
export function upcomingFocusCycle(
  last: { kind: FocusKind; cycle: number; ended_at: string | null } | null,
  nowMs: number,
  s: FocusSettings,
) {
  if (!last?.ended_at || nowMs - Date.parse(last.ended_at) > SET_RESET_MS) return 1
  if (last.kind === "long_break") return 1
  return (last.cycle % s.longBreakEvery) + 1
}

/** Which break is due when idle right after a focus period (null when a focus period is due). */
export function breakDue(
  last: { kind: FocusKind; cycle: number; ended_at: string | null; status: string } | null,
  nowMs: number,
  s: FocusSettings,
): FocusKind | null {
  if (!last?.ended_at || last.kind !== "focus" || last.status !== "completed") return null
  if (nowMs - Date.parse(last.ended_at) > SET_RESET_MS) return null
  return last.cycle % s.longBreakEvery === 0 ? "long_break" : "short_break"
}

export type TimedPeriod = {
  planned_seconds: number
  started_at: string
  paused_at: string | null
  paused_seconds: number
}

/** Seconds of the period that have counted so far (pauses excluded). */
export function activeSeconds(p: TimedPeriod, nowMs: number) {
  const stop = p.paused_at ? Date.parse(p.paused_at) : nowMs
  return Math.max(0, (stop - Date.parse(p.started_at)) / 1000 - p.paused_seconds)
}

export function remainingSeconds(p: TimedPeriod, nowMs: number) {
  return Math.max(0, p.planned_seconds - activeSeconds(p, nowMs))
}

/** When a running period runs out (ms since epoch). */
export function endsAtMs(p: TimedPeriod) {
  return Date.parse(p.started_at) + (p.paused_seconds + p.planned_seconds) * 1000
}

/* Tab title ------------------------------------------------------------------ */

const PREFIX = /^\d{1,2}:\d{2}(?::\d{2})? · (?:Focus|Break|Paused) — /

export function stripTitlePrefix(title: string) {
  return title.replace(PREFIX, "")
}

export function titleWithTimer(title: string, remaining: number, kind: FocusKind, paused: boolean) {
  const label = paused ? "Paused" : kind === "focus" ? "Focus" : "Break"
  return `${formatClock(Math.ceil(remaining))} · ${label} — ${stripTitlePrefix(title)}`
}

/* Stats ---------------------------------------------------------------------- */

export type FocusHistoryRow = { started_at: string; focused_seconds: number | null }

/** A completed focus period counts toward the goal when at least a minute was focused. */
export const COUNTS_AT_SECONDS = 60

/** Focus periods and focused seconds per local day, for the given days (oldest first). */
export function dayStats(rows: FocusHistoryRow[], timeZone: string, days: string[]) {
  const map = new Map(days.map((d) => [d, { day: d, count: 0, seconds: 0 }]))
  for (const r of rows) {
    const seconds = r.focused_seconds ?? 0
    const entry = map.get(toZonedDateInput(r.started_at, timeZone))
    if (!entry || seconds <= 0) continue
    entry.seconds += seconds
    if (seconds >= COUNTS_AT_SECONDS) entry.count += 1
  }
  return days.map((d) => map.get(d)!)
}

/** The local days ending today, oldest first. */
export function lastDays(today: string, n: number) {
  return Array.from({ length: n }, (_, i) => addDays(today, i - n + 1))
}

/**
 * Days in a row with at least one focus period, counting back from today. A day without focus yet
 * doesn't break the streak until it is over, so it counts back from yesterday then.
 */
export function streak(daysWithFocus: Set<string>, today: string) {
  let day = daysWithFocus.has(today) ? today : addDays(today, -1)
  let n = 0
  while (daysWithFocus.has(day)) {
    n += 1
    day = addDays(day, -1)
  }
  return n
}
