"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { ArrowLeft, Eye, Loader2, Merge, Pencil, Plus, Sparkles, X } from "lucide-react"
import { toast } from "sonner"

import { TaskStatusBadge } from "@/components/shared/domain-badges"
import { Markdown } from "@/components/shared/markdown"
import { Button } from "@/components/ui/button"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { FormMessage } from "@/features/auth/components/form-message"
import { PRIORITIES, PRIORITY_META, type TaskStatus } from "@/lib/constants/domain"
import { offlineResult, whenOnline } from "@/lib/offline/guard"
import { draftMergedTask, mergeTasks } from "../merge/actions"
import { MAX_MERGE, type MergeDraft } from "../merge/schemas"

type Chosen = { id: string; title: string; status: TaskStatus; created_at: string }
type Option = { id: string; title: string; status: TaskStatus }

/** Furthest along first, then the oldest: the default main task (same rule as the server). */
const STATUS_ORDER: Record<TaskStatus, number> = {
  in_progress: 0,
  review: 1,
  blocked: 2,
  ready: 3,
  inbox: 4,
  done: 5,
}
function defaultMain(tasks: Chosen[]) {
  return [...tasks].sort(
    (a, b) =>
      STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.created_at.localeCompare(b.created_at),
  )[0]?.id
}

/**
 * Merge tasks (Plan P14.3): choose the tasks and the main one, get a merged draft (Claude, or the
 * tasks' text joined when it isn't set up), check it, merge. Nothing changes until "Merge".
 */
