"use client"

import * as React from "react"
import Link from "next/link"
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type KeyboardCoordinateGetter,
} from "@dnd-kit/core"
import { ArrowRight, CircleSlash, GripVertical, Plus } from "lucide-react"
import { toast } from "sonner"

import { PriorityBadge, TaskStatusBadge } from "@/components/shared/domain-badges"
import { Button } from "@/components/ui/button"
import { TASK_STATUS_META, type TaskStatus } from "@/lib/constants/domain"
import { cn } from "@/lib/utils"
import { changeTaskStatus } from "../actions"
import type { TaskListRow } from "../queries"
import { compareTasks, DONE_WINDOW_FOOTERS, type DoneWindow } from "../utils"
import { BlockerDialog } from "./blocker-dialog"
import { QuickTaskDialog } from "./quick-task-dialog"
import { DueDate, LabelChips } from "./task-chips"
import { TaskStatusMenu } from "./task-status-menu"
import { offlineResult, whenOnline } from "@/lib/offline/guard"
import { SelectCheckbox, useTaskSelection } from "./task-selection"

type Move = { id: string; status: TaskStatus; blockerDetails?: string }
type Option = { id: string; name: string }

/** Most recently completed first; everything else by priority, due date, then last update. */
function compareInColumn(status: TaskStatus) {
  return status === "done"
    ? (a: TaskListRow, b: TaskListRow) => (b.completed_at ?? "").localeCompare(a.completed_at ?? "")
    : compareTasks
}

/**
 * Kanban board (Spec §6.6; Plan P3.8). Drag a card by its handle to change status. The move shows
 * at once and rolls back with a toast if the server rejects it (useOptimistic resets to the
 * server's data when the transition ends). Keyboard: the handle supports space + arrow keys, and
 * every card has a status menu. Dropping into Blocked asks for blocker details first.
 *
 * Only the columns that fit the current view are shown (boardColumns). On phones each column takes
 * the screen width and snaps into place, with a row of status chips to jump between them
 * (Plan P10.2).
 */
