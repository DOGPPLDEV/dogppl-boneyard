-- Auto-save history log for concepts (Phase 5).
--
-- Every successful concept write (auto-save or manual Save) appends a
-- snapshot here so the modal can walk back through prior states via
-- Cmd+Z or the Undo button. The snapshot column is a full row copy of
-- concept_details at the moment of the save.
--
-- Cap is enforced client-side at 50 snapshots per concept: after each
-- insert the client deletes anything older than the 50th newest row.
-- If the trim call ever misses a beat the extras are harmless — this
-- table is a log, not a source of truth.
--
-- Undo semantics live in the modal (see ConceptModal.jsx). When the
-- user rewinds and then makes a new edit while the cursor is behind
-- the latest snapshot, the "divergent" snapshots between cursor and
-- latest are hard-deleted before the next auto-save writes so the
-- history stays linear.

create extension if not exists "pgcrypto";

create table if not exists concept_history (
  id           uuid primary key default gen_random_uuid(),
  concept_id   text not null references concept_details(id) on delete cascade,
  snapshot     jsonb not null,
  edited_by    uuid references auth.users(id) on delete set null,
  edited_at    timestamptz not null default now()
);

create index if not exists idx_concept_history_concept_at
  on concept_history (concept_id, edited_at desc);

alter table concept_history enable row level security;

drop policy if exists "concept_history read"   on concept_history;
drop policy if exists "concept_history insert" on concept_history;
drop policy if exists "concept_history delete" on concept_history;

create policy "concept_history read"
  on concept_history for select
  to authenticated
  using (true);

create policy "concept_history insert"
  on concept_history for insert
  to authenticated
  with check (true);

create policy "concept_history delete"
  on concept_history for delete
  to authenticated
  using (true);
