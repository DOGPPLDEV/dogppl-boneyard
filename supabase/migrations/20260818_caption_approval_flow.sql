-- Caption approval flow (Phase 4 / Group C).
--
-- State machine on caption_status:
--   null       -- no submission on file (default for pre-Phase-4 rows)
--   proposed   -- submitter hit "Submit for approval"
--   approved   -- admin clicked Approve (concept.status also flips to approved)
--   edited     -- admin edited the caption inline and saved; the original
--                 submitted text is snapshotted into caption_previous so the
--                 notification email to the submitter can show a diff.
--
-- If the caption text changes after approval (someone re-edits the
-- approved caption), the app resets caption_status to null so the flow
-- re-runs — approval is tied to a specific caption version.
--
-- caption_previous holds the pre-edit caption ONLY when the admin
-- transitioned proposed -> edited. It is not a general "previous version"
-- store; Phase 5 (auto-save history) will provide that separately.
--
-- All columns are nullable and additive. Safe to re-run.

alter table concept_details
  add column if not exists caption_status text
    check (caption_status is null or caption_status in ('proposed', 'approved', 'edited')),
  add column if not exists caption_previous text,
  add column if not exists caption_submitted_at timestamptz,
  add column if not exists caption_submitted_by uuid references auth.users(id) on delete set null,
  add column if not exists caption_reviewed_at timestamptz;

create index if not exists idx_concept_details_caption_status
  on concept_details(caption_status)
  where caption_status is not null;

comment on column concept_details.caption_status is
  'Current stage of the caption approval flow. Null when no submission has been made. See migration for state transitions.';
comment on column concept_details.caption_previous is
  'Pre-edit caption text, snapshotted at the moment admin edits an approved-pending caption. Used to render the before/after diff in the submitter notification email.';
comment on column concept_details.caption_submitted_at is
  'Timestamp when the caption was submitted for approval.';
comment on column concept_details.caption_submitted_by is
  'Auth user id of the person who submitted the caption for approval.';
comment on column concept_details.caption_reviewed_at is
  'Timestamp when admin approved or edited the submitted caption.';