export function TaskBoard({
  tasks,
  columns: statuses,
  showProject,
  timeZone,
  quickAdd,
  doneFooter,
}: {
  tasks: TaskListRow[]
  columns: readonly TaskStatus[]
  showProject: boolean
  timeZone: string
  /** Adds a "+" to the Inbox column that opens quick add. */
  quickAdd?: { fixedProject?: Option; projects?: Option[] | Promise<Option[]> }
  /** A link under the Done column to the full history, saying how far back the column goes. */
  doneFooter?: { href: string; window: DoneWindow }
}) {
  const [optimistic, applyMove] = React.useOptimistic(tasks, (state: TaskListRow[], m: Move) =>
    state.map((t) =>
      t.id === m.id
        ? {
            ...t,
            status: m.status,
            blocker_details: m.status === "blocked" ? (m.blockerDetails ?? null) : null,
            overdue: m.status === "done" ? false : t.overdue,
            missingNextAction: m.status === "in_progress" && !t.next_action,
          }
        : t,
    ),
  )
  const [moving, startTransition] = React.useTransition()
  const [activeId, setActiveId] = React.useState<string | null>(null)
  const [blockTarget, setBlockTarget] = React.useState<{ id: string; title: string } | null>(null)
  const [addOpen, setAddOpen] = React.useState(false)
  const selection = useTaskSelection()

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: columnKeyboardCoordinates }),
  )

  const byId = React.useMemo(() => new Map(optimistic.map((t) => [t.id, t])), [optimistic])
  const columns = React.useMemo(
    () =>
      statuses.map((status) => ({
        status,
        tasks: optimistic.filter((t) => t.status === status).sort(compareInColumn(status)),
      })),
    [optimistic, statuses],
  )

  function move(m: Move) {
    startTransition(async () => {
      applyMove(m)
      const result = await whenOnline(
        () =>
          changeTaskStatus({
            taskId: m.id,
            status: m.status,
            blockerDetails: m.blockerDetails,
          }),
        offlineResult,
      )
      if (!result.ok) toast.error(result.error, { description: "The task was moved back." })
    })
  }

  function requestMove(id: string, status: TaskStatus, blockerDetails?: string) {
    const task = byId.get(id)
    if (!task || task.status === status) return
    if (status === "blocked" && !blockerDetails) setBlockTarget({ id, title: task.title })
    else move({ id, status, blockerDetails })
  }

  function onDragEnd(e: DragEndEvent) {
    setActiveId(null)
    if (e.over) requestMove(String(e.active.id), e.over.id as TaskStatus)
  }

  const title = (id: string | number) => byId.get(String(id))?.title ?? "Task"
  const columnLabel = (id: string | number) => TASK_STATUS_META[id as TaskStatus]?.label ?? id
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${title(active.id)}.`,
    onDragOver: ({ active, over }) =>
      over
        ? `${title(active.id)} is over ${columnLabel(over.id)}.`
        : `${title(active.id)} is not over a column.`,
    onDragEnd: ({ active, over }) =>
      over
        ? `${title(active.id)} was dropped into ${columnLabel(over.id)}.`
        : `${title(active.id)} was dropped.`,
    onDragCancel: ({ active }) => `Moving ${title(active.id)} was cancelled.`,
  }

  const activeTask = activeId ? byId.get(activeId) : undefined

  return (
    <>
      <DndContext
        id="task-board"
        sensors={sensors}
        onDragStart={(e) => setActiveId(String(e.active.id))}
        onDragCancel={() => setActiveId(null)}
        onDragEnd={onDragEnd}
        accessibility={{
          announcements,
          screenReaderInstructions: {
            draggable:
              "To move a task, press space or enter on its handle, use the left and right arrow keys to choose a column, then press space or enter to drop it, or escape to cancel. Each card also has a status menu.",
          },
        }}
      >
        {columns.length > 1 ? (
          <nav
            aria-label="Jump to a column"
            className="-mx-1 flex gap-1 overflow-x-auto px-1 md:hidden"
          >
            {columns.map((col) => (
              <button
                key={col.status}
                type="button"
                onClick={() => scrollToColumn(col.status)}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium whitespace-nowrap outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                {TASK_STATUS_META[col.status].label}
                <span className="text-muted-foreground tabular-nums">{col.tasks.length}</span>
              </button>
            ))}
          </nav>
        ) : null}
        <div
          data-slot="task-board"
          aria-busy={moving}
          className={cn(
            "-mx-4 overflow-x-auto px-4 pb-2 md:-mx-6 md:px-6",
            // Phones: one column per screen, snapping into place as you swipe.
            columns.length > 1 && "snap-x snap-mandatory scroll-px-4 md:snap-none",
          )}
        >
          <div
            className={cn(
              "grid gap-3",
              columns.length > 1
                ? "w-max [grid-auto-columns:calc(100vw-3rem)] grid-flow-col sm:[grid-auto-columns:20rem] md:[grid-auto-columns:17rem]"
                : "max-w-xl",
            )}
          >
            {columns.map((col) => (
              <BoardColumn
                key={col.status}
                status={col.status}
                count={col.tasks.length}
                action={
                  col.status === "inbox" && quickAdd && !selection?.selecting ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label="Add a task to Inbox"
                      onClick={() => setAddOpen(true)}
                    >
                      <Plus />
                    </Button>
                  ) : null
                }
                footer={
                  col.status === "done" && doneFooter ? (
                    <Link
                      href={doneFooter.href}
                      className="inline-flex items-center gap-1 px-1 text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                    >
                      {DONE_WINDOW_FOOTERS[doneFooter.window]} See all completed
                      <ArrowRight className="size-3" aria-hidden />
                    </Link>
                  ) : null
                }
              >
                {col.tasks.map((t) => (
                  <DraggableCard
                    key={t.id}
                    task={t}
                    showProject={showProject}
                    timeZone={timeZone}
                    onStatusChange={(status, details) => requestMove(t.id, status, details)}
                  />
                ))}
              </BoardColumn>
            ))}
          </div>
        </div>
        <DragOverlay dropAnimation={null}>
          {activeTask ? (
            <CardBody
              task={activeTask}
              showProject={showProject}
              timeZone={timeZone}
              className="rotate-1 shadow-lg"
            />
          ) : null}
        </DragOverlay>
      </DndContext>

      {quickAdd ? (
        <QuickTaskDialog
          open={addOpen}
          onOpenChange={setAddOpen}
          fixedProject={quickAdd.fixedProject}
          projects={quickAdd.projects}
        />
      ) : null}

      <BlockerDialog
        open={blockTarget !== null}
        taskTitle={blockTarget?.title}
        onCancel={() => setBlockTarget(null)}
        onConfirm={(details) => {
          if (blockTarget) move({ id: blockTarget.id, status: "blocked", blockerDetails: details })
          setBlockTarget(null)
        }}
      />
    </>
  )
}

function BoardColumn({
  status,
  count,
  action,
  footer,
  children,
}: {
  status: TaskStatus
  count: number
  action?: React.ReactNode
  footer?: React.ReactNode
  children: React.ReactNode
}) {
  const { setNodeRef, isOver } = useDroppable({ id: status })
  return (
    <section
      id={`board-column-${status}`}
      aria-label={`${TASK_STATUS_META[status].label} column, ${count} ${count === 1 ? "task" : "tasks"}`}
      className="flex snap-start flex-col gap-2"
    >
      <header className="flex min-h-7 items-center justify-between gap-2 px-1">
        <TaskStatusBadge status={status} />
        <span className="flex items-center gap-1">
          <span className="text-xs text-muted-foreground tabular-nums">{count}</span>
          {action}
        </span>
      </header>
      <div
        ref={setNodeRef}
        className={cn(
          "flex min-h-48 flex-1 flex-col gap-2 rounded-lg border border-dashed bg-muted/30 p-2 transition-colors",
          isOver && "border-primary/50 bg-primary/5",
        )}
      >
        {count === 0 ? (
          <p className="px-1 py-4 text-center text-xs text-muted-foreground">No tasks</p>
        ) : (
          children
        )}
      </div>
      {footer}
    </section>
  )
}

function DraggableCard({
  task,
  showProject,
  timeZone,
  onStatusChange,
}: {
  task: TaskListRow
  showProject: boolean
  timeZone: string
  onStatusChange: (status: TaskStatus, blockerDetails?: string) => void
}) {
  // Select mode (Plan P14.3): the handle becomes a checkbox and dragging is off.
  const selection = useTaskSelection()
  const selecting = Boolean(selection?.selecting)
  const picked = Boolean(selection?.selected.has(task.id))
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: task.id,
    disabled: selecting,
  })
  return (
    <div ref={setNodeRef} className={cn(isDragging && "opacity-40")}>
      <CardBody
        task={task}
        showProject={showProject}
        timeZone={timeZone}
        className={cn(picked && "ring-2 ring-primary")}
        handle={
          selecting ? (
            <span className="-ml-1 flex size-6 shrink-0 items-center justify-center">
              <SelectCheckbox
                id={task.id}
                projectId={task.project_id}
                title={task.title}
                className="mt-0"
              />
            </span>
          ) : (
            <button
              type="button"
              {...attributes}
              {...listeners}
              aria-label={`Drag ${task.title}`}
              className="-ml-1 flex size-6 shrink-0 cursor-grab touch-none items-center justify-center rounded text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 active:cursor-grabbing"
            >
              <GripVertical className="size-4" aria-hidden />
            </button>
          )
        }
        statusControl={
          <TaskStatusMenu
            taskId={task.id}
            taskTitle={task.title}
            status={task.status}
            onChange={onStatusChange}
          />
        }
      />
    </div>
  )
}

function CardBody({
  task,
  showProject,
  timeZone,
  handle,
  statusControl,
  className,
}: {
  task: TaskListRow
  showProject: boolean
  timeZone: string
  handle?: React.ReactNode
  statusControl?: React.ReactNode
  className?: string
}) {
  return (
    <article
      className={cn("flex flex-col gap-2 rounded-lg border bg-card p-2.5 text-sm", className)}
    >
      <div className="flex items-start gap-1">
        {handle ?? (
          <span className="-ml-1 flex size-6 shrink-0 items-center justify-center text-muted-foreground">
            <GripVertical className="size-4" aria-hidden />
          </span>
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-0.5 pt-0.5">
          <Link
            href={`/tasks/${task.id}`}
            className="leading-snug font-medium underline-offset-4 outline-none hover:underline focus-visible:underline"
          >
            {task.title}
          </Link>
          {showProject ? (
            <span className="truncate text-xs text-muted-foreground">{task.project?.name}</span>
          ) : null}
        </div>
      </div>
      {task.status === "blocked" && task.blocker_details ? (
        <p className="flex items-start gap-1 text-xs text-status-blocked">
          <CircleSlash className="mt-0.5 size-3 shrink-0" aria-hidden />
          <span className="line-clamp-2">{task.blocker_details}</span>
        </p>
      ) : null}
      <LabelChips labels={task.labels} max={2} />
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        {statusControl}
        <PriorityBadge priority={task.priority} />
        {task.due_at ? (
          <DueDate dueAt={task.due_at} overdue={task.overdue} timeZone={timeZone} />
        ) : null}
      </div>
    </article>
  )
}

/**
 * Scrolls the board so a column starts at its left edge (the phone status chips). scrollIntoView
 * doesn't move a scroll-snap container reliably, so the board is scrolled directly.
 */
function scrollToColumn(status: TaskStatus) {
  const board = document.querySelector<HTMLElement>('[data-slot="task-board"]')
  const column = document.getElementById(`board-column-${status}`)
  if (!board || !column) return
  const pad = Number.parseFloat(getComputedStyle(board).paddingLeft) || 0
  const left = column.getBoundingClientRect().left - board.getBoundingClientRect().left - pad
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches
  board.scrollBy({ left, behavior: reduce ? "auto" : "smooth" })
}

/** Arrow left/right jumps the dragged card to the neighbouring column. */
const columnKeyboardCoordinates: KeyboardCoordinateGetter = (
  event,
  { currentCoordinates, context: { droppableRects, droppableContainers, collisionRect } },
) => {
  if (event.code !== "ArrowRight" && event.code !== "ArrowLeft") return undefined
  event.preventDefault()
  if (!collisionRect) return undefined
  const centre = collisionRect.left + collisionRect.width / 2
  const rects = droppableContainers
    .getEnabled()
    .map((c) => droppableRects.get(c.id))
    .filter((r): r is NonNullable<typeof r> => Boolean(r))
    .sort((a, b) => a.left - b.left)
  const target =
    event.code === "ArrowRight"
      ? rects.find((r) => r.left > centre)
      : [...rects].reverse().find((r) => r.left + r.width < centre)
  if (!target) return currentCoordinates
  return {
    x: currentCoordinates.x + (target.left + 8 - collisionRect.left),
    y: currentCoordinates.y,
  }
}
