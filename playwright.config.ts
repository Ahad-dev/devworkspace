import { defineConfig, devices } from "@playwright/test"

import "./tests/support/load-env"

const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:3000"
// Keep in step with tests/e2e/fake-anthropic.mjs and tests/e2e/paste-tasks.spec.ts.
const FAKE_ANTHROPIC_URL = "http://127.0.0.1:3999"

/**
 * E2E tests run against the dev server and the hosted DEV Supabase project.
 * A throwaway user is created in global.setup and deleted in global.teardown.
 * Locally the installed Chrome is used (no browser download); CI uses Playwright's Chromium.
 */
export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 2 : 1,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL,
    trace: "retain-on-failure",
    // The offline service worker is tested on a production build (pnpm test:pwa), not here.
    serviceWorkers: "block",
  },
  projects: [
    { name: "setup", testMatch: /global\.setup\.ts/, teardown: "teardown" },
    { name: "teardown", testMatch: /global\.teardown\.ts/ },
    {
      name: "chrome",
      dependencies: ["setup"],
      use: {
        ...devices["Desktop Chrome"],
        channel: process.env.CI ? undefined : (process.env.PW_CHANNEL ?? "chrome"),
      },
    },
  ],
  webServer: [
    // Plan P13.4: a local fake of the Claude API, so "Paste from client" never calls the real one.
    {
      command: "node tests/e2e/fake-anthropic.mjs",
      url: `${FAKE_ANTHROPIC_URL}/health`,
      reuseExistingServer: true,
      timeout: 30_000,
    },
    {
      command: "pnpm dev",
      url: `${baseURL}/login`,
      reuseExistingServer: true,
      timeout: 180_000,
      // Overrides any real key from .env.local: tests talk to the fake only.
      env: { ANTHROPIC_BASE_URL: FAKE_ANTHROPIC_URL, ANTHROPIC_API_KEY: "test-fake-key" },
    },
  ],
})
