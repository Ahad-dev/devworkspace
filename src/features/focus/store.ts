import * as React from "react"

import { postFocusMessage } from "./alerts"
import { draftFocusNotes } from "./notes/actions"

/**
 * Browser-side focus state (Plan P17.3): Claude's note drafts (in memory only, never stored: they are
 * saved only when the owner presses Save) and the polite announcement for screen readers.
 */

export type Draft =
  { state: "loading" } | { state: "ready"; notes: string } | { state: "error"; error: string }

const drafts = new Map<string, Draft>()
let announcement = ""
const listeners = new Set<() => void>()

function emit() {
  listeners.forEach((l) => l())
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Asks Claude once per period in this tab; the result is shared with other tabs. */
export function requestDraft(periodId: string) {
  if (drafts.has(periodId)) return
  drafts.set(periodId, { state: "loading" })
  emit()
  draftFocusNotes({ periodId })
    .then((result) => {
      drafts.set(
        periodId,
        result.ok
          ? { state: "ready", notes: result.notes }
          : { state: "error", error: result.error },
      )
      if (result.ok) postFocusMessage({ type: "draft", periodId, notes: result.notes })
    })
    .catch(() => {
      drafts.set(periodId, {
        state: "error",
        error: "Couldn't reach Claude. Write the notes yourself.",
      })
    })
    .finally(emit)
}

/** A draft another tab received. */
export function acceptDraft(periodId: string, notes: string) {
  drafts.set(periodId, { state: "ready", notes })
  emit()
}

/** Once saved, the draft is no longer needed. */
export function forgetDraft(periodId: string) {
  if (drafts.delete(periodId)) emit()
}

export function hasDraft(periodId: string) {
  return drafts.has(periodId)
}

export function useDraft(periodId: string | null) {
  return React.useSyncExternalStore(
    subscribe,
    () => (periodId ? drafts.get(periodId) : undefined),
    () => undefined,
  )
}

export function announce(text: string) {
  // Clear first, so the same sentence twice is still read out.
  announcement = ""
  emit()
  setTimeout(() => {
    announcement = text
    emit()
  }, 50)
}

export function useAnnouncement() {
  return React.useSyncExternalStore(
    subscribe,
    () => announcement,
    () => "",
  )
}
