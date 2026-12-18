import { supabase } from './supabase';
import { isCorePillar, PILLAR_TARGETS, CORE_PILLARS, matchesPillarFilters } from './pillars';

// Spec sort: status priority, then updatedAt desc.
const STATUS_RANK = { approved: 0, production: 1, idea: 2, scheduled: 3 };

// Order matters — this is the order shown in the modal's status dropdown.
export const STATUSES = ['idea', 'production', 'approved', 'scheduled'];

export const STATUS_LABELS = {
  idea:       'Idea Proposed',
  production: 'In-Production',
  approved:   'Approved',
  scheduled:  'Scheduled',
};

// Accent bar color on the left edge of a concept card.
export const STATUS_ACCENT = {
  idea:       'var(--sand)',
  production: 'var(--mud)',
  approved:   'var(--grass-bright)',
  scheduled:  'var(--rust)',
};

// Filled pill on the card. Solid background + contrasting foreground so
// the status reads at a glance instead of blending into the card.
export const STATUS_PILL = {
  idea:       { bg: 'var(--sand)',         fg: 'var(--paw)'  },
  production: { bg: 'var(--mud)',          fg: 'var(--bone)' },
  approved:   { bg: 'var(--grass-bright)', fg: 'var(--paw)'  },
  scheduled:  { bg: 'var(--rust)',         fg: 'var(--bone)' },
};

// Statuses that count as "in flight" — i.e. contribute to pillar balance
// and allocated-budget totals. Scheduled is terminal (auto-archived), so
// it is intentionally excluded even though `is_archived` already filters
// it out for the same reason.
export const ACTIVE_STATUSES = new Set(['idea', 'production', 'approved']);

// True when the given status should auto-archive on save. Currently just
// scheduled (terminal state, user can unarchive manually to roll back).
export function statusAutoArchives(status) {
  return status === 'scheduled';
}

export const TIERS = ['T1', 'T2', 'T3'];

// Editorial format options shown in the modal dropdown. Existing
// preferred_format values that fall outside this list are preserved
// in-place when loading a concept (see ConceptModal) so legacy data
// is not silently lost.
export const FORMAT_OPTIONS = [
  'IG Single Image',
  'IG Single Epigram',
  'IG Double Epigram',
  'IG Carousel',
  'IG Reel',
  'IG Story',
  'Tik Tok Story',
  'YouTube Video',
  'YouTube Short',
];

// Formats that require an additional Epigram type selection. Mirrors
// the conditional surfaced in the Calendar app so both editors stay in
// sync on the shared concept_details.epigram_type column.
export const EPIGRAM_FORMATS = new Set(['IG Single Epigram', 'IG Double Epigram']);

export const EPIGRAM_TYPES = [
  'FIELD NOTES (Edu.)',
  'QUOTES (Culture)',
  'NEWS (Edu & Culture)',
  'MAXIMS (Brand)',
];

export async function loadConcepts() {
  if (!supabase) return [];
  const { data, error } = await supabase.from('concept_details').select('*');
  if (error) throw error;
  return (data || []).sort(compareForGrid);
}

// Read calendar_state.placements (a single id=1 row keyed by day-id ->
// array of concept ids). Returns:
//   counts:      { conceptId -> total placement count }   for the modal cross-link
//   priorityIds: Set<conceptId> placed in the next 14 days from `now`
// The calendar keys days as `day-YYYY-M-D` where M is 0-indexed.
export async function loadPlacementData(now = new Date()) {
  if (!supabase) return { counts: {}, priorityIds: new Set() };
  const { data, error } = await supabase
    .from('calendar_state')
    .select('placements')
    .eq('id', 1)
    .maybeSingle();
  if (error || !data?.placements) return { counts: {}, priorityIds: new Set() };

  const counts = {};
  for (const ids of Object.values(data.placements)) {
    if (!Array.isArray(ids)) continue;
    for (const cid of ids) counts[cid] = (counts[cid] || 0) + 1;
  }

  const priorityKeys = new Set();
  for (let i = 0; i < 14; i++) {
    const d = new Date(now);
    d.setDate(d.getDate() + i);
    priorityKeys.add(`day-${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`);
  }
  const priorityIds = new Set();
  for (const [dayId, ids] of Object.entries(data.placements)) {
    if (!priorityKeys.has(dayId) || !Array.isArray(ids)) continue;
    for (const cid of ids) priorityIds.add(cid);
  }
  return { counts, priorityIds };
}

// Backwards-compat shim: old callers that only want counts.
export async function loadPlacementCounts() {
  const { counts } = await loadPlacementData();
  return counts;
}

export function compareForGrid(a, b) {
  const ar = STATUS_RANK[a.status] ?? 99;
  const br = STATUS_RANK[b.status] ?? 99;
  if (ar !== br) return ar - br;
  const at = a.updated_at ? Date.parse(a.updated_at) : 0;
  const bt = b.updated_at ? Date.parse(b.updated_at) : 0;
  return bt - at;
}

