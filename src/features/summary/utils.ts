import { addDays } from "@/features/dashboard/utils"

/**
 * Pure helpers for the work summary (Plan P18.2): the period (local calendar days in the owner's
 * timezone), its label, and the copyable text made from Claude's points.
 */

export const PERIOD_PRESETS = ["today", "yesterday", "week", "last-week"] as const
export type PeriodPreset = (typeof PERIOD_PRESETS)[number]

export const PRESET_LABELS: Record<PeriodPreset, string> = {
  today: "Today",
  yesterday: "Yesterday",
  week: "This week",
  "last-week": "Last week",
}

/** The longest period one summary covers. */
export const MAX_PERIOD_DAYS = 31

export type Period = {
  preset: PeriodPreset | "custom"
  from: string
  to: string
  /** Set when the requested range had to be changed (reversed, too long, a bad date). */
  note?: string
}

const DATE = /^\d{4}-\d{2}-\d{2}$/

function validDate(v: unknown): v is string {
  if (typeof v !== "string" || !DATE.test(v)) return false
  const d = new Date(`${v}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v
}

/** Days from `from` to `to`, both included. */
export function dayCount(from: string, to: string) {
  return (
    Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1
  )
}

/** Monday of the week that holds `day`. */
function monday(day: string) {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay() // 0 = Sunday
  return addDays(day, -((weekday + 6) % 7))
}

export function presetPeriod(preset: PeriodPreset, today: string): Period {
  switch (preset) {
    case "today":
      return { preset, from: today, to: today }
    case "yesterday": {
      const y = addDays(today, -1)
      return { preset, from: y, to: y }
    }
    case "week":
      return { preset, from: monday(today), to: today }
    case "last-week": {
      const start = addDays(monday(today), -7)
      return { preset, from: start, to: addDays(start, 6) }
    }
  }
}

/** ?range=today|yesterday|week|last-week, or ?from=&to= for a custom range. Defaults to today. */
export function parsePeriod(
  sp: { range?: string | string[]; from?: string | string[]; to?: string | string[] },
  today: string,
): Period {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)
  const range = one(sp.range)
  let from = one(sp.from)
  let to = one(sp.to)
  if (!validDate(from) && !validDate(to)) {
    return presetPeriod(
      (PERIOD_PRESETS as readonly string[]).includes(range ?? "")
        ? (range as PeriodPreset)
        : "today",
      today,
    )
  }
  let note: string | undefined
  if (!validDate(from)) from = to as string
  if (!validDate(to)) to = from
  if (from > to) [from, to] = [to, from]
  if (to > today) {
    to = today
    if (from > to) from = to
  }
  if (dayCount(from, to) > MAX_PERIOD_DAYS) {
    from = addDays(to, -(MAX_PERIOD_DAYS - 1))
    note = `A summary covers at most ${MAX_PERIOD_DAYS} days, so this one starts on ${dayLabel(from)}.`
  }
  return { preset: "custom", from, to, note }
}

const fmt = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" })

/** "Mon 1 Dec" for a calendar day (already local). */
export function dayLabel(day: string) {
  return fmt({ weekday: "short", day: "numeric", month: "short" }).format(
    new Date(`${day}T00:00:00Z`),
  )
}

/** "Mon 1 Dec", or "Mon 24 Nov – Sun 30 Nov" for a range. */
export function periodLabel(p: { from: string; to: string }) {
  return p.from === p.to ? dayLabel(p.from) : `${dayLabel(p.from)} – ${dayLabel(p.to)}`
}

/* The copyable text ----------------------------------------------------------- */

export type SummarySection = {
  project: string
  fixed: string[]
  added: string[]
  improved: string[]
  in_progress: string[]
}

const GROUPS: { key: keyof Omit<SummarySection, "project">; title: string }[] = [
  { key: "fixed", title: "Fixed" },
  { key: "added", title: "Added" },
  { key: "improved", title: "Improved" },
  { key: "in_progress", title: "In progress" },
]

const clean = (point: string) =>
  point
    .replace(/^[\s\-–•*]+/, "")
    .replace(/\s+/g, " ")
    .trim()

function groupLines(s: SummarySection) {
  const lines: string[] = []
  for (const { key, title } of GROUPS) {
    const points = s[key].map(clean).filter(Boolean)
    if (!points.length) continue
    if (lines.length) lines.push("")
    lines.push(title, ...points.map((p) => `- ${p}`))
  }
  return lines
}

/**
 * Plain text that pastes well into WhatsApp, Slack or email: one project gets a single heading;
 * several get a title line, then a heading per project.
 */
export function formatSummary(sections: SummarySection[], label: string) {
  const filled = sections.filter((s) => groupLines(s).length)
  if (!filled.length) return ""
  if (filled.length === 1) {
    const s = filled[0]!
    return [`${s.project}: work on ${label}`, "", ...groupLines(s)].join("\n")
  }
  const blocks = filled.map((s) => [s.project, ...groupLines(s)].join("\n"))
  return [`Work summary: ${label}`, "", blocks.join("\n\n")].join("\n")
}
