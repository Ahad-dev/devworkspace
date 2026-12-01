import { formatDuration } from "@/features/sessions/utils"
import { cn } from "@/lib/utils"
import type { FocusStats } from "../queries"

/** "Mon 30" for a local calendar day (already in the owner's timezone). */
const dayLabel = (day: string) =>
  new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", timeZone: "UTC" }).format(
    new Date(`${day}T00:00:00Z`),
  )

/** Today's goal, focus time and streak, and the last 7 days (Plan P17.4). */
export function FocusStatsPanel({ stats, goal }: { stats: FocusStats; goal: number }) {
  const progress = Math.min(1, stats.todayCount / goal)
  const max = Math.max(...stats.week.map((d) => d.seconds), 1)
  return (
    <section aria-labelledby="stats-heading" className="flex flex-col gap-5">
      <h2 id="stats-heading" className="sr-only">
        Focus stats
      </h2>
      <div className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-sm font-medium">Today&apos;s goal</span>
          <span className="text-sm tabular-nums">
            {stats.todayCount} of {goal}
          </span>
        </div>
        <div
          className="h-2 rounded-full bg-muted"
          role="progressbar"
          aria-label="Focus periods today"
          aria-valuemin={0}
          aria-valuemax={goal}
          aria-valuenow={Math.min(stats.todayCount, goal)}
        >
          <div
            className="h-2 rounded-full bg-status-done"
            style={{ width: `${progress * 100}%` }}
          />
        </div>
        {stats.todayCount >= goal ? (
          <p className="text-xs text-muted-foreground">Goal reached. Nice work.</p>
        ) : null}
      </div>
      <dl className="grid grid-cols-2 gap-3 text-sm">
        <div className="flex flex-col gap-0.5 rounded-lg border p-3">
          <dt className="text-xs text-muted-foreground">Focus today</dt>
          <dd className="font-medium tabular-nums">{formatDuration(stats.todaySeconds)}</dd>
        </div>
        <div className="flex flex-col gap-0.5 rounded-lg border p-3">
          <dt className="text-xs text-muted-foreground">Streak</dt>
          <dd className="font-medium tabular-nums">
            {stats.streak} {stats.streak === 1 ? "day" : "days"}
          </dd>
        </div>
      </dl>
      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">Last 7 days</h3>
        <ul className="flex h-28 items-end gap-1.5">
          {stats.week.map((d) => (
            <li key={d.day} className="flex h-full flex-1 flex-col items-center justify-end gap-1">
              <div
                className={cn(
                  "w-full rounded-t-sm",
                  d.day === stats.today ? "bg-status-done" : "bg-status-done/50",
                )}
                style={{ height: `${Math.max(d.seconds ? 4 : 0, (d.seconds / max) * 100)}%` }}
                role="img"
                aria-label={`${dayLabel(d.day)}: ${d.seconds ? `${formatDuration(d.seconds)}, ${d.count} ${d.count === 1 ? "period" : "periods"}` : "no focus"}`}
              />
              <span className="text-[0.65rem] text-muted-foreground" aria-hidden>
                {dayLabel(d.day).split(" ")[0]}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}
