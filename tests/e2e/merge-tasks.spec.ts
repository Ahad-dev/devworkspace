import AxeBuilder from "@axe-core/playwright"
import { expect, test, type Page } from "@playwright/test"

import { adminClient, createTestUser, deleteTestUser, type TestUser } from "../support/supabase"
import { signIn } from "./helpers"

/**
 * Plan P14.4: "Merge tasks" end to end, against the local fake Claude API that Playwright starts
 * (tests/e2e/fake-anthropic.mjs); the real API is never called. Its own throwaway user.
 */

let user: TestUser
const ids: Record<string, string> = {}

test.beforeAll(async () => {
  user = await createTestUser("merge-e2e")
  const c = user.client
  await c.from("profiles").update({ display_name: "Merge Check" }).eq("id", user.id)
  const { data: project } = await c
    .from("projects")
    .insert({ name: "Sign-in project", project_type: "client" })
    .select("id")
    .single()
  ids.project = project!.id
  for (const [title, status, priority] of [
    ["Add Google login", "ready", "high"],
    ["Fix login redirect", "in_progress", "medium"],
    ["Write sign-in docs", "inbox", "low"],
  ] as const) {
    const { data } = await c
      .from("tasks")
      .insert({ project_id: ids.project, title, status, priority })
      .select("id")
      .single()
    ids[title] = data!.id
  }
  await c
    .from("task_comments")
    .insert({ task_id: ids["Add Google login"]!, content: "Use the existing OAuth app" })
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

test("select two tasks on the board, merge them with Claude's draft", async ({ page }) => {
  test.setTimeout(180_000)
  await signIn(page, user)
  await page.goto(`/projects/${ids.project}/tasks`)
  await expect(page.getByRole("button", { name: "Select", exact: true })).toBeVisible({
    timeout: 60_000,
  })

  // Select mode: tick two cards; the bar offers the merge.
  await page.getByRole("button", { name: "Select", exact: true }).click()
  await page.getByRole("checkbox", { name: "Select Add Google login" }).check()
  const bar = page.getByRole("region", { name: "Selected tasks" })
  await expect(bar).toContainText("Tick two or more tasks")
  await page.getByRole("checkbox", { name: "Select Fix login redirect" }).check()
  await expect(bar).toContainText("2 selected")
  await scan(page, "board (select mode)")
  await bar.getByRole("link", { name: "Merge 2 tasks" }).click()

  // The merge page: the task in progress is the main one by default.
  await expect(page).toHaveURL(/\/tasks\/merge\?ids=/, { timeout: 30_000 })
  await expect(page.getByRole("radio", { name: /Fix login redirect/ })).toBeChecked({
    timeout: 60_000,
  })
  await scan(page, "merge (choose)")
  await page.getByRole("button", { name: "Write merged task" }).click()
  await expect(page.getByRole("heading", { name: "Merged task" })).toBeVisible({
    timeout: 30_000,
  })
  const heading = page.getByLabel("Heading")
  await expect(heading).toHaveValue("Ship the sign-in work")
  await expect(page.getByText("What needs doing")).toBeVisible()
  await expect(page.getByText("Merged from")).toBeVisible()
  await heading.fill("Ship sign-in")
  await scan(page, "merge (preview)")
  await page.getByRole("button", { name: "Merge 2 tasks" }).click()

  // Lands on the main task, which now has the other task's comment.
  await expect(page).toHaveURL(new RegExp(`/tasks/${ids["Fix login redirect"]}$`), {
    timeout: 30_000,
  })
  await expect(page.getByRole("heading", { level: 1, name: "Ship sign-in" })).toBeVisible()
  await expect(page.getByText("Use the existing OAuth app")).toBeVisible()

  // The other task is archived and says where its work went.
  await page.goto(`/tasks/${ids["Add Google login"]}`)
  await expect(page.getByText(/Merged into/)).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole("link", { name: "Ship sign-in" })).toBeVisible()
})

test("merge a task from its own page with another one", async ({ page }) => {
  test.setTimeout(180_000)
  await signIn(page, user)
  await page.goto(`/tasks/${ids["Write sign-in docs"]}`)
  await page.getByRole("button", { name: "More task actions" }).click()
  await page.getByRole("menuitem", { name: "Merge with…" }).click()
  await expect(page).toHaveURL(/\/tasks\/merge\?ids=/, { timeout: 30_000 })

  // Add the merged task from the first test; being in progress, it becomes the main one.
  await page.getByRole("combobox", { name: "Add a task" }).click({ timeout: 60_000 })
  await page.getByRole("option", { name: "Ship sign-in" }).click()
  await expect(page.getByRole("radio", { name: /Ship sign-in/ })).toBeChecked()
  await page.getByRole("button", { name: "Write merged task" }).click()
  await expect(page.getByRole("heading", { name: "Merged task" })).toBeVisible({
    timeout: 30_000,
  })
  await page.getByLabel("Heading").fill("Ship sign-in and its docs")
  await page.getByRole("button", { name: "Merge 2 tasks" }).click()
  await expect(page).toHaveURL(new RegExp(`/tasks/${ids["Fix login redirect"]}$`), {
    timeout: 30_000,
  })

  const { data } = await adminClient()
    .from("tasks")
    .select("title, archived_at, merged_into_task_id")
    .eq("owner_id", user.id)
    .order("title")
  expect(data?.map((t) => [t.title, Boolean(t.archived_at), t.merged_into_task_id])).toEqual([
    ["Add Google login", true, ids["Fix login redirect"]],
    ["Ship sign-in and its docs", false, null],
    ["Write sign-in docs", true, ids["Fix login redirect"]],
  ])
})
