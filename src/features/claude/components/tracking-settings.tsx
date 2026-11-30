"use client"

import * as React from "react"
import { KeyRound, Loader2, Plus } from "lucide-react"
import { toast } from "sonner"

import { CopyButton } from "@/components/shared/copy-button"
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
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { FormMessage } from "@/features/auth/components/form-message"
import { formatDateTime } from "@/lib/format"
import { offlineResult, whenOnline } from "@/lib/offline/guard"
import { createApiToken, revokeApiToken } from "../actions"
import type { ApiTokenRow } from "../queries"
import { configFile, HOOKS_JSON, installCommand } from "../setup"

function Block({ text, label }: { text: string; label: string }) {
  return (
    <div className="relative">
      {/* Scrollable, so it must be reachable by keyboard (WCAG 2.1.1). */}
      <pre
        tabIndex={0}
        aria-label={label}
        className="max-h-64 overflow-auto rounded-md border bg-muted/40 p-3 pr-11 font-mono text-xs outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        {text}
      </pre>
      <CopyButton text={text} label={`Copy ${label}`} className="absolute top-1.5 right-1.5" />
    </div>
  )
}

/**
 * Settings → Claude Code tracking (Plan P15.3; docs/SECURITY.md §10): personal tokens (shown once,
 * stored as a hash) and the three setup steps for the hook on this computer.
 */
export function TrackingSettings({
  tokens,
  siteUrl,
  timeZone,
}: {
  tokens: ApiTokenRow[]
  siteUrl: string
  timeZone: string
}) {
  const [name, setName] = React.useState("My computer")
  const [token, setToken] = React.useState<string | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [revoking, setRevoking] = React.useState<ApiTokenRow | null>(null)
  const [pending, startTransition] = React.useTransition()

  const install = installCommand(siteUrl)
  const config = configFile(siteUrl, token)

  function create() {
    setError(null)
    startTransition(async () => {
      const r = await whenOnline(() => createApiToken({ name }), offlineResult)
      if (!r.ok) setError(r.error)
      else setToken(r.token)
    })
  }

  function revoke(t: ApiTokenRow) {
    startTransition(async () => {
      const r = await whenOnline(() => revokeApiToken({ id: t.id }), offlineResult)
      if (r.ok) toast.success(`${t.name} revoked`)
      else toast.error(r.error)
      setRevoking(null)
    })
  }

  const active = tokens.filter((t) => !t.revoked_at)

  return (
    <div className="flex flex-col gap-5">
      {token ? (
        <div className="flex flex-col gap-2 rounded-lg border border-status-in-progress/40 bg-status-in-progress/5 p-3">
          <p className="text-sm font-medium">
            Token created. Copy step 2 now: it won&apos;t be shown again.
          </p>
          <Button size="sm" variant="outline" className="w-fit" onClick={() => setToken(null)}>
            I&apos;ve saved it
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-end gap-2">
            <Field className="min-w-0 flex-1 sm:max-w-xs">
              <FieldLabel htmlFor="token-name">New token for</FieldLabel>
              <Input
                id="token-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={60}
                autoComplete="off"
              />
            </Field>
            <Button onClick={create} disabled={pending || !name.trim()}>
              {pending ? <Loader2 className="animate-spin" aria-hidden /> : <Plus />}
              Create token
            </Button>
          </div>
          {error ? <FormMessage status="error">{error}</FormMessage> : null}
        </div>
      )}

      <ol className="flex flex-col gap-4 text-sm">
        <li className="flex flex-col gap-1.5">
          <span className="font-medium">1. Save the hook script</span>
          <span className="text-muted-foreground">
            In a terminal (Git Bash on Windows). It sends only time and place and never your
            prompts.
          </span>
          <Block text={install} label="the install command" />
        </li>
        <li className="flex flex-col gap-1.5">
          <span className="font-medium">
            2. Save <code>~/.claude/devworkspace.json</code>
          </span>
          <span className="text-muted-foreground">
            {token
              ? "Your new token is in it. Keep this file private."
              : "Create a token above; it fills this in."}
          </span>
          <Block text={config} label="devworkspace.json" />
        </li>
        <li className="flex flex-col gap-1.5">
          <span className="font-medium">
            3. Add the hooks to <code>~/.claude/settings.json</code>
          </span>
          <span className="text-muted-foreground">
            If the file already has a <code>hooks</code> section, add these entries to it. Then open
            Claude Code in a project folder: it shows up under Working on now.
          </span>
          <Block text={HOOKS_JSON} label="the hooks block" />
        </li>
      </ol>

      {tokens.length ? (
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">Tokens ({active.length} active)</h3>
          <ul className="flex flex-col divide-y rounded-lg border text-sm">
            {tokens.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                <KeyRound className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-medium">
                    {t.name}{" "}
                    <code className="text-xs font-normal text-muted-foreground">
                      {t.token_prefix}…
                    </code>
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {t.revoked_at
                      ? `Revoked ${formatDateTime(t.revoked_at, timeZone)}`
                      : t.last_used_at
                        ? `Last used ${formatDateTime(t.last_used_at, timeZone)}`
                        : "Never used"}
                  </span>
                </div>
                {t.revoked_at ? null : (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setRevoking(t)}
                    aria-label={`Revoke ${t.name}`}
                  >
                    Revoke
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <AlertDialog open={revoking !== null} onOpenChange={(o) => !o && setRevoking(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke {revoking?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Claude Code on that computer stops reporting. Tracked time stays. Create a new token
              to start again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={pending}
              onClick={(e) => {
                e.preventDefault()
                if (revoking) revoke(revoking)
              }}
            >
              Revoke
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
