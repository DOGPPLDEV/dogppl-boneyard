-- Track who created / last edited each concept.
--
-- Both columns are nullable — rows that predate this migration have no
-- author on file, and we do not want to backfill them with a fake user.
-- `on delete set null` so that removing a user in the Auth dashboard
-- doesn't cascade-delete their concepts.

alter table concept_details
  add column if not exists created_by uuid references auth.users(id) on delete set null,
  add column if not exists updated_by uuid references auth.users(id) on delete set null;

create index if not exists idx_concept_details_updated_by on concept_details(updated_by);
create index if not exists idx_concept_details_created_by on concept_details(created_by);

comment on column concept_details.created_by is
  'Supabase auth user id of the account that first inserted this concept. Null for pre-audit rows.';
comment on column concept_details.updated_by is
  'Supabase auth user id of the account that most recently saved this concept. Null for pre-audit rows.';
