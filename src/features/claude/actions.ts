"use server"

import { createHash, randomBytes } from "node:crypto"
import { revalidatePath } from "next/cache"
import { z } from "zod"

import { requireUser } from "@/lib/auth/session"
import { createClient } from "@/lib/supabase/server"
import { tokenNameSchema } from "./schemas"

/**
 * Claude Code tracking actions (Plan P15.2; docs/SECURITY.md §10). A token is shown once and stored
 * only as its SHA-256 hash; nothing here logs it.
 */

export type ActionResult = { ok: true } | { ok: false; error: string }
export type CreateTokenResult = { ok: true; token: string } | { ok: false; error: string }

const MAX_ACTIVE_TOKENS = 10
const uuid = z.uuid()

export async function createApiToken(input: { name: string }): Promise<CreateTokenResult> {
  const parsed = tokenNameSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Name the token." }
  }
  await requireUser()
  const supabase = await createClient()
  const { count } = await supabase
    .from("api_tokens")
    .select("id", { count: "exact", head: true })
    .is("revoked_at", null)
  if ((count ?? 0) >= MAX_ACTIVE_TOKENS) {
    return { ok: false, error: `You have ${MAX_ACTIVE_TOKENS} active tokens. Revoke one first.` }
  }

  const token = `dwt_${randomBytes(32).toString("base64url")}`
  const { error } = await supabase.from("api_tokens").insert({
    name: parsed.data.name,
    token_hash: createHash("sha256").update(token).digest("hex"),
    token_prefix: token.slice(0, 8),
  })
  if (error) return { ok: false, error: "Couldn't create the token. Try again." }
  revalidatePath("/settings")
  return { ok: true, token }
}

export async function revokeApiToken(input: { id: string }): Promise<ActionResult> {
  if (!uuid.safeParse(input.id).success) return { ok: false, error: "Unknown token." }
  await requireUser()
  const supabase = await createClient()
  const { data, error } = await supabase
    .from("api_tokens")
    .update({ revoked_at: new Date().toISOString() })
    .eq("id", input.id)
    .is("revoked_at", null)
    .select("id")
  if (error || !data?.length) return { ok: false, error: "Couldn't revoke the token." }
  revalidatePath("/settings")
  return { ok: true }
}

/**
 * Links an unlinked folder's session to a project, every other unlinked session from that folder
 * too, and remembers the folder for later sessions.
 */
export async function linkFolderToProject(input: {
  sessionId: string
  projectId: string
}): Promise<ActionResult> {
  if (!uuid.safeParse(input.sessionId).success || !uuid.safeParse(input.projectId).success) {
    return { ok: false, error: "Choose a project." }
  }
  await requireUser()
  const supabase = await createClient()
  const { data: s } = await supabase
    .from("claude_sessions")
    .select("folder, git_remote")
    .eq("id", input.sessionId)
    .maybeSingle()
  if (!s) return { ok: false, error: "That session no longer exists." }

  const { data: folderKey } = await supabase.rpc("normalize_folder", { p_folder: s.folder })
  const key = s.git_remote ?? folderKey
  if (!key) return { ok: false, error: "Couldn't read that folder." }

  // Remember the folder (or point it at the new project).
  const ins = await supabase
    .from("claude_folders")
    .insert({ folder_key: key, project_id: input.projectId })
  if (ins.error?.code === "23505") {
    await supabase
      .from("claude_folders")
      .update({ project_id: input.projectId })
      .eq("folder_key", key)
  } else if (ins.error) {
    return { ok: false, error: "That project isn't available." }
  }

  const same = s.git_remote ? `git_remote.eq.${s.git_remote}` : `folder.eq.${s.folder}`
  const upd = await supabase
    .from("claude_sessions")
    .update({ project_id: input.projectId })
    .is("project_id", null)
    .or(`id.eq.${input.sessionId},${same}`)
  if (upd.error) return { ok: false, error: "Couldn't link the folder." }

  revalidatePath("/dashboard")
  revalidatePath("/time")
  return { ok: true }
}
