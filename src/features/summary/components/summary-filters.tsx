"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { cn } from "@/lib/utils"
import { PERIOD_PRESETS, PRESET_LABELS, type Period } from "../utils"

const ALL = "all"

function href(params: Record<string, string | null | undefined>) {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v) sp.set(k, v)
  const q = sp.toString()
  return q ? `/summary?${q}` : "/summary"
}

/**
 * Project and period for the summary (Plan P18.3). Everything lives in the URL, so a summary page
 * can be bookmarked or opened from a project ("?project=<id>").
 */
export function SummaryFilters({
  projects,
  projectId,
  period,
  today,
}: {
  projects: { id: string; name: string }[]
  projectId: string | null
  period: Period
  today: string
}) {
  const router = useRouter()
  const [from, setFrom] = React.useState(period.from)
  const [to, setTo] = React.useState(period.to)
  const keep =
    period.preset === "custom"
      ? { from: period.from, to: period.to }
      : { range: period.preset === "today" ? null : period.preset }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="summary-project">Project</Label>
          <Select
            value={projectId ?? ALL}
            onValueChange={(v) => router.push(href({ project: v === ALL ? null : v, ...keep }))}
          >
            <SelectTrigger id="summary-project" className="w-60">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All projects</SelectItem>
              {projects.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {p.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <nav aria-label="Period" className="flex w-fit flex-wrap gap-1 rounded-lg border p-0.5">
          {PERIOD_PRESETS.map((p) => (
            <Link
              key={p}
              href={href({ project: projectId, range: p === "today" ? null : p })}
              aria-current={period.preset === p ? "page" : undefined}
              className={cn(
                "rounded-md px-3 py-1.5 text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                period.preset === p
                  ? "bg-secondary text-secondary-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {PRESET_LABELS[p]}
            </Link>
          ))}
        </nav>
      </div>
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault()
          router.push(href({ project: projectId, from, to }))
        }}
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="summary-from">From</Label>
          <Input
            id="summary-from"
            type="date"
            value={from}
            max={today}
            required
            className="w-40"
            onChange={(e) => setFrom(e.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="summary-to">To</Label>
          <Input
            id="summary-to"
            type="date"
            value={to}
            max={today}
            required
            className="w-40"
            onChange={(e) => setTo(e.target.value)}
          />
        </div>
        <Button type="submit" variant="outline">
          Show these days
        </Button>
      </form>
    </div>
  )
}
