"use client"

import * as React from "react"
import { Copy, Loader2, Save, Sparkles } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { offlineResult, whenOnline } from "@/lib/offline/guard"
import { draftSummary, saveSummary } from "../actions"
import { copyText } from "./copy-text"

/**
 * The client update (Plan P18.3): Claude writes the points from the period's facts when the owner
 * clicks (docs/SECURITY.md §9); the owner edits them, then copies them. "Copy & save" also keeps the
 * text in the history, so there is a record of what the client was told.
 */
export function SummaryDraft({
  projectId,
  from,
  to,
  aiAvailable,
}: {
  projectId: string | null
  from: string
  to: string
  aiAvailable: boolean
}) {
  const [text, setText] = React.useState("")
  const [drafting, startDrafting] = React.useTransition()
  const [saving, startSaving] = React.useTransition()

  function write() {
    startDrafting(async () => {
      const result = await whenOnline(() => draftSummary({ projectId, from, to }), offlineResult)
      if (!result.ok) {
        toast.error(result.error)
        return
      }
      setText(result.text)
      toast.success("Summary written. Check it before sending.")
    })
  }

  async function copy() {
    const ok = await copyText(text)
    if (ok) toast.success("Copied. Paste it into your message to the client.")
    else toast.error("Couldn't copy. Select the text and copy it yourself.")
    return ok
  }

  function copyAndSave() {
    startSaving(async () => {
      await copy()
      const result = await whenOnline(
        () => saveSummary({ projectId, from, to, body: text }),
        offlineResult,
      )
      if (!result.ok) {
        toast.error(result.error)
        return
      }
      toast.success("Saved to your summaries.")
    })
  }

  return (
    <section aria-labelledby="draft-heading" className="flex flex-col gap-3 rounded-lg border p-4">
      <div className="flex flex-col gap-0.5">
        <h2 id="draft-heading" className="text-base font-semibold">
          Client update
        </h2>
        <p className="text-sm text-muted-foreground">
          {aiAvailable
            ? "Claude turns the work above into short points: fixed, added, improved and in progress. Only titles, statuses, labels and your focus notes are sent; never descriptions or comments."
            : "Claude isn't set up, so write the update yourself."}
        </p>
      </div>
      {aiAvailable ? (
        <Button className="w-fit" onClick={write} disabled={drafting || saving}>
          {drafting ? (
            <Loader2 className="animate-spin motion-reduce:animate-none" />
          ) : (
            <Sparkles />
          )}
          {text ? "Write again" : "Write summary with Claude"}
        </Button>
      ) : null}
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="summary-text">Summary</Label>
        <Textarea
          id="summary-text"
          value={text}
          maxLength={20000}
          className="min-h-64 font-mono text-sm"
          placeholder={
            drafting
              ? "Claude is writing the summary…"
              : "The points appear here; edit them freely."
          }
          onChange={(e) => setText(e.target.value)}
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button onClick={copyAndSave} disabled={!text.trim() || saving || drafting}>
          <Save />
          Copy &amp; save
        </Button>
        <Button
          variant="outline"
          onClick={() => void copy()}
          disabled={!text.trim() || saving || drafting}
        >
          <Copy />
          Copy only
        </Button>
      </div>
    </section>
  )
}
