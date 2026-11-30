-- M34 Claude Code tracking (Plan P15.1; docs/SECURITY.md §10; decision log 2026-11-30)
--
-- A hook on the owner's computer reports when each Claude Code session starts, is busy and ends,
-- and in which folder (time and place only). POST /api/claude/events hashes the bearer token and
-- calls record_claude_event with the publishable key; that SECURITY DEFINER function finds the owner
-- by the token's hash. Tokens are stored as SHA-256 hashes only.
--
-- Errors carry a stable hint the route maps to a status: bad_token (401), rate_limited (429),
-- bad_event (400).

------------------------------------------------------------------------------
-- Personal API tokens (hash only)
------------------------------------------------------------------------------
create table public.api_tokens (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  token_prefix text not null check (token_prefix ~ '^dwt_[A-Za-z0-9_-]{4,8}$'),
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

create index api_tokens_owner_idx on public.api_tokens (owner_id);

alter table public.api_tokens enable row level security;
create policy "api_tokens: owner reads" on public.api_tokens
  for select to authenticated using ((select auth.uid()) = owner_id);
create policy "api_tokens: owner inserts" on public.api_tokens
  for insert to authenticated with check ((select auth.uid()) = owner_id);
create policy "api_tokens: owner updates" on public.api_tokens
  for update to authenticated using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);
create policy "api_tokens: owner deletes" on public.api_tokens
  for delete to authenticated using ((select auth.uid()) = owner_id);

revoke all on table public.api_tokens from anon, authenticated;
-- Everything except the hash.
grant select (id, owner_id, name, token_prefix, created_at, last_used_at, revoked_at)
  on table public.api_tokens to authenticated;
grant insert (name, token_hash, token_prefix) on table public.api_tokens to authenticated;
grant update (revoked_at) on table public.api_tokens to authenticated;
grant delete on table public.api_tokens to authenticated;

------------------------------------------------------------------------------
-- Claude sessions and their events
------------------------------------------------------------------------------
create type public.claude_event_kind as enum ('start', 'prompt', 'stop', 'end');

create table public.claude_sessions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles (id) on delete cascade,
  external_id text not null check (char_length(external_id) between 1 and 100),
  project_id uuid,
  folder text not null check (char_length(folder) between 1 and 1000),
  folder_name text not null check (char_length(folder_name) between 1 and 255),
  git_remote text check (git_remote is null or char_length(git_remote) between 1 and 300),
  branch text check (branch is null or char_length(branch) between 1 and 255),
  started_at timestamptz not null default clock_timestamp(),
  last_event_at timestamptz not null default clock_timestamp(),
  ended_at timestamptz,
  busy boolean not null default false,
  prompt_count integer not null default 0 check (prompt_count >= 0),
  constraint claude_sessions_owner_external_key unique (owner_id, external_id),
  constraint claude_sessions_id_owner_key unique (id, owner_id),
  constraint claude_sessions_project_owner_fkey foreign key (project_id, owner_id)
    references public.projects (id, owner_id) on delete set null (project_id)
);

create index claude_sessions_owner_recent_idx on public.claude_sessions (owner_id, last_event_at desc);
create index claude_sessions_project_idx on public.claude_sessions (project_id) where project_id is not null;

alter table public.claude_sessions enable row level security;
create policy "claude_sessions: owner reads" on public.claude_sessions
  for select to authenticated using ((select auth.uid()) = owner_id);
create policy "claude_sessions: owner links" on public.claude_sessions
  for update to authenticated using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);
create policy "claude_sessions: owner deletes" on public.claude_sessions
  for delete to authenticated using ((select auth.uid()) = owner_id);

revoke all on table public.claude_sessions from anon, authenticated;
grant select, delete on table public.claude_sessions to authenticated;
-- The only thing the owner changes: which project an unlinked folder belongs to.
grant update (project_id) on table public.claude_sessions to authenticated;

create table public.claude_events (
  id bigint generated always as identity primary key,
  owner_id uuid not null references public.profiles (id) on delete cascade,
  session_id uuid not null,
  kind public.claude_event_kind not null,
  at timestamptz not null default clock_timestamp(),
  constraint claude_events_session_owner_fkey foreign key (session_id, owner_id)
    references public.claude_sessions (id, owner_id) on delete cascade
);

create index claude_events_owner_at_idx on public.claude_events (owner_id, at);
create index claude_events_session_at_idx on public.claude_events (session_id, at);

alter table public.claude_events enable row level security;
create policy "claude_events: owner reads" on public.claude_events
  for select to authenticated using ((select auth.uid()) = owner_id);

revoke all on table public.claude_events from anon, authenticated;
-- Read-only for users: only record_claude_event writes events.
grant select on table public.claude_events to authenticated;

