-- Focus timer (Plan P17.1; docs/IMPLEMENTATION_PLAN.md Phase 17).
--
-- A focus period or a break, one row each. At most one is running or paused per owner. Time left is
-- derived from the saved timestamps (started_at, paused_seconds, paused_at), never from a browser
-- timer alone, so a running timer survives reloads and shows on every device. Status and times change
-- only through the SECURITY DEFINER functions below (per-user advisory lock, like work sessions); the
-- owner may edit only the "focus on" line and the notes, and delete finished periods.

create type public.focus_kind as enum ('focus', 'short_break', 'long_break');
create type public.focus_status as enum ('running', 'paused', 'completed', 'cancelled');

create table public.focus_periods (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  task_id uuid,
  project_id uuid,
  kind public.focus_kind not null,
  status public.focus_status not null default 'running',
  -- Position in the set: "Focus 2 of 4"; breaks carry the number of the focus period before them.
  cycle smallint not null default 1 check (cycle between 1 and 12),
  planned_seconds integer not null check (planned_seconds between 60 and 7200),
  started_at timestamptz not null default clock_timestamp(),
  paused_at timestamptz,
  paused_seconds integer not null default 0 check (paused_seconds >= 0),
  ended_at timestamptz,
  -- Set when a period ends: the focused time counted for stats (0 for breaks and cancelled periods).
  focused_seconds integer check (focused_seconds is null or focused_seconds between 0 and 7200),
  task_status_at_start public.task_status,
  intention text check (intention is null or char_length(intention) between 1 and 300),
  notes text check (notes is null or char_length(notes) between 1 and 2000),
  created_at timestamptz not null default now(),
  constraint focus_periods_ended_when_finished
    check ((status in ('completed', 'cancelled')) = (ended_at is not null)),
  constraint focus_periods_paused_when_paused check ((status = 'paused') = (paused_at is not null)),
  constraint focus_periods_task_only_for_focus check (kind = 'focus' or task_id is null),
  constraint focus_periods_task_owner_fkey foreign key (task_id, owner_id)
    references public.tasks (id, owner_id) on delete set null (task_id),
  constraint focus_periods_project_owner_fkey foreign key (project_id, owner_id)
    references public.projects (id, owner_id) on delete set null (project_id)
);

comment on table public.focus_periods is
  'Focus timer periods and breaks. Changed only by the *_focus_period functions; owners edit intention and notes.';

create unique index focus_periods_one_current_per_owner
  on public.focus_periods (owner_id) where status in ('running', 'paused');
create index focus_periods_owner_started_idx on public.focus_periods (owner_id, started_at desc);
create index focus_periods_task_idx on public.focus_periods (task_id) where task_id is not null;
create index focus_periods_project_idx on public.focus_periods (project_id) where project_id is not null;

alter table public.focus_periods enable row level security;
create policy "focus_periods: owner reads" on public.focus_periods
  for select to authenticated using ((select auth.uid()) = owner_id);
create policy "focus_periods: owner edits notes" on public.focus_periods
  for update to authenticated using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);
create policy "focus_periods: owner deletes finished" on public.focus_periods
  for delete to authenticated
  using ((select auth.uid()) = owner_id and status in ('completed', 'cancelled'));

revoke all on table public.focus_periods from anon, authenticated;
grant select, delete on table public.focus_periods to authenticated;
grant update (intention, notes) on table public.focus_periods to authenticated;

------------------------------------------------------------------------------
-- Internal: per-user lock + signed-in check
------------------------------------------------------------------------------
create or replace function private.focus_lock()
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'Sign in first' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('focus:' || v_uid::text, 0));
  return v_uid;
end;
$$;

revoke all on function private.focus_lock() from public, anon, authenticated;

