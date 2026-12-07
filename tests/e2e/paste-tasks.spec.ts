import AxeBuilder from "@axe-core/playwright"
import { expect, test, type APIRequestContext, type Page } from "@playwright/test"

import { adminClient, createTestUser, deleteTestUser, type TestUser } from "../support/supabase"
import { signIn } from "./helpers"

/**
 * Plan P13.4: "Paste from client" end to end, against the local fake Claude API that Playwright
 * starts (tests/e2e/fake-anthropic.mjs); the real API is never called. Its own throwaway user.
 */

const FAKE = "http://127.0.0.1:3999"
const PROJECT = `Client Portal ${Date.now().toString(36)}`
// Listed after PROJECT by name: the fake suggests it for the second draft (Plan P19.3).
const DOCS = `Docs Site ${Date.now().toString(36)}`
const MESSAGE = [
  "hey can u add google login to the portal asap",
  "",
  "also the invoice pdf is cutting off the total, need both before friday thx",
].join("\n")

let user: TestUser
let portalId = ""
let docsId = ""

test.beforeAll(async () => {
  user = await createTestUser("paste-e2e")
  await user.client.from("profiles").update({ display_name: "Paste Check" }).eq("id", user.id)
  const { data, error } = await user.client
    .from("projects")
    .insert([
      { name: PROJECT, project_type: "client" },
      { name: DOCS, project_type: "client" },
    ])
    .select("id, name")
  expect(error).toBeNull()
  portalId = data!.find((p) => p.name === PROJECT)!.id
  docsId = data!.find((p) => p.name === DOCS)!.id
  await user.client.auth.signOut({ scope: "local" })
})

test.afterAll(async () => {
  if (user) await deleteTestUser(user.id)
})

const sentToClaude = async (request: APIRequestContext) =>
  ((await (await request.get(`${FAKE}/count`)).json()) as { count: number }).count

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

test("paste a client's message, check the drafts, create the tasks", async ({ page, request }) => {
  test.setTimeout(180_000)
  await request.post(`${FAKE}/reset`)
  await signIn(page, user)

  // From the header: New → Paste from client.
  await page.getByRole("button", { name: "New", exact: true }).click()
  await page.getByRole("menuitem", { name: "Paste from client" }).click()
  await expect(page).toHaveURL(/\/tasks\/paste$/, { timeout: 30_000 })
  await expect(page.getByRole("heading", { name: "Paste from client", level: 1 })).toBeVisible({
    timeout: 60_000,
  })
  await scan(page, "paste (empty)")

  // A key in the message is caught in the browser: nothing reaches Claude.
  const box = page.getByLabel("Client's message")
  await box.fill(`use this key sk_live_${"a".repeat(24)} for stripe`)
  await expect(page.getByText(/looks like it contains/)).toBeVisible()
  await expect(page.getByRole("button", { name: "Read message" })).toBeDisabled()
  expect(await sentToClaude(request)).toBe(0)

  // A normal message becomes two drafts, each with its own suggested project.
  await box.fill(MESSAGE)
  await page.getByRole("button", { name: "Read message" }).click()
  await expect(page.getByRole("heading", { name: "2 draft tasks" })).toBeVisible({
    timeout: 30_000,
  })
  expect(await sentToClaude(request)).toBe(1)
  const first = page.getByRole("listitem", { name: "Draft 1" })
  const second = page.getByRole("listitem", { name: "Draft 2" })
  const forAll = page.getByRole("combobox", { name: "Project for all" })
  await expect(first.getByRole("combobox", { name: "Project" })).toHaveText(PROJECT)
  await expect(second.getByRole("combobox", { name: "Project" })).toHaveText(DOCS)
  await expect(forAll).toHaveText("Different projects")

  await expect(first.getByLabel("Heading")).toHaveValue("Add Google sign-in to the portal")
  await expect(first.getByText("What the client asked for")).toBeVisible()
  await expect(first).toContainText("hey can u add google login to the portal asap")
  await first.getByLabel("Heading").fill("Add Google sign-in to the client portal")
  await scan(page, "paste (drafts)")

  // Back keeps the message; reading again isn't needed to carry on, so go forward again.
  await page.getByRole("button", { name: "Back" }).click()
  await expect(box).toHaveValue(MESSAGE)
  await page.getByRole("button", { name: "Read message" }).click()
  await expect(page.getByRole("heading", { name: "2 draft tasks" })).toBeVisible({
    timeout: 30_000,
  })
  await first.getByLabel("Heading").fill("Add Google sign-in to the client portal")

  // "Project for all" moves both; then the first draft goes back to the portal.
  await forAll.click()
  await page.getByRole("option", { name: DOCS }).click()
  await expect(first.getByRole("combobox", { name: "Project" })).toHaveText(DOCS)
  await expect(second.getByRole("combobox", { name: "Project" })).toHaveText(DOCS)
  await first.getByRole("combobox", { name: "Project" }).click()
  await page.getByRole("option", { name: PROJECT }).click()
  await expect(forAll).toHaveText("Different projects")

  await page.getByRole("button", { name: "Create 2 tasks" }).click()
  // Two projects: My work's Inbox shows them together.
  await expect(page).toHaveURL(/\/my-work\?view=inbox/, { timeout: 30_000 })
  await expect(
    page.getByText("Add Google sign-in to the client portal").filter({ visible: true }),
  ).toBeVisible({ timeout: 30_000 })

  // Both saved in Inbox with the summary, checklist, quoted message and the "From client" label.
  const { data: tasks, error } = await adminClient()
    .from("tasks")
    .select(
      "title, project_id, status, priority, description, due_at, next_action, task_label_links(label_id)",
    )
    .eq("owner_id", user.id)
    .order("title")
  expect(error).toBeNull()
  expect(tasks?.map((t) => [t.title, t.project_id, t.status, t.priority])).toEqual([
    ["Add Google sign-in to the client portal", portalId, "inbox", "urgent"],
    ["Fix the invoice PDF total", docsId, "inbox", "high"],
  ])
  const [google, invoice] = tasks!
  expect(google!.description).toContain("- [ ] Google button on the sign-in page")
  expect(google!.description).toContain("> hey can u add google login to the portal asap")
  expect(google!.due_at).not.toBeNull()
  expect(google!.next_action).toBe("Create the Google OAuth client")
  expect(invoice!.due_at).toBeNull()
  const { data: labels } = await adminClient()
    .from("task_labels")
    .select("id, name")
    .eq("owner_id", user.id)
  expect(labels?.map((l) => l.name)).toEqual(["From client"])
  for (const t of tasks!) expect(t.task_label_links).toEqual([{ label_id: labels![0]!.id }])
})
