import AxeBuilder from "@axe-core/playwright"
import { expect, test, type Page } from "@playwright/test"

import { adminClient, createTestUser, deleteTestUser, type TestUser } from "../support/supabase"
import { signIn } from "./helpers"

/**
 * Plan P18.5: the work summary end to end, as a throwaway user. Today's facts only (a task finished
 * yesterday stays out), Claude's points from the local fake, edit, Copy & save, history, Yesterday,
 * All projects, and the project page's Summary link.
 */

test.use({ permissions: ["clipboard-read", "clipboard-write"] })

let user: TestUser
let portalId = ""

test.beforeAll(async () => {
  user = await createTestUser("summary-e2e")
  const c = user.client
  await c.from("profiles").update({ display_name: "Summary Check" }).eq("id", user.id)
  const project = async (name: string) =>
    (await c.from("projects").insert({ name, project_type: "client" }).select("id").single()).data!
      .id
  portalId = await project("Portal")
  const docsId = await project("Docs site")
  const task = async (projectId: string, title: string, status: "ready" | "in_progress" | "done") =>
    (await c.from("tasks").insert({ project_id: projectId, title, status }).select("id").single())
      .data!.id
  const { data: bug } = await c
    .from("task_labels")
    .insert({ name: "bug", color: "red" })
    .select("id")
    .single()
  const broken = await task(portalId, "Login button broken", "ready")
  await c.from("task_label_links").insert({ task_id: broken, label_id: bug!.id })
  await c.from("tasks").update({ status: "done" }).eq("id", broken)
  await task(portalId, "Google sign-in", "done")
  const invoice = await task(portalId, "Invoice PDF", "ready")
  await c.from("tasks").update({ status: "in_progress" }).eq("id", invoice)
  await task(docsId, "Pricing page", "done")
  // Finished (and created) yesterday: not today's work.
  const old = await task(portalId, "Old work", "done")
  const yesterday = new Date(Date.now() - 86_400_000).toISOString()
  const admin = adminClient()
  await admin.from("tasks").update({ completed_at: yesterday }).eq("id", old)
  await admin.from("activity_events").update({ created_at: yesterday }).eq("task_id", old)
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

test("today's work for a project and for all, as client points, saved to history", async ({
  page,
}) => {
  test.setTimeout(240_000)
  await signIn(page, user)
  const portalUrl = new RegExp(`/summary\\?project=${portalId}$`)

  // From the project page.
  await page.goto(`/projects/${portalId}`)
  await page.getByRole("main").getByRole("link", { name: "Summary" }).click()
  await expect(page).toHaveURL(portalUrl)

  // Today's facts only.
  const facts = page.getByRole("region", { name: /What was done/ })
  await expect(facts).toContainText("Login button broken", { timeout: 30_000 })
  await expect(facts).toContainText("bug")
  await expect(facts).toContainText("Google sign-in")
  await expect(facts).toContainText("Invoice PDF")
  await expect(facts).toContainText("Ready → In progress")
  await expect(facts).not.toContainText("Old work")
  await expect(facts).not.toContainText("Pricing page")
  await scan(page, "summary")

  // Claude writes the points (the local fake); edit, then Copy & save.
  await page.getByRole("button", { name: "Write summary with Claude" }).click()
  const text = page.getByRole("textbox", { name: "Summary" })
  await expect(text).toHaveValue(/^Portal: work on /, { timeout: 30_000 })
  await expect(text).toHaveValue(/Fixed\n- Fixed: Login button broken/)
  await expect(text).toHaveValue(/Added\n- Added: Google sign-in/)
  await expect(text).toHaveValue(/In progress\n- Invoice PDF/)
  await text.fill(`${await text.inputValue()}\n\nThanks!`)
  await page.getByRole("button", { name: "Copy & save" }).click()
  await expect(page.getByText("Saved to your summaries.")).toBeVisible({ timeout: 30_000 })
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/Thanks!$/)
  const history = page.getByRole("region", { name: "Saved summaries" })
  await expect(history).toContainText("Portal", { timeout: 30_000 })

  // Yesterday shows yesterday's work.
  await page.getByRole("link", { name: "Yesterday" }).click()
  await expect(facts).toContainText("Old work", { timeout: 30_000 })
  await expect(facts).not.toContainText("Login button broken")

  // All projects, today: one block per project, and one summary covering both.
  await page.getByRole("link", { name: "Today" }).click()
  await expect(page).toHaveURL(portalUrl)
  await expect(facts).toContainText("Login button broken", { timeout: 30_000 })
  await page.getByRole("combobox", { name: "Project" }).click()
  await page.getByRole("option", { name: "All projects" }).click()
  await expect(page).toHaveURL(/\/summary$/)
  await expect(facts.getByRole("heading", { name: "Docs site" })).toBeVisible({ timeout: 30_000 })
  await expect(facts.getByRole("heading", { name: "Portal" })).toBeVisible()
  await page.getByRole("button", { name: "Write summary with Claude" }).click()
  await expect(text).toHaveValue(/^Work summary: /, { timeout: 30_000 })
  await expect(text).toHaveValue(/Docs site\nAdded\n- Added: Pricing page/)

  // The history keeps the Portal summary; delete it.
  await expect(history).toContainText("Portal")
  await history
    .getByRole("button", { name: /^Delete the summary for/ })
    .first()
    .click()
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click()
  await expect(page.getByText("Summary deleted.")).toBeVisible({ timeout: 30_000 })
  await expect(history).toContainText("None yet", { timeout: 30_000 })
})
