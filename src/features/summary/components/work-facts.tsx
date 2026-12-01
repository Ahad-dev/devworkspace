import { CheckCircle2, CirclePlus, MoveRight, NotebookPen, RotateCcw } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { STATUS_WORDS, type WorkFacts as Facts } from "../describe"

const status = (s: string | null) => (s ? (STATUS_WORDS[s] ?? s) : "")

function Group({
  title,
  icon: Icon,
  children,
  count,
}: {
  title: string
  icon: typeof CheckCircle2
  children: React.ReactNode
  count: number
}) {
  if (!count) return null
  return (
    <div className="flex flex-col gap-1.5">
      <h4 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <Icon className="size-3.5" aria-hidden />
        {title} ({count})
      </h4>
      <ul className="flex flex-col gap-1 text-sm">{children}</ul>
    </div>
  )
}

/**
 * "What was done" in the period (Plan P18.3): the facts the summary is written from, grouped by
 * project. Read-only and built without AI; this is also the at-a-glance view of a day's work.
 */
export function WorkFacts({ facts, label }: { facts: Facts; label: string }) {
  return (
    <section aria-labelledby="facts-heading" className="flex flex-col gap-3">
      <h2 id="facts-heading" className="text-base font-semibold">
        What was done · {label}
      </h2>
      {facts.length === 0 ? (
        <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
          Nothing was finished, moved or added in this period.
        </p>
      ) : (
        <div className="flex flex-col gap-4">
          {facts.map((p) => (
            <article key={p.name} className="flex flex-col gap-3 rounded-lg border p-4">
              <h3 className="font-medium">{p.name}</h3>
              <Group title="Finished" icon={CheckCircle2} count={p.finished.length}>
                {p.finished.map((t, i) => (
                  <li key={i} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span>{t.title}</span>
                    {t.parent ? (
                      <span className="text-xs text-muted-foreground">part of {t.parent}</span>
                    ) : null}
                    {t.labels.map((l) => (
                      <Badge key={l} variant="outline" className="text-xs">
                        {l}
                      </Badge>
                    ))}
                  </li>
                ))}
              </Group>
              <Group title="Moved forward" icon={MoveRight} count={p.moved.length}>
                {p.moved.map((m, i) => (
                  <li key={i}>
                    {m.title}{" "}
                    <span className="text-muted-foreground">
                      {m.from ? `${status(m.from)} → ` : "→ "}
                      {status(m.to)}
                    </span>
                  </li>
                ))}
              </Group>
              <Group title="Reopened" icon={RotateCcw} count={p.reopened.length}>
                {p.reopened.map((t, i) => (
                  <li key={i}>{t}</li>
                ))}
              </Group>
              <Group title="New tasks" icon={CirclePlus} count={p.created.length}>
                {p.created.map((t, i) => (
                  <li key={i}>{t}</li>
                ))}
              </Group>
              <Group title="Focus notes" icon={NotebookPen} count={p.notes.length}>
                {p.notes.map((n, i) => (
                  <li key={i} className="whitespace-pre-wrap">
                    {n.task ? <span className="text-muted-foreground">{n.task}: </span> : null}
                    {n.notes}
                  </li>
                ))}
              </Group>
            </article>
          ))}
        </div>
      )}
    </section>
  )
}
