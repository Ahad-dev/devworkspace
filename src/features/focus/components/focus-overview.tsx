import Link from "next/link"
import { Play } from "lucide-react"

import { Button } from "@/components/ui/button"
import { formatDuration } from "@/features/sessions/utils"
import type { FocusPeriodView } from "../queries"
import { KIND_LABEL } from "../utils"

/** Overview's Focus card (Plan P17.4): today's progress toward the goal, and what's running. */
export function FocusOverview({
  todayCount,
  todaySeconds,
  goal,
  current,
}: {
  todayCount: number
  todaySeconds: number
  goal: number
  current: FocusPeriodView | null
}) {
  const progress = Math.min(1, todayCount / goal)
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span>
          <span className="font-medium tabular-nums">
            {todayCount} of {goal}
          </span>{" "}
          <span className="text-muted-foreground">focus periods today</span>
        </span>
        {todaySeconds ? (
          <span className="text-muted-foreground tabular-nums">{formatDuration(todaySeconds)}</span>
        ) : null}
      </div>
      <div
        className="h-2 rounded-full bg-muted"
        role="progressbar"
        aria-label="Focus periods today"
        aria-valuemin={0}
        aria-valuemax={goal}
        aria-valuenow={Math.min(todayCount, goal)}
      >
        <div className="h-2 rounded-full bg-status-done" style={{ width: `${progress * 100}%` }} />
      </div>
      {current ? (
        <p className="text-sm text-muted-foreground">
          {current.status === "paused" ? "Paused: " : "Now: "}
          <Link href="/focus" className="text-foreground underline-offset-4 hover:underline">
            {KIND_LABEL[current.kind]}
            {current.task ? ` on ${current.task.title}` : ""}
          </Link>
        </p>
      ) : (
        <Button asChild size="sm" variant="outline" className="w-fit">
          <Link href="/focus">
            <Play />
            Start focus
          </Link>
        </Button>
      )}
    </div>
  )
}
