import { execFileSync, spawn } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer, type IncomingHttpHeaders } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

import { createRefresher } from "@/features/claude/live"
import { claudeEventSchema, stripRemoteCredentials, TOKEN_PATTERN } from "@/features/claude/schemas"
import { HOOKS_JSON, installCommand } from "@/features/claude/setup"
import {
  groupWorkingNow,
  parseRange,
  rangeFor,
  startOfDayInZone,
  stillWorking,
  summarize,
} from "@/features/claude/utils"

/** Claude Code tracking (Plan P15.4): the payload rules, the report ranges and the hook script. */

const TOKEN = `dwt_${"a".repeat(43)}`

describe("event payload", () => {
  const ok = { event: "prompt", session_id: "3f2c-11:ab", cwd: "C:\\code\\portal" }

  it("accepts time and place, and nothing else", () => {
    expect(claudeEventSchema.safeParse(ok).success).toBe(true)
    expect(
      claudeEventSchema.safeParse({ ...ok, git_remote: "git@github.com:a/b.git", branch: "main" })
        .success,
    ).toBe(true)
    for (const bad of [
      { ...ok, prompt: "what I typed" },
      { ...ok, event: "pre_tool_use" },
      { ...ok, session_id: "has spaces" },
      { ...ok, session_id: "x".repeat(101) },
      { ...ok, cwd: "" },
    ]) {
      expect(claudeEventSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false)
    }
  })

  it("strips credentials from remotes and drops anything still secret", () => {
    expect(stripRemoteCredentials("https://me:pw123456@github.com/a/b.git")).toBe(
      "https://github.com/a/b.git",
    )
    expect(stripRemoteCredentials(`https://ghp_${"x".repeat(36)}@github.com/a/b`)).toBe(
      "https://github.com/a/b",
    )
    expect(stripRemoteCredentials("git@github.com:a/b.git")).toBe("git@github.com:a/b.git")
    expect(stripRemoteCredentials("https://github.com/a/b?token=abcdefghijk")).toBeNull()
    expect(stripRemoteCredentials("  ")).toBeNull()
  })

  it("recognises DevWorkspace tokens", () => {
    expect(TOKEN_PATTERN.test(TOKEN)).toBe(true)
    expect(TOKEN_PATTERN.test(`dwt_${"a".repeat(42)}`)).toBe(false)
    expect(TOKEN_PATTERN.test(`sk_live_${"a".repeat(43)}`)).toBe(false)
  })
})

describe("setup blocks", () => {
  it("runs the script on four events: three in the background, SessionEnd briefly", () => {
    const { hooks } = JSON.parse(HOOKS_JSON)
    expect(Object.keys(hooks)).toEqual(["SessionStart", "UserPromptSubmit", "Stop", "SessionEnd"])
    for (const e of ["SessionStart", "UserPromptSubmit", "Stop"]) {
      expect(hooks[e][0].hooks[0]).toMatchObject({ type: "command", async: true })
    }
    expect(hooks.SessionEnd[0].hooks[0]).toMatchObject({ type: "command", timeout: 3 })
    expect(hooks.Stop[0].hooks[0].command).toContain(".claude/hooks/devworkspace-hook.mjs")
    expect(installCommand("https://dw.example")).toContain(
      "https://dw.example/claude/devworkspace-hook.mjs",
    )
  })
})