// Sort options surfaced in the FilterRow dropdown. `newest` is the default
// and orders by creation date so freshly added concepts surface even if
// they haven't been edited recently. `modified` uses updated_at for the
// "recently touched" view.
export const SORT_OPTIONS = [
  { value: 'newest',      label: 'Newest first' },
  { value: 'oldest',      label: 'Oldest first' },
  { value: 'az',          label: 'A to Z' },
  { value: 'za',          label: 'Z to A' },
  { value: 'modified',    label: 'Recently modified' },
  { value: 'asset_due',   label: 'By asset due date' },
  { value: 'posting',     label: 'By posting date' },
];

function tsOr(value, fallback = 0) {
  if (!value) return fallback;
  const n = Date.parse(value);
  return Number.isNaN(n) ? fallback : n;
}

function createdAt(c) {
  return tsOr(c.created_at, tsOr(c.updated_at));
}

export function getComparator(sort) {
  switch (sort) {
    case 'newest':
      return (a, b) => createdAt(b) - createdAt(a);
    case 'oldest':
      return (a, b) => createdAt(a) - createdAt(b);
    case 'az':
      return (a, b) => (a.title || '').localeCompare(b.title || '', undefined, { sensitivity: 'base' });
    case 'za':
      return (a, b) => (b.title || '').localeCompare(a.title || '', undefined, { sensitivity: 'base' });
    case 'modified':
      return (a, b) => tsOr(b.updated_at) - tsOr(a.updated_at);
    case 'asset_due':
      return byNullableDateAsc(c => c.asset_due_date);
    case 'posting':
      return byNullableDateAsc(c => c.posting_date);
    default:
      return compareForGrid;
  }
}

// Ascending sort with nulls pushed to the end. When two rows have the
// same date (or both are null), fall back to newest-first by created_at
// so the ordering stays stable and useful.
function byNullableDateAsc(pick) {
  return (a, b) => {
    const av = pick(a);
    const bv = pick(b);
    if (av && bv) {
      const at = Date.parse(av);
      const bt = Date.parse(bv);
      if (at !== bt) return at - bt;
      return createdAt(b) - createdAt(a);
    }
    if (av) return -1;
    if (bv) return 1;
    return createdAt(b) - createdAt(a);
  };
}

export function byNumber(concepts, conceptId) {
  const idx = concepts.findIndex(c => c.id === conceptId);
  if (idx < 0) return '';
  return 'BY-' + String(idx + 1).padStart(3, '0');
}

// Pillar balance — only the 5 core pillars, only active statuses,
// archived concepts excluded (they are shelved and shouldn't skew
// the 3-2-2-2-1 target).
export function pillarBalance(concepts) {
  const counts = Object.fromEntries(CORE_PILLARS.map(p => [p, 0]));
  for (const c of concepts) {
    if (c.is_archived) continue;
    if (!ACTIVE_STATUSES.has(c.status)) continue;
    if (!isCorePillar(c.pillar)) continue;
    counts[c.pillar]++;
  }
  return CORE_PILLARS.map(pillar => {
    const count = counts[pillar];
    const target = PILLAR_TARGETS[pillar];
    let state = 'under';
    if (count > target) state = 'over';
    else if (count === target && count > 0) state = 'match';
    return { pillar, count, target, state };
  });
}

export function filterAndSearch(concepts, { pillar = [], status = 'all', tier = 'all', scheduled = 'all', archive = 'active', search = '', prioritizing = false, priorityIds = null } = {}) {
  const q = search.trim().toLowerCase();
  return concepts.filter(c => {
    // Archive filter runs first so the rest of the filters operate on
    // the correct universe. Default 'active' hides archived.
    if (archive === 'active' && c.is_archived) return false;
    if (archive === 'archived' && !c.is_archived) return false;
    // archive === 'all' → no gating
    if (!matchesPillarFilters(c.pillar, pillar)) return false;
    if (status !== 'all' && c.status !== status) return false;
    if (tier !== 'all' && c.tier !== tier) return false;
    if (scheduled === 'scheduled') {
      if (c.status !== 'scheduled' && !c.is_scheduled) return false;
    } else if (scheduled === 'unscheduled') {
      if (c.status === 'scheduled') return false;
      if (c.is_scheduled) return false;
    }
    if (prioritizing) {
      const inProduction = c.status === 'production';
      const placedSoon = priorityIds && priorityIds.has(c.id);
      if (!inProduction && !placedSoon) return false;
    }
    if (q) {
      const haystack = [
        c.title || '',
        c.description || '',
        c.brief || '',
        c.notes || '',
        c.caption || '',
        c.mentions || '',
        c.source || '',
        c.preferred_format || '',
      ].join('  ').toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });
}

export function genConceptId() {
  const rand = (typeof crypto !== 'undefined' && crypto.randomUUID)
    ? crypto.randomUUID().slice(0, 8)
    : Math.random().toString(36).slice(2, 10);
  return `c-${rand}`;
}

// After any save that carries an Asset due date, ask the server to make
// sure The Quarry has a rock for this idea. Fire-and-forget; the server
// skips ideas that already have one. Each idea is only checked once per
// page load so auto-save doesn't hit Slack on every keystroke.
const quarrySynced = new Set();
function syncQuarryRock(row) {
  if (typeof window === 'undefined') return;
  const id = row?.id;
  if (!id || !row?.asset_due_date || !row?.title || row?.is_archived) return;
  // Only upcoming work: an old idea with a past due date stays out.
  const today = new Date().toLocaleDateString('en-CA');
  if (String(row.asset_due_date).slice(0, 10) < today) return;
  const key = `${id}:${row.asset_due_date}`;
  if (quarrySynced.has(key)) return;
  quarrySynced.add(key);
  fetch('/api/quarry-sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      conceptId: id,
      conceptTitle: row.title,
      assetDueDate: row.asset_due_date,
      appOrigin: window.location.origin,
    }),
  }).catch(() => {});
}

