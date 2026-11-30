-- M33 merge tasks (Plan P14.1; decision log 2026-11-30)
--
-- The owner picks a main task and 1–9 other tasks in the same project. In one transaction the main
-- task gets the merged text; the others' comments, task links, sessions and handoffs move to it,
-- their labels and document links are copied to it, their subtasks are re-parented and their
-- dependencies re-pointed; then the others are archived and point to the main task.
--
-- SECURITY DEFINER because clients have no grants to re-point child rows. That bypasses RLS inside
-- the function, so every statement filters by auth.uid() explicitly and no owner id is accepted
-- from the caller. Errors carry a stable hint the app maps to a message:
--   bad_selection, task_not_found, different_projects, task_archived.

alter table public.tasks add column merged_into_task_id uuid;
alter table public.tasks
  add constraint tasks_merged_into_project_fkey
    foreign key (merged_into_task_id, project_id)
    references public.tasks (id, project_id) on delete set null (merged_into_task_id);
create index tasks_merged_into_idx on public.tasks (merged_into_task_id)
  where merged_into_task_id is not null;
-- Not in any user grant: only merge_tasks sets it.

-- Restoring a merged task makes it an ordinary task again.
create or replace function private.tasks_clear_merge_on_restore()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.archived_at is null and old.archived_at is not null then
    new.merged_into_task_id := null;
  end if;
  return new;
end;
$$;

revoke all on function private.tasks_clear_merge_on_restore() from public, anon, authenticated;

create trigger tasks_clear_merge_on_restore
  before update of archived_at on public.tasks
  for each row execute function private.tasks_clear_merge_on_restore();

