-- M37 move tasks between projects (Plan P19.1; decision log 2026-12-07)
--
-- A task's project_id is part of composite keys: its subtasks, its dependencies, the tasks merged into
-- it and its old Work Sessions and handoffs all point at (task id, project id). move_tasks moves the
-- chosen tasks together with everything that must stay with them, in one transaction:
--   * the moved group is the chosen tasks, their subtasks (any depth) and the tasks merged into them;
--   * a parent left behind is dropped (the task becomes a top-level task in the new project);
--   * the repository is cleared (repositories belong to a project);
--   * dependencies with tasks left behind are removed, those inside the group move with it;
--   * Work Sessions and handoffs on moved tasks move too (their repository is cleared);
--   * comments, links, labels, document links and focus history stay on the task.
-- The referencing foreign keys become DEFERRABLE (still checked immediately by default) so the function
-- can update both sides and have them checked together before it returns.
--
-- SECURITY DEFINER because project_id is in no client grant. That bypasses RLS inside the function, so
-- every statement filters by auth.uid() and no owner id is accepted from the caller. Errors carry a
-- stable hint the app maps to a message:
--   bad_selection, task_not_found, task_archived, project_not_found, project_archived, same_project.

alter table public.tasks
  alter constraint tasks_parent_project_fkey deferrable initially immediate,
  alter constraint tasks_merged_into_project_fkey deferrable initially immediate;
alter table public.task_dependencies
  alter constraint task_dependencies_task_fkey deferrable initially immediate,
  alter constraint task_dependencies_depends_on_fkey deferrable initially immediate;
alter table public.work_sessions
  alter constraint work_sessions_task_project_fkey deferrable initially immediate;
alter table public.work_handoffs
  alter constraint work_handoffs_task_project_fkey deferrable initially immediate;

------------------------------------------------------------------------------
-- Task activity: a moved row is logged by move_tasks (once per project), not field by field here.
-- Otherwise unchanged from M06.
------------------------------------------------------------------------------
create or replace function private.tasks_activity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  changed text[] := array[]::text[];
begin
  if tg_op = 'INSERT' then
    perform private.record_activity(new.owner_id, new.project_id, new.id, 'task.created',
      'Created task ' || new.title,
      jsonb_build_object('title', new.title, 'status', new.status, 'priority', new.priority));
    return new;
  end if;

  if tg_op = 'DELETE' then
    -- The row is gone, so task_id stays null; skip during a project/account cascade.
    if exists (select 1 from public.projects where id = old.project_id) then
      perform private.record_activity(old.owner_id, old.project_id, null, 'task.deleted',
        'Deleted task ' || old.title,
        jsonb_build_object('title', old.title, 'task_id', old.id));
    end if;
    return old;
  end if;

  -- UPDATE. A move to another project is recorded by move_tasks.
  if new.project_id is distinct from old.project_id then
    return new;
  end if;

  if new.status is distinct from old.status then
    if new.status = 'done' then
      perform private.record_activity(new.owner_id, new.project_id, new.id, 'task.completed',
        'Completed ' || new.title, jsonb_build_object('title', new.title, 'from', old.status));
    elsif old.status = 'done' then
      perform private.record_activity(new.owner_id, new.project_id, new.id, 'task.reopened',
        'Reopened ' || new.title, jsonb_build_object('title', new.title, 'to', new.status));
    else
      perform private.record_activity(new.owner_id, new.project_id, new.id, 'task.status_changed',
        'Moved ' || new.title || ' to ' || replace(new.status::text, '_', ' '),
        jsonb_build_object('title', new.title, 'from', old.status, 'to', new.status));
    end if;
  end if;

  if new.priority is distinct from old.priority then
    perform private.record_activity(new.owner_id, new.project_id, new.id, 'task.priority_changed',
      'Changed priority of ' || new.title || ' to ' || new.priority::text,
      jsonb_build_object('title', new.title, 'from', old.priority, 'to', new.priority));
  end if;

  if new.archived_at is distinct from old.archived_at then
    if new.archived_at is not null then
      perform private.record_activity(new.owner_id, new.project_id, new.id, 'task.archived',
        'Archived ' || new.title, jsonb_build_object('title', new.title));
    else
      perform private.record_activity(new.owner_id, new.project_id, new.id, 'task.restored',
        'Restored ' || new.title, jsonb_build_object('title', new.title));
    end if;
  end if;

  if new.title is distinct from old.title then changed := array_append(changed, 'title'); end if;
  if new.description is distinct from old.description then changed := array_append(changed, 'description'); end if;
  if new.next_action is distinct from old.next_action then changed := array_append(changed, 'next_action'); end if;
  if new.due_at is distinct from old.due_at then changed := array_append(changed, 'due_at'); end if;
  if new.repository_id is distinct from old.repository_id then changed := array_append(changed, 'repository'); end if;
  if new.parent_task_id is distinct from old.parent_task_id then changed := array_append(changed, 'parent'); end if;
  if new.external_reference_url is distinct from old.external_reference_url then changed := array_append(changed, 'external_reference_url'); end if;
  -- blocker_details follows status; sort_order is board housekeeping. Neither is logged.

  if cardinality(changed) > 0 then
    perform private.record_activity(new.owner_id, new.project_id, new.id, 'task.updated',
      'Updated ' || new.title, jsonb_build_object('title', new.title, 'changed', to_jsonb(changed)));
  end if;
  return new;
end;
$$;

------------------------------------------------------------------------------
-- move_tasks: returns how many tasks moved (the chosen ones plus those that went with them).
------------------------------------------------------------------------------
create or replace function public.move_tasks(p_task_ids uuid[], p_project_id uuid)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_ids uuid[];
  v_group uuid[];
  v_target_name text;
  v_target_status public.project_status;
  v_count int;
  v_chosen jsonb;
  r record;
