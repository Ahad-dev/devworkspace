import type { Metadata } from "next"
import { Suspense } from "react"

import { PageContainer, PageHeader } from "@/components/shared/page-header"
import { Skeleton } from "@/components/ui/skeleton"
import { getMyProfile } from "@/features/profile/queries"
import { SummaryDraft } from "@/features/summary/components/summary-draft"
import { SummaryFilters } from "@/features/summary/components/summary-filters"
import { SummaryHistory } from "@/features/summary/components/summary-history"
import { WorkFacts } from "@/features/summary/components/work-facts"
import { getWorkFacts, listSummaries } from "@/features/summary/queries"
import { parsePeriod, periodLabel } from "@/features/summary/utils"
import { listProjectOptions } from "@/features/tasks/queries"
import { aiDraftingAvailable } from "@/lib/ai/anthropic"
import { requestTime } from "@/lib/request-time"
import { toZonedDateInput } from "@/lib/timezones"

export const metadata: Metadata = { title: "Summary" }
// Claude writes the summary from this page (Plan P18.2): the server action gets the same budget.
export const maxDuration = 60

/** Work summary (Plan P18.3). ?project=<id>&range=…|from=&to= */
export default function SummaryPage({ searchParams }: PageProps<"/summary">) {
  return (
    <PageContainer>
      <PageHeader
        title="Summary"
        description="What was done in a day or a week, for one project or all, and an update for the client written by Claude."
      />
      <Suspense fallback={<Skeleton className="h-96 w-full max-w-4xl" />}>
        <SummaryContent searchParams={searchParams} />
      </Suspense>
    </PageContainer>
  )
}

async function SummaryContent({
  searchParams,
}: {
  searchParams: PageProps<"/summary">["searchParams"]
}) {
  const [sp, profile, now, projects] = await Promise.all([
    searchParams,
    getMyProfile(),
    requestTime(),
    listProjectOptions(),
  ])
  const tz = profile.timezone
  const today = toZonedDateInput(new Date(now).toISOString(), tz)
  const period = parsePeriod(sp, today)
  const wanted = typeof sp.project === "string" ? sp.project : null
  const projectId = projects.some((p) => p.id === wanted) ? wanted : null
  const [facts, history] = await Promise.all([
    getWorkFacts({ projectId, from: period.from, to: period.to, timeZone: tz }),
    listSummaries(projectId),
  ])

  return (
    <div className="flex max-w-4xl flex-col gap-8">
      <SummaryFilters
        // The date fields restart from the chosen period.
        key={`${period.from}-${period.to}`}
        projects={projects}
        projectId={projectId}
        period={period}
        today={today}
      />
      {period.note ? <p className="text-sm text-muted-foreground">{period.note}</p> : null}
      <WorkFacts facts={facts} label={periodLabel(period)} />
      {facts.length ? (
        <SummaryDraft
          key={`${projectId ?? "all"}-${period.from}-${period.to}`}
          projectId={projectId}
          from={period.from}
          to={period.to}
          aiAvailable={aiDraftingAvailable()}
        />
      ) : null}
      <SummaryHistory summaries={history} timeZone={tz} />
    </div>
  )
}
