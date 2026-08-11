import { supabase } from './supabase';

// Small id-to-{email,display_name} lookup. Reads the public.user_display
// view (created in the 20260811 migration) which safely exposes only
// id + email + display_name to the authenticated role. Cached for the
// lifetime of the page load; the roster changes rarely enough that we
// do not need live invalidation.
let cache = null;

export async function loadUserDisplayMap() {
  if (cache) return cache;
  if (!supabase) return {};
  const { data, error } = await supabase.from('user_display').select('id, email, display_name');
  if (error) {
    console.warn('[users] failed to load user_display', error.message);
    return {};
  }
  cache = Object.fromEntries((data || []).map(u => [u.id, u]));
  return cache;
}

export function displayNameFor(userMap, id) {
  if (!id) return null;
  const entry = userMap?.[id];
  if (!entry) return null;
  return entry.display_name || entry.email || null;
}
