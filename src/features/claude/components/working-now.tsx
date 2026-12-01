"use client"

import Link from "next/link"
import { FolderGit2, GitBranch, Settings2, Terminal } from "lucide-react"

import { useNow } from "@/features/sessions/components/session-timer"
import { formatDuration } from "@/features/sessions/utils"
import type { WorkingSession } from "../queries"
import { groupWorkingNow, stillWorking } from "../utils"
import { ChooseProject } from "./choose-project"

/**
 * "Working on now" (Plan P15.3): every project with a Claude Code session active in the last 30
 * minutes, from the tracking hook. Unlinked folders can be linked to a project right here. The
 * "idle" and "so far" times tick on the client and quiet sessions drop off on their own (P16.3);
 * LiveRefresh brings new events.
 */
export function WorkingNow({
  sessions,
  projects,
  nowMs,
  trackingSetUp,
}: {
  sessions: WorkingSession[]
  projects: { id: string; name: string }[]
  nowMs: number
  trackingSetUp: boolean
}) {
  const now = useNow(nowMs)
  const live = stillWorking(sessions, now)
  if (live.length === 0) {
    return (
      <div className="flex flex-col gap-2 rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
        <p className="flex items-center gap-2">
          <Terminal className="size-4" aria-hidden />
          No Claude Code session is running right now.
        </p>
        {trackingSetUp ? null : (
          <p>
            <Link
              href="/settings#claude-heading"
              className="inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-4"
            >
              <Settings2 className="size-3.5" aria-hidden />
              Set up Claude Code tracking
            </Link>{" "}
            to see here which projects you&apos;re working on.
          </p>
        )}
      </div>
    )
  }

  return (
    <ul className="flex flex-col divide-y rounded-lg border">
      {groupWorkingNow(live).map((g) => {
        const latest = g.sessions[0]!
        const since = Math.min(...g.sessions.map((s) => Date.parse(s.started_at)))
        const idleMin = Math.floor((now - Date.parse(latest.last_event_at)) / 60_000)
        const busy = g.sessions.some((s) => s.busy)
        const branches = [...new Set(g.sessions.flatMap((s) => (s.branch ? [s.branch] : [])))]
        return (
          <li key={g.key} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2.5">
            <span
              className={
                busy
                  ? "size-2 rounded-full bg-status-done"
                  : "size-2 rounded-full bg-muted-foreground/40"
              }
              aria-hidden
            />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              {g.project ? (
                <Link
                  href={`/projects/${g.project.id}`}
                  className="truncate text-sm font-medium underline-offset-4 hover:underline"
                >
                  {g.project.name}
                </Link>
              ) : (
                <span className="flex items-center gap-1.5 truncate text-sm font-medium">
                  <FolderGit2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  {latest.folder_name}
                  <span className="text-xs font-normal text-muted-foreground">unlinked folder</span>
                </span>
              )}
              <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                <span>
                  {busy ? "Claude is working" : idleMin < 1 ? "Just now" : `Idle ${idleMin} min`}
                </span>
                <span>· {formatDuration((now - since) / 1000)} so far</span>
                {g.sessions.length > 1 ? <span>· {g.sessions.length} sessions</span> : null}
                {branches.length ? (
                  <span className="inline-flex items-center gap-1">
                    · <GitBranch className="size-3" aria-hidden />
                    {branches.join(", ")}
                  </span>
                ) : null}
              </span>
            </div>
            {g.project ? null : (
              <ChooseProject
                sessionId={latest.id}
                folderName={latest.folder_name}
                projects={projects}
              />
            )}
          </li>
        )
      })}
    </ul>
  )
}