------------------------------------------------------------------------------
-- Internal: insert a new running period (used by start and by finish's auto-start)
------------------------------------------------------------------------------
create or replace function private.focus_insert(
  p_owner uuid,
  p_kind public.focus_kind,
  p_planned_seconds integer,
  p_cycle integer,
  p_task_id uuid,
  p_intention text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_task record;
  v_project uuid;
  v_status public.task_status;
  v_id uuid;
begin
  if p_kind = 'focus' and p_task_id is not null then
    select t.project_id, t.status, t.archived_at into v_task
      from public.tasks t where t.id = p_task_id and t.owner_id = p_owner;
    if not found then
      raise exception 'Task not found' using errcode = 'P0002', hint = 'task_not_found';
    end if;
    if v_task.archived_at is not null then
      raise exception 'Restore the task before focusing on it' using errcode = 'P0001', hint = 'task_archived';
    end if;
    v_project := v_task.project_id;
    v_status := v_task.status;
  end if;

  insert into public.focus_periods
    (owner_id, kind, planned_seconds, cycle, task_id, project_id, task_status_at_start, intention)
  values (
    p_owner, p_kind, p_planned_seconds, coalesce(p_cycle, 1),
    case when p_kind = 'focus' then p_task_id end,
    v_project, v_status,
    case when p_kind = 'focus' then nullif(btrim(p_intention), '') end
  )
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function private.focus_insert(uuid, public.focus_kind, integer, integer, uuid, text)
  from public, anon, authenticated;

------------------------------------------------------------------------------
-- start_focus_period
------------------------------------------------------------------------------
create or replace function public.start_focus_period(
  p_kind public.focus_kind,
  p_planned_seconds integer,
  p_cycle integer default 1,
  p_task_id uuid default null,
  p_intention text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.focus_lock();
  v_current uuid;
begin
  select f.id into v_current from public.focus_periods f
   where f.owner_id = v_uid and f.status in ('running', 'paused');
  if found then
    raise exception 'A focus timer is already running'
      using errcode = 'P0001', hint = 'focus_running', detail = v_current::text;
  end if;
  return private.focus_insert(v_uid, p_kind, p_planned_seconds, p_cycle, p_task_id, p_intention);
end;
$$;

------------------------------------------------------------------------------
-- pause_focus_period / resume_focus_period
------------------------------------------------------------------------------
create or replace function public.pause_focus_period(p_period_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.focus_lock();
begin
  update public.focus_periods
     set status = 'paused', paused_at = clock_timestamp()
   where id = p_period_id and owner_id = v_uid and status = 'running';
  if not found then
    raise exception 'This timer is not running' using errcode = 'P0001', hint = 'focus_not_running';
  end if;
end;
$$;

create or replace function public.resume_focus_period(p_period_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.focus_lock();
begin
  update public.focus_periods
     set status = 'running',
         paused_seconds = paused_seconds
           + greatest(0, floor(extract(epoch from clock_timestamp() - paused_at)))::integer,
         paused_at = null
   where id = p_period_id and owner_id = v_uid and status = 'paused';
  if not found then
    raise exception 'This timer is not paused' using errcode = 'P0001', hint = 'focus_not_paused';
  end if;
end;
$$;

------------------------------------------------------------------------------
-- finish_focus_period: end the current period ('completed' counts the focused time, at most the
-- planned length; 'cancelled' counts nothing) and optionally start the next one in the same
-- transaction. Idempotent: a second call (another tab) returns finished = false.
------------------------------------------------------------------------------
create or replace function public.finish_focus_period(
  p_period_id uuid,
  p_outcome text,
  p_next jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := private.focus_lock();
  v_p public.focus_periods;
  v_now timestamptz := clock_timestamp();
  v_stop timestamptz;
  v_planned_end timestamptz;
  v_active integer;
  v_counted integer := 0;
  v_ended timestamptz;
  v_title text;
  v_next uuid;
begin
  if p_outcome not in ('completed', 'cancelled') then
    raise exception 'Unknown outcome' using errcode = '22023', hint = 'bad_outcome';
  end if;

  select * into v_p from public.focus_periods f
   where f.id = p_period_id and f.owner_id = v_uid
   for update;
  if not found then
    raise exception 'Timer not found' using errcode = 'P0002', hint = 'focus_not_found';
  end if;

  if v_p.status in ('completed', 'cancelled') then
    select f.id into v_next from public.focus_periods f
     where f.owner_id = v_uid and f.status in ('running', 'paused');
    return jsonb_build_object('finished', false, 'next_id', v_next);
  end if;

  -- Time stops at the pause, if paused; a period never runs past its planned end.
  v_stop := coalesce(v_p.paused_at, v_now);
  v_planned_end := v_p.started_at + make_interval(secs => v_p.paused_seconds + v_p.planned_seconds);
  v_active := greatest(0, floor(extract(epoch from v_stop - v_p.started_at))::integer - v_p.paused_seconds);

  if p_outcome = 'completed' then
    v_ended := least(v_stop, v_planned_end);
    if v_p.kind = 'focus' then
      v_counted := least(v_active, v_p.planned_seconds);
    end if;
  else
    v_ended := v_stop;
  end if;

  update public.focus_periods
     set status = p_outcome::public.focus_status,
         ended_at = greatest(v_ended, v_p.started_at),
         paused_at = null,
         focused_seconds = v_counted
   where id = v_p.id;

  if v_p.kind = 'focus' and p_outcome = 'completed' and v_p.task_id is not null and v_counted >= 60 then
    select t.title into v_title from public.tasks t where t.id = v_p.task_id;
    perform private.record_activity(v_uid, v_p.project_id, v_p.task_id, 'task.focused',
      'Focused ' || (v_counted / 60) || ' min on ' || coalesce(v_title, 'a task'),
      jsonb_build_object('minutes', v_counted / 60, 'period_id', v_p.id));
  end if;

  if p_next is not null then
    v_next := private.focus_insert(
      v_uid,
      (p_next ->> 'kind')::public.focus_kind,
      (p_next ->> 'planned_seconds')::integer,
      coalesce((p_next ->> 'cycle')::integer, 1),
      nullif(p_next ->> 'task_id', '')::uuid,
      p_next ->> 'intention'
    );
  end if;

  return jsonb_build_object('finished', true, 'next_id', v_next);
end;
$$;

------------------------------------------------------------------------------
-- Execute grants: signed-in users only.
------------------------------------------------------------------------------
revoke all on function public.start_focus_period(public.focus_kind, integer, integer, uuid, text) from public, anon;
revoke all on function public.pause_focus_period(uuid) from public, anon;
revoke all on function public.resume_focus_period(uuid) from public, anon;
revoke all on function public.finish_focus_period(uuid, text, jsonb) from public, anon;

grant execute on function public.start_focus_period(public.focus_kind, integer, integer, uuid, text) to authenticated;
grant execute on function public.pause_focus_period(uuid) to authenticated;
grant execute on function public.resume_focus_period(uuid) to authenticated;
grant execute on function public.finish_focus_period(uuid, text, jsonb) to authenticated;
