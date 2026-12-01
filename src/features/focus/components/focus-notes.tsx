"use client"

import * as React from "react"
import Link from "next/link"
import { Loader2, Sparkles } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { formatDuration } from "@/features/sessions/utils"
import { offlineResult, whenOnline } from "@/lib/offline/guard"
import { saveFocusNotes } from "../actions"
import { postFocusMessage } from "../alerts"
import type { FocusPeriodView } from "../queries"
import { forgetDraft, hasDraft, requestDraft, useDraft } from "../store"
import type { FocusSettings } from "../utils"

/**
 * "What got done?" for the last focus period (Plan P17.4). When it was on a task and "Draft notes
 * with Claude" is on, Claude's draft fills the box (docs/SECURITY.md §9); nothing is saved until
 * the owner presses Save. Typing first keeps the draft from overwriting it.
 */
export function FocusNotes({
  period,
  settings,
  aiAvailable,
}: {
  period: FocusPeriodView
  settings: FocusSettings
  aiAvailable: boolean
}) {
  const draft = useDraft(period.id)
  const [text, setText] = React.useState("")
  const [dirty, setDirty] = React.useState(false)
  const [pending, startTransition] = React.useTransition()
  const canDraft = aiAvailable && settings.claudeNotes && Boolean(period.task_id)

  React.useEffect(() => {
    if (canDraft && !hasDraft(period.id)) requestDraft(period.id)
  }, [canDraft, period.id])

  // Until the owner types, the box shows Claude's draft (if any).
  const value = dirty ? text : draft?.state === "ready" ? draft.notes : text

  function save() {
    startTransition(async () => {
      const result = await whenOnline(
        () => saveFocusNotes({ id: period.id, notes: value }),
        offlineResult,
      )
      if (!result.ok) {
        toast.error(result.error)
        return
      }
      forgetDraft(period.id)
      postFocusMessage({ type: "changed" })
      toast.success("Notes saved.")
    })
  }

  return (
    <section aria-labelledby="notes-heading" className="flex flex-col gap-3 rounded-lg border p-4">
      <div className="flex flex-col gap-0.5">
        <h2 id="notes-heading" className="text-base font-semibold">
          What got done?
        </h2>
        <p className="text-sm text-muted-foreground">
          Last focus period: {formatDuration(period.focused_seconds ?? 0)}
          {period.task ? (
            <>
              {" on "}
              <Link
                href={`/tasks/${period.task.id}`}
                className="underline-offset-4 hover:underline"
              >
                {period.task.title}
              </Link>
            </>
          ) : null}
          .
        </p>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="focus-notes">Notes</Label>
        <Textarea
          id="focus-notes"
          value={value}
          maxLength={2000}
          className="min-h-28"
          placeholder={
            draft?.state === "loading"
              ? "Claude is drafting the notes…"
              : "A line or two is enough."
          }
          onChange={(e) => {
            setText(e.target.value)
            setDirty(true)
          }}
        />
        {draft?.state === "loading" ? (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
            <Loader2 className="size-3 animate-spin motion-reduce:animate-none" aria-hidden />
            Claude is drafting the notes from the task&apos;s changes…
          </p>
        ) : draft?.state === "ready" && !dirty ? (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Sparkles className="size-3" aria-hidden />
            Drafted by Claude. Check it, edit it, then save.
          </p>
        ) : draft?.state === "error" ? (
          <p className="text-xs text-muted-foreground">{draft.error}</p>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button onClick={save} disabled={pending || !value.trim()}>
          Save notes
        </Button>
        {canDraft && draft?.state !== "loading" ? (
          <Button
            variant="outline"
            disabled={pending}
            onClick={() => {
              setDirty(false)
              setText("")
              forgetDraft(period.id)
              requestDraft(period.id)
            }}
          >
            <Sparkles />
            {draft ? "Draft again" : "Draft with Claude"}
          </Button>
        ) : null}
      </div>
    </section>
  )
}
