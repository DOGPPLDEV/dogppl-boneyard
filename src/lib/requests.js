import { supabase } from './supabase';

// Request labels shown in UI and Slack. Kept out of the DB (DB stores
// short type keys) so we can rename display without a migration.
//
// The legacy 'caption' request type was retired in Phase 4 in favor of
// the dedicated Submit-for-approval flow (see submitCaptionForApproval
// below and the caption_status column). Any pre-existing rows with
// type='caption' still render — RequestRow falls back to raw type
// text — but no new ones can be created.
export const REQUEST_TYPES = {
  assets:  { label: 'Request assets', slackLabel: 'Assets requested' },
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

// Set caption_status = 'proposed' and stamp submission metadata. The
// concept row is the source of truth; Slack ping is fired separately
// via notifyCaptionSubmit so a Slack outage does not block the submit.
export async function submitCaptionForApproval(conceptId) {
  if (!supabase) return { error: new Error('Supabase not configured') };
  const { data: userData } = await supabase.auth.getUser();
  const uid = userData?.user?.id;
  if (!uid) return { error: new Error('Not signed in') };
  const { data, error } = await supabase
    .from('concept_details')
    .update({
      caption_status: 'proposed',
      caption_submitted_at: new Date().toISOString(),
      caption_submitted_by: uid,
      caption_reviewed_at: null,
      caption_previous: null,
    })
    .eq('id', conceptId)
    .select()
    .single();
  return { data, error };
}

// Fire the Slack ping for a caption submission. Non-fatal: caller
// receives the error and surfaces it in-modal but leaves the DB row
// (already written by submitCaptionForApproval) in place.
export async function notifyCaptionSubmit({ concept, byId, submitterLabel, appOrigin }) {
  const payload = {
    conceptId: concept.id,
    conceptTitle: concept.title || '(untitled)',
    byId,
    submitterLabel: submitterLabel || 'someone',
    assetDueDate: concept.asset_due_date || null,
    appOrigin: appOrigin || window.location.origin,
  };
  try {
    const res = await fetch('/api/notify-caption-submit', {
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

// Email the caption submitter that admin edited their caption. Non-fatal:
// mirrors the Slack helpers above so the DB state is authoritative.
export async function notifyCaptionEdited({
  toEmail,
  submitterName,
  editorName,
  concept,
  byId,
  captionOriginal,
  captionEdited,
  appOrigin,
}) {
  const payload = {
    toEmail,
    submitterName: submitterName || null,
    editorName: editorName || null,
    conceptId: concept.id,
    conceptTitle: concept.title || '(untitled)',
    byId,
    captionOriginal: captionOriginal || null,
    captionEdited: captionEdited || null,
    appOrigin: appOrigin || window.location.origin,
  };
  try {
    const res = await fetch('/api/notify-caption-edited', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const body = await res.text();
      return { error: new Error(`Email notify failed: ${res.status} ${body}`) };
    }
    return { ok: true };
  } catch (err) {
    return { error: err };
  }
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