export function MergeTasks({
  project,
  initial,
  options,
  available,
}: {
  project: { id: string; name: string }
  initial: Chosen[]
  options: Option[]
  available: boolean
}) {
  const router = useRouter()
  const [chosen, setChosen] = React.useState<Chosen[]>(initial)
  const [mainId, setMainId] = React.useState(() => defaultMain(initial) ?? "")
  // The default main task follows the list until the owner picks one themselves.
  const [mainPicked, setMainPicked] = React.useState(false)
  const [draft, setDraft] = React.useState<(MergeDraft & { usedClaude: boolean }) | null>(null)
  const [editing, setEditing] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [drafting, startDrafting] = React.useTransition()
  const [merging, startMerging] = React.useTransition()

  const others = chosen.filter((t) => t.id !== mainId)
  const main = chosen.find((t) => t.id === mainId)
  const addable = options.filter((o) => !chosen.some((c) => c.id === o.id))

  function add(id: string) {
    const o = options.find((x) => x.id === id)
    if (!o || chosen.length >= MAX_MERGE) return
    // Added tasks are open ones from the list, so "now" is only used to order them last.
    const next = [...chosen, { ...o, created_at: new Date().toISOString() }]
    setChosen(next)
    if (!mainPicked) setMainId(defaultMain(next) ?? "")
  }

  function remove(id: string) {
    const next = chosen.filter((t) => t.id !== id)
    setChosen(next)
    if (id === mainId || !mainPicked) {
      setMainId(defaultMain(next) ?? "")
      if (id === mainId) setMainPicked(false)
    }
  }

  function write() {
    setError(null)
    startDrafting(async () => {
      const r = await whenOnline(
        () => draftMergedTask({ ids: chosen.map((t) => t.id), mainId }),
        offlineResult,
      )
      if (!r.ok) {
        setError(r.error)
        return
      }
      setMainId(r.mainId)
      setDraft({ ...r.draft, usedClaude: r.usedClaude })
      setEditing(false)
    })
  }

  function merge() {
    if (!draft) return
    setError(null)
    startMerging(async () => {
      const r = await whenOnline(
        () =>
          mergeTasks({
            mainId,
            otherIds: others.map((t) => t.id),
            title: draft.title,
            description: draft.description,
            priority: draft.priority,
            due_date: draft.due_date,
            next_action: draft.next_action,
          }),
        offlineResult,
      )
      if (!r.ok) {
        setError(r.error)
        return
      }
      toast.success(`Merged ${r.merged + 1} tasks`)
      router.push(`/tasks/${r.taskId}`)
    })
  }

  if (!draft) {
    return (
      <section aria-labelledby="merge-choose" className="flex max-w-3xl flex-col gap-4">
        <div className="flex flex-col gap-0.5">
          <h2 id="merge-choose" className="text-base font-semibold">
            Tasks to merge in {project.name}
          </h2>
          <p className="text-sm text-muted-foreground">
            The main task becomes the merged task and keeps its history; the others are archived and
            point to it.
          </p>
        </div>

        <fieldset className="flex flex-col gap-2">
          <legend className="sr-only">Main task</legend>
          <ul className="flex flex-col divide-y rounded-lg border">
            {chosen.map((t) => (
              <li key={t.id} className="flex items-center gap-3 px-3 py-2.5">
                <input
                  type="radio"
                  name="main-task"
                  id={`main-${t.id}`}
                  checked={t.id === mainId}
                  onChange={() => {
                    setMainId(t.id)
                    setMainPicked(true)
                  }}
                  className="size-4 accent-primary"
                />
                <label htmlFor={`main-${t.id}`} className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="truncate text-sm font-medium">{t.title}</span>
                  <span className="flex items-center gap-2 text-xs text-muted-foreground">
                    <TaskStatusBadge status={t.status} />
                    {t.id === mainId ? "Main task" : "Will be archived"}
                  </span>
                </label>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`Remove ${t.title}`}
                  onClick={() => remove(t.id)}
                >
                  <X />
                </Button>
              </li>
            ))}
          </ul>
        </fieldset>

        {addable.length && chosen.length < MAX_MERGE ? (
          <Field className="sm:max-w-md">
            <FieldLabel htmlFor="merge-add">Add a task</FieldLabel>
            <Select value="" onValueChange={add}>
              <SelectTrigger id="merge-add" className="w-full">
                <SelectValue placeholder="Choose another task from this project" />
              </SelectTrigger>
              <SelectContent>
                {addable.map((o) => (
                  <SelectItem key={o.id} value={o.id}>
                    {o.title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        ) : null}

        <p className="text-sm text-muted-foreground">
          {available
            ? "Claude (Anthropic) reads these tasks' headings and descriptions to write one combined task. Nothing changes until you confirm."
            : "Claude isn't set up, so the merged task will start with the tasks' text joined together for you to edit."}
        </p>
        {error ? <FormMessage status="error">{error}</FormMessage> : null}
        <div>
          <Button onClick={write} disabled={drafting || chosen.length < 2 || !mainId}>
            {drafting ? (
              <Loader2 className="animate-spin" aria-hidden />
            ) : available ? (
              <Sparkles />
            ) : (
              <Plus />
            )}
            {drafting ? "Writing…" : "Write merged task"}
          </Button>
        </div>
      </section>
    )
  }

  return (
    <section aria-labelledby="merge-preview" className="flex max-w-3xl flex-col gap-4">
      <div className="flex flex-col gap-0.5">
        <h2 id="merge-preview" className="text-base font-semibold">
          Merged task
        </h2>
        <p className="text-sm text-muted-foreground">
          <strong className="font-medium text-foreground">{main?.title}</strong> keeps its history
          and gets this text; {others.length} other task{others.length === 1 ? "" : "s"} will be
          archived and point to it.
          {draft.usedClaude
            ? ""
            : " Claude isn't set up, so the text is the tasks joined together."}
        </p>
      </div>

      <div className="flex flex-col gap-3 rounded-lg border p-4">
        <Field>
          <FieldLabel htmlFor="merge-title">Heading</FieldLabel>
          <Input
            id="merge-title"
            value={draft.title}
            onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            maxLength={300}
          />
        </Field>
        <div className="grid gap-3 sm:grid-cols-[9rem_10rem_1fr]">
          <Field>
            <FieldLabel htmlFor="merge-priority">Priority</FieldLabel>
            <Select
              value={draft.priority}
              onValueChange={(v) => setDraft({ ...draft, priority: v as MergeDraft["priority"] })}
            >
              <SelectTrigger id="merge-priority" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PRIORITIES.map((p) => (
                  <SelectItem key={p} value={p}>
                    {PRIORITY_META[p].label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field>
            <FieldLabel htmlFor="merge-due">Due</FieldLabel>
            <Input
              id="merge-due"
              type="date"
              value={draft.due_date}
              onChange={(e) => setDraft({ ...draft, due_date: e.target.value })}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="merge-next">Next action</FieldLabel>
            <Input
              id="merge-next"
              value={draft.next_action}
              onChange={(e) => setDraft({ ...draft, next_action: e.target.value })}
              maxLength={1000}
            />
          </Field>
        </div>
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <span id="merge-desc" className="text-sm font-medium">
              Description
            </span>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => setEditing((e) => !e)}
              aria-label={editing ? "Preview the description" : "Edit the description"}
            >
              {editing ? <Eye /> : <Pencil />}
              {editing ? "Preview" : "Edit"}
            </Button>
          </div>
          {editing ? (
            <Textarea
              aria-labelledby="merge-desc"
              value={draft.description}
              onChange={(e) => setDraft({ ...draft, description: e.target.value })}
              rows={14}
              className="max-h-[60dvh] min-h-56 font-mono text-sm"
            />
          ) : (
            <div
              role="group"
              aria-labelledby="merge-desc"
              className="max-h-96 overflow-y-auto rounded-md border bg-muted/30 p-3 text-sm"
            >
              <Markdown>{draft.description}</Markdown>
            </div>
          )}
        </div>
      </div>

      {error ? <FormMessage status="error">{error}</FormMessage> : null}

      <div className="sticky bottom-0 -mx-4 flex gap-2 border-t bg-background/95 px-4 py-3 backdrop-blur sm:static sm:mx-0 sm:border-0 sm:bg-transparent sm:p-0">
        <Button
          variant="outline"
          onClick={() => {
            setDraft(null)
            setError(null)
          }}
          disabled={merging}
        >
          <ArrowLeft />
          Back
        </Button>
        <Button onClick={merge} disabled={merging || !draft.title.trim()}>
          {merging ? <Loader2 className="animate-spin" aria-hidden /> : <Merge />}
          Merge {chosen.length} tasks
        </Button>
      </div>
    </section>
  )
}
