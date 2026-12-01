import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest"

import { adminClient, createTestUser, deleteTestUser, type TestUser } from "../support/supabase"

/**
 * Focus timer (Plan P17.1, P17.5) against the real database, as throwaway users: one timer per
 * owner, pause accounting, counted time capped at the planned length, cancel counting nothing, an
 * idempotent finish, atomic auto-start, task activity, isolation and RLS. Past times are written
 * with the test-only secret-key client.
 */
type Untyped = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  from: (t: string) => any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  rpc: (fn: string, args: Record<string, unknown>) => any
}
const db = (u: TestUser) => u.client as unknown as Untyped
const admin = () => adminClient() as unknown as Untyped

const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString()
/** This machine's clock and the database's differ by a few seconds. */
const about = (value: number, expected: number) => {
  expect(value).toBeGreaterThanOrEqual(expected - 15)
  expect(value).toBeLessThanOrEqual(expected + 15)
}

describe("focus timer", () => {
  let a: TestUser
  let b: TestUser
  let projectId = ""
  let taskId = ""

  const start = (u: TestUser, args: Record<string, unknown> = {}) =>
    db(u).rpc("start_focus_period", { p_kind: "focus", p_planned_seconds: 1500, ...args })
  const finish = (u: TestUser, id: string, outcome: string, next?: unknown) =>
    db(u).rpc("finish_focus_period", { p_period_id: id, p_outcome: outcome, p_next: next ?? null })
  const row = async (id: string) =>
    (await admin().from("focus_periods").select("*").eq("id", id).single()).data
  /** Moves a period into the past (as if it started `seconds` ago). */
  const backdate = (id: string, patch: Record<string, unknown>) =>
    admin().from("focus_periods").update(patch).eq("id", id)

  beforeAll(async () => {
    a = await createTestUser("focus-a")
    b = await createTestUser("focus-b")
    const p = await db(a)
      .from("projects")
      .insert({ name: "Portal", project_type: "client" })
      .select("id")
      .single()
    projectId = p.data.id
    const t = await db(a)
      .from("tasks")
      .insert({ project_id: projectId, title: "Add Google sign-in", status: "ready" })
      .select("id")
      .single()
    taskId = t.data.id
  })

  afterAll(async () => {
    await Promise.allSettled([a && deleteTestUser(a.id), b && deleteTestUser(b.id)])
  })

  // A failed test must not leave a timer running for the next one.
  afterEach(async () => {
    for (const u of [a, b]) {
      const { data } = await db(u)
        .from("focus_periods")
        .select("id")
        .in("status", ["running", "paused"])
      for (const p of data ?? []) await finish(u, p.id, "cancelled")
    }
  })

  it("starts one timer per owner, taking the project and status from the task", async () => {
    const first = await start(a, { p_task_id: taskId, p_intention: "  The login form  " })
    expect(first.error).toBeNull()
    const r = await row(first.data)
    expect(r).toMatchObject({
      status: "running",
      kind: "focus",
      project_id: projectId,
      task_id: taskId,
      task_status_at_start: "ready",
      intention: "The login form",
      paused_seconds: 0,
    })
    const second = await start(a)
    expect(second.error?.hint).toBe("focus_running")
    expect(second.error?.details).toBe(first.data)
    // Another owner may run their own.
    const theirs = await start(b)
    expect(theirs.error).toBeNull()
    expect((await finish(b, theirs.data, "cancelled")).error).toBeNull()
    expect((await finish(a, first.data, "cancelled")).error).toBeNull()
  })

  it("adds up pauses, and counts at most the planned length when finished late", async () => {
    const { data: id } = await start(a, { p_task_id: taskId })
    // Started 30 min ago, paused 10 min ago.
    await backdate(id, { started_at: ago(1800), status: "paused", paused_at: ago(600) })
    expect((await db(a).rpc("resume_focus_period", { p_period_id: id })).error).toBeNull()
    const resumed = await row(id)
    expect(resumed.status).toBe("running")
    about(resumed.paused_seconds, 600)
    expect((await db(a).rpc("resume_focus_period", { p_period_id: id })).error?.hint).toBe(
      "focus_not_paused",
    )

    // Now pretend it started 2 hours ago with no pauses: 25 min planned, so 25 min counted.
    await backdate(id, { started_at: ago(7200), paused_seconds: 0 })
    const done = await finish(a, id, "completed")
    expect(done.data).toEqual({ finished: true, next_id: null })
    const r = await row(id)
    expect(r.status).toBe("completed")
    expect(r.focused_seconds).toBe(1500)
    expect(Date.parse(r.ended_at) - Date.parse(r.started_at)).toBe(1500_000)

    // The task's activity says so, once.
    const { data: events } = await db(a)
      .from("activity_events")
      .select("event_type, summary, metadata")
      .eq("task_id", taskId)
      .eq("event_type", "task.focused")
    expect(events).toHaveLength(1)
    expect(events[0].summary).toBe("Focused 25 min on Add Google sign-in")
    expect(events[0].metadata).toMatchObject({ minutes: 25, period_id: id })
  })

  it("counts nothing for Reset, and early completion counts the minutes so far", async () => {
    const { data: cancelled } = await start(a, { p_task_id: taskId })
    await backdate(cancelled, { started_at: ago(600) })
    await finish(a, cancelled, "cancelled")
    expect((await row(cancelled)).focused_seconds).toBe(0)

    const { data: early } = await start(a)
    await backdate(early, { started_at: ago(600) })
    await finish(a, early, "completed")
    const r = await row(early)
    about(r.focused_seconds, 600)
    expect((await finish(a, early, "maybe")).error?.hint).toBe("bad_outcome")
  })

  it("finishes once when two tabs race, and starts the next period in the same call", async () => {
    const { data: id } = await start(a, { p_task_id: taskId, p_cycle: 2 })
    await backdate(id, { started_at: ago(1500) })
    const next = { kind: "short_break", planned_seconds: 300, cycle: 2 }
    const [one, two] = await Promise.all([
      finish(a, id, "completed", next),
      finish(a, id, "completed", next),
    ])
    const results = [one.data, two.data]
    expect(results.filter((r) => r.finished)).toHaveLength(1)
    const winner = results.find((r) => r.finished)!
    const loser = results.find((r) => !r.finished)!
    expect(winner.next_id).toBeTruthy()
    // The loser is told what's running now (the break), so it can refresh.
    expect(loser.next_id).toBe(winner.next_id)
    const brk = await row(winner.next_id)
    expect(brk).toMatchObject({ kind: "short_break", status: "running", cycle: 2, task_id: null })
    const { data: running } = await db(a)
      .from("focus_periods")
      .select("id")
      .in("status", ["running", "paused"])
    expect(running).toHaveLength(1)
    await finish(a, winner.next_id, "cancelled")
  })

  it("refuses archived tasks and other owners' tasks", async () => {
    const t = await db(a)
      .from("tasks")
      .insert({ project_id: projectId, title: "Old", status: "ready" })
      .select("id")
      .single()
    await db(a).from("tasks").update({ status: "done" }).eq("id", t.data.id)
    await admin()
      .from("tasks")
      .update({ archived_at: new Date().toISOString() })
      .eq("id", t.data.id)
    expect((await start(a, { p_task_id: t.data.id })).error?.hint).toBe("task_archived")
    expect((await start(b, { p_task_id: taskId })).error?.hint).toBe("task_not_found")
  })

  it("keeps periods private and changed only through the functions", async () => {
    const { data: id } = await start(a, { p_task_id: taskId })
    // B sees nothing and can't touch A's timer.
    expect((await db(b).from("focus_periods").select("id").eq("id", id)).data).toEqual([])
    expect((await db(b).rpc("pause_focus_period", { p_period_id: id })).error?.hint).toBe(
      "focus_not_running",
    )
    expect((await finish(b, id, "cancelled")).error?.hint).toBe("focus_not_found")
    // Nobody inserts directly.
    const forged = await db(a)
      .from("focus_periods")
      .insert({ kind: "focus", planned_seconds: 1500 })
    expect(forged.error?.code).toBe("42501")
    // A may edit the "focus on" line and the notes, nothing else.
    expect(
      (
        await db(a)
          .from("focus_periods")
          .update({ intention: "Edited", notes: "Done" })
          .eq("id", id)
      ).error,
    ).toBeNull()
    expect(
      (await db(a).from("focus_periods").update({ focused_seconds: 7200 }).eq("id", id)).error
        ?.code,
    ).toBe("42501")
    // A running period can't be deleted; a finished one can.
    const del = await db(a).from("focus_periods").delete().eq("id", id).select("id")
    expect(del.data).toEqual([])
    await finish(a, id, "completed")
    const del2 = await db(a).from("focus_periods").delete().eq("id", id).select("id")
    expect(del2.data).toEqual([{ id }])
  })

  it("keeps a period when its task is deleted, without the task", async () => {
    const t = await db(a)
      .from("tasks")
      .insert({ project_id: projectId, title: "Short-lived", status: "ready" })
      .select("id")
      .single()
    const { data: id } = await start(a, { p_task_id: t.data.id })
    await finish(a, id, "completed")
    expect((await db(a).from("tasks").delete().eq("id", t.data.id)).error).toBeNull()
    expect(await row(id)).toMatchObject({
      task_id: null,
      project_id: projectId,
      status: "completed",
    })
  })
})
