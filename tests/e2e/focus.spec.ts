import AxeBuilder from "@axe-core/playwright"
import { expect, test, type Page } from "@playwright/test"

import { adminClient, createTestUser, deleteTestUser, type TestUser } from "../support/supabase"
import { signIn } from "./helpers"

/**
 * Plan P17.5: the focus timer end to end, as a throwaway user. A focus period on a task runs in the
 * header and the tab title, pauses and resumes; its end is reached by moving its start into the
 * past (the server keeps real time), which fires the alarm: the break starts on its own and Claude's
 * draft (the local fake) fills the notes. Then notes, stats, settings, Reset, the task page and
 * Overview.
 */

let user: TestUser
let taskId = ""

test.beforeAll(async () => {
  user = await createTestUser("focus-e2e")
  const c = user.client
  await c.from("profiles").update({ display_name: "Focus Check" }).eq("id", user.id)
  const { data: project } = await c
    .from("projects")
    .insert({ name: "Portal", project_type: "client" })
    .select("id")
    .single()
  const { data: task } = await c
    .from("tasks")
    .insert({ project_id: project!.id, title: "Add Google sign-in", status: "ready" })
    .select("id")
    .single()
  taskId = task!.id
  await c.auth.signOut({ scope: "local" })
})

test.afterAll(async () => {
  if (user) await deleteTestUser(user.id)
})

async function scan(page: Page, label: string) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .exclude("nextjs-portal")
    .analyze()
  expect(
    results.violations.map(
      (v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
    ),
    `${label}: accessibility violations`,
  ).toEqual([])
}

/** Moves the running period's start so that it ran out `secondsAgo` seconds ago. */
async function runOut(secondsAgo = 3) {
  const admin = adminClient()
  const { data } = await admin
    .from("focus_periods")
    .select("id, planned_seconds, paused_seconds")
    .eq("owner_id", user.id)
    .in("status", ["running"])
    .single()
  const startedAt = new Date(
    Date.now() - (data!.planned_seconds + data!.paused_seconds + secondsAgo) * 1000,
  ).toISOString()
  await admin.from("focus_periods").update({ started_at: startedAt }).eq("id", data!.id)
}

test("a focus period on a task: start, pause, finish, break, notes, stats, reset", async ({
  page,
}) => {
  test.setTimeout(240_000)
  await signIn(page, user)

  // From the task page.
  await page.goto(`/tasks/${taskId}`)
  await page.getByRole("link", { name: "Focus on this task" }).click()
  await expect(page).toHaveURL(new RegExp(`/focus\\?task=${taskId}`))
  await expect(page.getByRole("combobox", { name: "Task (optional)" })).toContainText(
    "Add Google sign-in",
  )
  await scan(page, "focus (idle)")

  await page.getByLabel("Focus on (optional)").fill("The login form")
  await page.getByRole("button", { name: "Start focus" }).click()

  // Running: the page, the header and the tab title.
  await expect(page.getByText("Focus 1 of 4", { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText("Focus on: The login form")).toBeVisible()
  const headerTimer = page
    .getByRole("banner")
    .getByRole("link", { name: /\d+:\d\d left\. Open Focus/ })
  await expect(headerTimer).toBeVisible()
  await expect(page).toHaveTitle(/^\d{1,2}:\d{2} · Focus — Focus · DevWorkspace$/)
  await scan(page, "focus (running)")

  await page.getByRole("button", { name: "Pause", exact: true }).click()
  await expect(page.getByText("Paused · Focus 1 of 4")).toBeVisible({ timeout: 30_000 })
  await expect(page).toHaveTitle(/ · Paused — /)
  await page.getByRole("button", { name: "Resume", exact: true }).click()
  await expect(page.getByText("Focus 1 of 4", { exact: true })).toBeVisible({ timeout: 30_000 })

  // Time's up: the alarm finishes it, the short break starts on its own, Claude drafts the notes.
  await runOut()
  await page.reload()
  await expect(page.getByText("Focus done").first()).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText("Short break", { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(page).toHaveTitle(/ · Break — /)
  const notes = page.getByRole("textbox", { name: "Notes" })
  await expect(notes).toHaveValue("- Worked on Add Google sign-in; it is Ready now.", {
    timeout: 30_000,
  })
  await expect(page.getByText("Drafted by Claude. Check it, edit it, then save.")).toBeVisible()
  await notes.fill("- Finished the Google button")
  await page.getByRole("button", { name: "Save notes" }).click()
  await expect(page.getByText("Notes saved.")).toBeVisible({ timeout: 30_000 })

  // Today and the goal.
  const today = page.getByRole("region", { name: "Today", exact: true })
  await expect(today).toContainText("Add Google sign-in", { timeout: 30_000 })
  await expect(today).toContainText("- Finished the Google button")
  await expect(today).toContainText("25m")
  await expect(page.getByText("1 of 8")).toBeVisible()

  // Settings: a smaller goal.
  await page.getByRole("button", { name: "Timer settings" }).click()
  const sheet = page.getByRole("dialog", { name: "Timer settings" })
  await expect(sheet).toBeVisible()
  await scan(page, "timer settings")
  await sheet.getByLabel("Daily goal").fill("4")
  await sheet.getByRole("button", { name: "Save settings" }).click()
  await expect(page.getByText("Timer settings saved.")).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText("1 of 4")).toBeVisible({ timeout: 30_000 })

  // Reset during the break: back to idle, title restored.
  await page.getByRole("button", { name: "Reset" }).click()
  await expect(page.getByRole("button", { name: "Start focus" })).toBeVisible({ timeout: 30_000 })
  await expect(headerTimer).toHaveCount(0)
  await expect(page).toHaveTitle("Focus · DevWorkspace")

  // The task page counts the focus time and shows it in the activity.
  await page.goto(`/tasks/${taskId}`)
  await expect(page.getByText("25m in 1 period")).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText("Focused 25 min on Add Google sign-in").first()).toBeVisible()

  // Overview's Focus card.
  await page.goto("/dashboard")
  const card = page.getByRole("region", { name: "Focus", exact: true })
  await expect(card).toContainText("1 of 4", { timeout: 30_000 })
})
