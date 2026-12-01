-- Phase 16 (Plan P16.1): live updates for Claude Code tracking.
--
-- Overview's "Working on now" and the Time page subscribe to changes of the signed-in owner's
-- claude_sessions rows and refresh. Every hook event (start, prompt, stop, end) updates the session
-- row, so this one table is enough. Realtime checks the table's RLS policies on every change message,
-- so a subscriber only ever receives their own rows. The rows hold no secrets (folder, git remote
-- without credentials, branch, timestamps). claude_events, claude_folders and api_tokens are not
-- published.

alter publication supabase_realtime add table public.claude_sessions;
