/** What Settings → Claude Code tracking shows to copy (Plan P15.3). Pure, no secrets. */

export const HOOK_COMMAND = 'node "$HOME/.claude/hooks/devworkspace-hook.mjs"'

/** The hooks block for ~/.claude/settings.json: three events in the background, SessionEnd briefly. */
export const HOOKS_JSON = JSON.stringify(
  {
    hooks: {
      SessionStart: [{ hooks: [{ type: "command", command: HOOK_COMMAND, async: true }] }],
      UserPromptSubmit: [{ hooks: [{ type: "command", command: HOOK_COMMAND, async: true }] }],
      Stop: [{ hooks: [{ type: "command", command: HOOK_COMMAND, async: true }] }],
      // Background hooks can be cut off when Claude Code exits, so this one waits up to 3 s.
      SessionEnd: [{ hooks: [{ type: "command", command: HOOK_COMMAND, timeout: 3 }] }],
    },
  },
  null,
  2,
)

export function installCommand(siteUrl: string) {
  const scriptUrl = new URL("/claude/devworkspace-hook.mjs", siteUrl).toString()
  return `mkdir -p ~/.claude/hooks && curl -fsSL ${scriptUrl} -o ~/.claude/hooks/devworkspace-hook.mjs`
}

export function configFile(siteUrl: string, token: string | null) {
  return JSON.stringify({ url: siteUrl, token: token ?? "dwt_…your token…" }, null, 2)
}
