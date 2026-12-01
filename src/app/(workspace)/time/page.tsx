import type { Metadata } from "next"
import { Suspense } from "react"
import Link from "next/link"
import { FolderGit2 } from "lucide-react"

import { PageContainer, PageHeader } from "@/components/shared/page-header"
import { Skeleton } from "@/components/ui/skeleton"
import { ChooseProject } from "@/features/claude/components/choose-project"
import { LiveRefresh } from "@/features/claude/components/live-refresh"
import { TimeReport } from "@/features/claude/components/time-report"
import { getTimeReport, listUnlinkedFolders } from "@/features/claude/queries"
import { parseRange, RANGE_LABELS, RANGES } from "@/features/claude/utils"
import { getMyProfile } from "@/features/profile/queries"
import { listProjectOptions } from "@/features/tasks/queries"
import { formatRelative } from "@/lib/format"
import { requestTime } from "@/lib/request-time"
import { cn } from "@/lib/utils"

export const metadata: Metadata = { title: "Time" }

/** Time per project from Claude Code tracking (Plan P15.3). ?range=today|week|last-week. */
export default function TimePage({ searchParams }: PageProps<"/time">) {
  return (
    <PageContainer>
      <PageHeader
        title="Time"
        description="Where your Claude Code sessions spent their time, per project. Gaps over 15 minutes count as idle; parallel sessions in one project count once."
      />
      <Suspense fallback={<Skeleton className="h-80 w-full max-w-3xl" />}>
        <TimeContent searchParams={searchParams} />
      </Suspense>
    </PageContainer>
  )
}

async function TimeContent({ searchParams }: { searchParams: PageProps<"/time">["searchParams"] }) {
  const [sp, profile, now] = await Promise.all([searchParams, getMyProfile(), requestTime()])
  const key = parseRange(sp.range)
  const [report, unlinked, projects] = await Promise.all([
    getTimeReport(key, now, profile.timezone),
    listUnlinkedFolders(now - 30 * 86_400_000),
    listProjectOptions(),
  ])

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <nav aria-label="Period" className="flex w-fit gap-1 rounded-lg border p-0.5">
        {RANGES.map((r) => (
          <Link
            key={r}
            href={r === "week" ? "/time" : `/time?range=${r}`}
            aria-current={r === key ? "page" : undefined}
            className={cn(
              "rounded-md px-3 py-1.5 text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
              r === key
                ? "bg-secondary text-secondary-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {RANGE_LABELS[r]}
          </Link>
        ))}
      </nav>

      <TimeReport report={report} />
      {/* Plan P16.3: refresh on every hook event, and each minute while the range includes today
          (totals grow with the clock between events). */}
      <LiveRefresh userId={profile.id} everyMs={key === "last-week" ? undefined : 60_000} />

      {unlinked.length ? (
        <section aria-labelledby="unlinked-heading" className="flex flex-col gap-3">
          <div className="flex flex-col gap-0.5">
            <h2 id="unlinked-heading" className="text-base font-semibold">
              Unlinked folders
            </h2>
            <p className="text-sm text-muted-foreground">
              Claude sessions in folders DevWorkspace couldn&apos;t match to a project. Link a
              folder once and its sessions count for that project from then on.
            </p>
          </div>
          <ul className="flex flex-col divide-y rounded-lg border">
            {unlinked.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
                <FolderGit2 className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm font-medium">{s.folder_name}</span>
                  <span className="truncate text-xs text-muted-foreground" title={s.folder}>
                    {s.git_remote ?? s.folder} · {formatRelative(s.last_event_at, new Date(now))}
                  </span>
                </div>
                <ChooseProject sessionId={s.id} folderName={s.folder_name} projects={projects} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  )
}
