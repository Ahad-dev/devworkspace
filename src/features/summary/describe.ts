/**
 * What Claude sees for a work summary (Plan P18.2; docs/SECURITY.md §9): per project, the tasks
 * finished (with labels and parent task), moved forward, reopened or created in the period, and the
 * owner's focus notes. Never descriptions, comment text, next actions or vault data: the types below
 * are the whole input.
 */

export type FactTask = { title: string; labels: string[]; parent: string | null }

export type ProjectFacts = {
  name: string
  finished: FactTask[]
  /** Status changes that didn't end in Done, latest per task. */
  moved: { title: string; from: string | null; to: string }[]
  reopened: string[]
  created: string[]
  notes: { task: string | null; notes: string }[]
}

export type WorkFacts = ProjectFacts[]

/** Facts that would be sent, and their length, for the request limits. */
export const MAX_FACTS = 400
export const MAX_FACT_CHARS = 60_000

export const STATUS_WORDS: Record<string, string> = {
  inbox: "Inbox",
  ready: "Ready",
  in_progress: "In progress",
  blocked: "Blocked",
  review: "Review",
  done: "Done",
}
const status = (s: string | null) => (s ? (STATUS_WORDS[s] ?? s) : "(unknown)")

export function factCount(facts: WorkFacts) {
  return facts.reduce(
    (n, p) =>
      n +
      p.finished.length +
      p.moved.length +
      p.reopened.length +
      p.created.length +
      p.notes.length,
    0,
  )
}

/** Everything that would be sent, for the secret guard and the length limit. */
export function factsText(facts: WorkFacts) {
  return facts
    .flatMap((p) => [
      p.name,
      ...p.finished.flatMap((t) => [t.title, t.parent, ...t.labels]),
      ...p.moved.map((m) => m.title),
      ...p.reopened,
      ...p.created,
      ...p.notes.flatMap((n) => [n.task, n.notes]),
    ])
    .filter(Boolean)
    .join("\n")
}

/** Keeps text from closing a delimiter early. */
function fence(text: string) {
  return text.replace(/<(\/?)(project|facts)\b/gi, "<$1$2-")
}

const task = (t: FactTask) =>
  [
    fence(t.title),
    t.parent ? ` (part of: ${fence(t.parent)})` : "",
    t.labels.length ? ` [labels: ${t.labels.map(fence).join(", ")}]` : "",
  ].join("")

export function buildSummaryMessage(facts: WorkFacts, period: string) {
  const blocks = facts.map((p) =>
    [
      `<project name="${fence(p.name).replace(/"/g, "'")}">`,
      "Finished:",
      ...(p.finished.length ? p.finished.map((t) => `- ${task(t)}`) : ["(none)"]),
      "Moved forward (not finished):",
      ...(p.moved.length
        ? p.moved.map((m) => `- ${fence(m.title)}: ${status(m.from)} → ${status(m.to)}`)
        : ["(none)"]),
      "Reopened:",
      ...(p.reopened.length ? p.reopened.map((t) => `- ${fence(t)}`) : ["(none)"]),
      "New tasks added:",
      ...(p.created.length ? p.created.map((t) => `- ${fence(t)}`) : ["(none)"]),
      "Focus notes:",
      ...(p.notes.length
        ? p.notes.map((n) => `- ${n.task ? `${fence(n.task)}: ` : ""}${fence(n.notes)}`)
        : ["(none)"]),
      "</project>",
    ].join("\n"),
  )
  return [`Write the client update for ${period}.`, "", "<facts>", ...blocks, "</facts>"].join("\n")
}
