"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { ArrowLeft, ClipboardPaste, Eye, KeyRound, ListPlus, Loader2, Pencil } from "lucide-react"
import { toast } from "sonner"

import { Markdown } from "@/components/shared/markdown"
import { Button, buttonVariants } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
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
import { PRIORITIES, PRIORITY_META } from "@/lib/constants/domain"
import { offlineResult, whenOnline } from "@/lib/offline/guard"
import { secretMessage } from "@/lib/security/secret-guard"
import { cn } from "@/lib/utils"
import { createTasksFromDrafts, readClientMessage } from "../paste/actions"
import { MAX_PASTE, type TaskDraft } from "../paste/schemas"

type Option = { id: string; name: string }
type Draft = TaskDraft & { key: string; keep: boolean; editing: boolean }

/**
 * Paste a client's message, get draft tasks, check them, create them (Plan P13.3). Reading sends the
 * message to Claude after the secret guard; nothing is saved until "Create". docs/SECURITY.md §9.
 * Each draft has its own project, suggested by Claude, plus "Project for all" (Plan P19.3).
 */
export function PasteFromClient({
  projects,
  available,
}: {
  projects: Option[]
  available: boolean
}) {
  const router = useRouter()
  const [text, setText] = React.useState("")
  const [drafts, setDrafts] = React.useState<Draft[] | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [reading, startReading] = React.useTransition()
  const [creating, startCreating] = React.useTransition()

  // The same guard the server runs: a key or token in the message is caught before it is sent.
  const secret = React.useMemo(() => secretMessage(text), [text])

  if (!available) {
    return (
      <div className="flex max-w-3xl flex-col gap-2 rounded-lg border border-dashed p-4 text-sm">
        <p className="flex items-center gap-2 font-medium">
          <KeyRound className="size-4 text-muted-foreground" aria-hidden />
          Not set up yet
        </p>
        <p className="text-muted-foreground">
          Reading client messages uses the Claude API. Add an <code>ANTHROPIC_API_KEY</code>{" "}
          environment variable on Vercel (mark it Sensitive), redeploy, and this page will work.
        </p>
      </div>
    )
  }

  if (projects.length === 0) {
    return (
      <div className="flex max-w-3xl flex-col items-start gap-3 rounded-lg border border-dashed p-4 text-sm">
        <p className="text-muted-foreground">Tasks belong to a project. Create one first.</p>
        <Link href="/projects" className={buttonVariants({ size: "sm" })}>
          Go to projects
        </Link>
      </div>
    )
  }

  function read() {
    setError(null)
    startReading(async () => {
      const r = await whenOnline(() => readClientMessage({ text }), offlineResult)
      if (!r.ok) {
        setError(r.error)
        return
      }
      const stamp = Date.now()
      setDrafts(
        r.drafts.map((d, i) => ({ ...d, key: `${stamp}-${i}`, keep: true, editing: false })),
      )
    })
  }

  function update(key: string, patch: Partial<Draft>) {
    setDrafts((ds) => ds?.map((d) => (d.key === key ? { ...d, ...patch } : d)) ?? null)
  }

  const kept = drafts?.filter((d) => d.keep) ?? []
  const missingProject = kept.some((d) => !d.project_id)
  // "Project for all" shows the project when every draft shares one.
  const shared = drafts?.every((d) => d.project_id && d.project_id === drafts[0]?.project_id)
    ? (drafts[0]?.project_id ?? "")
    : ""

  function setAll(id: string) {
    setDrafts((ds) => ds?.map((d) => ({ ...d, project_id: id })) ?? null)
  }

  function create() {
    setError(null)
    startCreating(async () => {
      const r = await whenOnline(
        () =>
          createTasksFromDrafts({
            tasks: kept.map((d) => ({
              project_id: d.project_id,
              title: d.title,
              description: d.description,
              priority: d.priority,
              due_date: d.due_date,
              next_action: d.next_action,
            })),
          }),
        offlineResult,
      )
      if (!r.ok) {
        setError(r.error)
        return
      }
      const many = r.projectIds.length > 1
      toast.success(
        `Created ${r.count} task${r.count === 1 ? "" : "s"} in Inbox${many ? ` across ${r.projectIds.length} projects` : ""}`,
      )
      router.push(many ? "/my-work?view=inbox" : `/projects/${r.projectIds[0]}/tasks`)
    })
  }

  if (!drafts) {
    const tooLong = text.length > MAX_PASTE
    return (
      <section className="flex max-w-3xl flex-col gap-4" aria-label="Paste the message">
        <Field data-invalid={Boolean(secret) || tooLong}>
          <FieldLabel htmlFor="paste-text">Client&apos;s message</FieldLabel>
          <Textarea
            id="paste-text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={12}
            // The shared Textarea grows with its content; keep room to paste into.
            className="max-h-[60dvh] min-h-56"
            autoFocus
            maxLength={MAX_PASTE}
            placeholder="Paste the email, WhatsApp or chat message here…"
            aria-invalid={Boolean(secret) || tooLong}
            aria-describedby="paste-help"
          />
          <FieldDescription id="paste-help" className="flex flex-wrap justify-between gap-2">
            <span>
              Claude (Anthropic) reads it to draft tasks. Passwords and keys are never sent, and
              nothing is saved until you check the drafts.
            </span>
            <span className="tabular-nums">
              {text.length.toLocaleString("en")} / {MAX_PASTE.toLocaleString("en")}
            </span>
          </FieldDescription>
          {secret ? <FieldError errors={[{ message: `${secret} Remove it first.` }]} /> : null}
        </Field>
        {error ? <FormMessage status="error">{error}</FormMessage> : null}
        <div>
          <Button onClick={read} disabled={reading || !text.trim() || Boolean(secret) || tooLong}>
            {reading ? <Loader2 className="animate-spin" aria-hidden /> : <ClipboardPaste />}
            {reading ? "Reading…" : "Read message"}
          </Button>
        </div>
      </section>
    )
  }

  return (
    <section aria-labelledby="drafts-heading" className="flex max-w-3xl flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <h2 id="drafts-heading" className="text-base font-semibold">
            {drafts.length} draft task{drafts.length === 1 ? "" : "s"}
          </h2>
          <p className="text-sm text-muted-foreground">
            Check them, untick any you don&apos;t want, then create them.
          </p>
        </div>
        <Field className="w-full sm:w-64">
          <FieldLabel htmlFor="paste-project">Project for all</FieldLabel>
          <Select value={shared} onValueChange={setAll}>
            <SelectTrigger id="paste-project" className="w-full">
              <SelectValue placeholder="Different projects" />
            </SelectTrigger>
            <SelectContent>
              {projects.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {p.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      </div>

      <ol className="flex flex-col gap-3">
        {drafts.map((d, i) => (
          <li
            key={d.key}
            aria-label={`Draft ${i + 1}`}
            className={cn(
              "flex items-start gap-3 rounded-lg border p-4 transition-opacity",
              !d.keep && "opacity-60",
            )}
          >
            <Checkbox
              id={`keep-${d.key}`}
              checked={d.keep}
              onCheckedChange={(v) => update(d.key, { keep: v === true })}
              aria-label={`Create draft ${i + 1}`}
              className="mt-8"
            />
            <div className="flex min-w-0 flex-1 flex-col gap-3">
              <div className="grid gap-3 sm:grid-cols-[1fr_14rem]">
                <Field>
                  <FieldLabel htmlFor={`title-${d.key}`}>Heading</FieldLabel>
                  <Input
                    id={`title-${d.key}`}
                    value={d.title}
                    onChange={(e) => update(d.key, { title: e.target.value })}
                    maxLength={300}
                  />
                </Field>
                <Field data-invalid={d.keep && !d.project_id}>
                  <FieldLabel htmlFor={`project-${d.key}`}>Project</FieldLabel>
                  <Select
                    value={d.project_id}
                    onValueChange={(v) => update(d.key, { project_id: v })}
                  >
                    <SelectTrigger
                      id={`project-${d.key}`}
                      className="w-full"
                      aria-invalid={d.keep && !d.project_id}
                    >
                      <SelectValue placeholder="Choose a project" />
                    </SelectTrigger>
                    <SelectContent>
                      {projects.map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          {p.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              </div>
              <div className="grid gap-3 sm:grid-cols-[9rem_10rem_1fr]">
                <Field>
                  <FieldLabel htmlFor={`priority-${d.key}`}>Priority</FieldLabel>
                  <Select
                    value={d.priority}
                    onValueChange={(v) => update(d.key, { priority: v as Draft["priority"] })}
                  >
                    <SelectTrigger id={`priority-${d.key}`} className="w-full">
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
                  <FieldLabel htmlFor={`due-${d.key}`}>Due</FieldLabel>
                  <Input
                    id={`due-${d.key}`}
                    type="date"
                    value={d.due_date}
                    onChange={(e) => update(d.key, { due_date: e.target.value })}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor={`next-${d.key}`}>Next action</FieldLabel>
                  <Input
                    id={`next-${d.key}`}
                    value={d.next_action}
                    onChange={(e) => update(d.key, { next_action: e.target.value })}
                    maxLength={1000}
                  />
                </Field>
              </div>
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span id={`desc-${d.key}`} className="text-sm font-medium">
                    Description
                  </span>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => update(d.key, { editing: !d.editing })}
                    aria-label={`${d.editing ? "Preview" : "Edit"} the description of draft ${i + 1}`}
                  >
                    {d.editing ? <Eye /> : <Pencil />}
                    {d.editing ? "Preview" : "Edit"}
                  </Button>
                </div>
                {d.editing ? (
                  <Textarea
                    aria-labelledby={`desc-${d.key}`}
                    value={d.description}
                    onChange={(e) => update(d.key, { description: e.target.value })}
                    rows={10}
                    className="max-h-[60dvh] min-h-48 font-mono text-sm"
                  />
                ) : (
                  <div
                    aria-labelledby={`desc-${d.key}`}
                    role="group"
                    className="max-h-72 overflow-y-auto rounded-md border bg-muted/30 p-3 text-sm"
                  >
                    <Markdown>{d.description}</Markdown>
                  </div>
                )}
              </div>
            </div>
          </li>
        ))}
      </ol>

      {missingProject ? (
        <p className="text-sm text-muted-foreground">Choose a project for each ticked draft.</p>
      ) : null}
      {error ? <FormMessage status="error">{error}</FormMessage> : null}

      <div className="sticky bottom-0 -mx-4 flex gap-2 border-t bg-background/95 px-4 py-3 backdrop-blur sm:static sm:mx-0 sm:border-0 sm:bg-transparent sm:p-0">
        <Button
          variant="outline"
          onClick={() => {
            setDrafts(null)
            setError(null)
          }}
          disabled={creating}
        >
          <ArrowLeft />
          Back
        </Button>
        <Button onClick={create} disabled={creating || missingProject || kept.length === 0}>
          {creating ? <Loader2 className="animate-spin" aria-hidden /> : <ListPlus />}
          Create {kept.length} task{kept.length === 1 ? "" : "s"}
        </Button>
      </div>
    </section>
  )
}
