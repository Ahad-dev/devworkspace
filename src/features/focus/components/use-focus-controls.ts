"use client"

import * as React from "react"
import { toast } from "sonner"

import { offlineResult, whenOnline } from "@/lib/offline/guard"
import { finishFocus, pauseFocus, resumeFocus, startFocus } from "../actions"
import { ensureNotificationPermission, postFocusMessage, unlockChime } from "../alerts"
import { requestDraft } from "../store"
import type { FocusKind, FocusSettings } from "../utils"

type Result = { ok: true } | { ok: false; error: string }

/**
 * The timer buttons (Plan P17.3–P17.4), shared by the header and the Focus page. Starting or resuming
 * is a click, which is when the browser lets us unlock sound and ask for notifications.
 */
export function useFocusControls(settings: FocusSettings) {
  const [pending, startTransition] = React.useTransition()

  const run = React.useCallback(
    (action: () => Promise<Result | (Result & Record<string, unknown>)>, after?: () => void) =>
      startTransition(async () => {
        const result = await whenOnline(action, offlineResult)
        if (!result.ok) {
          toast.error(result.error)
          return
        }
        postFocusMessage({ type: "changed" })
        after?.()
      }),
    [],
  )

  const prepareAlerts = React.useCallback(() => {
    if (settings.sound) unlockChime()
    if (settings.notifications) void ensureNotificationPermission()
  }, [settings.sound, settings.notifications])

  return React.useMemo(
    () => ({
      pending,
      start(kind: FocusKind, taskId?: string | null, intention?: string | null) {
        prepareAlerts()
        run(() => startFocus({ kind, taskId, intention }))
      },
      pause(id: string) {
        run(() => pauseFocus({ id }))
      },
      resume(id: string) {
        prepareAlerts()
        run(() => resumeFocus({ id }))
      },
      /** Ends a focus period early; it counts the minutes so far. */
      complete(id: string, draftNotes: boolean) {
        run(
          () => finishFocus({ id, outcome: "completed", then: "auto" }),
          () => {
            if (draftNotes) requestDraft(id)
          },
        )
      },
      /** Ends a break early and starts the next focus period. */
      skip(id: string) {
        prepareAlerts()
        run(() => finishFocus({ id, outcome: "completed", then: "start" }))
      },
      /** Cancels the current period; it counts nothing. */
      reset(id: string) {
        run(() => finishFocus({ id, outcome: "cancelled", then: "none" }))
      },
    }),
    [pending, run, prepareAlerts],
  )
}
