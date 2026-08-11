-- Read-only lookup so the Boneyard client can resolve a `created_by` /
-- `updated_by` UUID into a friendly display name without touching
-- auth.users directly (auth schema is off-limits to the anon/authenticated
-- roles by default).
--
-- Exposes only id, email, and a coalesced display_name — no password
-- hashes, provider metadata, or any other sensitive auth fields.

create or replace view public.user_display as
  select
    id,
    email,
    coalesce(
      raw_user_meta_data->>'name',
      split_part(email, '@', 1)
    ) as display_name
  from auth.users;

-- Only signed-in sessions can read it. anon role gets nothing.
revoke all on public.user_display from anon;
grant select on public.user_display to authenticated;

comment on view public.user_display is
  'Client-safe id/email/display_name lookup for Boneyard. Access limited to authenticated role.';
