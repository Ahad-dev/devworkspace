/**
 * What Claude sees for focus notes (Plan P17.2; docs/SECURITY.md §9): the task's title, status at the
 * start and now, next action, subtasks, the activity summaries during the period, the "focus on"
 * line, and Claude Code sessions in the project (branch and minutes). Never descriptions, comment
 * text or vault data: the types below are the whole input.
 */

export type FocusNotesSource = {
  minutes: number
  intention: string | null
  task: {
    title: string
    statusAtStart: string | null
    statusNow: string
    nextAction: string | null
  }
  subtasks: { title: string; status: string }[]
  /** Activity summaries on the task and its subtasks during the period, oldest first. */
  activity: string[]
  claude: { branch: string | null; minutes: number }[]
}

export const STATUS_WORDS: Record<string, string> = {
  inbox: "Inbox",
  ready: "Ready",
  in_progress: "In progress",
  blocked: "Blocked",
  review: "Review",
  done: "Done",
}

const status = (s: string | null) => (s ? (STATUS_WORDS[s] ?? s) : "(unknown)")

/** Keeps text from closing the delimiter early. */
function fence(text: string) {
  return text.replace(/<(\/?)focus\b/gi, "<$1focus-")
}

export function buildFocusNotesMessage(src: FocusNotesSource) {
  const lines = [
    "<focus>",
    `Focused for: ${src.minutes} min`,
    `Meant to focus on: ${src.intention ? fence(src.intention) : "(not written)"}`,
    `Task: ${fence(src.task.title)}`,
    `Status at the start: ${status(src.task.statusAtStart)}`,
    `Status now: ${status(src.task.statusNow)}`,
    `Next action now: ${src.task.nextAction ? fence(src.task.nextAction) : "(none)"}`,
    "Subtasks now:",
    ...(src.subtasks.length
      ? src.subtasks.map((s) => `- [${s.status === "done" ? "x" : " "}] ${fence(s.title)}`)
      : ["(none)"]),
    "Changes recorded during the period:",
    ...(src.activity.length ? src.activity.map((a) => `- ${fence(a)}`) : ["(none)"]),
    "Claude Code in this project during the period:",
    ...(src.claude.length
      ? src.claude.map(
          (c) => `- ${c.minutes} min${c.branch ? ` on branch ${fence(c.branch)}` : ""}`,
        )
      : ["(none)"]),
    "</focus>",
  ]
  return ["Write the notes for this focus period:", "", lines.join("\n")].join("\n")
}

/** Everything that would be sent, for the secret guard. */
export function focusNotesText(src: FocusNotesSource) {
  return [
    src.intention,
    src.task.title,
    src.task.nextAction,
    ...src.subtasks.map((s) => s.title),
    ...src.activity,
    ...src.claude.map((c) => c.branch),
  ]
    .filter(Boolean)
    .join("\n")
}

/** Claude's reply, trimmed to what the notes column holds. */
export function cleanNotes(text: string) {
  return text.trim().slice(0, 2000)
}
