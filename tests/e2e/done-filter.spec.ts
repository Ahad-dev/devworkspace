import { expect, test, type Page } from "@playwright/test"

import { adminClient, createTestUser, deleteTestUser, type TestUser } from "../support/supabase"
import { signIn } from "./helpers"

/**
 * Plan P18.4: the board's Done column shows tasks done today (in the owner's timezone) by default,
 * a filter widens it to this week or 14 days, and the Settings default applies. Its own throwaway
 * user, which the test deletes.
 */

// Asia/Karachi is UTC+5 all year, so the owner's midnight is easy to work out here.
const TIME_ZONE = "Asia/Karachi"
const OFFSET_MS = 5 * 3_600_000

let user: TestUser
let todayIsMonday = false

test.beforeAll(async () => {
  user = await createTestUser("done-filter")
  const c = user.client
  // A focus setting stands in for other preferences: saving the task view must keep it.
  await c
    .from("profiles")
    .update({
      display_name: "Done Filter Check",
      timezone: TIME_ZONE,
      preferences: { focus: { focusMinutes: 30 } },
    })
    .eq("id", user.id)
  const { data: project } = await c
    .from("projects")
    .insert({ name: "Done filter project", project_type: "personal" })
    .select("id")
    .single()
  const ids: Record<string, string> = {}
  for (const [title, status] of [
    ["Still open", "ready"],
    ["Finished today", "done"],
    ["Finished yesterday", "done"],
  ] as const) {
    const { data } = await c
      .from("tasks")
      .insert({ project_id: project!.id, title, status })
      .select("id")
      .single()
    ids[title] = data!.id
  }

  // completed_at is trigger-maintained (users can't write it), so move it with the secret key:
  // an hour before the owner's midnight today, i.e. yesterday evening in Karachi.
  const local = new Date(Date.now() + OFFSET_MS) // the owner's wall clock, read with getUTC*
  const startOfToday =
    Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - OFFSET_MS
  todayIsMonday = local.getUTCDay() === 1
  const { error } = await adminClient()
    .from("tasks")
    .update({ completed_at: new Date(startOfToday - 3_600_000).toISOString() })
    .eq("id", ids["Finished yesterday"]!)
  if (error) throw new Error(`Couldn't move completed_at: ${error.message}`)

  await c.auth.signOut({ scope: "local" })
})

test.afterAll(async () => {
  if (user) await deleteTestUser(user.id)
})

const doneColumn = (page: Page) => page.getByRole("region", { name: /^Done column/ })

async function expectDone(page: Page, footer: string, yesterdayShown: boolean) {
  const column = doneColumn(page)
  await expect(column.getByRole("link", { name: "Finished today" })).toBeVisible({
    timeout: 30_000,
  })
  if (yesterdayShown) {
    await expect(column.getByRole("link", { name: "Finished yesterday" })).toBeVisible()
  } else {
    await expect(column.getByRole("link", { name: "Finished yesterday" })).toHaveCount(0)
  }
  await expect(column.getByRole("link", { name: `${footer} See all completed` })).toBeVisible()
}

async function pickDone(page: Page, option: string) {
  await page.getByRole("combobox", { name: "Show done tasks from" }).click()
  await page.getByRole("option", { name: option }).click()
}

test("the board's Done column shows today's work, wider on request", async ({ page }) => {
  test.setTimeout(180_000)
  await signIn(page, user)

  // Default: only what was finished today in the owner's timezone; open work is untouched.
  await page.goto("/my-work")
  await expect(page.getByRole("link", { name: "Still open" })).toBeVisible({ timeout: 60_000 })
  await expectDone(page, "Done today.", false)

  // This week: yesterday is in it unless today is Monday (weeks start on Monday).
  await pickDone(page, "This week")
  await expect(page).toHaveURL(/done=week/)
  await expectDone(page, "Done this week.", !todayIsMonday)

  // Last 14 days: both.
  await pickDone(page, "Last 14 days")
  await expect(page).toHaveURL(/done=two-weeks/)
  await expectDone(page, "Done in the last 14 days.", true)

  // A window other than the default counts as a filter, and Clear all puts today back.
  await page.getByRole("button", { name: "Clear all (1)" }).click()
  await expect(page).not.toHaveURL(/done=/)
  await expectDone(page, "Done today.", false)

  // The full history is one click away.
  await doneColumn(page)
    .getByRole("link", { name: /See all completed/ })
    .click()
  await expect(page).toHaveURL(/view=completed/)
  await expect(page.getByRole("link", { name: "Finished yesterday" })).toBeVisible({
    timeout: 30_000,
  })

  // The list layout has no Done column, so no Done filter.
  await page.goto("/my-work?layout=list")
  await expect(page.getByRole("link", { name: "Still open" })).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole("combobox", { name: "Show done tasks from" })).toHaveCount(0)
})

test("the Settings default sets how far back the Done column goes", async ({ page }) => {
  test.setTimeout(180_000)
  await signIn(page, user)

  await page.goto("/settings")
  await page.getByRole("combobox", { name: "Show done tasks from" }).click()
  await page.getByRole("option", { name: "Last 14 days" }).click()
  await page.getByRole("button", { name: "Save default view" }).click()
  await expect(page.getByText("Default task view saved.")).toBeVisible({ timeout: 30_000 })

  // The board opens with the saved window and no filter in the URL.
  await page.goto("/my-work")
  await expect(page.getByRole("link", { name: "Still open" })).toBeVisible({ timeout: 60_000 })
  await expectDone(page, "Done in the last 14 days.", true)
  await expect(page.getByRole("button", { name: /Clear all/ })).toHaveCount(0)

  // The URL still overrides it for one visit.
  await pickDone(page, "Today")
  await expect(page).toHaveURL(/done=today/)
  await expectDone(page, "Done today.", false)

  // Saving kept the other preferences.
  const { data } = await adminClient()
    .from("profiles")
    .select("preferences")
    .eq("id", user.id)
    .single()
  expect(data?.preferences).toMatchObject({
    focus: { focusMinutes: 30 },
    task_view: { layout: "board", sort: "priority", done: "two-weeks" },
  })
})