export async function saveConcept(detail, { isNew = false } = {}) {
  if (!supabase) return { error: null };
  const { data: userData } = await supabase.auth.getUser();
  const uid = userData?.user?.id ?? null;
  const payload = {
    ...detail,
    updated_at: new Date().toISOString(),
    updated_by: uid,
  };
  if (isNew && uid) payload.created_by = uid;
  const result = await supabase.from('concept_details').upsert(payload);
  if (!result.error) syncQuarryRock(payload);
  return result;
}

// Partial UPDATE used by the modal's debounced auto-save. Distinct from
// saveConcept above in three ways:
//   1. UPDATE, not UPSERT — auto-save never creates a new row, it only
//      writes into an existing concept_details record.
//   2. Caller passes only the fields it wants to change; anything else
//      is preserved. In particular, caption_status / caption_previous /
//      caption_reviewed_at are NOT touched by auto-save. The state
//      machine for those columns only runs on explicit Save/Approve/
//      Submit paths (see ConceptModal.onSave).
//   3. No side effects. Snapshot writes and Slack/email notifications
//      are the caller's responsibility.
export async function autoSaveConcept(conceptId, fields) {
  if (!supabase || !conceptId) return { error: null };
  const { data: userData } = await supabase.auth.getUser();
  const uid = userData?.user?.id ?? null;
  const payload = {
    ...fields,
    updated_at: new Date().toISOString(),
    updated_by: uid,
  };
  const result = await supabase.from('concept_details').update(payload).eq('id', conceptId);
  if (!result.error) syncQuarryRock({ id: conceptId, ...fields });
  return result;
}

// Load prior snapshots for a concept, oldest first so the modal can
// treat the returned array as an ordered timeline with cursor==0 at
// the beginning and cursor==length-1 at "current".
export async function loadSnapshots(conceptId, limit = 50) {
  if (!supabase || !conceptId) return [];
  const { data, error } = await supabase
    .from('concept_history')
    .select('id, snapshot, edited_by, edited_at')
    .eq('concept_id', conceptId)
    .order('edited_at', { ascending: true })
    .limit(limit);
  if (error) throw error;
  return data || [];
}

// Insert a snapshot row, then trim the log to `cap` newest entries per
// concept. The trim is best-effort: if it fails we've still recorded
// the snapshot, and the extra rows are harmless log data.
export async function writeSnapshotAndTrim(conceptId, snapshot, cap = 50) {
  if (!supabase || !conceptId) return { data: null, error: null };
  const { data: userData } = await supabase.auth.getUser();
  const uid = userData?.user?.id ?? null;
  const { data, error } = await supabase
    .from('concept_history')
    .insert({ concept_id: conceptId, snapshot, edited_by: uid })
    .select()
    .single();
  if (error) return { data: null, error };

  // Trim: find the (cap+1)-th newest row's edited_at; delete anything
  // older. Doing it in two queries keeps the client dependency-free and
  // avoids needing a Postgres function.
  const { data: keep } = await supabase
    .from('concept_history')
    .select('edited_at')
    .eq('concept_id', conceptId)
    .order('edited_at', { ascending: false })
    .limit(cap + 1);
  if (keep && keep.length > cap) {
    const cutoff = keep[cap].edited_at;
    await supabase
      .from('concept_history')
      .delete()
      .eq('concept_id', conceptId)
      .lte('edited_at', cutoff);
  }
  return { data, error: null };
}

