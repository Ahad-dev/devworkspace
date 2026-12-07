import { MAX_DRAFTS, type DraftOutput, type TaskDraft } from "./schemas"

/**
 * Turns the model's drafts into what the preview shows (Plan P13.1). Pure: limits, cleanup and the
 * Markdown description (summary, checklist, then the client's own words, quoted).
 */

const TITLE_MAX = 120
const DAY_MS = 86_400_000

const oneLine = (v: string) => v.replace(/\s+/g, " ").trim()

export function clampTitle(title: string) {
  const t = oneLine(title)
  return t.length > TITLE_MAX ? `${t.slice(0, TITLE_MAX - 1).trimEnd()}…` : t
}

/** A model date is kept only when it is a real day within a year of today. */
export function sanitizeDueDate(value: string | null, today: string): string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return ""
  const at = Date.parse(`${value}T00:00:00Z`)
  const now = Date.parse(`${today}T00:00:00Z`)
  if (Number.isNaN(at) || Number.isNaN(now)) return ""
  if (new Date(at).toISOString().slice(0, 10) !== value) return "" // e.g. 2026-02-30
  return Math.abs(at - now) <= 366 * DAY_MS ? value : ""
}

/** Each line of the client's message as a Markdown quote; blank lines stay as quote breaks. */
export function quote(text: string) {
  return text
    .replace(/\r\n?/g, "\n")
    .trim()
    .split("\n")
    .map((line) => (line.trim() === "" ? ">" : `> ${line}`))
    .join("\n")
}

export function buildDescription(
  draft: { summary: string; checklist: string[] },
  original: string,
  pastedOn: string,
) {
  const parts: string[] = []
  const summary = draft.summary.trim()
  if (summary) parts.push(summary)
  const items = draft.checklist.map(oneLine).filter(Boolean).slice(0, 30)
  if (items.length) {
    parts.push(["**What the client asked for**", ...items.map((i) => `- [ ] ${i}`)].join("\n"))
  }
  parts.push(["---", `**Client's message** (pasted ${pastedOn})`, "", quote(original)].join("\n"))
  return parts.join("\n\n")
}

/**
 * Each draft's project (Plan P19.3): the one Claude named for that task, else the one it named for
 * the whole message, else the owner's only project; "" leaves the choice to the owner.
 */
export function normalizeDrafts(
  output: DraftOutput,
  context: {
    original: string
    today: string
    pastedOn: string
    projects: { id: string; name: string }[]
  },
): TaskDraft[] {
  const overall =
    matchProject(output.project, context.projects) ??
    (context.projects.length === 1 ? (context.projects[0]?.id ?? null) : null)
  return output.tasks
    .map((t) => ({ ...t, title: clampTitle(t.title) }))
    .filter((t) => t.title.length > 0)
    .slice(0, MAX_DRAFTS)
    .map((t) => ({
      project_id: matchProject(t.project, context.projects) ?? overall ?? "",
      title: t.title,
      description: buildDescription(t, context.original, context.pastedOn),
      priority: t.priority,
      due_date: sanitizeDueDate(t.due_date, context.today),
      next_action: oneLine(t.next_action ?? "").slice(0, 1000),
    }))
}

/** The suggested project, only ever one of the owner's own (matched by name, case-insensitive). */
export function matchProject(
  name: string | null,
  projects: { id: string; name: string }[],
): string | null {
  if (!name) return null
  const wanted = oneLine(name).toLowerCase()
  return projects.find((p) => p.name.trim().toLowerCase() === wanted)?.id ?? null
}
