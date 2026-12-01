"use client"

import * as React from "react"
import Link from "next/link"
import { Check, Coffee, Pause, Play, RotateCcw, SkipForward } from "lucide-react"

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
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
import { useNow } from "@/features/sessions/components/session-timer"
import { formatClock } from "@/features/sessions/utils"
import { cn } from "@/lib/utils"
import type { FocusPeriodView } from "../queries"
import {
  KIND_LABEL,
  plannedSeconds,
  remainingSeconds,
  type FocusKind,
  type FocusSettings,
} from "../utils"
import { useFocusControls } from "./use-focus-controls"

export type StartableTask = { id: string; title: string; status: string; projectName: string }

const NO_TASK = "none"

/** A progress ring around the time left (decorative; the time is in text inside it). */
function Ring({
  progress,
  tone,
  children,
}: {
  progress: number
  tone: "focus" | "break" | "idle"
  children: React.ReactNode
}) {
  const r = 88
  const c = 2 * Math.PI * r
  return (
    <div className="relative size-56 shrink-0 sm:size-64">
      <svg viewBox="0 0 200 200" className="size-full -rotate-90" aria-hidden>
        <circle cx="100" cy="100" r={r} className="fill-none stroke-muted" strokeWidth="10" />
        <circle
          cx="100"
          cy="100"
          r={r}
          strokeWidth="10"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - Math.min(1, Math.max(0, progress)))}
          className={cn(
            "fill-none transition-[stroke-dashoffset] duration-1000 ease-linear motion-reduce:transition-none",
            tone === "focus" && "stroke-status-done",
            tone === "break" && "stroke-sky-500",
            tone === "idle" && "stroke-transparent",
          )}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-1">
        {children}
      </div>
    </div>
  )
}

/**
 * The Focus page timer (Plan P17.4): start a focus period (optionally on a task, with a "focus on"
 * line) or a break; while one runs, pause or resume it, complete it early, skip a break, or reset.
 * Space starts or pauses when you aren't typing. The alarm itself lives in the header timer.
 */
