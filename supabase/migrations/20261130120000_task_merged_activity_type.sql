-- M33a merge activity type (Plan P14.1)
-- Separate migration: a new enum value can't be used in the transaction that adds it.

alter type public.activity_event_type add value if not exists 'task.merged';
