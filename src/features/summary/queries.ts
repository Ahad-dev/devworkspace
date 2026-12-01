import "server-only"

import { startOfDayInZone } from "@/features/claude/utils"
import { addDays } from "@/features/dashboard/utils"
import { requireUser } from "@/lib/auth/session"
import { createClient } from "@/lib/supabase/server"
import { MAX_FACTS, type ProjectFacts, type WorkFacts } from "./describe"

/** Work summary reads (Plan P18.2). RLS keeps everything to the signed-in owner. */

type Meta = { title?: string; from?: string; to?: string }

/**
 * What happened in a period (local days `from`..`to` in the owner's timezone), for one project or
 * all: tasks finished, moved forward, reopened or created, and focus notes. Grouped by project.
 */
export async function getWorkFacts(opts: {
  projectId: string | null
  from: string
  to: string
  timeZone: string
}): Promise<WorkFacts> {
  await requireUser()
  const supabase = await createClient()
  const start = startOfDayInZone(opts.from, opts.timeZone)
  const end = startOfDayInZone(addDays(opts.to, 1), opts.timeZone)

  let finishedQ = supabase
    .from("tasks")
    .select(
      "id, title, project_id, parent_task_id, labels:task_label_links(label:task_labels(name))",
    )
    .gte("completed_at", start)
    .lt("completed_at", end)
    .is("archived_at", null)
    .order("completed_at", { ascending: true })
    .limit(MAX_FACTS + 1)
  let eventsQ = supabase
    .from("activity_events")
    .select("task_id, project_id, event_type, metadata, created_at")
    .in("event_type", ["task.status_changed", "task.reopened", "task.created"])
    .gte("created_at", start)
    .lt("created_at", end)
    .order("created_at", { ascending: true })
    .limit(2000)
  let notesQ = supabase
    .from("focus_periods")
    .select("project_id, notes, task:tasks!focus_periods_task_owner_fkey(title)")
    .eq("kind", "focus")
    .eq("status", "completed")
    .not("notes", "is", null)
    .gte("started_at", start)
    .lt("started_at", end)
    .order("started_at", { ascending: true })
    .limit(200)
  if (opts.projectId) {
    finishedQ = finishedQ.eq("project_id", opts.projectId)
    eventsQ = eventsQ.eq("project_id", opts.projectId)
    notesQ = notesQ.eq("project_id", opts.projectId)
  }
  const [finished, events, notes] = await Promise.all([finishedQ, eventsQ, notesQ])
  if (finished.error || events.error || notes.error) {
    throw new Error("Couldn't load the work for this period")
  }

  const finishedRows = finished.data ?? []
  const finishedIds = new Set(finishedRows.map((t) => t.id))
  const parentIds = [
    ...new Set(finishedRows.flatMap((t) => (t.parent_task_id ? [t.parent_task_id] : []))),
  ]

  // Latest status change per task; reopened and created tasks; all minus what finished.
  const moved = new Map<
    string,
    { project: string; title: string; from: string | null; to: string }
  >()
  const reopened = new Map<string, { project: string; title: string }>()
  const created = new Map<string, { project: string; title: string }>()
  for (const e of events.data ?? []) {
    if (!e.task_id || !e.project_id || finishedIds.has(e.task_id)) continue
    const m = (e.metadata ?? {}) as Meta
    if (!m.title) continue
    if (e.event_type === "task.status_changed" && m.to) {
      moved.set(e.task_id, {
        project: e.project_id,
        title: m.title,
        from: m.from ?? null,
        to: m.to,
      })
    } else if (e.event_type === "task.reopened") {
      reopened.set(e.task_id, { project: e.project_id, title: m.title })
    } else if (e.event_type === "task.created") {
      created.set(e.task_id, { project: e.project_id, title: m.title })
    }
  }
  // A task is listed once: moved forward or reopened beats "new".
  for (const id of [...moved.keys(), ...reopened.keys()]) created.delete(id)

  const projectIds = [
    ...new Set([
      ...finishedRows.map((t) => t.project_id),
      ...[...moved.values(), ...reopened.values(), ...created.values()].map((e) => e.project),
      ...(notes.data ?? []).flatMap((n) => (n.project_id ? [n.project_id] : [])),
    ]),
  ]
  const [parents, projects] = await Promise.all([
    parentIds.length
      ? supabase.from("tasks").select("id, title").in("id", parentIds)
      : Promise.resolve({ data: [] as { id: string; title: string }[] }),
    projectIds.length
      ? supabase.from("projects").select("id, name").in("id", projectIds)
      : Promise.resolve({ data: [] as { id: string; name: string }[] }),
  ])
  const parentTitle = new Map((parents.data ?? []).map((p) => [p.id, p.title]))
  const byProject = new Map<string, ProjectFacts>(
    (projects.data ?? []).map((p) => [
      p.id,
      { name: p.name, finished: [], moved: [], reopened: [], created: [], notes: [] },
    ]),
  )

  for (const t of finishedRows) {
    byProject.get(t.project_id)?.finished.push({
      title: t.title,
      labels: (t.labels ?? []).flatMap((l) => (l.label?.name ? [l.label.name] : [])),
      parent: t.parent_task_id ? (parentTitle.get(t.parent_task_id) ?? null) : null,
    })
  }
  for (const m of moved.values()) {
    byProject.get(m.project)?.moved.push({ title: m.title, from: m.from, to: m.to })
  }
  for (const r of reopened.values()) byProject.get(r.project)?.reopened.push(r.title)
  for (const c of created.values()) byProject.get(c.project)?.created.push(c.title)
  for (const n of notes.data ?? []) {
    if (n.project_id && n.notes) {
      byProject.get(n.project_id)?.notes.push({ task: n.task?.title ?? null, notes: n.notes })
    }
  }

  return [...byProject.values()]
    .filter(
      (p) =>
        p.finished.length + p.moved.length + p.reopened.length + p.created.length + p.notes.length,
    )
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** Saved summaries, newest first: one project's, or all of them. */
export async function listSummaries(projectId: string | null) {
  await requireUser()
  const supabase = await createClient()
  let q = supabase
    .from("work_summaries")
    .select(
      "id, project_id, period_from, period_to, body, created_at, project:projects!work_summaries_project_owner_fkey(name)",
    )
    .order("created_at", { ascending: false })
    .limit(50)
  if (projectId) q = q.eq("project_id", projectId)
  const { data, error } = await q
  if (error) throw new Error("Couldn't load your saved summaries")
  return data ?? []
}

export type SavedSummary = Awaited<ReturnType<typeof listSummaries>>[number]
