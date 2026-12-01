"use client"

import * as React from "react"
import Link from "next/link"
import { MoreHorizontal, Pencil, Trash2 } from "lucide-react"
import { toast } from "sonner"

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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { formatDuration } from "@/features/sessions/utils"
import { offlineResult, whenOnline } from "@/lib/offline/guard"
import { deleteFocusPeriod, saveFocusNotes } from "../actions"
import { postFocusMessage } from "../alerts"
import type { FocusPeriodView } from "../queries"

const timeLabel = (iso: string | null, timeZone: string) =>
  iso
    ? new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone }).format(
        new Date(iso),
      )
    : ""

/** Today's completed focus periods (Plan P17.4), newest first, with their notes. */
export function FocusToday({
  periods,
  timeZone,
}: {
  periods: FocusPeriodView[]
  timeZone: string
}) {
  const [editing, setEditing] = React.useState<FocusPeriodView | null>(null)
  const [deleting, setDeleting] = React.useState<FocusPeriodView | null>(null)
  const [text, setText] = React.useState("")
  const [pending, startTransition] = React.useTransition()

  function run(action: () => Promise<{ ok: true } | { ok: false; error: string }>, done: string) {
    startTransition(async () => {
      const result = await whenOnline(action, offlineResult)
      if (!result.ok) {
        toast.error(result.error)
        return
      }
      postFocusMessage({ type: "changed" })
      toast.success(done)
      setEditing(null)
      setDeleting(null)
    })
  }

  return (
    <section aria-labelledby="today-heading" className="flex flex-col gap-3">
      <h2 id="today-heading" className="text-base font-semibold">
        Today
      </h2>
      {periods.length === 0 ? (
        <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
          No focus periods yet today.
        </p>
      ) : (
        <ul className="flex flex-col divide-y rounded-lg border">
          {periods.map((p) => (
            <li key={p.id} className="flex items-start gap-3 px-3 py-2.5">
              <div className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
                <p className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-medium tabular-nums">
                    {timeLabel(p.started_at, timeZone)}–{timeLabel(p.ended_at, timeZone)}
                  </span>
                  <span className="text-muted-foreground">
                    {formatDuration(p.focused_seconds ?? 0)}
                  </span>
                  {p.task ? (
                    <Link
                      href={`/tasks/${p.task.id}`}
                      className="truncate underline-offset-4 hover:underline"
                    >
                      {p.task.title}
                    </Link>
                  ) : (
                    <span className="text-muted-foreground">General focus</span>
                  )}
                </p>
                {p.intention ? (
                  <p className="text-muted-foreground">Focus on: {p.intention}</p>
                ) : null}
                {p.notes ? <p className="whitespace-pre-wrap">{p.notes}</p> : null}
              </div>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Actions for the focus period at ${timeLabel(p.started_at, timeZone)}`}
                  >
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    onSelect={() => {
                      setText(p.notes ?? "")
                      setEditing(p)
                    }}
                  >
                    <Pencil />
                    Edit notes
                  </DropdownMenuItem>
                  <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(p)}>
                    <Trash2 />
                    Delete
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </li>
          ))}
        </ul>
      )}

      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Notes</DialogTitle>
            <DialogDescription>What got done in this focus period.</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="edit-focus-notes">Notes</Label>
            <Textarea
              id="edit-focus-notes"
              value={text}
              maxLength={2000}
              className="min-h-28"
              onChange={(e) => setText(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button
              disabled={pending}
              onClick={() =>
                editing &&
                run(() => saveFocusNotes({ id: editing.id, notes: text }), "Notes saved.")
              }
            >
              Save notes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this focus period?</AlertDialogTitle>
            <AlertDialogDescription>
              Its time and notes are removed from your stats. This can&apos;t be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction
              disabled={pending}
              onClick={() =>
                deleting &&
                run(() => deleteFocusPeriod({ id: deleting.id }), "Focus period deleted.")
              }
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
