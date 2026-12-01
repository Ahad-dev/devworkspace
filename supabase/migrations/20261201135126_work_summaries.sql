-- Work summary history (Plan P18.1; docs/SECURITY.md §9).
--
-- A summary the owner copied and saved for a client: the final text they edited (never Claude's raw
-- reply), the period it covers (local dates) and the project, or null for all projects. Owners read,
-- add, edit the text of, and delete their own summaries.

create table public.work_summaries (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  project_id uuid,
  period_from date not null,
  period_to date not null,
  body text not null check (char_length(btrim(body)) between 1 and 20000),
  created_at timestamptz not null default now(),
  constraint work_summaries_period check (period_from <= period_to and period_to - period_from <= 30),
  constraint work_summaries_project_owner_fkey foreign key (project_id, owner_id)
    references public.projects (id, owner_id) on delete cascade
);

comment on table public.work_summaries is
  'Summaries of work the owner saved for clients (final edited text). project_id null = all projects.';

create index work_summaries_owner_created_idx on public.work_summaries (owner_id, created_at desc);
create index work_summaries_project_idx on public.work_summaries (project_id) where project_id is not null;

alter table public.work_summaries enable row level security;
create policy "work_summaries: owner reads" on public.work_summaries
  for select to authenticated using ((select auth.uid()) = owner_id);
create policy "work_summaries: owner adds" on public.work_summaries
  for insert to authenticated with check ((select auth.uid()) = owner_id);
create policy "work_summaries: owner edits" on public.work_summaries
  for update to authenticated using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);
create policy "work_summaries: owner deletes" on public.work_summaries
  for delete to authenticated using ((select auth.uid()) = owner_id);

revoke all on table public.work_summaries from anon, authenticated;
grant select, delete on table public.work_summaries to authenticated;
grant insert (project_id, period_from, period_to, body) on table public.work_summaries to authenticated;
grant update (body) on table public.work_summaries to authenticated;

-- Tasks finished in a period: the summary's facts and the board's "done today" filter (Plan P18.4).
create index if not exists tasks_owner_completed_idx
  on public.tasks (owner_id, completed_at) where completed_at is not null;