describe("report ranges", () => {
  // Tue 1 Dec 2026, 01:30 in Karachi (UTC+5).
  const now = Date.parse("2026-11-30T20:30:00Z")

  it("uses the owner's day and Monday-first weeks", () => {
    expect(rangeFor("today", now, "Asia/Karachi")).toMatchObject({
      from: "2026-11-30T19:00:00.000Z",
      to: "2026-12-01T19:00:00.000Z",
      days: ["2026-12-01"],
    })
    const week = rangeFor("week", now, "Asia/Karachi")
    expect(week.days[0]).toBe("2026-11-30")
    expect(week.days).toHaveLength(7)
    expect(week.from).toBe("2026-11-29T19:00:00.000Z")
    expect(rangeFor("last-week", now, "Asia/Karachi").days[0]).toBe("2026-11-23")
    // The same instant is still Monday 30 Nov in New York.
    expect(rangeFor("today", now, "America/New_York").days).toEqual(["2026-11-30"])
    expect(startOfDayInZone("2026-06-15", "UTC")).toBe("2026-06-15T00:00:00.000Z")
    expect(parseRange("nonsense")).toBe("week")
    expect(parseRange("today")).toBe("today")
  })

  it("adds up rows per project and per day", () => {
    const { totals, byDay } = summarize([
      { day: "2026-11-30", project_id: "a", seconds: 600 },
      { day: "2026-11-30", project_id: null, seconds: 60 },
      { day: "2026-12-01", project_id: "b", seconds: 1200 },
      { day: "2026-12-01", project_id: "a", seconds: 300 },
    ])
    expect(totals).toEqual([
      ["b", 1200],
      ["a", 900],
      [null, 60],
    ])
    expect(Object.fromEntries(byDay.get("2026-12-01")!)).toEqual({ a: 300, b: 1200 })
  })

  it("groups running sessions by project, unlinked folders apart", () => {
    const s = (id: string, project: string | null, last: string) => ({
      id,
      project_id: project,
      project: project ? { id: project, name: project } : null,
      folder_name: id,
      branch: null,
      started_at: "2026-11-30T10:00:00Z",
      last_event_at: last,
      busy: false,
    })
    const groups = groupWorkingNow([
      s("1", "p", "2026-11-30T10:30:00Z"),
      s("2", null, "2026-11-30T10:40:00Z"),
      s("3", "p", "2026-11-30T10:20:00Z"),
      s("4", null, "2026-11-30T10:10:00Z"),
    ])
    expect(groups.map((g) => [g.key, g.sessions.length])).toEqual([
      ["folder:2", 1],
      ["p", 2],
      ["folder:4", 1],
    ])
  })

  it("drops sessions quiet for 30 minutes, as the clock moves (P16.3)", () => {
    const at = (iso: string) => ({ id: iso, last_event_at: iso })
    const sessions = [at("2026-11-30T10:00:00Z"), at("2026-11-30T10:20:00Z")]
    const now = (iso: string) => Date.parse(iso)
    expect(stillWorking(sessions, now("2026-11-30T10:30:00Z"))).toHaveLength(2)
    expect(stillWorking(sessions, now("2026-11-30T10:30:01Z")).map((s) => s.id)).toEqual([
      "2026-11-30T10:20:00Z",
    ])
    expect(stillWorking(sessions, now("2026-11-30T10:50:01Z"))).toEqual([])
  })
})

