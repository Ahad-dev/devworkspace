import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { anonClient, createTestUser, deleteTestUser, type TestUser } from "../support/supabase"

/**
 * public.move_tasks (Plan P19.1; decision log 2026-12-07) against the real database, as throwaway
 * users: the task moves with its subtasks and the tasks merged into it; the repository, a parent left
 * behind and dependencies on tasks left behind are cleared; Work Sessions and handoffs follow; nobody
 * else (or anon) can move the owner's tasks, and project_id still can't be updated directly.
 */
type Untyped = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  from: (t: string) => any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  rpc: (fn: string, args: Record<string, unknown>) => any
}
const db = (u: TestUser) => u.client as unknown as Untyped

describe("move tasks between projects", () => {
  let a: TestUser
  let b: TestUser
  const ids: Record<string, string> = {}

  async function project(name: string) {
    const { data, error } = await db(a)
      .from("projects")
      .insert({ name, project_type: "client" })
      .select("id")
      .single()
    expect(error, name).toBeNull()
    return data.id as string
  }

  async function task(name: string, extra: Record<string, unknown> = {}) {
    const { data, error } = await db(a)
      .from("tasks")
      .insert({ project_id: ids.portal, title: name, ...extra })
      .select("id")
      .single()
    expect(error, name).toBeNull()
    ids[name] = data.id
    return data.id as string
  }

  const move = (user: TestUser, taskIds: unknown, projectId: unknown) =>
    db(user).rpc("move_tasks", { p_task_ids: taskIds, p_project_id: projectId })

  const row = async (name: string) =>
    (
      await db(a)
        .from("tasks")
        .select("project_id, parent_task_id, repository_id, merged_into_task_id, archived_at")
        .eq("id", ids[name])
        .single()
    ).data

  beforeAll(async () => {
    a = await createTestUser("move-a")
    b = await createTestUser("move-b")
    ids.portal = await project("Portal")
    ids.docs = await project("Docs site")
    ids.archived = await project("Old client")
    await db(a).from("projects").update({ status: "archived" }).eq("id", ids.archived)
    const { data: repo } = await db(a)
      .from("repositories")
      .insert({ project_id: ids.portal, name: "portal" })
      .select("id")
      .single()
    ids.repo = repo.id

    // Main (with a repository) has Sub, which has SubSub; Old is merged into Main.
    await task("Main", { repository_id: ids.repo })
    await task("Sub", { parent_task_id: ids.Main })
    await task("SubSub", { parent_task_id: ids.Sub })
    await task("Old")
    const m = await db(a).rpc("merge_tasks", {
      p_main: ids.Main,
      p_others: [ids.Old],
      p_title: "Main",
      p_description: null,
      p_priority: "medium",
      p_due_at: null,
      p_next_action: null,
    })
    expect(m.error).toBeNull()
    // Stay stays in Portal; Alone is its subtask and gets moved on its own later.
    await task("Stay")
    await task("Alone", { parent_task_id: ids.Stay })

    // Dependencies: one inside the moved group, two across it.
    const deps = await db(a)
      .from("task_dependencies")
      .insert([
        { project_id: ids.portal, task_id: ids.Sub, depends_on_task_id: ids.Main },
        { project_id: ids.portal, task_id: ids.Main, depends_on_task_id: ids.Stay },
        { project_id: ids.portal, task_id: ids.Stay, depends_on_task_id: ids.SubSub },
      ])
    expect(deps.error).toBeNull()

    // A comment and a label stay on the task; an old Work Session and handoff follow it.
    await db(a).from("task_comments").insert({ task_id: ids.Main, content: "Keep me" })
    const { data: label } = await db(a)
      .from("task_labels")
      .insert({ name: "bug", color: "red" })
      .select("id")
      .single()
    await db(a).from("task_label_links").insert({ task_id: ids.Main, label_id: label.id })
    const started = await a.client.rpc("start_work_session", { p_task_id: ids.Main! })
    expect(started.error).toBeNull()
    ids.session = started.data as string
    const handoff = await a.client.rpc("save_work_handoff", {
      p_session_id: ids.session,
      p_handoff: { next_action: "Carry on" },
    })
    expect(handoff.error).toBeNull()
    ids.handoff = handoff.data as string
  })

  afterAll(async () => {
    await Promise.allSettled([a && deleteTestUser(a.id), b && deleteTestUser(b.id)])
  })

  it("moves the task with its subtasks and merged tasks, clearing what can't come along", async () => {
    const moved = await move(a, [ids.Main], ids.docs)
    expect(moved.error).toBeNull()
    expect(moved.data).toBe(4) // Main, Sub, SubSub, Old

    expect(await row("Main")).toMatchObject({
      project_id: ids.docs,
      parent_task_id: null,
      repository_id: null,
    })
    expect(await row("Sub")).toMatchObject({ project_id: ids.docs, parent_task_id: ids.Main })
    expect(await row("SubSub")).toMatchObject({ project_id: ids.docs, parent_task_id: ids.Sub })
    const old = await row("Old")
    expect(old).toMatchObject({ project_id: ids.docs, merged_into_task_id: ids.Main })
    expect(old.archived_at).not.toBeNull()
    expect(await row("Stay")).toMatchObject({ project_id: ids.portal })

    // Only the dependency inside the group survives, now in Docs.
    const { data: deps } = await db(a)
      .from("task_dependencies")
      .select("task_id, depends_on_task_id, project_id")
    expect(deps).toEqual([{ task_id: ids.Sub, depends_on_task_id: ids.Main, project_id: ids.docs }])

    // Comments and labels stay on the task; the session and handoff moved with it.
    const { data: comments } = await db(a).from("task_comments").select("task_id")
    expect(comments).toEqual([{ task_id: ids.Main }])
    const { data: links } = await db(a).from("task_label_links").select("task_id")
    expect(links).toEqual(expect.arrayContaining([{ task_id: ids.Main }]))
    const { data: session } = await db(a)
      .from("work_sessions")
      .select("project_id, task_id, repository_id")
      .eq("id", ids.session)
      .single()
    expect(session).toEqual({ project_id: ids.docs, task_id: ids.Main, repository_id: null })
    const { data: handoff } = await db(a)
      .from("work_handoffs")
      .select("project_id, task_id")
      .eq("id", ids.handoff)
      .single()
    expect(handoff).toEqual({ project_id: ids.docs, task_id: ids.Main })

    // One "moved" row in each project; the cleared repository isn't logged field by field.
    const { data: events } = await db(a)
      .from("activity_events")
      .select("project_id, task_id, event_type, summary")
      .eq("event_type", "task.moved")
    expect(events).toEqual(
      expect.arrayContaining([
        {
          project_id: ids.portal,
          task_id: ids.Main,
          event_type: "task.moved",
          summary: "Moved Main to Docs site",
        },
        {
          project_id: ids.docs,
          task_id: ids.Main,
          event_type: "task.moved",
          summary: "Moved Main here from Portal",
        },
      ]),
    )
    expect(events).toHaveLength(2)
    const { data: fieldEvents } = await db(a)
      .from("activity_events")
      .select("id")
      .eq("event_type", "task.updated")
      .contains("metadata", { changed: ["repository"] })
    expect(fieldEvents).toEqual([])
  })

  it("moves a subtask on its own as a top-level task", async () => {
    const moved = await move(a, [ids.Alone], ids.docs)
    expect(moved.error).toBeNull()
    expect(moved.data).toBe(1)
    expect(await row("Alone")).toMatchObject({ project_id: ids.docs, parent_task_id: null })
  })

  it("refuses bad moves with a hint the app can name", async () => {
    expect((await move(a, [ids.Main], ids.docs)).error?.hint).toBe("same_project")
    expect((await move(a, [ids.Stay], ids.archived)).error?.hint).toBe("project_archived")
    expect((await move(a, [ids.Old], ids.portal)).error?.hint).toBe("task_archived")
    expect((await move(a, [], ids.docs)).error?.hint).toBe("bad_selection")
    expect((await move(a, [ids.Stay, ids.Stay], ids.docs)).error?.hint).toBe("bad_selection")
    expect((await move(a, [ids.Stay], null)).error?.hint).toBe("bad_selection")
    expect(await row("Stay")).toMatchObject({ project_id: ids.portal })
  })

  it("keeps moving private to the owner", async () => {
    // Another user can't move the owner's task, or move their own into the owner's project.
    expect((await move(b, [ids.Stay], ids.docs)).error?.hint).toBe("project_not_found")
    const { data: theirs } = await db(b)
      .from("projects")
      .insert({ name: "B project", project_type: "client" })
      .select("id")
      .single()
    expect((await move(b, [ids.Stay], theirs.id)).error?.hint).toBe("task_not_found")
    const { data: theirTask } = await db(b)
      .from("tasks")
      .insert({ project_id: theirs.id, title: "B task" })
      .select("id")
      .single()
    expect((await move(b, [theirTask.id], ids.docs)).error?.hint).toBe("project_not_found")
    expect((await move(a, [theirTask.id], ids.docs)).error?.hint).toBe("task_not_found")
    // Anon can't call it; project_id is still not updatable directly.
    expect(
      (await anonClient().rpc("move_tasks", { p_task_ids: [ids.Stay!], p_project_id: ids.docs! }))
        .error,
    ).not.toBeNull()
    const direct = await db(a).from("tasks").update({ project_id: ids.docs }).eq("id", ids.Stay)
    expect(direct.error).not.toBeNull()
    expect(await row("Stay")).toMatchObject({ project_id: ids.portal })
  })
})