// Delete snapshots strictly newer than the given row id — used when the
// user makes a fresh edit after Undo-ing, so the "divergent branch"
// is dropped and history stays linear.
export async function deleteSnapshotsAfter(conceptId, keepUpToId) {
  if (!supabase || !conceptId || !keepUpToId) return { error: null };
  const { data: pivot, error: pivotErr } = await supabase
    .from('concept_history')
    .select('edited_at')
    .eq('id', keepUpToId)
    .maybeSingle();
  if (pivotErr || !pivot) return { error: pivotErr || null };
  return await supabase
    .from('concept_history')
    .delete()
    .eq('concept_id', conceptId)
    .gt('edited_at', pivot.edited_at);
}

// Pick the next title when duplicating. Strips a trailing integer if
// present and increments; otherwise appends " 2". Then bumps past any
// titles that already exist (case-insensitive) so we never silently
// collide.
export function nextDuplicateTitle(sourceTitle, existingTitles) {
  const src = (sourceTitle || '').trim();
  const m = /^(.*?)\s+(\d+)\s*$/.exec(src);
  const base = m ? m[1].trim() : src;
  let n = m ? parseInt(m[2], 10) + 1 : 2;
  const norm = s => s.toLowerCase().replace(/\s+/g, ' ').trim();
  const taken = new Set((existingTitles || []).map(norm));
  while (taken.has(norm(`${base} ${n}`))) n++;
  return `${base} ${n}`;
}

// Create a new concept by copying a source. Inherits the series tag so
// the duplicate aggregates with its parent in audits. Resets status to
// idea and clears is_scheduled; placements and media are intentionally
// not carried over.
export async function duplicateConcept(source, allConcepts) {
  const newId = genConceptId();
  const title = nextDuplicateTitle(source.title || '', allConcepts.map(c => c.title || ''));
  const payload = {
    id: newId,
    title,
    description: source.description ?? null,
    pillar: source.pillar ?? 'DOG',
    preferred_format: source.preferred_format ?? null,
    epigram_type: source.epigram_type ?? null,
    tier: source.tier ?? 'T2',
    budget: source.budget ?? null,
    brief: source.brief ?? null,
    notes: source.notes ?? null,
    caption: source.caption ?? null,
    mentions: source.mentions ?? null,
    source: source.source ?? null,
    asset_links: source.asset_links ?? null,
    series: source.series ?? null,
    status: 'idea',
    is_scheduled: false,
  };
  const { error } = await saveConcept(payload, { isNew: true });
  if (error) return { error };
  return { concept: { ...payload, updated_at: new Date().toISOString() } };
}

export async function deleteConcept(id) {
  if (!supabase) return { error: null };
  return await supabase.from('concept_details').delete().eq('id', id);
}

// Flip the soft-archive flag. Also stamps updated_at / updated_by so
// audit trails and the "Edited by" line reflect the archive action.
export async function setConceptArchived(id, isArchived) {
  if (!supabase || !id) return { error: null };
  const { data: userData } = await supabase.auth.getUser();
  const uid = userData?.user?.id ?? null;
  return await supabase
    .from('concept_details')
    .update({
      is_archived: Boolean(isArchived),
      updated_at: new Date().toISOString(),
      updated_by: uid,
    })
    .eq('id', id);
}

// Budget signal for the stats bar. Historical YTD / quarterly breakdown
// was derived from the concept_deployments table, which is no longer
// read. All that remains is:
//   allocated: sum of budget on Approved / In-Production concepts —
//              the money we've committed to but not yet spent.
export function computeBudgetSummary(concepts) {
  let allocated = 0;
  for (const c of concepts) {
    if (c.is_archived) continue;
    if ((c.status === 'approved' || c.status === 'production') && c.budget != null) {
      allocated += Number(c.budget) || 0;
    }
  }
  return { allocated };
}

// ─── JSON Export / Import ───────────────────────────────────────────────
// Export/import operate on concepts only. Legacy payloads may still carry
// a `deployments` array; it is ignored on import to keep the round-trip
// safe as older backups roll off.

export async function exportVault() {
  if (!supabase) return null;
  const { data: concepts } = await supabase.from('concept_details').select('*');
  return {
    version: 2,
    exportedAt: new Date().toISOString(),
    concepts: concepts || [],
  };
}

export async function importVault(payload) {
  if (!supabase) throw new Error('Supabase not configured');
  if (!payload || !Array.isArray(payload.concepts)) {
    throw new Error('Invalid payload — expected { concepts: [...] }');
  }
  const { error: delErr } = await supabase.from('concept_details').delete().neq('id', '');
  if (delErr) throw delErr;
  const conceptsToInsert = payload.concepts.map(c => ({
    ...c,
    updated_at: c.updated_at || new Date().toISOString(),
  }));
  const { error: insErr } = await supabase.from('concept_details').insert(conceptsToInsert);
  if (insErr) throw insErr;
}
