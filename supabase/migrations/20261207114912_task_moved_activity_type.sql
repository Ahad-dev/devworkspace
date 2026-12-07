-- Move between projects (Plan P19.1): "Moved <task> to <project>" in each project's activity.
-- Separate migration: a new enum value can't be used in the transaction that adds it.

alter type public.activity_event_type add value if not exists 'task.moved';
