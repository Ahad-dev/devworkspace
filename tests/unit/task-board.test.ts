import { describe, expect, it } from "vitest"

import {
  boardColumns,
  DEFAULT_TASK_VIEW,
  DONE_WINDOW_FOOTERS,
  DONE_WINDOWS,
  parseTaskFilters,
  parseTaskViewPreference,
} from "@/features/tasks/utils"

/** The board as the default view (Plan P10.1): which columns show, and which views stay lists. */
const columnsFor = (sp: Record<string, string>) => boardColumns(parseTaskFilters(sp))

describe("boardColumns", () => {
  it("shows every status for the open queue", () => {
    expect(columnsFor({})).toEqual(["inbox", "ready", "in_progress", "blocked", "review", "done"])
  })

  it("follows the view", () => {
    expect(columnsFor({ view: "inbox" })).toEqual(["inbox"])
    expect(columnsFor({ view: "blocked" })).toEqual(["blocked"])
    expect(columnsFor({ view: "upcoming" })).not.toContain("done")
  })

  it("follows a status filter, in workflow order", () => {
    expect(columnsFor({ status: "in_progress,ready" })).toEqual(["ready", "in_progress"])
  })

  it("follows the attention flags", () => {
    expect(columnsFor({ flags: "overdue" })).not.toContain("done")
    expect(columnsFor({ flags: "no-next-action" })).toEqual(["in_progress"])
    expect(columnsFor({ status: "ready", flags: "no-next-action" })).toEqual([
      "inbox",
      "ready",
      "in_progress",
      "blocked",
      "review",
      "done",
    ])
  })
})

describe("list-only views", () => {
  it("keeps Completed and Archived as lists even when the board is asked for", () => {
    expect(parseTaskFilters({ view: "completed", layout: "board" }).layout).toBe("list")
    expect(parseTaskFilters({ view: "archived" }).layout).toBe("list")
    expect(parseTaskFilters({ view: "upcoming" }).layout).toBe("board")
  })
})

describe("the Done column's window (Plan P18.4)", () => {
  it("shows today's done tasks unless the owner saved another window", () => {
    expect(DEFAULT_TASK_VIEW.done).toBe("today")
    expect(parseTaskViewPreference(null).done).toBe("today")
    expect(parseTaskViewPreference({ task_view: { layout: "board" } }).done).toBe("today")
    expect(parseTaskViewPreference({ task_view: { done: "week" } })).toEqual({
      ...DEFAULT_TASK_VIEW,
      done: "week",
    })
    expect(parseTaskViewPreference({ task_view: { done: "two-weeks", sort: "due" } })).toEqual({
      layout: "board",
      sort: "due",
      done: "two-weeks",
    })
    expect(parseTaskViewPreference({ task_view: { done: 14 } }).done).toBe("today")
    expect(parseTaskViewPreference({ task_view: { done: "forever" } }).done).toBe("today")
  })

  it("lets the URL override the saved window for one visit", () => {
    const saved = parseTaskViewPreference({ task_view: { done: "week" } })
    expect(parseTaskFilters({}, saved).done).toBe("week")
    expect(parseTaskFilters({ done: "today" }, saved).done).toBe("today")
  })

  it("has a footer for every window", () => {
    expect(DONE_WINDOWS.map((w) => DONE_WINDOW_FOOTERS[w])).toEqual([
      "Done today.",
      "Done this week.",
      "Done in the last 14 days.",
    ])
  })
})
