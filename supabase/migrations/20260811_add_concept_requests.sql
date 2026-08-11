-- Boneyard request queue.
--
-- Carly (or any editor) presses a button in the concept modal to request
-- assets or a caption approval from Alex. Each click inserts one row
-- here; the app additionally fires a Slack webhook out-of-band.
--
-- Phase 3 will add the resolution flow (mark resolved, email requester)
-- so the resolved_at / resolved_by columns land now to keep the schema
-- stable.

create table if not exists concept_requests (
  id              uuid primary key default gen_random_uuid(),
  concept_id      text not null references concept_details(id) on delete cascade,
  type            text not null check (type in ('assets', 'caption')),
  requested_by    uuid references auth.users(id) on delete set null,
  requested_from  uuid references auth.users(id) on delete set null,
  status          text not null default 'open' check (status in ('open', 'resolved')),
  created_at      timestamptz not null default now(),
  resolved_at     timestamptz,
  resolved_by     uuid references auth.users(id) on delete set null
);

create index if not exists idx_concept_requests_concept_id on concept_requests(concept_id);
create index if not exists idx_concept_requests_status     on concept_requests(status);
create index if not exists idx_concept_requests_requested_by on concept_requests(requested_by);

-- Prevent two simultaneous open requests of the same type for the same
-- concept. Resolved rows are ignored so history is preserved.
create unique index if not exists uniq_concept_requests_open_type
  on concept_requests(concept_id, type)
  where status = 'open';

alter table concept_requests enable row level security;

drop policy if exists "concept_requests read"   on concept_requests;
drop policy if exists "concept_requests insert" on concept_requests;
drop policy if exists "concept_requests update" on concept_requests;

-- Any signed-in editor can see all requests (small team, no need for
-- per-user scoping today; can tighten in a later phase if needed).
create policy "concept_requests read"
  on concept_requests
  for select
  to authenticated
  using (true);

-- The insert must be attributed to the current session so a signed-in
-- user cannot forge a request "from" someone else.
create policy "concept_requests insert"
  on concept_requests
  for insert
  to authenticated
  with check (requested_by = auth.uid());

-- Updates (Phase 3 resolve flow) also require an authenticated session;
-- we do not restrict which user can resolve because a small team owns
-- both sides of the workflow.
create policy "concept_requests update"
  on concept_requests
  for update
  to authenticated
  using (true);

comment on table concept_requests is
  'Editor-to-admin request queue (assets, caption approval). Slack notifications are fired out-of-band by the app; DB row is the source of truth for status.';
