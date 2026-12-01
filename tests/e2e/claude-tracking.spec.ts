import AxeBuilder from "@axe-core/playwright"
import { expect, test, type Page } from "@playwright/test"

import { createTestUser, deleteTestUser, type TestUser } from "../support/supabase"
import { signIn } from "./helpers"

/**
 * Plan P15.4: Claude Code tracking end to end, as a throwaway user. Settings creates a token (shown
 * once); the test then posts events the way the hook script does; Overview and /time show the
 * project; an unknown folder gets linked; a revoked token is refused.
 */

let user: TestUser
let projectId = ""

test.beforeAll(async () => {
  user = await createTestUser("claude-e2e")
  const c = user.client
  await c.from("profiles").update({ display_name: "Tracking Check" }).eq("id", user.id)
  const { data } = await c
    .from("projects")
    .insert({ name: "Portal", project_type: "client" })
    .select("id")
    .single()
  projectId = data!.id
  const { data: docs } = await c
    .from("projects")
    .insert({ name: "Docs site", project_type: "client" })
    .select("id")
    .single()
  await c.from("repositories").insert([
    { project_id: projectId, name: "portal", remote_url: "git@github.com:acme/portal.git" },
    { project_id: docs!.id, name: "docs", remote_url: "git@github.com:acme/docs.git" },
  ])
  await c.auth.signOut({ scope: "local" })
})

test.afterAll(async () => {
  if (user) await deleteTestUser(user.id)
})

async function scan(page: Page, label: string) {
  // From the top: whatever a step scrolled under the sticky header would read as "obscured".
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

test("a token from Settings lets the hook report; Overview and Time show the project", async ({
  page,
  request,
}) => {
  test.setTimeout(240_000)
  await signIn(page, user)

  // Create a token: it appears once, inside the devworkspace.json block.
  await page.goto("/settings")
  const section = page.getByRole("region", { name: "Claude Code tracking" })
  await section.getByLabel("New token for").fill("Test laptop")
  await section.getByRole("button", { name: "Create token" }).click()
  await expect(section.getByText("Token created.")).toBeVisible({ timeout: 30_000 })
  const block = await section.locator("pre").nth(1).textContent()
  const token = /"token": "(dwt_[A-Za-z0-9_-]{43})"/.exec(block ?? "")?.[1]
  expect(token).toBeTruthy()
  await scan(page, "settings (token shown)")
  await page.reload()
  await expect(section.getByText("Test laptop")).toBeVisible({ timeout: 30_000 })
  expect(await page.content()).not.toContain(token!)

  // Post events the way the hook does.
  const post = (data: Record<string, unknown>, auth = `Bearer ${token}`) =>
    request.post("/api/claude/events", { data, headers: { authorization: auth } })
  const portal = {
    session_id: "e2e-portal-1",
    cwd: "C:\\code\\portal",
    git_remote: "https://github.com/acme/portal.git",
    branch: "feature/login",
  }

  // Overview is open before anything happens; from here on it updates live, with no reload (P16).
  await page.goto("/dashboard")
  const now = page.getByRole("region", { name: "Working on now" })
  await expect(now).toContainText("No Claude Code session is running right now.")
  await page.waitForTimeout(2000) // let the Realtime channel join
  const live = { timeout: 20_000 }

  expect((await post({ event: "start", ...portal })).status()).toBe(204)
  await expect(now.getByRole("link", { name: "Portal" })).toBeVisible(live)
  expect((await post({ event: "prompt", ...portal })).status()).toBe(204)
  await expect(now).toContainText("Claude is working", live)
  await expect(now).toContainText("feature/login")
  expect(
    (await post({ event: "start", session_id: "e2e-notes", cwd: "C:\\misc\\notes" })).status(),
  ).toBe(204)
  await expect(now.getByRole("combobox", { name: "Choose the project for notes" })).toBeVisible(
    live,
  )
  // Anything else is refused: extra fields, a bad token.
  expect((await post({ event: "prompt", ...portal, prompt: "secret" })).status()).toBe(400)
  expect((await post({ event: "start", ...portal }, `Bearer dwt_${"x".repeat(43)}`)).status()).toBe(
    401,
  )

  // The unknown folder can be linked right there.
  await now.getByRole("combobox", { name: "Choose the project for notes" }).click()
  await page.getByRole("option", { name: "Portal" }).click()
  await expect(now.getByRole("combobox", { name: "Choose the project for notes" })).toHaveCount(0, {
    timeout: 30_000,
  })
  await expect(now).toContainText("2 sessions")
  // Claude finishes its turn: busy turns to idle, still without a reload.
  expect((await post({ event: "stop", ...portal })).status()).toBe(204)
  await expect(now).not.toContainText("Claude is working", live)
  await expect(now).toContainText("Just now")

  // Time: Portal has this week's time; work in another project shows up live (P16).
  await page.goto("/time?range=today")
  const byProject = page.getByRole("region", { name: "By project" })
  await expect(byProject.getByRole("link", { name: "Portal" })).toBeVisible({ timeout: 30_000 })
  await expect(byProject.getByRole("link", { name: "Docs site" })).toHaveCount(0)
  await page.waitForTimeout(2000) // let the Realtime channel join
  const docs = {
    session_id: "e2e-docs-1",
    cwd: "C:\\code\\docs",
    git_remote: "git@github.com:acme/docs.git",
  }
  expect((await post({ event: "start", ...docs })).status()).toBe(204)
  await page.waitForTimeout(3000)
  expect((await post({ event: "prompt", ...docs })).status()).toBe(204)
  await expect(byProject.getByRole("link", { name: "Docs site" })).toBeVisible(live)
  await scan(page, "time")

  // Revoking the token stops the hook.
  await page.goto("/settings")
  await section.getByRole("button", { name: "Revoke Test laptop" }).click()
  await page.getByRole("alertdialog").getByRole("button", { name: "Revoke" }).click()
  await expect(section.getByText(/^Revoked/)).toBeVisible({ timeout: 30_000 })
  expect((await post({ event: "stop", ...portal })).status()).toBe(401)
})
