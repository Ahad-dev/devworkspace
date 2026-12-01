"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Pause, Play } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { useNow } from "@/features/sessions/components/session-timer"
import { formatClock } from "@/features/sessions/utils"
import { offlineResult, whenOnline } from "@/lib/offline/guard"
import { cn } from "@/lib/utils"
import { finishFocus } from "../actions"
import { playChime, postFocusMessage, showFocusNotification } from "../alerts"
import type { FocusPeriodView } from "../queries"
import { announce, requestDraft } from "../store"
import {
  endsAtMs,
  KIND_LABEL,
  LATE_FINISH_MS,
  remainingSeconds,
  stripTitlePrefix,
  titleWithTimer,
  type FocusKind,
  type FocusSettings,
} from "../utils"
import { useFocusControls } from "./use-focus-controls"

/** Sound, notification, toast and announcement when a period ends (Plan P17.3). */
function alertEnd(
  period: FocusPeriodView,
  nextKind: FocusKind | null,
  settings: FocusSettings,
  openFocus: () => void,
) {
  const focusEnded = period.kind === "focus"
  const title = focusEnded ? "Focus done" : "Break over"
  const body = nextKind
    ? `${KIND_LABEL[nextKind]} started.`
    : focusEnded
      ? "Time for a break."
      : "Ready for the next focus period."
  if (settings.sound) playChime(focusEnded ? "up" : "down")
  if (settings.notifications && !document.hasFocus()) void showFocusNotification(title, body)
  toast(title, {
    description: body,
    action: focusEnded && period.task_id ? { label: "Add notes", onClick: openFocus } : undefined,
  })
  announce(`${title}. ${body}`)
}

/**
 * The header timer (Plan P17.3), on every page while a period runs or is paused. It is also the
 * alarm: one timeout for the end, computed from the saved timestamps. The tab whose finish call wins
 * alerts; the others just refresh.
 */
export function FocusHeader({
  period,
  settings,
  renderedAt,
}: {
  period: FocusPeriodView
  settings: FocusSettings
  renderedAt: number
}) {
  const router = useRouter()
  const now = useNow(renderedAt)
  const controls = useFocusControls(settings)
  const paused = period.status === "paused"
  const remaining = Math.ceil(remainingSeconds(period, now))
  const isFocus = period.kind === "focus"

  // The alarm.
  React.useEffect(() => {
    if (period.status !== "running") return
    let cancelled = false
    const end = endsAtMs(period)
    const timer = setTimeout(
      async () => {
        if (cancelled) return
        const late = Date.now() - end > LATE_FINISH_MS
        const result = await whenOnline(
          () => finishFocus({ id: period.id, outcome: "completed", then: late ? "none" : "auto" }),
          offlineResult,
        )
        if (!result.ok) {
          toast.error(result.error)
          return
        }
        if (result.finished) {
          postFocusMessage({ type: "changed" })
          if (late) {
            toast("Your focus timer ran out while DevWorkspace was closed.", {
              description: "It was saved up to its planned length.",
            })
          } else {
            alertEnd(period, result.nextKind, settings, () => router.push("/focus"))
          }
          if (isFocus && period.task_id && settings.claudeNotes) requestDraft(period.id)
        }
        router.refresh()
      },
      Math.max(0, end - Date.now()),
    )
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [period, settings, router, isFocus])

  // The tab title counts down.
  React.useEffect(() => {
    document.title = settings.tabTitle
      ? titleWithTimer(document.title, remaining, period.kind, paused)
      : stripTitlePrefix(document.title)
  }, [settings.tabTitle, remaining, period.kind, paused])
  React.useEffect(() => () => void (document.title = stripTitlePrefix(document.title)), [])

  // Another device may have changed the timer: refresh when the window comes back (at most every 30 s).
  React.useEffect(() => {
    let last = Date.now()
    const onFocus = () => {
      if (Date.now() - last < 30_000) return
      last = Date.now()
      router.refresh()
    }
    window.addEventListener("focus", onFocus)
    return () => window.removeEventListener("focus", onFocus)
  }, [router])

  const label = isFocus ? `Focus ${period.cycle}/${settings.longBreakEvery}` : "Break"
  return (
    <div
      className={cn(
        "flex h-8 shrink-0 items-center gap-1 rounded-lg border pr-0.5 pl-2 text-sm",
        paused
          ? "bg-muted/40"
          : isFocus
            ? "border-status-done/40 bg-status-done/10"
            : "border-sky-500/40 bg-sky-500/10",
      )}
    >
      <Link
        href="/focus"
        className="flex items-center gap-1.5 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        // The name contains the visible words exactly (WCAG 2.5.3), plus context.
        aria-label={`${paused ? "Paused: " : ""}${label} ${formatClock(remaining)} left. Open Focus`}
      >
        <span
          className={cn(
            "size-2 rounded-full",
            isFocus ? "bg-status-done" : "bg-sky-500",
            paused && "opacity-40",
          )}
          aria-hidden
        />
        <span className="text-xs">
          <span className="hidden text-muted-foreground md:inline">{label} </span>
          <span className="font-mono tabular-nums">{formatClock(remaining)}</span>
        </span>
      </Link>
      {paused ? (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Resume the focus timer"
          disabled={controls.pending}
          onClick={() => controls.resume(period.id)}
        >
          <Play />
        </Button>
      ) : (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Pause the focus timer"
          disabled={controls.pending}
          onClick={() => controls.pause(period.id)}
        >
          <Pause />
        </Button>
      )}
    </div>
  )
}