create or replace function public.merge_tasks(
  p_main uuid,
  p_others uuid[],
  p_title text,
  p_description text,
  p_priority public.priority_level,
  p_due_at timestamptz,
  p_next_action text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_others uuid[];
  v_project uuid;
  v_count int;
  v_projects int;
  v_parent uuid;
  v_child uuid;
  v_from uuid[];
  v_to uuid[];
  v_titles jsonb;
begin
  if v_uid is null then
    raise exception 'Sign in first' using errcode = '42501';
  end if;

  v_others := array(select distinct x from unnest(coalesce(p_others, '{}'::uuid[])) as x where x is not null);
  if p_main is null
     or cardinality(v_others) <> coalesce(cardinality(p_others), 0)
     or cardinality(v_others) not between 1 and 9
     or p_main = any(v_others) then
    raise exception 'Choose a main task and 1 to 9 other tasks' using errcode = '22023', hint = 'bad_selection';
  end if;

  -- Lock all of them; every one must be the caller's.
  perform 1 from public.tasks t
   where t.owner_id = v_uid and (t.id = p_main or t.id = any(v_others))
   order by t.id
   for update;
  select count(*), count(distinct t.project_id), min(t.project_id::text)::uuid
    into v_count, v_projects, v_project
    from public.tasks t
   where t.owner_id = v_uid and (t.id = p_main or t.id = any(v_others));
  if v_count <> cardinality(v_others) + 1 then
    raise exception 'Task not found' using errcode = 'P0002', hint = 'task_not_found';
  end if;
  if v_projects <> 1 then
    raise exception 'Tasks from different projects can''t be merged' using errcode = '22023', hint = 'different_projects';
  end if;
  if exists (
    select 1 from public.tasks t
     where t.owner_id = v_uid and (t.id = p_main or t.id = any(v_others)) and t.archived_at is not null
  ) then
    raise exception 'Archived tasks can''t be merged' using errcode = 'P0001', hint = 'task_archived';
  end if;

  select coalesce(jsonb_agg(left(t.title, 120) order by t.created_at), '[]'::jsonb)
    into v_titles
    from public.tasks t
   where t.owner_id = v_uid and t.id = any(v_others);

  -- 1. The main task: if it is a subtask of a merged task, climb to the first ancestor that stays.
  select t.parent_task_id into v_parent from public.tasks t where t.id = p_main and t.owner_id = v_uid;
  while v_parent is not null and v_parent = any(v_others) loop
    select t.parent_task_id into v_parent from public.tasks t where t.id = v_parent and t.owner_id = v_uid;
  end loop;

  update public.tasks t
     set parent_task_id = v_parent,
         title = p_title,
         description = p_description,
         priority = p_priority,
         due_at = p_due_at,
         next_action = p_next_action
   where t.id = p_main and t.owner_id = v_uid;

  -- 2. Comments and task links move.
  update public.task_comments c set task_id = p_main
   where c.owner_id = v_uid and c.task_id = any(v_others);
  update public.task_links l set task_id = p_main
   where l.owner_id = v_uid and l.task_id = any(v_others);

  -- 3. Labels and document links are copied (the archived tasks keep theirs).
  insert into public.task_label_links (task_id, label_id, owner_id)
  select distinct p_main, l.label_id, v_uid
    from public.task_label_links l
   where l.owner_id = v_uid and l.task_id = any(v_others)
  on conflict do nothing;
  insert into public.task_document_links (task_id, document_id, owner_id)
  select distinct p_main, d.document_id, v_uid
    from public.task_document_links d
   where d.owner_id = v_uid and d.task_id = any(v_others)
  on conflict do nothing;

  -- 4. Subtasks of the merged tasks move under the main task; one that is an ancestor of the main
  --    task (a parent loop) loses its parent instead.
  for v_child in
    select t.id from public.tasks t
     where t.owner_id = v_uid and t.parent_task_id = any(v_others)
       and t.id <> p_main and not (t.id = any(v_others))
  loop
    begin
      update public.tasks set parent_task_id = p_main where id = v_child and owner_id = v_uid;
    exception when check_violation then
      update public.tasks set parent_task_id = null where id = v_child and owner_id = v_uid;
    end;
  end loop;

  -- 5. Dependencies: delete those touching merged tasks, re-insert them against the main task.
  --    Self-edges and duplicates are skipped; an edge the cycle check refuses is dropped.
  with gone as (
    delete from public.task_dependencies d
     where d.owner_id = v_uid
       and (d.task_id = any(v_others) or d.depends_on_task_id = any(v_others))
    returning d.task_id, d.depends_on_task_id
  )
  select array_agg(case when g.task_id = any(v_others) then p_main else g.task_id end),
         array_agg(case when g.depends_on_task_id = any(v_others) then p_main else g.depends_on_task_id end)
    into v_from, v_to
    from gone g;

  for i in 1 .. coalesce(cardinality(v_from), 0) loop
    continue when v_from[i] = v_to[i];
    begin
      insert into public.task_dependencies (task_id, depends_on_task_id, project_id, owner_id)
      values (v_from[i], v_to[i], v_project, v_uid)
      on conflict do nothing;
    exception when check_violation then
      null;
    end;
  end loop;

  -- 6. Work sessions and their handoffs follow the work.
  update public.work_sessions s set task_id = p_main
   where s.owner_id = v_uid and s.task_id = any(v_others);
  update public.work_handoffs h set task_id = p_main
   where h.owner_id = v_uid and h.task_id = any(v_others);

  -- 7. Archive the merged tasks, pointing at the main task.
  update public.tasks t
     set archived_at = now(), merged_into_task_id = p_main
   where t.owner_id = v_uid and t.id = any(v_others);

  perform private.record_activity(
    v_uid, v_project, p_main, 'task.merged',
    'Merged ' || cardinality(v_others) || ' task' || case when cardinality(v_others) = 1 then '' else 's' end
      || ' into ' || p_title,
    jsonb_build_object('count', cardinality(v_others), 'merged', v_titles)
  );

  return p_main;
end;
$$;

revoke all on function public.merge_tasks(uuid, uuid[], text, text, public.priority_level, timestamptz, text)
  from public, anon;
grant execute on function public.merge_tasks(uuid, uuid[], text, text, public.priority_level, timestamptz, text)
  to authenticated;
