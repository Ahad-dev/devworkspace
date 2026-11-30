import Link from "next/link"

import { formatDuration } from "@/features/sessions/utils"
import { cn } from "@/lib/utils"
import type { getTimeReport } from "../queries"

/** One colour per project in a report, in order of time spent; unlinked folders are grey. */
const PALETTE = [
  "bg-sky-500",
  "bg-violet-500",
  "bg-emerald-500",
  "bg-amber-500",
  "bg-rose-500",
  "bg-teal-500",
  "bg-indigo-500",
  "bg-orange-500",
] as const
const UNLINKED = "bg-muted-foreground/40"

/** "Mon 30 Nov" for a calendar day (no timezone shift: it already is the owner's local day). */
const dayLabel = (day: string) =>
  new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(new Date(`${day}T00:00:00Z`))

type Report = Awaited<ReturnType<typeof getTimeReport>>

/**
 * Time per project from Claude Code tracking (Plan P15.3): totals as bars, then each day as one
 * stacked bar. Colour is never the only cue: every bar and segment is labelled.
 */
export function TimeReport({ report }: { report: Report }) {
  const { totals, byDay, names, range } = report
  const colour = new Map(
    totals.map(([id], i) => [id, id ? (PALETTE[i % PALETTE.length] ?? UNLINKED) : UNLINKED]),
  )
  const label = (id: string | null) => (id ? (names.get(id) ?? "Project") : "Unlinked folders")
  const max = Math.max(1, ...totals.map(([, s]) => s))
  const dayMax = Math.max(
    1,
    ...range.days.map((d) => [...(byDay.get(d)?.values() ?? [])].reduce((n, s) => n + s, 0)),
  )

  if (totals.length === 0) {
    return (
      <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
        No Claude Code time tracked in this period.
      </p>
    )
  }

  return (
    <div className="flex flex-col gap-8">
      <section aria-labelledby="totals-heading" className="flex flex-col gap-3">
        <h2 id="totals-heading" className="text-base font-semibold">
          By project
        </h2>
        <ul className="flex flex-col gap-2.5">
          {totals.map(([id, seconds]) => (
            <li key={id ?? "unlinked"} className="flex flex-col gap-1">
              <div className="flex items-baseline justify-between gap-3 text-sm">
                {id ? (
                  <Link
                    href={`/projects/${id}`}
                    className="truncate font-medium underline-offset-4 hover:underline"
                  >
                    {label(id)}
                  </Link>
                ) : (
                  <span className="truncate font-medium text-muted-foreground">{label(id)}</span>
                )}
                <span className="shrink-0 tabular-nums">{formatDuration(seconds)}</span>
              </div>
              <div className="h-2 rounded-full bg-muted" aria-hidden>
                <div
                  className={cn("h-2 rounded-full", colour.get(id))}
                  style={{ width: `${Math.max(2, (seconds / max) * 100)}%` }}
                />
              </div>
            </li>
          ))}
        </ul>
      </section>

      {range.days.length > 1 ? (
        <section aria-labelledby="days-heading" className="flex flex-col gap-3">
          <h2 id="days-heading" className="text-base font-semibold">
            By day
          </h2>
          <ul className="flex flex-col gap-2">
            {range.days.map((day) => {
              const parts = [...(byDay.get(day)?.entries() ?? [])].sort((a, b) => b[1] - a[1])
              const total = parts.reduce((n, [, s]) => n + s, 0)
              const summary = parts.map(([id, s]) => `${label(id)} ${formatDuration(s)}`).join(", ")
              return (
                <li
                  key={day}
                  className="grid grid-cols-[6.5rem_1fr_4.5rem] items-center gap-3 text-sm"
                >
                  <span className="text-muted-foreground">{dayLabel(day)}</span>
                  <div
                    className="flex h-3 overflow-hidden rounded-full bg-muted"
                    role="img"
                    aria-label={total ? summary : "Nothing tracked"}
                  >
                    <div className="flex h-3" style={{ width: `${(total / dayMax) * 100}%` }}>
                      {parts.map(([id, s]) => (
                        <div
                          key={id ?? "unlinked"}
                          className={cn("h-3", colour.get(id))}
                          style={{ width: `${(s / total) * 100}%` }}
                          title={`${label(id)}: ${formatDuration(s)}`}
                        />
                      ))}
                    </div>
                  </div>
                  <span className="text-right tabular-nums">
                    {total ? formatDuration(total) : "–"}
                  </span>
                </li>
              )
            })}
          </ul>
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            {totals.map(([id]) => (
              <li key={id ?? "unlinked"} className="inline-flex items-center gap-1.5">
                <span className={cn("size-2.5 rounded-sm", colour.get(id))} aria-hidden />
                {label(id)}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  )
}
