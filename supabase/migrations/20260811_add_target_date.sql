-- Optional day-of-week target for a concept.
--
-- Editors can pick a target date at any point. When the concept then
-- transitions to `approved`, the Boneyard app writes it into
-- calendar_state.placements automatically (see autoPlaceIfNeeded in
-- src/lib/concepts.js). Once placed, calendar.dogppl.co owns the
-- placement and drag-to-move is the way to change days.

alter table concept_details
  add column if not exists target_date date;

comment on column concept_details.target_date is
  'Optional preferred publish day. When a concept transitions to approved with target_date set and no existing placement, the app auto-writes it into calendar_state.placements. Purely informational after that (calendar is source of truth).';
