import { createHash } from "node:crypto"

import {
  claudeEventSchema,
  MAX_EVENT_BYTES,
  stripRemoteCredentials,
  TOKEN_PATTERN,
} from "@/features/claude/schemas"
import { createAnonClient } from "@/lib/supabase/anon"

/**
 * Claude Code tracking (Plan P15.2; docs/SECURITY.md §10). The hook on the owner's computer posts
 * one small event per session start, prompt, stop and end. The bearer token is hashed here and
 * checked inside record_claude_event; neither the token nor the body is ever logged. Answers 204
 * with no body (the hook ignores it either way).
 */

const empty = (status: number) => new Response(null, { status })

const STATUS_BY_HINT: Record<string, number> = {
  bad_token: 401,
  rate_limited: 429,
  bad_event: 400,
}

export async function POST(request: Request) {
  const token = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1]
  if (!token || !TOKEN_PATTERN.test(token)) return empty(401)

  if (Number(request.headers.get("content-length") ?? 0) > MAX_EVENT_BYTES) return empty(413)
  const text = await request.text()
  if (text.length > MAX_EVENT_BYTES) return empty(413)

  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    return empty(400)
  }
  const parsed = claudeEventSchema.safeParse(body)
  if (!parsed.success) return empty(400)
  const e = parsed.data

  const { error } = await createAnonClient().rpc("record_claude_event", {
    p_token_hash: createHash("sha256").update(token).digest("hex"),
    p_session: e.session_id,
    p_kind: e.event,
    p_cwd: e.cwd,
    p_remote: stripRemoteCredentials(e.git_remote),
    p_branch: e.branch || null,
  })
  if (error) {
    const status = (error.hint && STATUS_BY_HINT[error.hint]) || 500
    if (status === 500) console.error("[claude-events] record failed", { code: error.code })
    return empty(status)
  }
  return empty(204)
}
