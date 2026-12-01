import { createHash, randomBytes } from "node:crypto"

import { afterAll, beforeAll, describe, expect, it } from "vitest"

import {
  adminClient,
  anonClient,
  createTestUser,
  deleteTestUser,
  type TestUser,
} from "../support/supabase"

/**
 * Claude Code tracking (Plan P15.1; docs/SECURITY.md §10) against the real database, as throwaway
 * users: token-hash auth, matching a folder to a project, the session lifecycle, the time rules and
 * isolation. Events with fixed times are written with the test-only secret-key client.
 */
type Untyped = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  from: (t: string) => any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  rpc: (fn: string, args: Record<string, unknown>) => any
}
const db = (u: TestUser) => u.client as unknown as Untyped
const admin = () => adminClient() as unknown as Untyped
const anon = () => anonClient() as unknown as Untyped

const newToken = () => {
  const token = `dwt_${randomBytes(32).toString("base64url")}`
  return { token, hash: createHash("sha256").update(token).digest("hex") }
}

describe("claude code tracking", () => {
  let a: TestUser
  let b: TestUser
  const ids: Record<string, string> = {}
  const tokenA = newToken()

  const send = (
    session: string,
    kind: "start" | "prompt" | "stop" | "end",
    cwd: string,
    remote: string | null = null,
    hash = tokenA.hash,
  ) =>
    anon().rpc("record_claude_event", {
      p_token_hash: hash,
      p_session: session,
      p_kind: kind,
      p_cwd: cwd,
      p_remote: remote,
      p_branch: "main",
    })

  async function project(name: string) {
    const { data, error } = await db(a)
      .from("projects")
      .insert({ name, project_type: "client" })
      .select("id")
      .single()
    expect(error).toBeNull()
    return data.id as string
  }

  const session = async (external: string) =>
    (
      await db(a)
        .from("claude_sessions")
        .select("id, project_id, git_remote, busy, prompt_count, ended_at, folder_name")
        .eq("external_id", external)
        .single()
    ).data

  beforeAll(async () => {
    a = await createTestUser("claude-a")
    b = await createTestUser("claude-b")
    ids.portal = await project("Portal")
    ids.tools = await project("Tools")
    ids.scratch = await project("Scratch")
    await db(a)
      .from("repositories")
      .insert([
        { project_id: ids.portal, name: "portal", remote_url: "git@github.com:Acme/Portal.git" },
        { project_id: ids.tools, name: "tools", local_path: "D:\\Work\\Tools" },
      ])
    const { error } = await db(a)
      .from("api_tokens")
      .insert({
        name: "Laptop",
        token_hash: tokenA.hash,
        token_prefix: tokenA.token.slice(0, 8),
      })
    expect(error).toBeNull()
  })

  afterAll(async () => {
    await Promise.allSettled([a && deleteTestUser(a.id), b && deleteTestUser(b.id)])
  })

  it("refuses unknown, malformed and revoked tokens", async () => {
    expect((await send("s", "start", "C:\\x", null, newToken().hash)).error?.hint).toBe("bad_token")
    expect((await send("s", "start", "C:\\x", null, "not-a-hash")).error?.hint).toBe("bad_token")

    const revoked = newToken()
    const { data } = await db(a)
      .from("api_tokens")
      .insert({ name: "Old", token_hash: revoked.hash, token_prefix: revoked.token.slice(0, 8) })
      .select("id")
      .single()
    await db(a)
      .from("api_tokens")
      .update({ revoked_at: new Date().toISOString() })
      .eq("id", data.id)
    expect((await send("s", "start", "C:\\x", null, revoked.hash)).error?.hint).toBe("bad_token")
    expect((await send("", "start", "C:\\x")).error?.hint).toBe("bad_event")
  })

  it("matches folders to projects: remote, local path, then a linked folder", async () => {
    // An https remote with credentials matches the repository's ssh remote; the credentials go.
    expect(
      (
        await send(
          "s-remote",
          "start",
          "C:\\code\\portal",
          "https://me:pw@github.com/acme/portal.git",
        )
      ).error,
    ).toBeNull()
    expect(await session("s-remote")).toMatchObject({
      project_id: ids.portal,
      git_remote: "github.com/acme/portal",
      folder_name: "portal",
    })

    // A Git Bash path inside the repository's Windows local path.
    expect((await send("s-path", "start", "/d/Work/Tools/cli")).error).toBeNull()
    expect((await session("s-path"))?.project_id).toBe(ids.tools)

    // Unknown folder: unlinked until the owner links it; the next session then matches.
    expect((await send("s-free", "start", "C:\\misc\\scratch")).error).toBeNull()
    const free = await session("s-free")
    expect(free?.project_id).toBeNull()
    await db(a).from("claude_sessions").update({ project_id: ids.scratch }).eq("id", free.id)
    await db(a)
      .from("claude_folders")
      .insert({ folder_key: "c:/misc/scratch", project_id: ids.scratch })
    expect((await send("s-free-2", "start", "C:\\Misc\\Scratch\\")).error).toBeNull()
    expect((await session("s-free-2"))?.project_id).toBe(ids.scratch)
  })

  it("follows a session: busy on a prompt, idle on stop, ended, then resumed", async () => {
    await send("s-life", "start", "C:\\code\\portal")
    await send("s-life", "prompt", "C:\\code\\portal")
    expect(await session("s-life")).toMatchObject({ busy: true, prompt_count: 1, ended_at: null })
    await send("s-life", "stop", "C:\\code\\portal")
    expect((await session("s-life"))?.busy).toBe(false)
    await send("s-life", "end", "C:\\code\\portal")
    expect((await session("s-life"))?.ended_at).not.toBeNull()
    await send("s-life", "start", "C:\\code\\portal")
    expect((await session("s-life"))?.ended_at).toBeNull()

    const { data: events } = await db(a)
      .from("claude_events")
      .select("kind")
      .eq("session_id", (await session("s-life")).id)
      .order("at")
    expect(events.map((e: { kind: string }) => e.kind)).toEqual([
      "start",
      "prompt",
      "stop",
      "end",
      "start",
    ])
  })

  it("adds up time: 15-minute cap, overlaps merged per project, unlinked kept apart", async () => {
    // Fixed-time sessions written with the secret-key client (test only).
    const mk = async (external: string, projectId: string | null) => {
      const { data, error } = await admin()
        .from("claude_sessions")
        .insert({
          owner_id: a.id,
          external_id: external,
          project_id: projectId,
          folder: "C:\\t",
          folder_name: "t",
        })
        .select("id")
        .single()
      expect(error).toBeNull()
      return data.id as string
    }
    const at = (hhmm: string, day = "2026-06-15") => `${day}T${hhmm}:00.000Z`
    const events = async (sessionId: string, list: [string, string][]) => {
      const { error } = await admin()
        .from("claude_events")
        .insert(list.map(([kind, t]) => ({ owner_id: a.id, session_id: sessionId, kind, at: t })))
      expect(error).toBeNull()
    }
    // X (Portal): 10:00–10:05, 10:05–10:10, 10:10–10:25 (capped), 11:00–11:02 → 27 min.
    await events(await mk("t-x", ids.portal!), [
      ["start", at("10:00")],
      ["prompt", at("10:05")],
      ["stop", at("10:10")],
      ["prompt", at("11:00")],
      ["end", at("11:02")],
    ])
    // Y (Portal) overlaps X: 10:20–10:35 → Portal is 10:00–10:35 + 11:00–11:02 = 37 min.
    await events(await mk("t-y", ids.portal!), [
      ["start", at("10:20")],
      ["end", at("10:40")],
    ])
    // Z (Tools) at the same time as X counts for Tools: 10 min.
    await events(await mk("t-z", ids.tools!), [
      ["start", at("10:00")],
      ["end", at("10:10")],
    ])
    // U (unlinked): 3 min.
    await events(await mk("t-u", null), [
      ["start", at("10:00")],
      ["end", at("10:03")],
    ])

    const { data, error } = await db(a).rpc("claude_time", {
      p_from: "2026-06-15T00:00:00Z",
      p_to: "2026-06-16T00:00:00Z",
      p_tz: "UTC",
    })
    expect(error).toBeNull()
    const byProject = Object.fromEntries(
      data.map((r: { project_id: string | null; seconds: number }) => [
        r.project_id ?? "unlinked",
        r.seconds,
      ]),
    )
    expect(byProject).toEqual({
      [ids.portal!]: 37 * 60,
      [ids.tools!]: 10 * 60,
      unlinked: 3 * 60,
    })

    // Local days follow the timezone: 23:50–00:10 UTC is all of the 16th in Karachi (UTC+5).
    await events(await mk("t-night", ids.scratch!), [
      ["start", at("23:50")],
      ["prompt", at("00:00", "2026-06-16")],
      ["end", at("00:10", "2026-06-16")],
    ])
    const night = async (tz: string) =>
      (
        await db(a).rpc("claude_time", {
          p_from: "2026-06-15T12:00:00Z",
          p_to: "2026-06-16T12:00:00Z",
          p_tz: tz,
        })
      ).data.filter((r: { project_id: string | null }) => r.project_id === ids.scratch)
    expect(await night("UTC")).toEqual([
      { day: "2026-06-15", project_id: ids.scratch, seconds: 600 },
      { day: "2026-06-16", project_id: ids.scratch, seconds: 600 },
    ])
    expect(await night("Asia/Karachi")).toEqual([
      { day: "2026-06-16", project_id: ids.scratch, seconds: 1200 },
    ])
  })

  it("keeps everything private: hashes unreadable, events read-only, other users see nothing", async () => {
    expect((await db(a).from("api_tokens").select("token_hash")).error?.code).toBe("42501")
    const { data: own } = await db(a).from("api_tokens").select("name, token_prefix")
    expect(own.map((t: { name: string }) => t.name).sort()).toEqual(["Laptop", "Old"])

    const s = await session("s-remote")
    const forge = await db(a)
      .from("claude_events")
      .insert({ owner_id: a.id, session_id: s.id, kind: "prompt" })
    expect(forge.error?.code).toBe("42501")

    for (const table of ["api_tokens", "claude_sessions", "claude_events", "claude_folders"]) {
      const cols = table === "api_tokens" ? "id" : "*"
      expect((await db(b).from(table).select(cols)).data ?? [], table).toEqual([])
      expect((await anon().from(table).select(cols)).data ?? [], table).toEqual([])
    }
    const time = await db(b).rpc("claude_time", {
      p_from: "2026-06-15T00:00:00Z",
      p_to: "2026-06-16T00:00:00Z",
      p_tz: "UTC",
    })
    expect(time.data).toEqual([])
  })

  it("streams session changes to their owner only (Realtime, P16.4)", async () => {
    type Change = { eventType: string; new: { owner_id?: string; external_id?: string } }
    const listen = async (u: TestUser, filter?: string) => {
      const got: Change[] = []
      await u.client.realtime.setAuth()
      const channel = u.client
        .channel(`test-claude-${randomBytes(4).toString("hex")}`)
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "claude_sessions", ...(filter ? { filter } : {}) },
          (payload) => got.push(payload as unknown as Change),
        )
      await new Promise<void>((resolve, reject) => {
        channel.subscribe((status, err) => {
          if (status === "SUBSCRIBED") resolve()
          else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT")
            reject(err ?? new Error(status))
        })
      })
      return { got, stop: () => u.client.removeChannel(channel) }
    }

    // A listens the way the app does (filtered to their id); B listens with no filter at all.
    const mine = await listen(a, `owner_id=eq.${a.id}`)
    const theirs = await listen(b)
    try {
      expect((await send("s-live", "start", "C:\\live\\app")).error).toBeNull()
      expect((await send("s-live", "prompt", "C:\\live\\app")).error).toBeNull()
      await expect.poll(() => mine.got.length, { timeout: 15_000 }).toBeGreaterThanOrEqual(2)
      expect(mine.got.every((c) => c.new.owner_id === a.id && c.new.external_id === "s-live")).toBe(
        true,
      )
      // RLS is checked on every message: B gets nothing, even unfiltered.
      await new Promise((r) => setTimeout(r, 2000))
      expect(theirs.got).toEqual([])
    } finally {
      await Promise.allSettled([mine.stop(), theirs.stop()])
    }
  })
})