------------------------------------------------------------------------------
-- Folders the owner linked to a project (remembered for later sessions)
------------------------------------------------------------------------------
create table public.claude_folders (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  folder_key text not null check (char_length(folder_key) between 1 and 1000),
  project_id uuid not null,
  created_at timestamptz not null default now(),
  constraint claude_folders_owner_key unique (owner_id, folder_key),
  constraint claude_folders_project_owner_fkey foreign key (project_id, owner_id)
    references public.projects (id, owner_id) on delete cascade
);

alter table public.claude_folders enable row level security;
create policy "claude_folders: owner reads" on public.claude_folders
  for select to authenticated using ((select auth.uid()) = owner_id);
create policy "claude_folders: owner inserts" on public.claude_folders
  for insert to authenticated with check ((select auth.uid()) = owner_id);
create policy "claude_folders: owner updates" on public.claude_folders
  for update to authenticated using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);
create policy "claude_folders: owner deletes" on public.claude_folders
  for delete to authenticated using ((select auth.uid()) = owner_id);

revoke all on table public.claude_folders from anon, authenticated;
grant select, delete on table public.claude_folders to authenticated;
grant insert (folder_key, project_id) on table public.claude_folders to authenticated;
grant update (project_id) on table public.claude_folders to authenticated;

------------------------------------------------------------------------------
-- Normalising remotes and folders for matching
------------------------------------------------------------------------------

