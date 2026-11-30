import type { Metadata } from "next"
import { Suspense } from "react"

import { PageContainer, PageHeader } from "@/components/shared/page-header"
import { Skeleton } from "@/components/ui/skeleton"
import { PasteFromClient } from "@/features/tasks/components/paste-from-client"
import { listProjectOptions } from "@/features/tasks/queries"
import { aiDraftingAvailable } from "@/lib/ai/anthropic"

export const metadata: Metadata = { title: "Paste from client" }

// Reading a long message can take a while; this also covers the page's server actions.
export const maxDuration = 60

/** Paste a client's message and turn it into tasks (Plan P13.3; docs/SECURITY.md §9). */
export default function PasteFromClientPage() {
  return (
    <PageContainer>
      <PageHeader
        title="Paste from client"
        description="Paste what a client sent you. Claude drafts the tasks with a heading, summary and checklist; you check them before anything is saved."
      />
      <Suspense fallback={<Skeleton className="h-80 w-full max-w-3xl" />}>
        <PasteContent />
      </Suspense>
    </PageContainer>
  )
}

async function PasteContent() {
  // Reading the projects needs the session, so the key check below happens per request.
  const projects = await listProjectOptions()
  return <PasteFromClient projects={projects} available={aiDraftingAvailable()} />
}
