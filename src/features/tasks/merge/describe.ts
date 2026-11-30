import { PRIORITY_META, type Priority, type TaskStatus } from "@/lib/constants/domain"
import { toZonedDateInput } from "@/lib/timezones"
import { clampTitle } from "../paste/describe"
import type { MergeDraft, MergeOutput } from "./schemas"

/**
 * Pure parts of "Merge tasks" (Plan P14.2): which task is the main one, the combined priority and
 * due date, and the Markdown description (summary, one checklist, the tasks it came from).
 */

export type MergeSource = {
  id: string
  title: string
  status: TaskStatus
  priority: Priority
  due_at: string | null
  next_action: string | null
  description: string | null
  created_at: string
}

/** Furthest along first; done last. */
const STATUS_ORDER: Record<TaskStatus, number> = {
  in_progress: 0,
  review: 1,
  blocked: 2,
  ready: 3,
  inbox: 4,
  done: 5,
}

/** The default main task: the one furthest along, then the oldest (it has the most history). */
export function pickMain(tasks: MergeSource[]): string | null {
  const sorted = [...tasks].sort(
    (a, b) =>
      STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.created_at.localeCompare(b.created_at),
  )
  return sorted[0]?.id ?? null
}

export function highestPriority(tasks: Pick<MergeSource, "priority">[]): Priority {
  return tasks.reduce<Priority>(
    (best, t) => (PRIORITY_META[t.priority].rank < PRIORITY_META[best].rank ? t.priority : best),
    "low",
  )
}

/** The earliest due date set on any task, as YYYY-MM-DD in the owner's timezone, or "". */
export function earliestDue(tasks: Pick<MergeSource, "due_at">[], timeZone: string) {
  const dates = tasks.flatMap((t) => (t.due_at ? [t.due_at] : [])).sort()
  return dates[0] ? toZonedDateInput(dates[0], timeZone) : ""
}

const oneLine = (v: string) => v.replace(/\s+/g, " ").trim()

export function buildMergedDescription(
  output: Pick<MergeOutput, "summary" | "checklist">,
  mergedFrom: string[],
) {
  const parts: string[] = []
  const summary = output.summary.trim()
  if (summary) parts.push(summary)
  const items = output.checklist
    .map((i) => ({ text: oneLine(i.text), done: i.done }))
    .filter((i) => i.text)
    .slice(0, 60)
  if (items.length) {
    parts.push(
      ["**What needs doing**", ...items.map((i) => `- [${i.done ? "x" : " "}] ${i.text}`)].join(
        "\n",
      ),
    )
  }
  parts.push(["---", "**Merged from**", ...mergedFrom.map((t) => `- ${oneLine(t)}`)].join("\n"))
  return parts.join("\n\n")
}

function mainFirst(tasks: MergeSource[], mainId: string) {
  return [...tasks].sort((a, b) => Number(b.id === mainId) - Number(a.id === mainId))
}

/** Claude's reply → the preview's draft, with priority and due date worked out from the tasks. */
export function draftFromOutput(
  output: MergeOutput,
  tasks: MergeSource[],
  mainId: string,
  timeZone: string,
): MergeDraft {
  const main = tasks.find((t) => t.id === mainId)
  return {
    title: clampTitle(output.title) || main?.title || "",
    description: buildMergedDescription(
      output,
      mainFirst(tasks, mainId).map((t) => t.title),
    ),
    priority: highestPriority(tasks),
    due_date: earliestDue(tasks, timeZone),
    next_action: oneLine(output.next_action ?? main?.next_action ?? "").slice(0, 1000),
  }
}

/** Without Claude: the main task's heading and every task's description, one after another. */
export function fallbackDraft(tasks: MergeSource[], mainId: string, timeZone: string): MergeDraft {
  const ordered = mainFirst(tasks, mainId)
  const main = ordered[0]
  const sections = ordered.map((t) =>
    [`### ${oneLine(t.title)}`, t.description?.trim() || "_No description._"].join("\n\n"),
  )
  return {
    title: main?.title ?? "",
    description: [
      ...sections,
      ["---", "**Merged from**", ...ordered.map((t) => `- ${oneLine(t.title)}`)].join("\n"),
    ].join("\n\n"),
    priority: highestPriority(tasks),
    due_date: earliestDue(tasks, timeZone),
    next_action: main?.next_action ?? "",
  }
}
