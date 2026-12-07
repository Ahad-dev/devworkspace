import AxeBuilder from "@axe-core/playwright"
import { expect, test, type Page } from "@playwright/test"

import { adminClient, createTestUser, deleteTestUser, type TestUser } from "../support/supabase"
import { signIn } from "./helpers"

/**
 * Plan P19.2: moving a task to another project from Edit task, as a throwaway user. Choosing the
 * project reloads its choices and keeps what was typed; saving moves the task with its subtask.
 */

let user: TestUser
const ids: Record<string, string> = {}

test.beforeAll(async () => {
  user = await createTestUser("move-e2e")
  const c = user.client
  await c.from("profiles").update({ display_name: "Move Check" }).eq("id", user.id)
  const { data: projects } = await c
    .from("projects")
    .insert([
      { name: "Portal", project_type: "client" },
      { name: "Docs site", project_type: "client" },
    ])
    .select("id, name")
  ids.portal = projects!.find((p) => p.name === "Portal")!.id
  ids.docs = projects!.find((p) => p.name === "Docs site")!.id
  const { data: repo } = await c
    .from("repositories")
    .insert({ project_id: ids.portal, name: "portal-web" })
    .select("id")
    .single()
  const { data: task } = await c
    .from("tasks")
    .insert({
      project_id: ids.portal,
      title: "Fix the docs search",
      status: "ready",
      repository_id: repo!.id,
    })
    .select("id")
    .single()
  ids.task = task!.id
  const { data: sub } = await c
    .from("tasks")
    .insert({ project_id: ids.portal, title: "Add a search test", parent_task_id: ids.task })
    .select("id")
    .single()
  ids.sub = sub!.id
  await c.auth.signOut({ scope: "local" })
})

test.afterAll(async () => {
  if (user) await deleteTestUser(user.id)
})

async function scan(page: Page, label: string) {
  await page.evaluate(() => window.scrollTo(0, 0))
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

test("edit a task, choose another project, save: it moves with its subtask", async ({ page }) => {
  test.setTimeout(180_000)
  await signIn(page, user)
  await page.goto(`/tasks/${ids.task}/edit`)
  const projectPicker = page.getByRole("combobox", { name: "Project" })
  await expect(projectPicker).toHaveText("Portal", { timeout: 60_000 })

  // Typed changes survive choosing another project.
  await page.getByLabel("Title").fill("Fix the search on the docs site")
  await projectPicker.click()
  await page.getByRole("option", { name: "Docs site" }).click()
  await expect(page).toHaveURL(new RegExp(`/tasks/${ids.task}/edit\\?project=${ids.docs}`), {
    timeout: 30_000,
  })
  await expect(projectPicker).toHaveText("Docs site")
  await expect(page.getByLabel("Title")).toHaveValue("Fix the search on the docs site")
  await expect(
    page.getByText("Saving moves this task, with its 1 subtask, to Docs site."),
  ).toBeVisible()
  await scan(page, "edit task (moving)")

  await page.getByRole("button", { name: "Save task" }).click()
  await expect(page).toHaveURL(new RegExp(`/tasks/${ids.task}$`), { timeout: 30_000 })
  await expect(
    page.getByRole("heading", { name: "Fix the search on the docs site", level: 1 }),
  ).toBeVisible({ timeout: 30_000 })
  await expect(
    page.getByRole("main").getByRole("link", { name: "Docs site" }).first(),
  ).toBeVisible()

  const { data: rows } = await adminClient()
    .from("tasks")
    .select("id, project_id, repository_id, parent_task_id")
    .eq("owner_id", user.id)
  expect(rows).toEqual(
    expect.arrayContaining([
      { id: ids.task, project_id: ids.docs, repository_id: null, parent_task_id: null },
      { id: ids.sub, project_id: ids.docs, repository_id: null, parent_task_id: ids.task },
    ]),
  )
})
