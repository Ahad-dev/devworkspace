# DevWorkspace — instructions for Claude

## Source of truth

- **What to build:** `docs/DevWorkspace_Full_Product_and_Implementation_Specification.md` (the "Spec").
- **How / in what order:** `docs/IMPLEMENTATION_PLAN.md` (the "Plan"). Read the Plan's current phase before starting work.

Next.js agent rules (this Next version differs from older training data): @AGENTS.md

## Working rules

- Work phase by phase, step by step (step IDs like `P3.4`). Don't jump ahead or build post-MVP features.
- When a step meets the Plan's Definition of Done (§8), tick its checkbox and add a line to the Progress log (§11).
- Record any deviation from the Spec or Plan in the Decision log (§10) before or while making it.
- Steps marked **(U)** need the user (accounts, passwords, tokens, dashboards). Ask, don't work around them.
- Commit only when the user asks. Never push to production or run `db push` against prod without explicit approval.
- **The hosted Supabase project is also production** (owner's decision, 2026-11-20; Plan §10). Every
  `pnpm db:push` changes the live database: list the pending migrations and get the owner's OK before each push.
- Never run `supabase db reset` against the hosted project: it would wipe production. Restore drills go into a
  temporary scratch project (`docs/OPERATIONS.md` §4).
- Tests and scripts only ever touch throwaway users (`test-*@devworkspace.test`) that they create and delete;
  never the owner's account or data. One exception: `scripts/import-projects.mts`, which only the owner runs,
  signing in with their own password in their own terminal.
- Claude never asks for, types or reads the owner's password. For the import, Claude may run `--dry-run` and
  `scripts/import-rehearse.mts` (throwaway user) only.

## Stack

Next.js 16 (App Router, `src/`), React 19, TypeScript strict, Tailwind 4, shadcn/ui, RHF + Zod 4,
Supabase (hosted dev project; Auth, Postgres + RLS, Storage), Vitest, Playwright. Package manager: **pnpm**.

## Security boundaries (never violate)

- Secret values (API keys, passwords, credential-bearing URLs, private keys, tokens, `.env` contents) never appear in
  plain form in any column, form submission, log, URL, activity record, search index, offline copy or export.
- The one place they are kept is the **Accounts vault** (Phase 11, owner's decision 2026-11-27): `account_secrets.ciphertext`,
  encrypted in the owner's browser (WebCrypto). Plaintext, the master password, the recovery key and the vault key
  never reach the server. Everything else stores references and metadata only.
- Claude never asks for, types or reads the owner's vault master password or recovery key. Tests create throwaway vaults
  for throwaway users only.
- "Paste from client" (Phase 13) and "Merge tasks" (Phase 14), owner's decisions 2026-11-30, send a pasted client
  message, or the text of the tasks chosen for a merge, to Anthropic's API to draft tasks, only after the secret guard
  passes and only when the owner asks; vault data and other records never are. Drafts are saved only when the owner confirms. Pasted text and model replies are never logged.
- Focus notes (Phase 17), owner's decision 2026-12-01: when a focus period tied to a task ends and the owner's
  "Draft notes with Claude" setting is on (default on, can be turned off), the task's title, status at the start and
  now, next action, subtask titles and statuses, the task's activity summaries during the period, the owner's "focus
  on" line and that project's Claude Code session branches and minutes are sent to Anthropic's API, only after the
  secret guard passes. Never descriptions, comment text or vault data. The draft is saved only when the owner presses
  Save, and is never logged.
- Work summary (Phase 18), owner's decision 2026-12-01: when the owner clicks "Write summary", the chosen period's
  facts for one project or all of them are sent to Anthropic's API: project names, task titles, statuses and status
  changes, label names, parent task titles and the owner's focus notes, only after the secret guard passes. Never
  descriptions, comment text, next actions or vault data. The text is saved (history) only on Copy & save or Save,
  and neither the facts nor the reply are logged.
- Claude Code tracking (Phase 15): personal tokens (`dwt_…`) are stored as SHA-256 hashes only and shown once.
  Claude never asks for, types or reads the owner's token or `~/.claude/devworkspace.json`; tests use throwaway
  tokens for throwaway users. The hook sends only time and place, never prompts or replies.
- RLS on every table. Ownership comes from `auth.uid()`, never from client-supplied `owner_id`.
- The Supabase secret key (`SUPABASE_SECRET_KEY`) and the Claude API key (`ANTHROPIC_API_KEY`) are only used in
  `server-only` modules (and, for the Supabase key, test helpers). They are never in `NEXT_PUBLIC_*` vars or browser
  code, and Claude never reads or types them. `.env.local` / `.env.test.local` are gitignored. Tests never call the real
  Claude API: e2e points `ANTHROPIC_BASE_URL` at a local fake.

## Commands

Filled in as scripts are added (see `package.json`).

| Command                                                 | Purpose                                                                                                   |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `pnpm dev`                                              | Dev server on http://localhost:3000                                                                       |
| `pnpm lint` / `pnpm typecheck` / `pnpm build`           | Checks run by CI                                                                                          |
| `pnpm format` / `pnpm format:check`                     | Prettier write / check                                                                                    |
| `pnpm test`                                             | Unit tests (CI)                                                                                           |
| `pnpm test:int`                                         | Integration tests against the dev project (needs `.env.test.local`)                                       |
| `pnpm test:e2e`                                         | Playwright e2e in local Chrome (needs `.env.test.local`)                                                  |
| `pnpm test:pwa`                                         | PWA and offline tests on a production build (port 3100; needs `.env.test.local`)                          |
| `pnpm db:new <name>` / `pnpm db:push` / `pnpm db:types` | Migrations and generated types (`db:push` targets the linked dev project; pass `--yes` non-interactively) |

## Git

- Remote is HTTPS (`Ahad-dev/devworkspace`, private) and no SSH key is set up. Push with:
  `git -c credential.helper= -c 'credential.helper=!gh auth git-credential' push`
