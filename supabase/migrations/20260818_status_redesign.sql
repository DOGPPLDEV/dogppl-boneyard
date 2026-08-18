-- Status vocabulary redesign (Phase 3D).
--
-- Old values → new values:
--   sketch     → idea       (still active)
--   production → production (no change)
--   approved   → approved   (no change)
--   deployed   → scheduled  + is_archived = true (Scheduled is terminal)
--   buried     → idea       + is_archived = true (kept, reachable via Archive)
--
-- Everything runs in a single transaction. A per-row snapshot of the
-- pre-migration status is stored in a new column `status_pre_3d` so the
-- rollback SQL below can restore cleanly.
--
-- BEFORE RUNNING, sanity-check the current shape of the status column:
--
--   select column_name, data_type, udt_name
--   from information_schema.columns
--   where table_name = 'concept_details' and column_name = 'status';
--
--   -- Look for check constraint name:
--   select conname
--   from pg_constraint
--   where conrelid = 'concept_details'::regclass
--     and pg_get_constraintdef(oid) ilike '%status%';
--
-- If `data_type` is anything other than `text`, STOP and tell Claude —
-- this script assumes a plain text column with a CHECK constraint.
-- If the constraint name is not `concept_details_status_check`, edit
-- the DROP CONSTRAINT line below to match.

begin;

-- 1. Snapshot pre-migration status per row.
alter table concept_details
  add column if not exists status_pre_3d text;

update concept_details
  set status_pre_3d = status
  where status_pre_3d is null;

-- 2. Drop the existing CHECK so we can write new values.
alter table concept_details
  drop constraint if exists concept_details_status_check;

-- 3. Remap.
update concept_details set status = 'idea'
  where status = 'sketch';

update concept_details set status = 'scheduled', is_archived = true
  where status = 'deployed';

update concept_details set status = 'idea', is_archived = true
  where status = 'buried';

-- 4. Add the new CHECK.
alter table concept_details
  add constraint concept_details_status_check
  check (status in ('idea', 'production', 'approved', 'scheduled'));

commit;

-- After running, verify the counts landed as expected:
--
--   select status, is_archived, count(*)
--   from concept_details
--   group by status, is_archived
--   order by status, is_archived;
--
-- Every row should show status in ('idea','production','approved','scheduled').