describe("live refresh (P16.2)", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  function setup() {
    let visible = true
    const refresh = vi.fn()
    const r = createRefresher({ refresh, isVisible: () => visible, debounceMs: 750 })
    return { r, refresh, setVisible: (v: boolean) => (visible = v) }
  }

  it("turns a burst of changes into one refresh", () => {
    const { r, refresh } = setup()
    r.change()
    vi.advanceTimersByTime(500)
    r.change()
    r.change()
    vi.advanceTimersByTime(749)
    expect(refresh).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it("waits for a hidden tab to be visible, then refreshes once", () => {
    const { r, refresh, setVisible } = setup()
    setVisible(false)
    r.change()
    r.change()
    r.visible() // still hidden (e.g. a focus event without visibility)
    vi.advanceTimersByTime(5000)
    expect(refresh).not.toHaveBeenCalled()
    setVisible(true)
    r.visible()
    vi.advanceTimersByTime(750)
    expect(refresh).toHaveBeenCalledTimes(1)
    r.visible() // nothing pending any more
    vi.advanceTimersByTime(5000)
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it("does nothing on return when nothing changed, and nothing after dispose", () => {
    const { r, refresh } = setup()
    r.visible()
    r.change()
    r.dispose()
    vi.advanceTimersByTime(5000)
    expect(refresh).not.toHaveBeenCalled()
  })
})

describe("the hook script", () => {
  const script = resolve("public/claude/devworkspace-hook.mjs")
  let dir: string
  let repo: string
  const received: { headers: IncomingHttpHeaders; body: string }[] = []
  const server = createServer((req, res) => {
    let body = ""
    req.on("data", (c) => (body += c))
    req.on("end", () => {
      received.push({ headers: req.headers, body })
      res.writeHead(204).end()
    })
  })
  let url = ""

  beforeAll(async () => {
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    dir = mkdtempSync(join(tmpdir(), "dw-hook-"))
    // A repository whose remote carries credentials: the script must remove them.
    repo = join(dir, "portal")
    const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "ignore" })
    git("init", "-q", "-b", "main", repo)
    git("-C", repo, "remote", "add", "origin", "https://me:s3cretpw@github.com/acme/portal.git")
    git(
      "-C",
      repo,
      "-c",
      "user.email=t@example.com",
      "-c",
      "user.name=t",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "x",
    )
  })

  afterAll(() => {
    server.close()
    rmSync(dir, { recursive: true, force: true })
  })

  function run(input: unknown, config: unknown, { bom = false } = {}) {
    const cfg = join(dir, `config-${received.length}-${Math.random()}.json`)
    if (config) writeFileSync(cfg, (bom ? "﻿" : "") + JSON.stringify(config))
    return new Promise<{ code: number | null; stdout: string; ms: number }>((done) => {
      const started = Date.now()
      const child = spawn(process.execPath, [script], {
        env: { ...process.env, DEVWORKSPACE_CONFIG: cfg },
      })
      let stdout = ""
      child.stdout.on("data", (c) => (stdout += c))
      child.on("close", (code) => done({ code, stdout, ms: Date.now() - started }))
      child.stdin.end(JSON.stringify(input))
    })
  }

  const event = {
    hook_event_name: "UserPromptSubmit",
    session_id: "abc-123",
    cwd: "",
    prompt: "PRIVATE PROMPT TEXT",
    transcript_path: "/home/me/.claude/transcript.jsonl",
    permission_mode: "default",
  }

  it("sends only time and place, prints nothing and exits 0", async () => {
    const before = received.length
    const r = await run({ ...event, cwd: repo }, { url, token: TOKEN })
    expect(r).toMatchObject({ code: 0, stdout: "" })
    expect(received).toHaveLength(before + 1)
    const sent = received.at(-1)!
    expect(sent.headers.authorization).toBe(`Bearer ${TOKEN}`)
    expect(JSON.parse(sent.body)).toEqual({
      event: "prompt",
      session_id: "abc-123",
      cwd: repo,
      git_remote: "https://github.com/acme/portal.git",
      branch: "main",
    })
    expect(sent.body).not.toContain("PRIVATE PROMPT")
    expect(sent.body).not.toContain("s3cretpw")
    expect(sent.body).not.toContain("transcript")
  })

  it("reads a config saved with a byte-order mark (Windows PowerShell, some editors)", async () => {
    const before = received.length
    const r = await run({ ...event, cwd: repo }, { url, token: TOKEN }, { bom: true })
    expect(r).toMatchObject({ code: 0, stdout: "" })
    expect(received).toHaveLength(before + 1)
    expect(received.at(-1)!.headers.authorization).toBe(`Bearer ${TOKEN}`)
  })

  it("does nothing without a config or for other events", async () => {
    const before = received.length
    expect(await run({ ...event, cwd: repo }, null)).toMatchObject({ code: 0, stdout: "" })
    expect(
      await run({ ...event, hook_event_name: "PreToolUse", cwd: repo }, { url, token: TOKEN }),
    ).toMatchObject({ code: 0, stdout: "" })
    expect(received).toHaveLength(before)
  })

  it("still exits 0 quickly when DevWorkspace can't be reached", async () => {
    const r = await run({ ...event, cwd: repo }, { url: "http://127.0.0.1:9", token: TOKEN })
    expect(r).toMatchObject({ code: 0, stdout: "" })
    expect(r.ms).toBeLessThan(6000)
  })
})
