-- Soft-archive flag.
--
-- Archived concepts are hidden from the main grid, excluded from the
-- pillar-balance calculation and the YTD / quarterly budget totals, and
-- reachable via the "Archived" filter chip. This is intentionally
-- distinct from status=buried:
--   buried    → we killed the idea. Stays visible with a greyed accent.
--   archived  → shelved but retrievable in one click. Hidden by default.
--
-- The bulk-flip of the existing 146 rows is intentionally NOT in this
-- migration — Alex runs it separately as a data migration once he is
-- ready for a clean-slate active vault. See docs/phase2d-bulk-archive.md
-- (if present) or the SQL Alex was handed at rollout.

alter table concept_details
  add column if not exists is_archived boolean not null default false;

create index if not exists idx_concept_details_is_archived on concept_details(is_archived);

comment on column concept_details.is_archived is
  'Soft-archive flag. Archived concepts are hidden from the main grid, excluded from pillar balance and budget totals, and reachable only via the Archived filter. Distinct from status=buried which means the idea was killed.';
