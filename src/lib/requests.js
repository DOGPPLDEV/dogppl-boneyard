import { supabase } from './supabase';

// Request labels shown in UI and Slack. Kept out of the DB (DB stores
// short type keys) so we can rename display without a migration.
export const REQUEST_TYPES = {
  assets:  { label: 'Request assets',           slackLabel: 'Assets requested' },
  caption: { label: 'Request caption approval', slackLabel: 'Caption approval requested' },
};

// Alex is the admin who receives every request. We resolve his UUID at
// request time (rather than hardcoding) so a future team change only
// needs a DB update, not a redeploy.
const ADMIN_EMAIL = 'alex@dogppl.co';

let cachedAdminId = null;

export async function getAdminUserId() {
  if (cachedAdminId) return cachedAdminId;
  if (!supabase) return null;
  const { data, error } = await supabase
    .from('user_display')
    .select('id')
    .eq('email', ADMIN_EMAIL)
    .maybeSingle();
  if (error || !data) return null;
  cachedAdminId = data.id;
  return cachedAdminId;
}

export async function loadRequests(conceptId) {
  if (!supabase || !conceptId) return [];
  const { data, error } = await supabase
    .from('concept_requests')
    .select('*')
    .eq('concept_id', conceptId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data || [];
}

export async function createRequest({ conceptId, type }) {
  if (!supabase) return { error: new Error('Supabase not configured') };
  if (!REQUEST_TYPES[type]) return { error: new Error('Unknown request type') };

  const { data: userData } = await supabase.auth.getUser();
  const uid = userData?.user?.id;
  if (!uid) return { error: new Error('Not signed in') };

  const adminId = await getAdminUserId();

  const { data, error } = await supabase
    .from('concept_requests')
    .insert({
      concept_id: conceptId,
      type,
      requested_by: uid,
      requested_from: adminId,
    })
    .select()
    .single();

  return { data, error };
}

// Fires the Slack notification via our server route so the webhook URL
// stays out of the client bundle. Non-fatal: if Slack is down the DB
// row still exists and Carly's request is preserved.
export async function notifySlack({ request, concept, byId, requesterLabel, appOrigin }) {
  const url = '/api/notify-slack';
  const payload = {
    requestId: request.id,
    requestType: request.type,
    conceptId: concept.id,
    conceptTitle: concept.title || '(untitled)',
    assetDueDate: concept.asset_due_date || null,
    byId,
    requesterLabel: requesterLabel || 'someone',
    appOrigin: appOrigin || window.location.origin,
  };
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const body = await res.text();
      return { error: new Error(`Slack notify failed: ${res.status} ${body}`) };
    }
    return { ok: true };
  } catch (err) {
    return { error: err };
  }
}
