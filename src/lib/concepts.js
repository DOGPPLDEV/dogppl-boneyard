import { supabase } from './supabase';
import { isCorePillar, PILLAR_TARGETS, CORE_PILLARS, matchesPillarFilters } from './pillars';

// Spec sort: status priority, then updatedAt desc.
const STATUS_RANK = { approved: 0, production: 1, sketch: 2, deployed: 3, buried: 4 };

export const STATUSES = ['sketch', 'approved', 'production', 'deployed', 'buried'];

export const STATUS_LABELS = {
  sketch:     'Sketch',
  approved:   'Approved',
  production: 'In Production',
  deployed:   'Published',
  buried:     'Buried',
};

export const STATUS_ACCENT = {
  sketch:     'var(--sand)',
  approved:   'var(--grass-bright)',
  production: 'var(--mud)',
  deployed:   'var(--rust)',
  buried:     'var(--bone-dim)',
};

export const ACTIVE_STATUSES = new Set(['approved', 'production', 'deployed']);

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
  { value: 'newest',   label: 'Newest first' },
  { value: 'oldest',   label: 'Oldest first' },
  { value: 'az',       label: 'A to Z' },
  { value: 'za',       label: 'Z to A' },
  { value: 'modified', label: 'Recently modified' },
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
    default:
      return compareForGrid;
  }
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
      if (!c.is_scheduled) return false;
    } else if (scheduled === 'unscheduled') {
      if (c.is_scheduled) return false;
      if (c.status === 'published' || c.status === 'deployed') return false;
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
  const res = await supabase.from('concept_details').upsert(payload);
  if (res.error) return res;

  // Auto-place on calendar when a concept is saved as `approved` with a
  // target_date set and no existing placement. Non-fatal to the save
  // itself, but the caller receives the error so it can surface a
  // warning in the modal instead of failing silently. The existing
  // sync_concept_is_scheduled trigger will flip is_scheduled once the
  // placement lands.
  let autoPlace = null;
  try {
    autoPlace = await autoPlaceIfNeeded({
      conceptId: payload.id,
      status: payload.status,
      targetDate: payload.target_date,
    });
  } catch (err) {
    console.error('[concepts] auto-place failed:', err);
    autoPlace = { error: err };
  }

  return { ...res, autoPlace };
}

// Convert an ISO date string (YYYY-MM-DD from the HTML date input) into
// the calendar_state placement key format `day-YYYY-M-D` with the month
// zero-indexed to match the calendar app's convention. Accepts a
// trailing time portion (e.g. "2026-08-15T00:00:00Z") in case a caller
// hands us a full timestamp. Returns null on bad input.
export function targetDateToDayKey(dateStr) {
  if (!dateStr) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dateStr));
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]) - 1;
  const day = Number(m[3]);
  if (Number.isNaN(year) || Number.isNaN(month) || Number.isNaN(day)) return null;
  return `day-${year}-${month}-${day}`;
}

function isPlacedAnywhere(placements, conceptId) {
  if (!placements || typeof placements !== 'object') return false;
  for (const arr of Object.values(placements)) {
    if (Array.isArray(arr) && arr.includes(conceptId)) return true;
  }
  return false;
}

// Auto-place rule (spec, 2026-08-10):
// - Fires when concept status is 'approved' AND target_date is set.
// - If the concept is already placed anywhere on the calendar, do
//   nothing (calendar is source of truth once placed; drag-to-move
//   from there).
// - Otherwise, append to placements[dayKey] and upsert the single-row
//   calendar_state.
async function autoPlaceIfNeeded({ conceptId, status, targetDate }) {
  if (!supabase || !conceptId) return { skipped: 'no-client' };
  if (status !== 'approved') return { skipped: 'not-approved' };
  if (!targetDate) return { skipped: 'no-target-date' };

  const dayKey = targetDateToDayKey(targetDate);
  if (!dayKey) return { skipped: 'bad-date' };

  const { data: row, error: readErr } = await supabase
    .from('calendar_state')
    .select('placements')
    .eq('id', 1)
    .maybeSingle();
  if (readErr) throw readErr;

  const placements = row?.placements || {};
  if (isPlacedAnywhere(placements, conceptId)) {
    return { skipped: 'already-placed' };
  }

  const existing = Array.isArray(placements[dayKey]) ? placements[dayKey] : [];
  const nextPlacements = { ...placements, [dayKey]: [...existing, conceptId] };

  // Prefer UPDATE over UPSERT: calendar_state.id=1 is seeded once by the
  // calendar app and never inserted at runtime. RLS on the table almost
  // certainly permits UPDATE for authenticated users but may not permit
  // INSERT, which is what an .upsert() attempts under the hood.
  if (row) {
    const { error: updErr } = await supabase
      .from('calendar_state')
      .update({ placements: nextPlacements })
      .eq('id', 1);
    if (updErr) throw updErr;
  } else {
    const { error: insErr } = await supabase
      .from('calendar_state')
      .insert({ id: 1, placements: nextPlacements });
    if (insErr) throw insErr;
  }
  return { placed: dayKey };
}

// Identity used for any per-concept aggregation that should treat a
// recurring format as a single entity. "Meet Josie", "Meet Bowie", "Meet
// Rocco" are each their own concept_details row but share a series
// ("Meet the Dog"), so audits roll up to the format instead of dispersing
// across the duplicates.
export function seriesKey(concept) {
  return (concept?.series && concept.series.trim()) || concept?.id || '';
}

