-- Focus timer activity type (Plan P17.1): "Focused 25 min on <task>" in a task's activity.
-- Separate migration: a new enum value can't be used in the transaction that adds it.

alter type public.activity_event_type add value if not exists 'task.focused';
