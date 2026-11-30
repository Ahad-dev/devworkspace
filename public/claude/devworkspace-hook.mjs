#!/usr/bin/env node
// DevWorkspace: Claude Code tracking hook (Plan P15; docs/SECURITY.md §10).
//
// Claude Code runs this on SessionStart, UserPromptSubmit, Stop and SessionEnd. It tells your
// DevWorkspace which folder a Claude session is working in and when, so you can see what you're
// working on and for how long. It sends time and place only: the event, Claude's session id, the
// folder, the git remote (credentials removed) and the branch. It never reads your prompts, Claude's
// replies or transcripts. It prints nothing and always exits 0, so it can never block Claude.
//
// Settings live in ~/.claude/devworkspace.json: { "url": "https://…", "token": "dwt_…" }.
// Without that file it does nothing.

import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

const KINDS = {
  SessionStart: "start",
  UserPromptSubmit: "prompt",
  Stop: "stop",
  SessionEnd: "end",
}

function readJson(source) {
  try {
    // Windows tools (PowerShell's Set-Content -Encoding utf8, some editors) start the file with a
    // byte-order mark, which JSON.parse rejects; drop it.
    return JSON.parse(readFileSync(source, "utf8").replace(/^﻿/, ""))
  } catch {
    return null
  }
}

function git(cwd, args) {
  try {
    const out = execFileSync("git", ["-C", cwd, ...args], {
      encoding: "utf8",
      timeout: 1500,
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    })
    return out.trim() || null
  } catch {
    return null
  }
}

/** "https://user:token@host/a/b" → "https://host/a/b". scp-style "git@host:a/b" stays as it is. */
function withoutCredentials(remote) {
  return remote ? remote.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/i, "$1") : null
}

async function main() {
  const config = readJson(
    process.env.DEVWORKSPACE_CONFIG || join(homedir(), ".claude", "devworkspace.json"),
  )
  if (!config || typeof config.url !== "string" || typeof config.token !== "string") return

  // Claude Code passes the event as JSON on stdin. Only four fields are read from it.
  const input = readJson(0)
  const event = KINDS[input?.hook_event_name]
  const sessionId = typeof input?.session_id === "string" ? input.session_id : ""
  if (!event || !sessionId) return
  const cwd = typeof input.cwd === "string" && input.cwd ? input.cwd : process.cwd()

  const body = {
    event,
    session_id: sessionId,
    cwd,
    git_remote: withoutCredentials(git(cwd, ["config", "--get", "remote.origin.url"])),
    branch: git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]),
  }

  await fetch(new URL("/api/claude/events", config.url), {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${config.token}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(2500),
  })
}

main()
  .catch(() => {})
  .finally(() => process.exit(0))
