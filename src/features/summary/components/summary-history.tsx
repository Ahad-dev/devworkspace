"use client"

import * as React from "react"
import { Copy, Trash2 } from "lucide-react"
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
import { formatDateTime } from "@/lib/format"
import { offlineResult, whenOnline } from "@/lib/offline/guard"
import { deleteSummary } from "../actions"
import type { SavedSummary } from "../queries"
import { periodLabel } from "../utils"
import { copyText } from "./copy-text"

/** Summaries the owner saved (Plan P18.3): what each client was told, and when. */
export function SummaryHistory({
  summaries,
  timeZone,
}: {
  summaries: SavedSummary[]
  timeZone: string
}) {
  const [deleting, setDeleting] = React.useState<SavedSummary | null>(null)
  const [pending, startTransition] = React.useTransition()

  return (
    <section aria-labelledby="history-heading" className="flex flex-col gap-3">
      <h2 id="history-heading" className="text-base font-semibold">
        Saved summaries
      </h2>
      {summaries.length === 0 ? (
        <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
          None yet. &quot;Copy &amp; save&quot; keeps a summary here.
        </p>
      ) : (
        <ul className="flex flex-col divide-y rounded-lg border">
          {summaries.map((s) => {
            const label = periodLabel({ from: s.period_from, to: s.period_to })
            return (
              <li key={s.id} className="flex flex-col gap-2 px-3 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm">
                    <span className="font-medium">{s.project?.name ?? "All projects"}</span>
                    <span className="text-muted-foreground">
                      {" "}
                      · {label} · saved {formatDateTime(s.created_at, timeZone)}
                    </span>
                  </p>
                  <div className="flex gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Copy the summary for ${label}`}
                      onClick={async () =>
                        (await copyText(s.body))
                          ? toast.success("Copied.")
                          : toast.error("Couldn't copy.")
                      }
                    >
                      <Copy />
                      Copy
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Delete the summary for ${label}`}
                      onClick={() => setDeleting(s)}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                </div>
                <details className="group text-sm">
                  <summary className="cursor-pointer text-muted-foreground select-none">
                    <span className="line-clamp-2 inline whitespace-pre-wrap group-open:hidden">
                      {s.body.split("\n").filter(Boolean).slice(0, 3).join(" · ")}
                    </span>
                    <span className="hidden group-open:inline">Hide</span>
                  </summary>
                  <pre className="mt-2 font-sans whitespace-pre-wrap">{s.body}</pre>
                </details>
              </li>
            )
          })}
        </ul>
      )}

      <AlertDialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this summary?</AlertDialogTitle>
            <AlertDialogDescription>
              It&apos;s removed from your history. Messages you already sent aren&apos;t affected.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction
              disabled={pending}
              onClick={() =>
                deleting &&
                startTransition(async () => {
                  const result = await whenOnline(
                    () => deleteSummary({ id: deleting.id }),
                    offlineResult,
                  )
                  if (!result.ok) toast.error(result.error)
                  else toast.success("Summary deleted.")
                  setDeleting(null)
                })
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