-- https://user:pw@github.com/a/b.git, git@github.com:a/b, ssh://git@github.com:22/a/b/ → github.com/a/b
create or replace function public.normalize_git_remote(p_remote text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(
    regexp_replace(
      regexp_replace(
        regexp_replace(
          regexp_replace(
            regexp_replace(lower(btrim(coalesce(p_remote, ''))), '^[a-z][a-z0-9+.-]*://', ''),
            '^[^@/]+@', ''),
          '^([^/:]+):[0-9]+/', '\1/'),
        '^([^/:]+):', '\1/'),
      '(\.git)?/*$', ''),
    '')
$$;

-- C:\Work\App\ , /c/Work/App/ , c:/work/app → c:/work/app
create or replace function public.normalize_folder(p_folder text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(
    rtrim(regexp_replace(lower(replace(btrim(coalesce(p_folder, '')), '\', '/')), '^/([a-z])/', '\1:/'), '/'),
    '')
$$;

grant execute on function public.normalize_git_remote(text) to authenticated;
grant execute on function public.normalize_folder(text) to authenticated;

-- The project a folder belongs to: a folder the owner linked, then a repository with the same remote,
-- then the repository whose local path contains the folder.
create or replace function private.claude_match_project(p_owner uuid, p_remote text, p_folder text)
returns uuid
language plpgsql
stable
set search_path = ''
as $$
declare
  v_project uuid;
begin
  select f.project_id into v_project
    from public.claude_folders f
   where f.owner_id = p_owner and f.folder_key in (p_remote, p_folder)
   order by (f.folder_key = p_remote) desc
   limit 1;
  if v_project is not null then
    return v_project;
  end if;

  if p_remote is not null then
    select r.project_id into v_project
      from public.repositories r
      join public.projects p on p.id = r.project_id
     where r.owner_id = p_owner
       and r.remote_url is not null
       and public.normalize_git_remote(r.remote_url) = p_remote
     order by (p.status = 'archived'), r.created_at
     limit 1;
    if v_project is not null then
      return v_project;
    end if;
  end if;

  if p_folder is not null then
    select r.project_id into v_project
      from public.repositories r
     where r.owner_id = p_owner
       and r.local_path is not null
       and public.normalize_folder(r.local_path) is not null
       and (p_folder = public.normalize_folder(r.local_path)
            or left(p_folder, length(public.normalize_folder(r.local_path)) + 1)
               = public.normalize_folder(r.local_path) || '/')
     order by length(r.local_path) desc
     limit 1;
  end if;
  return v_project;
end;
$$;

revoke all on function private.claude_match_project(uuid, text, text) from public, anon, authenticated;

------------------------------------------------------------------------------
-- The hook's entry point
------------------------------------------------------------------------------
create or replace function public.record_claude_event(
  p_token_hash text,
  p_session text,
  p_kind public.claude_event_kind,
  p_cwd text,
  p_remote text,
  p_branch text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_token uuid;
  v_owner uuid;
  v_last_used timestamptz;
  v_now timestamptz := clock_timestamp();
  v_remote text;
  v_folder text;
  v_cwd text := btrim(coalesce(p_cwd, ''));
  v_branch text := nullif(btrim(coalesce(p_branch, '')), '');
  v_name text;
  v_session uuid;
  v_project uuid;
  v_has_project boolean;
begin
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Unknown token' using errcode = '28000', hint = 'bad_token';
  end if;
  select t.id, t.owner_id, t.last_used_at into v_token, v_owner, v_last_used
    from public.api_tokens t
   where t.token_hash = p_token_hash and t.revoked_at is null;
  if v_token is null then
    raise exception 'Unknown token' using errcode = '28000', hint = 'bad_token';
  end if;

  if p_kind is null
     or p_session is null or char_length(p_session) not between 1 and 100
     or char_length(v_cwd) not between 1 and 1000
     or char_length(coalesce(p_remote, '')) > 1000
     or char_length(coalesce(v_branch, '')) > 255 then
    raise exception 'Bad event' using errcode = '22023', hint = 'bad_event';
  end if;

  -- At most 300 events a minute per owner.
  if (select count(*) from public.claude_events e
       where e.owner_id = v_owner and e.at > v_now - interval '1 minute') >= 300 then
    raise exception 'Too many events' using errcode = 'P0001', hint = 'rate_limited';
  end if;

  v_remote := left(public.normalize_git_remote(p_remote), 300);
  v_folder := public.normalize_folder(v_cwd);
  v_name := left(coalesce(nullif(regexp_replace(rtrim(replace(v_cwd, '\', '/'), '/'), '^.*/', ''), ''), v_cwd), 255);

  select s.id, s.project_id is not null into v_session, v_has_project
    from public.claude_sessions s
   where s.owner_id = v_owner and s.external_id = p_session
   for update;

  if v_session is null or not v_has_project then
    v_project := private.claude_match_project(v_owner, v_remote, v_folder);
  end if;

  if v_session is null then
    insert into public.claude_sessions as s
      (owner_id, external_id, project_id, folder, folder_name, git_remote, branch,
       started_at, last_event_at, ended_at, busy, prompt_count)
    values
      (v_owner, p_session, v_project, v_cwd, v_name, v_remote, v_branch,
       v_now, v_now, case when p_kind = 'end' then v_now end, p_kind = 'prompt',
       case when p_kind = 'prompt' then 1 else 0 end)
    returning s.id into v_session;
  else
    update public.claude_sessions s
       set project_id = coalesce(s.project_id, v_project),
           folder = v_cwd,
           folder_name = v_name,
           git_remote = coalesce(v_remote, s.git_remote),
           branch = coalesce(v_branch, s.branch),
           last_event_at = v_now,
           -- Any event after an end means the session was resumed.
           ended_at = case when p_kind = 'end' then v_now end,
           busy = case when p_kind = 'prompt' then true
                       when p_kind in ('stop', 'end') then false
                       else s.busy end,
           prompt_count = s.prompt_count + case when p_kind = 'prompt' then 1 else 0 end
     where s.id = v_session;
  end if;

  insert into public.claude_events (owner_id, session_id, kind, at)
  values (v_owner, v_session, p_kind, v_now);

  if v_last_used is null or v_last_used < v_now - interval '1 minute' then
    update public.api_tokens set last_used_at = v_now where id = v_token;
  end if;
end;
$$;

revoke all on function public.record_claude_event(text, text, public.claude_event_kind, text, text, text)
  from public;
grant execute on function public.record_claude_event(text, text, public.claude_event_kind, text, text, text)
  to anon, authenticated;

------------------------------------------------------------------------------
-- Time per project and local day
------------------------------------------------------------------------------
-- Each event counts until the next event in its session, at most 15 minutes ('end' counts nothing).
-- Minutes are merged per project, so parallel sessions in one project don't double; different projects
-- each get their own time. Unlinked sessions come back with project_id null. Security invoker: RLS.
create or replace function public.claude_time(p_from timestamptz, p_to timestamptz, p_tz text)
returns table (day date, project_id uuid, seconds integer)
language sql
stable
security invoker
set search_path = ''
as $$
  with ev as (
    select s.project_id, e.kind, e.at,
           lead(e.at) over (partition by e.session_id order by e.at, e.id) as next_at
      from public.claude_events e
      join public.claude_sessions s on s.id = e.session_id
     where e.at < p_to and e.at > p_from - interval '15 minutes'
  ),
  spans as (
    select ev.project_id,
           greatest(ev.at, p_from) as span_start,
           least(coalesce(ev.next_at, least(clock_timestamp(), p_to)), ev.at + interval '15 minutes', p_to)
             as span_end
      from ev
     where ev.kind <> 'end'
  ),
  minutes as (
    select distinct sp.project_id, m.minute
      from spans sp
      cross join lateral generate_series(
        date_trunc('minute', sp.span_start),
        sp.span_end - interval '1 second',
        interval '1 minute'
      ) as m(minute)
     where sp.span_end > sp.span_start
  )
  select (mi.minute at time zone p_tz)::date as day, mi.project_id, (count(*) * 60)::integer as seconds
    from minutes mi
   group by 1, 2
   order by 1, 2
$$;

grant execute on function public.claude_time(timestamptz, timestamptz, text) to authenticated;
revoke all on function public.claude_time(timestamptz, timestamptz, text) from anon;
