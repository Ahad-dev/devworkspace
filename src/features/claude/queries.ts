import "server-only"

import { requireUser } from "@/lib/auth/session"
import { createClient } from "@/lib/supabase/server"
import { NOW_WINDOW_MS, rangeFor, summarize, type RangeKey, type TimeRow } from "./utils"

/** Claude Code tracking reads (Plan P15.2). RLS keeps everything to the signed-in owner. */

export async function listWorkingNow(nowMs: number) {
  await requireUser()
  const supabase = await createClient()
  const { data, error } = await supabase
    .from("claude_sessions")
    .select(
      "id, project_id, folder, folder_name, git_remote, branch, started_at, last_event_at, busy, prompt_count, project:projects!claude_sessions_project_owner_fkey(id, name)",
    )
    .is("ended_at", null)
    .gte("last_event_at", new Date(nowMs - NOW_WINDOW_MS).toISOString())
    .order("last_event_at", { ascending: false })
    .limit(50)
  if (error) throw new Error("Couldn't load what you're working on")
  return data ?? []
}

export type WorkingSession = Awaited<ReturnType<typeof listWorkingNow>>[number]

async function claudeTime(from: string, to: string, timeZone: string): Promise<TimeRow[]> {
  const supabase = await createClient()
  const { data, error } = await supabase.rpc("claude_time", {
    p_from: from,
    p_to: to,
    p_tz: timeZone,
  })
  if (error) throw new Error("Couldn't load tracked time")
  return data ?? []
}

/** Time per project for a range, with project names and the unlinked folders' sessions. */
export async function getTimeReport(key: RangeKey, nowMs: number, timeZone: string) {
  await requireUser()
  const range = rangeFor(key, nowMs, timeZone)
  const rows = await claudeTime(range.from, range.to, timeZone)
  const summary = summarize(rows)
  const ids = summary.totals.flatMap(([id]) => (id ? [id] : []))
  const supabase = await createClient()
  const { data: projects } = ids.length
    ? await supabase.from("projects").select("id, name").in("id", ids)
    : { data: [] as { id: string; name: string }[] }
  const names = new Map((projects ?? []).map((p) => [p.id, p.name]))
  return { range, ...summary, names }
}

/** This week's tracked seconds for one project (its Overview). */
export async function getProjectWeekSeconds(projectId: string, nowMs: number, timeZone: string) {
  await requireUser()
  const range = rangeFor("week", nowMs, timeZone)
  const rows = await claudeTime(range.from, range.to, timeZone)
  return rows.reduce((n, r) => (r.project_id === projectId ? n + r.seconds : n), 0)
}

/** Recent sessions whose folder isn't linked to a project yet. */
export async function listUnlinkedFolders(sinceMs: number) {
  await requireUser()
  const supabase = await createClient()
  const { data } = await supabase
    .from("claude_sessions")
    .select("id, folder, folder_name, git_remote, last_event_at")
    .is("project_id", null)
    .gte("last_event_at", new Date(sinceMs).toISOString())
    .order("last_event_at", { ascending: false })
    .limit(100)
  // One row per folder.
  const seen = new Set<string>()
  return (data ?? []).filter((s) => {
    const key = s.git_remote ?? s.folder.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** Whether any token is active (Overview hides the setup hint once tracking is set up). */
export async function hasTrackingToken() {
  await requireUser()
  const supabase = await createClient()
  const { count } = await supabase
    .from("api_tokens")
    .select("id", { count: "exact", head: true })
    .is("revoked_at", null)
  return (count ?? 0) > 0
}

export async function listApiTokens() {
  await requireUser()
  const supabase = await createClient()
  const { data } = await supabase
    .from("api_tokens")
    .select("id, name, token_prefix, created_at, last_used_at, revoked_at")
    .order("created_at", { ascending: false })
  return data ?? []
}

export type ApiTokenRow = Awaited<ReturnType<typeof listApiTokens>>[number]
