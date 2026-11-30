import { randomUUID } from "node:crypto"

import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { TASK_DETAIL_SELECT } from "../../src/features/tasks/selects"
import { anonClient, createTestUser, deleteTestUser, type TestUser } from "../support/supabase"

/**
 * public.merge_tasks (Plan P14.1; decision log 2026-11-30) against the real database, as throwaway
 * users: what moves, what is copied, how subtasks and dependencies are re-pointed without loops,
 * and that nobody else (or anon) can merge the owner's tasks.
 */
type Untyped = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  from: (t: string) => any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  rpc: (fn: string, args: Record<string, unknown>) => any
}
const db = (u: TestUser) => u.client as unknown as Untyped

describe("merge tasks", () => {
  let a: TestUser
  let b: TestUser
  const ids: Record<string, string> = {}

  async function task(name: string, extra: Record<string, unknown> = {}) {
    const { data, error } = await db(a)
      .from("tasks")
      .insert({ project_id: ids.project, title: name, ...extra })
      .select("id")
      .single()
    expect(error, name).toBeNull()
    ids[name] = data.id
    return data.id as string
  }

  const merge = (
    user: TestUser,
    main: string | undefined,
    others: (string | undefined)[],
    title = "Merged work",
  ) =>
    db(user).rpc("merge_tasks", {
      p_main: main,
      p_others: others,
      p_title: title,
      p_description: "Combined description",
      p_priority: "high",
      p_due_at: "2026-12-04T18:59:59.000Z",
      p_next_action: "Start with the login page",
    })

  beforeAll(async () => {
    a = await createTestUser("merge-a")
    b = await createTestUser("merge-b")
    const { data: project } = await db(a)
      .from("projects")
      .insert({ name: "Merge project", project_type: "client" })
      .select("id")
      .single()
    ids.project = project.id
    const { data: other } = await db(a)
      .from("projects")
      .insert({ name: "Other project", project_type: "client" })
      .select("id")
      .single()
    ids.otherProject = other.id

    // C has a child Q; the main task is Q's child, so re-parenting Q under main would loop.
    await task("C")
    await task("Q", { parent_task_id: ids.C })
    await task("Main", { status: "in_progress", parent_task_id: ids.Q })
    await task("B")
    await task("D", { parent_task_id: ids.B })
    await task("X")
    await task("Y")

    // Comments, a link, labels (one shared), a document link.
    await db(a)
      .from("task_comments")
      .insert([
        { task_id: ids.B, content: "Comment on B" },
        { task_id: ids.C, content: "Comment on C" },
      ])
    await db(a)
      .from("task_links")
      .insert({ task_id: ids.C, label: "Spec", url: "https://example.com/spec" })
    const { data: labels } = await db(a)
      .from("task_labels")
      .insert([
        { name: "Shared", color: "blue" },
        { name: "Only C", color: "green" },
      ])
      .select("id, name")
    ids.shared = labels.find((l: { name: string }) => l.name === "Shared").id
    ids.onlyC = labels.find((l: { name: string }) => l.name === "Only C").id
    await db(a)
      .from("task_label_links")
      .insert([
        { task_id: ids.Main, label_id: ids.shared },
        { task_id: ids.B, label_id: ids.shared },
        { task_id: ids.C, label_id: ids.onlyC },
      ])
    const { data: doc } = await db(a)
      .from("documents")
      .insert({ project_id: ids.project, title: "Runbook" })
      .select("id")
      .single()
    ids.doc = doc.id
    await db(a).from("task_document_links").insert({ task_id: ids.B, document_id: ids.doc })

    // Dependencies: X→B (re-points), Main→C (becomes self), B→C (both merged),
    // Main→Y and Y→B (Y→Main would close a loop).
    const deps = [
      [ids.X, ids.B],
      [ids.Main, ids.C],
      [ids.B, ids.C],
      [ids.Main, ids.Y],
      [ids.Y, ids.B],
    ]
    for (const [t, d] of deps) {
      const { error } = await db(a)
        .from("task_dependencies")
        .insert({ task_id: t, depends_on_task_id: d, project_id: ids.project })
      expect(error).toBeNull()
    }

    // A finished session with a handoff on B.
    const started = await db(a).rpc("start_work_session", { p_task_id: ids.B })
    expect(started.error).toBeNull()
    ids.session = started.data
    const done = await db(a).rpc("complete_work_session", {
      p_session_id: ids.session,
      p_handoff: { next_action: "Pick up from B" },
    })
    expect(done.error).toBeNull()
  })

  afterAll(async () => {
    await Promise.allSettled([a && deleteTestUser(a.id), b && deleteTestUser(b.id)])
  })

  it("refuses bad selections, other users and anon, changing nothing", async () => {
    const before = await db(a).from("tasks").select("id, title, archived_at").order("id")
    for (const [args, hint] of [
      [[ids.Main, [ids.Main]], "bad_selection"],
      [[ids.Main, []], "bad_selection"],
      [[ids.Main, [ids.B, ids.B]], "bad_selection"],
      [[ids.Main, [randomUUID()]], "task_not_found"],
    ] as const) {
      const r = await merge(a, args[0], [...args[1]])
      expect(r.error?.hint, JSON.stringify(args)).toBe(hint)
    }
    const foreign = await db(a)
      .from("tasks")
      .insert({ project_id: ids.otherProject, title: "Elsewhere" })
      .select("id")
      .single()
    expect((await merge(a, ids.Main, [foreign.data.id])).error?.hint).toBe("different_projects")
    const archived = await task("Archived")
    await db(a).from("tasks").update({ archived_at: new Date().toISOString() }).eq("id", archived)
    expect((await merge(a, ids.Main, [archived])).error?.hint).toBe("task_archived")

    // Another user sees "not found"; anon can't call it at all.
    expect((await merge(b, ids.Main, [ids.B])).error?.hint).toBe("task_not_found")
    const anon = await (anonClient() as unknown as Untyped).rpc("merge_tasks", {
      p_main: ids.Main,
      p_others: [ids.B],
      p_title: "Stolen",
      p_description: null,
      p_priority: "low",
      p_due_at: null,
      p_next_action: null,
    })
    expect(anon.error).not.toBeNull()

    const after = await db(a)
      .from("tasks")
      .select("id, title, archived_at")
      .in(
        "id",
        before.data.map((t: { id: string }) => t.id),
      )
      .order("id")
    expect(after.data).toEqual(before.data)
  })

  it("merges: the main task keeps its history and gets everything else", async () => {
    const r = await merge(a, ids.Main, [ids.B, ids.C])
    expect(r.error).toBeNull()
    expect(r.data).toBe(ids.Main)

    const { data: main } = await db(a).from("tasks").select("*").eq("id", ids.Main).single()
    expect(main).toMatchObject({
      title: "Merged work",
      description: "Combined description",
      priority: "high",
      next_action: "Start with the login page",
      status: "in_progress",
      parent_task_id: ids.Q,
      archived_at: null,
      merged_into_task_id: null,
    })

    // The others are archived and point at the main task.
    const { data: merged } = await db(a)
      .from("tasks")
      .select("id, archived_at, merged_into_task_id")
      .in("id", [ids.B, ids.C])
    for (const t of merged) {
      expect(t.archived_at).not.toBeNull()
      expect(t.merged_into_task_id).toBe(ids.Main)
    }

    // Comments and links moved; labels and document links copied.
    const { data: comments } = await db(a).from("task_comments").select("task_id")
    expect(comments.map((c: { task_id: string }) => c.task_id)).toEqual([ids.Main, ids.Main])
    const { data: links } = await db(a).from("task_links").select("task_id")
    expect(links).toEqual([{ task_id: ids.Main }])
    const { data: mainLabels } = await db(a)
      .from("task_label_links")
      .select("label_id")
      .eq("task_id", ids.Main)
    expect(mainLabels.map((l: { label_id: string }) => l.label_id).sort()).toEqual(
      [ids.shared, ids.onlyC].sort(),
    )
    const { data: docLinks } = await db(a).from("task_document_links").select("task_id")
    expect(docLinks.map((l: { task_id: string }) => l.task_id).sort()).toEqual(
      [ids.B, ids.Main].sort(),
    )

    // Subtasks: D moves under the main task; Q (an ancestor of main) loses its parent.
    const { data: kids } = await db(a)
      .from("tasks")
      .select("id, parent_task_id")
      .in("id", [ids.D, ids.Q])
    const parentOf = Object.fromEntries(
      kids.map((k: { id: string; parent_task_id: string | null }) => [k.id, k.parent_task_id]),
    )
    expect(parentOf[ids.D!]).toBe(ids.Main)
    expect(parentOf[ids.Q!]).toBeNull()

    // Dependencies: X→Main and Main→Y survive; self-edges and the loop are dropped.
    const { data: deps } = await db(a)
      .from("task_dependencies")
      .select("task_id, depends_on_task_id")
      .eq("project_id", ids.project)
    const edges = deps
      .map(
        (d: { task_id: string; depends_on_task_id: string }) =>
          `${d.task_id}>${d.depends_on_task_id}`,
      )
      .sort()
    expect(edges).toEqual([`${ids.X}>${ids.Main}`, `${ids.Main}>${ids.Y}`].sort())

    // The session and its handoff follow the work.
    const { data: session } = await db(a)
      .from("work_sessions")
      .select("task_id")
      .eq("id", ids.session)
      .single()
    expect(session.task_id).toBe(ids.Main)
    const { data: handoffs } = await db(a)
      .from("work_handoffs")
      .select("task_id")
      .eq("work_session_id", ids.session)
    expect(handoffs.length).toBeGreaterThan(0)
    for (const h of handoffs) expect(h.task_id).toBe(ids.Main)

    // The task page reads the pointer with its usual select.
    const { data: shown, error: shownError } = await db(a)
      .from("tasks")
      .select(TASK_DETAIL_SELECT)
      .eq("id", ids.B)
      .single()
    expect(shownError).toBeNull()
    expect(shown.merged_into_task_id).toBe(ids.Main)

    // One activity event on the main task, names only.
    const { data: events } = await db(a)
      .from("activity_events")
      .select("task_id, metadata")
      .eq("event_type", "task.merged")
    expect(events).toHaveLength(1)
    expect(events[0].task_id).toBe(ids.Main)
    expect(events[0].metadata).toMatchObject({ count: 2, merged: ["C", "B"] })
  })

  it("lifts the main task out of a merged parent, and restoring clears the pointer", async () => {
    await task("E")
    await task("M2", { parent_task_id: ids.E })
    expect((await merge(a, ids.M2, [ids.E], "Second merge")).error).toBeNull()
    const { data: m2 } = await db(a)
      .from("tasks")
      .select("parent_task_id")
      .eq("id", ids.M2)
      .single()
    expect(m2.parent_task_id).toBeNull()

    const restore = await db(a).from("tasks").update({ archived_at: null }).eq("id", ids.E)
    expect(restore.error).toBeNull()
    const { data: e } = await db(a)
      .from("tasks")
      .select("archived_at, merged_into_task_id")
      .eq("id", ids.E)
      .single()
    expect(e).toEqual({ archived_at: null, merged_into_task_id: null })

    // Users can't set the pointer themselves.
    const forge = await db(a).from("tasks").update({ merged_into_task_id: ids.M2 }).eq("id", ids.E)
    expect(forge.error?.code).toBe("42501")
  })
})
