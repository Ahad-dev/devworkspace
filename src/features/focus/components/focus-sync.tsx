"use client"

import * as React from "react"
import { useRouter } from "next/navigation"

import { onFocusMessage } from "../alerts"
import { acceptDraft, useAnnouncement } from "../store"

/**
 * Always mounted in the header (Plan P17.3): refreshes this tab when another tab changes the focus
 * timer, takes Claude's note drafts another tab received, and holds the polite live region that
 * announces the end of each period once.
 */
export function FocusSync() {
  const router = useRouter()
  const announcement = useAnnouncement()

  React.useEffect(
    () =>
      onFocusMessage((message) => {
        if (message.type === "draft") acceptDraft(message.periodId, message.notes)
        else router.refresh()
      }),
    [router],
  )

  return (
    <p className="sr-only" aria-live="polite" role="status">
      {announcement}
    </p>
  )
}
