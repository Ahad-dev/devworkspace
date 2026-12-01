import type { Metadata } from "next"
import { Suspense } from "react"

import { PageContainer, PageHeader } from "@/components/shared/page-header"
import { Skeleton } from "@/components/ui/skeleton"
import { FocusNotes } from "@/features/focus/components/focus-notes"
import { FocusSettingsSheet } from "@/features/focus/components/focus-settings"
import { FocusStatsPanel } from "@/features/focus/components/focus-stats"
import { FocusTimer } from "@/features/focus/components/focus-timer"
import { FocusToday } from "@/features/focus/components/focus-today"
import { getCurrentFocus, getFocusStats, getLastFinished } from "@/features/focus/queries"
import { breakDue, upcomingFocusCycle } from "@/features/focus/utils"
import { getMyProfile } from "@/features/profile/queries"
import { loadStartableTasks } from "@/features/sessions/actions"
import { aiDraftingAvailable } from "@/lib/ai/anthropic"
import { requestTime } from "@/lib/request-time"

export const metadata: Metadata = { title: "Focus" }
// Claude drafts the notes from this page (Plan P17.2): the server action gets the same budget.
export const maxDuration = 60

/** The last focus period still asks for notes this long after it ended. */
const NOTES_WINDOW_MS = 3 * 60 * 60_000

/** Focus timer (Plan P17.4). ?task=<id> preselects a task (from "Focus on this task"). */
export default function FocusPage({ searchParams }: PageProps<"/focus">) {
  return (
    <PageContainer>
      <PageHeader
        title="Focus"
        description="Work in focus periods with short breaks in between. Pick a task to count the time on it."
      />
      <Suspense fallback={<Skeleton className="h-80 w-full max-w-4xl" />}>
        <FocusContent searchParams={searchParams} />
      </Suspense>
    </PageContainer>
  )
}

async function FocusContent({
  searchParams,
}: {
  searchParams: PageProps<"/focus">["searchParams"]
}) {
  const [sp, profile, now] = await Promise.all([searchParams, getMyProfile(), requestTime()])
  const [current, last, stats, tasks] = await Promise.all([
    getCurrentFocus(),
    getLastFinished(),
    getFocusStats(now, profile.timezone),
    loadStartableTasks(),
  ])
  const wanted = typeof sp.task === "string" ? sp.task : null
  const preselected = tasks.some((t) => t.id === wanted) ? wanted : null
  const latest = stats.periods[0]
  const askNotes =
    latest &&
    !latest.notes &&
    latest.ended_at &&
    now - Date.parse(latest.ended_at) < NOTES_WINDOW_MS
      ? latest
      : null

  return (
    // The timer lays itself out by the space its column has (a container), not the window.
    <div className="grid max-w-5xl gap-10 xl:grid-cols-[minmax(0,1fr)_18rem]">
      <div className="@container flex min-w-0 flex-col gap-8">
        <FocusTimer
          // A new period (or none) resets the start form.
          key={current?.id ?? "idle"}
          current={current}
          settings={profile.focus}
          renderedAt={now}
          tasks={tasks}
          preselectedTaskId={preselected}
          nextCycle={upcomingFocusCycle(last, now, profile.focus)}
          breakDue={current ? null : breakDue(last, now, profile.focus)}
        />
        {askNotes ? (
          <FocusNotes
            key={askNotes.id}
            period={askNotes}
            settings={profile.focus}
            aiAvailable={aiDraftingAvailable()}
          />
        ) : null}
        <FocusToday periods={stats.periods} timeZone={profile.timezone} />
      </div>
      <aside className="flex flex-col gap-6">
        <FocusStatsPanel stats={stats} goal={profile.focus.dailyGoal} />
        <FocusSettingsSheet settings={profile.focus} />
      </aside>
    </div>
  )
}
