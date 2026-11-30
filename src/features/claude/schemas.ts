import { z } from "zod"

import { secretMessage } from "@/lib/security/secret-guard"

/** Claude Code tracking (Plan P15.2; docs/SECURITY.md §10). */

export const CLAUDE_EVENT_KINDS = ["start", "prompt", "stop", "end"] as const
export type ClaudeEventKind = (typeof CLAUDE_EVENT_KINDS)[number]

/** `dwt_` + 32 random bytes in base64url (43 characters). */
export const TOKEN_PATTERN = /^dwt_[A-Za-z0-9_-]{43}$/
export const MAX_EVENT_BYTES = 8192

/** Removes "user:password@" or "token@" from a URL-style remote; scp-style "git@host:" stays. */
export function stripRemoteCredentials(remote: string | null | undefined): string | null {
  const v = remote?.trim()
  if (!v) return null
  const stripped = v.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/i, "$1")
  // Anything that still looks like a secret is dropped rather than stored.
  return secretMessage(stripped) ? null : stripped
}

/** What the hook sends: time and place only. Unknown fields are refused. */
export const claudeEventSchema = z
  .object({
    event: z.enum(CLAUDE_EVENT_KINDS),
    session_id: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .regex(/^[A-Za-z0-9._:-]+$/),
    cwd: z.string().trim().min(1).max(1000),
    git_remote: z.string().trim().max(1000).nullish(),
    branch: z.string().trim().max(255).nullish(),
  })
  .strict()

export type ClaudeEvent = z.infer<typeof claudeEventSchema>

export const tokenNameSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Name the computer this token is for")
    .max(60, "Use at most 60 characters")
    .superRefine((v, ctx) => {
      const msg = secretMessage(v)
      if (msg) ctx.addIssue({ code: "custom", message: msg })
    }),
})
