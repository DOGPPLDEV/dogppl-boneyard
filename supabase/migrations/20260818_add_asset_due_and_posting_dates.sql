-- Two informational date fields on a concept.
--
-- asset_due_date: when the physical/creative assets need to be ready.
-- posting_date:   when the post is expected to go live on the feed.
--
-- Both are purely informational at this stage. No sync back to
-- calendar.dogppl.co and no auto-scheduling. A separate follow-up
-- (Google Calendar sync for Alex) will read asset_due_date later.
--
-- The legacy target_date column is intentionally left in place for
-- backward-compatibility during rollout; a later migration can drop it
-- once no callers remain.

alter table concept_details
  add column if not exists asset_due_date date,
  add column if not exists posting_date   date;

comment on column concept_details.asset_due_date is
  'Informational only. When the assets for this concept need to be ready by. Read (later) by Alex-only Google Calendar sync.';

comment on column concept_details.posting_date is
  'Informational only. When the post is expected to go live on the feed. No auto-scheduling.';