begin
  if v_uid is null then
    raise exception 'Sign in first' using errcode = '42501';
  end if;

  v_ids := array(select distinct x from unnest(coalesce(p_task_ids, '{}'::uuid[])) as x where x is not null);
  if p_project_id is null
     or cardinality(v_ids) <> coalesce(cardinality(p_task_ids), 0)
     or cardinality(v_ids) not between 1 and 50 then
    raise exception 'Choose 1 to 50 tasks and a project' using errcode = '22023', hint = 'bad_selection';
  end if;

  select p.name, p.status into v_target_name, v_target_status
    from public.projects p
   where p.id = p_project_id and p.owner_id = v_uid
     for share;
  if not found then
    raise exception 'Project not found' using errcode = 'P0002', hint = 'project_not_found';
  end if;
  if v_target_status = 'archived' then
    raise exception 'Tasks can''t be moved into an archived project' using errcode = 'P0001', hint = 'project_archived';
  end if;

  -- The chosen tasks: all the caller's, none archived, none already there.
  perform 1 from public.tasks t
   where t.owner_id = v_uid and t.id = any(v_ids)
   order by t.id
     for update;
  select count(*) into v_count from public.tasks t where t.owner_id = v_uid and t.id = any(v_ids);
  if v_count <> cardinality(v_ids) then
    raise exception 'Task not found' using errcode = 'P0002', hint = 'task_not_found';
  end if;
  if exists (select 1 from public.tasks t where t.owner_id = v_uid and t.id = any(v_ids) and t.archived_at is not null) then
    raise exception 'Archived tasks can''t be moved' using errcode = 'P0001', hint = 'task_archived';
  end if;
  if exists (select 1 from public.tasks t where t.owner_id = v_uid and t.id = any(v_ids) and t.project_id = p_project_id) then
    raise exception 'The task is already in that project' using errcode = '22023', hint = 'same_project';
  end if;

  -- The moved group: the chosen tasks, their subtasks at any depth and the tasks merged into them.
  with recursive grp(id) as (
    select unnest(v_ids)
    union
    select t.id
      from public.tasks t
      join grp g on t.parent_task_id = g.id or t.merged_into_task_id = g.id
     where t.owner_id = v_uid
  )
  select array_agg(g.id) into v_group from grp g;

  perform 1 from public.tasks t
   where t.owner_id = v_uid and t.id = any(v_group)
   order by t.id
     for update;

  -- For the activity rows below: each chosen task's title and the project it leaves.
  select coalesce(jsonb_agg(jsonb_build_object(
           'task_id', t.id, 'title', t.title, 'from_project', t.project_id, 'from_name', p.name)), '[]'::jsonb)
    into v_chosen
    from public.tasks t
    join public.projects p on p.id = t.project_id
   where t.owner_id = v_uid and t.id = any(v_ids);

  set constraints public.tasks_parent_project_fkey, public.tasks_merged_into_project_fkey,
    public.task_dependencies_task_fkey, public.task_dependencies_depends_on_fkey,
    public.work_sessions_task_project_fkey, public.work_handoffs_task_project_fkey deferred;

  -- Dependencies with a task left behind go; those inside the group move with it.
  delete from public.task_dependencies d
   where d.owner_id = v_uid
     and ((d.task_id = any(v_group)) <> (d.depends_on_task_id = any(v_group)));
  update public.task_dependencies d
     set project_id = p_project_id
   where d.owner_id = v_uid and d.task_id = any(v_group) and d.depends_on_task_id = any(v_group);

  update public.tasks t
     set project_id = p_project_id,
         repository_id = null,
         parent_task_id = case when t.parent_task_id = any(v_group) then t.parent_task_id end,
         merged_into_task_id = case when t.merged_into_task_id = any(v_group) then t.merged_into_task_id end
   where t.owner_id = v_uid and t.id = any(v_group);

  update public.work_sessions s
     set project_id = p_project_id, repository_id = null
   where s.owner_id = v_uid and s.task_id = any(v_group);
  update public.work_handoffs h
     set project_id = p_project_id
   where h.owner_id = v_uid and h.task_id = any(v_group);

  -- Check every key now, so a mismatch fails here rather than at commit.
  set constraints public.tasks_parent_project_fkey, public.tasks_merged_into_project_fkey,
    public.task_dependencies_task_fkey, public.task_dependencies_depends_on_fkey,
    public.work_sessions_task_project_fkey, public.work_handoffs_task_project_fkey immediate;

  -- One activity row in each project, per chosen task.
  for r in
    select (e ->> 'task_id')::uuid as task_id, e ->> 'title' as title,
           (e ->> 'from_project')::uuid as from_project, e ->> 'from_name' as from_name
      from jsonb_array_elements(v_chosen) as e
  loop
    perform private.record_activity(
      v_uid, r.from_project, r.task_id, 'task.moved',
      'Moved ' || r.title || ' to ' || v_target_name,
      jsonb_build_object('title', r.title, 'from_project_id', r.from_project, 'from', r.from_name,
                         'to_project_id', p_project_id, 'to', v_target_name)
    );
    perform private.record_activity(
      v_uid, p_project_id, r.task_id, 'task.moved',
      'Moved ' || r.title || ' here from ' || r.from_name,
      jsonb_build_object('title', r.title, 'from_project_id', r.from_project, 'from', r.from_name,
                         'to_project_id', p_project_id, 'to', v_target_name)
    );
  end loop;

  return cardinality(v_group);
end;
$$;

revoke all on function public.move_tasks(uuid[], uuid) from public, anon;
grant execute on function public.move_tasks(uuid[], uuid) to authenticated;
