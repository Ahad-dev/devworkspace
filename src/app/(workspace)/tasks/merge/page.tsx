import type { Metadata } from "next"
import { Suspense } from "react"
import Link from "next/link"

import { PageContainer, PageHeader } from "@/components/shared/page-header"
import { buttonVariants } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { MergeTasks } from "@/features/tasks/components/merge-tasks"
import { listTaskOptions, listTasksForMerge } from "@/features/tasks/queries"
import { aiDraftingAvailable } from "@/lib/ai/anthropic"

export const metadata: Metadata = { title: "Merge tasks" }

// Writing the merged text can take a while; this also covers the page's server actions.
export const maxDuration = 60

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Merge several tasks into one (Plan P14.3; docs/SECURITY.md §9). ?ids= the chosen tasks. */
export default function MergeTasksPage({ searchParams }: PageProps<"/tasks/merge">) {
  return (
    <PageContainer>
      <PageHeader
        title="Merge tasks"
        description="Turn tasks you'll do as one piece of work into a single task. Claude writes the combined text; you check it before anything changes."
      />
      <Suspense fallback={<Skeleton className="h-80 w-full max-w-3xl" />}>
        <MergeContent searchParams={searchParams} />
      </Suspense>
    </PageContainer>
  )
}

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex max-w-3xl flex-col items-start gap-3 rounded-lg border border-dashed p-4 text-sm">
      {children}
      <Link href="/my-work" className={buttonVariants({ size: "sm", variant: "outline" })}>
        Go to My work
      </Link>
    </div>
  )
}

async function MergeContent({
  searchParams,
}: {
  searchParams: PageProps<"/tasks/merge">["searchParams"]
}) {
  const sp = await searchParams
  const raw = Array.isArray(sp.ids) ? sp.ids.join(",") : (sp.ids ?? "")
  const ids = [...new Set(raw.split(",").filter((id) => UUID.test(id)))].slice(0, 10)
  const tasks = await listTasksForMerge(ids)

  if (tasks.length === 0) {
    return (
      <Notice>
        <p className="text-muted-foreground">
          Choose the tasks to merge: press <strong>Select</strong> on My work or a project&apos;s
          tasks, or use <strong>Merge with…</strong> in a task&apos;s menu.
        </p>
      </Notice>
    )
  }
  if (new Set(tasks.map((t) => t.project_id)).size > 1) {
    return (
      <Notice>
        <p className="text-muted-foreground">
          Only tasks from the same project can be merged. These come from{" "}
          {[...new Set(tasks.map((t) => t.project?.name ?? "a project"))].join(", ")}.
        </p>
      </Notice>
    )
  }
  const archived = tasks.filter((t) => t.archived_at)
  if (archived.length) {
    return (
      <Notice>
        <p className="text-muted-foreground">
          Archived tasks can&apos;t be merged: {archived.map((t) => t.title).join(", ")}. Restore
          them first.
        </p>
      </Notice>
    )
  }

  const first = tasks[0]!
  const options = await listTaskOptions(first.project_id)
  return (
    <MergeTasks
      key={ids.join(",")}
      project={{ id: first.project_id, name: first.project?.name ?? "Project" }}
      initial={tasks.map((t) => ({
        id: t.id,
        title: t.title,
        status: t.status,
        created_at: t.created_at,
      }))}
      options={options}
      available={aiDraftingAvailable()}
    />
  )
}