export function FocusTimer({
  current,
  settings,
  renderedAt,
  tasks,
  preselectedTaskId,
  nextCycle,
  breakDue,
}: {
  current: FocusPeriodView | null
  settings: FocusSettings
  renderedAt: number
  tasks: StartableTask[]
  preselectedTaskId: string | null
  nextCycle: number
  breakDue: FocusKind | null
}) {
  const controls = useFocusControls(settings)
  const now = useNow(renderedAt)
  const [taskId, setTaskId] = React.useState(preselectedTaskId ?? NO_TASK)
  const [intention, setIntention] = React.useState("")
  const [confirmReset, setConfirmReset] = React.useState(false)
  const chosenTask = taskId === NO_TASK ? null : taskId

  const startFocus = React.useCallback(() => {
    controls.start("focus", chosenTask, intention)
    setIntention("")
  }, [controls, chosenTask, intention])

  // Space starts, pauses or resumes, unless you're typing or on a button.
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return
      const target = e.target as HTMLElement | null
      if (
        target?.closest(
          "input, textarea, select, button, a, [contenteditable], [role=combobox], [role=dialog], [role=menu], [role=listbox]",
        )
      ) {
        return
      }
      e.preventDefault()
      if (controls.pending) return
      if (!current) startFocus()
      else if (current.status === "paused") controls.resume(current.id)
      else controls.pause(current.id)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [current, controls, startFocus])

  if (!current) {
    const focusSeconds = plannedSeconds("focus", settings)
    return (
      <section
        aria-labelledby="timer-heading"
        className="flex flex-col items-center gap-6 @xl:flex-row @xl:items-start"
      >
        <h2 id="timer-heading" className="sr-only">
          Timer
        </h2>
        <Ring progress={0} tone="idle">
          <span role="timer" className="font-mono text-4xl font-semibold tabular-nums sm:text-5xl">
            {formatClock(focusSeconds)}
          </span>
          <span className="text-sm text-muted-foreground">
            Focus {nextCycle} of {settings.longBreakEvery}
          </span>
        </Ring>
        <form
          className="flex w-full max-w-sm flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            startFocus()
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="focus-task">Task (optional)</Label>
            <Select value={taskId} onValueChange={setTaskId}>
              <SelectTrigger id="focus-task" className="w-full">
                <SelectValue placeholder="No task" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_TASK}>No task: general focus</SelectItem>
                {tasks.map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    <span className="truncate">{t.title}</span>
                    <span className="truncate text-xs text-muted-foreground">{t.projectName}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="focus-intention">Focus on (optional)</Label>
            <Input
              id="focus-intention"
              value={intention}
              maxLength={300}
              placeholder="What will you get done in this one?"
              onChange={(e) => setIntention(e.target.value)}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={controls.pending}>
              <Play />
              Start focus
            </Button>
            {breakDue ? (
              <Button
                type="button"
                variant="outline"
                disabled={controls.pending}
                onClick={() => controls.start(breakDue)}
              >
                <Coffee />
                Take a {plannedSeconds(breakDue, settings) / 60}-minute break
              </Button>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">
            {settings.focusMinutes} minutes of focus, then a {settings.shortBreakMinutes}-minute
            break; every {settings.longBreakEvery}th break is {settings.longBreakMinutes} minutes.
            Press Space to start or pause.
          </p>
        </form>
      </section>
    )
  }

  const paused = current.status === "paused"
  const isFocus = current.kind === "focus"
  const remaining = remainingSeconds(current, now)
  const progress = 1 - remaining / current.planned_seconds
  const phase = isFocus
    ? `Focus ${current.cycle} of ${settings.longBreakEvery}`
    : KIND_LABEL[current.kind]

  return (
    <section
      aria-labelledby="timer-heading"
      className="flex flex-col items-center gap-6 @xl:flex-row @xl:items-start"
    >
      <h2 id="timer-heading" className="sr-only">
        Timer
      </h2>
      <Ring progress={progress} tone={isFocus ? "focus" : "break"}>
        <span role="timer" className="font-mono text-4xl font-semibold tabular-nums sm:text-5xl">
          {formatClock(Math.ceil(remaining))}
        </span>
        <span className="text-sm text-muted-foreground">
          {paused ? `Paused · ${phase}` : remaining <= 0 ? "Finishing…" : phase}
        </span>
      </Ring>
      <div className="flex w-full max-w-sm flex-col gap-4">
        {isFocus ? (
          <div className="flex flex-col gap-1 text-sm">
            {current.task ? (
              <p>
                <span className="text-muted-foreground">On </span>
                <Link
                  href={`/tasks/${current.task.id}`}
                  className="font-medium underline-offset-4 hover:underline"
                >
                  {current.task.title}
                </Link>
              </p>
            ) : (
              <p className="text-muted-foreground">General focus, no task.</p>
            )}
            {current.intention ? (
              <p className="whitespace-pre-wrap">
                <span className="text-muted-foreground">Focus on: </span>
                {current.intention}
              </p>
            ) : null}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            Step away from the screen. The next focus period{" "}
            {settings.autoStartFocus ? "starts on its own" : "waits for you"}.
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {paused ? (
            <Button disabled={controls.pending} onClick={() => controls.resume(current.id)}>
              <Play />
              Resume
            </Button>
          ) : (
            <Button disabled={controls.pending} onClick={() => controls.pause(current.id)}>
              <Pause />
              Pause
            </Button>
          )}
          {isFocus ? (
            <Button
              variant="outline"
              disabled={controls.pending}
              onClick={() =>
                controls.complete(current.id, Boolean(current.task_id && settings.claudeNotes))
              }
            >
              <Check />
              Complete
            </Button>
          ) : (
            <Button
              variant="outline"
              disabled={controls.pending}
              onClick={() => controls.skip(current.id)}
            >
              <SkipForward />
              Skip break
            </Button>
          )}
          <Button
            variant="ghost"
            disabled={controls.pending}
            onClick={() => (isFocus ? setConfirmReset(true) : controls.reset(current.id))}
          >
            <RotateCcw />
            Reset
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          {isFocus
            ? "Complete ends it now and counts the minutes so far. Reset throws this period away."
            : "Skip break starts the next focus period now. Reset stops the timer."}
        </p>
      </div>

      <AlertDialog open={confirmReset} onOpenChange={setConfirmReset}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reset this focus period?</AlertDialogTitle>
            <AlertDialogDescription>
              The timer stops and this period isn&apos;t counted. To keep the minutes so far, use
              Complete instead.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep going</AlertDialogCancel>
            <AlertDialogAction onClick={() => controls.reset(current.id)}>Reset</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