// Roll up concepts + deployments by series, falling back to concept_id
// for unsegmented concepts. Returns a sorted list of groups suitable
// for "workhorse format" callouts: each entry has the label, member
// concept ids, and total deployment count across the group. The format
// mix audit in AUDIT.md should pull from this so duplicated instances
// of a recurring format aggregate into the parent identity instead of
// spreading thin across the duplicates.
export function aggregateBySeries(concepts, deployments) {
  const groups = new Map();
  for (const c of concepts || []) {
    const key = seriesKey(c);
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        label: c.series || c.title || c.id,
        isSeries: Boolean(c.series),
        conceptIds: [],
        deploymentCount: 0,
      });
    }
    groups.get(key).conceptIds.push(c.id);
  }
  const idToKey = new Map();
  for (const g of groups.values()) {
    for (const id of g.conceptIds) idToKey.set(id, g.key);
  }
  for (const d of deployments || []) {
    const k = idToKey.get(d.concept_id);
    if (!k) continue;
    groups.get(k).deploymentCount += 1;
  }
  return [...groups.values()].sort((a, b) => b.deploymentCount - a.deploymentCount);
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
// sketch and clears is_scheduled — placements and media are intentionally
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
    status: 'sketch',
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

export async function loadDeployments(conceptId) {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from('concept_deployments')
    .select('*')
    .eq('concept_id', conceptId)
    .order('deployed_at', { ascending: false });
  if (error) throw error;
  return data || [];
}

export async function loadAllDeployments() {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from('concept_deployments')
    .select('concept_id,deployed_at');
  if (error) throw error;
  return data || [];
}

// Budget summary used by the stats bar:
//   ytd:                 sum of budget on Published concepts deployed this year
//                        (each concept counted once)
//   quarters:            [Q1, Q2, Q3, Q4] sum of budget on concepts deployed in
//                        that quarter this year (a concept deployed in two
//                        quarters contributes its budget to both)
//   currentQuarterIdx:   0..3 index into quarters for the current quarter
//   currentQuarterSpend: convenience accessor for quarters[currentQuarterIdx]
//   allocated:           sum of budget on Approved/In-Production concepts
//                        (not yet "Published") — the upcoming spend
//   coverage:            { published, budgetedPublished } so we can show
//                        "x of y published concepts have a budget" if needed
export function computeBudgetSummary(concepts, deployments, now = new Date()) {
  const year = now.getFullYear();
  const currentQuarterIdx = Math.floor(now.getMonth() / 3);

  const budgetById = {};
  let published = 0;
  let budgetedPublished = 0;
  let allocated = 0;
  for (const c of concepts) {
    // Archived concepts are shelved and shouldn't influence YTD or
    // upcoming budget totals.
    if (c.is_archived) continue;
    if (c.status === 'deployed') {
      published++;
      if (c.budget != null) {
        budgetedPublished++;
        budgetById[c.id] = Number(c.budget) || 0;
      }
    } else if ((c.status === 'approved' || c.status === 'production') && c.budget != null) {
      allocated += Number(c.budget) || 0;
    }
  }

  // For each concept that has both budget and a Published status, find the
  // set of quarters (current year) it was deployed in.
  const conceptQuarters = new Map(); // conceptId -> Set<0..3>
  for (const d of deployments || []) {
    if (!d.deployed_at || !(d.concept_id in budgetById)) continue;
    const dt = new Date(d.deployed_at);
    if (Number.isNaN(dt.getTime()) || dt.getFullYear() !== year) continue;
    const q = Math.floor(dt.getMonth() / 3);
    if (!conceptQuarters.has(d.concept_id)) conceptQuarters.set(d.concept_id, new Set());
    conceptQuarters.get(d.concept_id).add(q);
  }

  const quarters = [0, 0, 0, 0];
  let ytd = 0;
  for (const [cid, qs] of conceptQuarters) {
    const b = budgetById[cid];
    if (!b) continue;
    if (qs.size > 0) ytd += b;
    for (const q of qs) quarters[q] += b;
  }

  return {
    ytd,
    quarters,
    currentQuarterIdx,
    currentQuarterSpend: quarters[currentQuarterIdx],
    allocated,
    coverage: { published, budgetedPublished },
  };
}

export async function addDeployment({ conceptId, deployedAt, channel, notes }) {
  if (!supabase) return { error: null };
  return await supabase.from('concept_deployments').insert({
    concept_id: conceptId,
    deployed_at: deployedAt,
    channel,
    notes: notes || null,
  });
}

export async function removeDeployment(id) {
  if (!supabase) return { error: null };
  return await supabase.from('concept_deployments').delete().eq('id', id);
}

// ─── JSON Export / Import ───────────────────────────────────────────────
// Export pulls concepts + deployments into a single JSON document.
// Import replaces the entire vault (with strong confirmation upstream).

export async function exportVault() {
  if (!supabase) return null;
  const [{ data: concepts }, { data: deployments }] = await Promise.all([
    supabase.from('concept_details').select('*'),
    supabase.from('concept_deployments').select('*'),
  ]);
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    concepts: concepts || [],
    deployments: deployments || [],
  };
}

export async function importVault(payload) {
  if (!supabase) throw new Error('Supabase not configured');
  if (!payload || !Array.isArray(payload.concepts)) {
    throw new Error('Invalid payload — expected { concepts: [...] }');
  }
  // Wipe and replace. The FK cascade on concept_deployments handles the
  // dependent rows when concept_details rows are deleted.
  const { error: delErr } = await supabase.from('concept_details').delete().neq('id', '');
  if (delErr) throw delErr;
  const conceptsToInsert = payload.concepts.map(c => ({
    ...c,
    updated_at: c.updated_at || new Date().toISOString(),
  }));
  const { error: insErr } = await supabase.from('concept_details').insert(conceptsToInsert);
  if (insErr) throw insErr;
  if (Array.isArray(payload.deployments) && payload.deployments.length > 0) {
    const { error: depErr } = await supabase.from('concept_deployments').insert(payload.deployments);
    if (depErr) throw depErr;
  }
}
