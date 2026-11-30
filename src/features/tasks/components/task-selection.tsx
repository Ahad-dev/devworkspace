"use client"

import * as React from "react"
import Link from "next/link"
import { Merge, SquareCheckBig, X } from "lucide-react"

import { Button, buttonVariants } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { TableCell, TableHead } from "@/components/ui/table"
import { cn } from "@/lib/utils"
import { MAX_MERGE } from "../merge/schemas"

/**
 * Select mode for the task board and list (Plan P14.3): tick tasks, then merge them. The provider
 * wraps the workspace's toolbar and results, which load separately, so both see the same selection.
 */

type Picked = { projectId: string; title: string }
type Selection = {
  selecting: boolean
  selected: Map<string, Picked>
  start: () => void
  stop: () => void
  toggle: (id: string, picked: Picked) => void
}

const SelectionContext = React.createContext<Selection | null>(null)

/** The selection, or null outside a task workspace (e.g. a board shown elsewhere). */
export function useTaskSelection() {
  return React.useContext(SelectionContext)
}

export function TaskSelectionProvider({ children }: { children: React.ReactNode }) {
  const [selecting, setSelecting] = React.useState(false)
  const [selected, setSelected] = React.useState<Map<string, Picked>>(() => new Map())

  const value = React.useMemo<Selection>(
    () => ({
      selecting,
      selected,
      start: () => setSelecting(true),
      stop: () => {
        setSelecting(false)
        setSelected(new Map())
      },
      toggle: (id, picked) =>
        setSelected((prev) => {
          const next = new Map(prev)
          if (next.has(id)) next.delete(id)
          else next.set(id, picked)
          return next
        }),
    }),
    [selecting, selected],
  )

  // Escape leaves select mode, like closing a menu.
  React.useEffect(() => {
    if (!selecting) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) value.stop()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [selecting, value])

  return (
    <SelectionContext.Provider value={value}>
      {children}
      <SelectionBar />
    </SelectionContext.Provider>
  )
}

export function SelectToggle() {
  const sel = useTaskSelection()
  if (!sel) return null
  return (
    <Button
      type="button"
      size="sm"
      variant={sel.selecting ? "secondary" : "outline"}
      aria-pressed={sel.selecting}
      onClick={() => (sel.selecting ? sel.stop() : sel.start())}
    >
      <SquareCheckBig />
      Select
    </Button>
  )
}

function SelectionBar() {
  const sel = useTaskSelection()
  if (!sel?.selecting) return null
  const ids = [...sel.selected.keys()]
  const projects = new Set([...sel.selected.values()].map((p) => p.projectId))
  const problem =
    ids.length < 2
      ? "Tick two or more tasks to merge them."
      : projects.size > 1
        ? "Pick tasks from one project."
        : ids.length > MAX_MERGE
          ? `Merge at most ${MAX_MERGE} tasks at once.`
          : null

  return (
    <div
      role="region"
      aria-label="Selected tasks"
      className="sticky bottom-0 z-20 -mx-4 mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 border-t bg-background/95 px-4 py-3 backdrop-blur md:-mx-6 md:px-6"
    >
      <span className="text-sm font-medium" aria-live="polite">
        {ids.length} selected
      </span>
      {problem ? <span className="text-sm text-muted-foreground">{problem}</span> : null}
      <div className="ml-auto flex gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={sel.stop}>
          <X />
          Cancel
        </Button>
        {problem ? (
          <Button type="button" size="sm" disabled>
            <Merge />
            Merge
          </Button>
        ) : (
          <Link
            href={`/tasks/merge?ids=${ids.join(",")}`}
            className={buttonVariants({ size: "sm" })}
          >
            <Merge />
            Merge {ids.length} tasks
          </Link>
        )}
      </div>
    </div>
  )
}

/** The checkbox for one task, on a board card or a list row. */
export function SelectCheckbox({
  id,
  projectId,
  title,
  className,
}: {
  id: string
  projectId: string
  title: string
  className?: string
}) {
  const sel = useTaskSelection()
  if (!sel?.selecting) return null
  return (
    <Checkbox
      checked={sel.selected.has(id)}
      onCheckedChange={() => sel.toggle(id, { projectId, title })}
      aria-label={`Select ${title}`}
      data-selected={sel.selected.has(id)}
      className={cn("mt-1", className)}
    />
  )
}

export function SelectHead() {
  const sel = useTaskSelection()
  if (!sel?.selecting) return null
  return (
    <TableHead className="w-0">
      <span className="sr-only">Select</span>
    </TableHead>
  )
}

export function SelectCell(props: { id: string; projectId: string; title: string }) {
  const sel = useTaskSelection()
  if (!sel?.selecting) return null
  return (
    <TableCell className="w-0 pr-0">
      <SelectCheckbox {...props} className="mt-0" />
    </TableCell>
  )
}
