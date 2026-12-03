'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  STATUSES,
  STATUS_LABELS,
  TIERS,
  FORMAT_OPTIONS,
  EPIGRAM_FORMATS,
  EPIGRAM_TYPES,
  saveConcept,
  autoSaveConcept,
  loadSnapshots,
  writeSnapshotAndTrim,
  deleteSnapshotsAfter,
  deleteConcept,
  duplicateConcept,
  genConceptId,
  setConceptArchived,
  statusAutoArchives,
} from '@/lib/concepts';
import { CORE_PILLARS, pillarLabel } from '@/lib/pillars';
import {
  listConceptMedia,
  uploadMedia,
  deleteMedia,
  signedUrl,
  signedDownloadUrl,
  deriveDownloadName,
  validateFile,
  isImage,
  isVideo,
} from '@/lib/media';
import {
  REQUEST_TYPES,
  loadRequests,
  createRequest,
  notifySlack,
  getAdminUserId,
  notifyCaptionSubmit,
  notifyCaptionEdited,
} from '@/lib/requests';
import { supabase } from '@/lib/supabase';
import { displayNameFor } from '@/lib/users';

const EMPTY_DRAFT = {
  id: '',
  title: '',
  description: '',
  pillar: 'DOG',
  preferred_format: 'IG Single Image',
  epigram_type: '',
  status: 'idea',
  tier: 'T2',
  budget: '',
  brief: '',
  notes: '',
  caption: '',
  mentions: '',
  source: '',
  asset_links: '',
  asset_tags: '',
  series: '',
  asset_due_date: '',
  posting_date: '',
};

const TIER_TOOLTIP = [
  { tier: 'T1 (Heavy lift)', body: 'Anchors the brand. Full production, quarterly cadence. Brand films, anniversary pieces, major partnerships. Typical budget: $25k–100k+.' },
  { tier: 'T2 (Medium lift)', body: 'Recurring series. 1–2 week lead time. Member episodes, Rufferee tips, themed series. Typical budget: $1k–10k per piece.' },
  { tier: 'T3 (Low lift)', body: 'Fast-turn, repeatable. 0–3 day lead. Single images, simple Reels, templates. Typical budget: under $500 / mostly internal team time.' },
];

export default function ConceptModal({ open, concept, byId, allConcepts = [], userMap = {}, currentUserId = null, requestFlag = null, onClose, onSaved, onDeleted, onDuplicated, onArchiveToggled }) {
  const isNew = !concept;
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [showBudget, setShowBudget] = useState(false);
  const [adminUserId, setAdminUserId] = useState(null);

  // Auto-save + history state.
  const [dirty, setDirty] = useState(false);
  const [saveStatus, setSaveStatus] = useState('idle'); // idle | saving | saved | error
  const [lastSavedAt, setLastSavedAt] = useState(null);
  const [snapshots, setSnapshots] = useState([]);
  const [cursor, setCursor] = useState(-1);
  const [snapshotsLoaded, setSnapshotsLoaded] = useState(false);
  const autoSaveInFlightRef = useRef(false);
  // Edit generation counter — bumped on every user keystroke. Captured
  // at auto-save start; if it differs at auto-save completion, the user
  // typed during the save, so we leave dirty=true so the next debounce
  // tick catches the newer edits.
  const editGenerationRef = useRef(0);

  // Resolve the admin user id once per session. Cached inside
  // getAdminUserId so this only hits the DB on the first modal open.
  useEffect(() => {
    let cancelled = false;
    getAdminUserId().then(id => {
      if (!cancelled) setAdminUserId(id);
    });
    return () => { cancelled = true; };
  }, []);

  const isAdmin = Boolean(currentUserId && adminUserId && currentUserId === adminUserId);

  // Reset draft when the modal opens with a different concept.
  useEffect(() => {
    if (!open) return;
    if (concept) {
      setDraft({
        id: concept.id,
        title: concept.title || '',
        description: concept.description || '',
        pillar: concept.pillar || 'DOG',
        preferred_format: concept.preferred_format || 'IG Single Image',
        epigram_type: concept.epigram_type || '',
        status: concept.status || 'approved',
        tier: concept.tier || 'T2',
        budget: concept.budget == null ? '' : String(concept.budget),
        brief: concept.brief || '',
        notes: concept.notes || '',
        caption: concept.caption || '',
        mentions: concept.mentions || '',
        source: concept.source || '',
        asset_links: concept.asset_links || '',
        asset_tags: concept.asset_tags || '',
series: concept.series || '',
        asset_due_date: concept.asset_due_date || '',
        posting_date: concept.posting_date || '',
      });
      // Reveal budget by default when a concept already has one so Alex
      // isn't surprised by a hidden value; otherwise start collapsed.
      setShowBudget(concept.budget != null && Number(concept.budget) > 0);
    } else {
      setDraft({ ...EMPTY_DRAFT, id: genConceptId() });
      setShowBudget(false);
    }
    setError(null);
    // Reset auto-save + history session state for the new modal open.
    setDirty(false);
    setSaveStatus('idle');
    setLastSavedAt(null);
    setSnapshots([]);
    setCursor(-1);
    setSnapshotsLoaded(false);
    autoSaveInFlightRef.current = false;
    // Only reset when the modal opens or a different concept is loaded.
    // Auto-save pushes fresh field values up to the parent grid, which
    // causes the concept prop to change reference — but the id stays
    // the same, so we don't want to wipe the user's in-progress draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, concept?.id]);

  // Load prior history snapshots (or seed one from the current concept
  // if this concept has never been snapshotted). The seed lets Undo
  // walk back to "the state as you opened it" even for the very first
  // edit — otherwise the first auto-save would be the earliest thing
  // Undo could reach.
  useEffect(() => {
    if (!open || isNew || !concept?.id) return;
    let cancelled = false;
    (async () => {
      try {
        const rows = await loadSnapshots(concept.id);
        if (cancelled) return;
        if (rows.length === 0) {
          const seed = extractSnapshotFields(concept);
          const { data: seedRow, error: seedErr } = await writeSnapshotAndTrim(concept.id, seed);
          if (cancelled) return;
          if (seedErr || !seedRow) {
            setSnapshots([]);
            setCursor(-1);
          } else {
            setSnapshots([seedRow]);
            setCursor(0);
          }
        } else {
          setSnapshots(rows);
          setCursor(rows.length - 1);
        }
      } catch (err) {
        console.warn('[history] load failed:', err.message || err);
      } finally {
        if (!cancelled) setSnapshotsLoaded(true);
      }
    })();
    return () => { cancelled = true; };
  }, [open, isNew, concept?.id]);

  // Escape closes.
  useEffect(() => {
    if (!open) return;
    const onKey = e => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const set = useCallback((k, v) => {
    setDraft(d => ({ ...d, [k]: v }));
    setDirty(true);
    editGenerationRef.current += 1;
  }, []);

  // Debounced auto-save. Fires 1s after the last field change while
  // dirty. Skips new concepts (they need explicit Save to exist in DB
  // in the first place) and pauses while snapshots are still loading
  // or a manual save is in flight.
  useEffect(() => {
    if (!open || isNew || !concept?.id) return;
    if (!dirty || !snapshotsLoaded || saving) return;
    if (!draft.title.trim()) return;
    const timer = setTimeout(() => {
      performAutoSave();
    }, 1000);
    return () => clearTimeout(timer);
    // performAutoSave is a stable enclosed closure — it reads latest
    // state via the setters, so we don't need it in deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, dirty, open, isNew, concept?.id, snapshotsLoaded, saving]);

  async function performAutoSave() {
    if (autoSaveInFlightRef.current) return;
    if (!concept?.id) return;
    autoSaveInFlightRef.current = true;
    const generationAtStart = editGenerationRef.current;
    setSaveStatus('saving');
    try {
      const fields = extractAutoSaveFields(draft, concept);

      // If the user is "in the past" (cursor < latest) and made a new
      // edit, truncate the divergent branch before writing the new
      // snapshot so history stays linear.
      if (cursor >= 0 && cursor < snapshots.length - 1) {
        const keepUpTo = snapshots[cursor]?.id;
        if (keepUpTo) {
          await deleteSnapshotsAfter(concept.id, keepUpTo);
          setSnapshots(prev => prev.slice(0, cursor + 1));
        }
      }

      const { error: writeErr } = await autoSaveConcept(concept.id, fields);
      if (writeErr) throw writeErr;

      const snapshot = { ...extractSnapshotFields(concept), ...fields };
      const { data: newRow, error: snapErr } = await writeSnapshotAndTrim(concept.id, snapshot);
      if (snapErr) throw snapErr;

      if (newRow) {
        setSnapshots(prev => [...prev, newRow]);
        setCursor(prev => prev + 1);
      }
      // Push the fresh fields up to the parent grid so the card and any
      // other view reflect the auto-saved state without waiting for a
      // full refresh. keepOpen prevents the modal from closing.
      onSaved({ id: concept.id, ...fields }, { keepOpen: true });
      // Only clear dirty if the user didn't type anything new during the
      // save. Otherwise the newer edits are still pending and the next
      // debounce tick should fire.
      if (editGenerationRef.current === generationAtStart) {
        setDirty(false);
      }
      setSaveStatus('saved');
      setLastSavedAt(Date.now());
    } catch (err) {
      console.warn('[auto-save] failed:', err.message || err);
      setSaveStatus('error');
    } finally {
      autoSaveInFlightRef.current = false;
    }
  }

  const onUndo = useCallback(async () => {
    if (cursor <= 0 || !concept?.id) return;
    const target = snapshots[cursor - 1]?.snapshot;
    if (!target) return;
    setSaveStatus('saving');
    try {
      // Restore the whole snapshot to the DB, including state-machine
      // columns (caption_status etc). Undo is meant to fully revert.
      const { error: saveErr } = await saveConcept({ id: concept.id, ...target });
      if (saveErr) throw saveErr;
      // Reflect the restored values in the draft so the modal shows
      // what the DB now holds. Preserve the concept id.
      setDraft(d => ({
        ...d,
        title:            target.title            ?? '',
        description:      target.description      ?? '',
        pillar:           target.pillar           ?? 'DOG',
        preferred_format: target.preferred_format ?? 'IG Single Image',
        epigram_type:     target.epigram_type     ?? '',
        status:           target.status           ?? 'idea',
        tier:             target.tier             ?? 'T2',
        budget:           target.budget == null ? '' : String(target.budget),
        brief:            target.brief            ?? '',
        notes:            target.notes            ?? '',
        caption:          target.caption          ?? '',
        mentions:         target.mentions         ?? '',
        source:           target.source           ?? '',
        asset_links:      target.asset_links      ?? '',
        asset_tags: target.asset_tags ?? '',
        series:           target.series           ?? '',
        asset_due_date:   target.asset_due_date   ?? '',
        posting_date:     target.posting_date     ?? '',
      }));
      setCursor(cursor - 1);
      setDirty(false); // restore is not a user edit — don't re-fire auto-save
      setSaveStatus('saved');
      setLastSavedAt(Date.now());
      // Push the restored fields up so the caption approval block and
      // the card reflect the reverted caption_status / values without a
      // page refresh. keepOpen keeps the modal on-screen.
      onSaved({ id: concept.id, ...target }, { keepOpen: true });
    } catch (err) {
      console.warn('[undo] failed:', err.message || err);
      setSaveStatus('error');
    }
  }, [cursor, snapshots, concept?.id, onSaved]);

  // Cmd+Z / Ctrl+Z triggers Undo, but only when focus is NOT inside a
  // text input or textarea — otherwise the browser's native "undo my
  // last typed word" inside the field would be hijacked.
  useEffect(() => {
    if (!open) return;
    const onKey = e => {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.key !== 'z' && e.key !== 'Z') return;
      if (e.shiftKey) return; // reserved for potential redo later
      const tag = e.target?.tagName?.toLowerCase();
      const editable = tag === 'input' || tag === 'textarea' || e.target?.isContentEditable;
      if (editable) return;
      e.preventDefault();
      onUndo();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onUndo]);

  if (!open) return null;

  async function onSave({ approving = false, submitting = false } = {}) {
    if (!draft.title.trim()) { setError('A concept needs a name.'); return; }
    if (submitting && !draft.caption.trim()) {
      setError('Add a caption before submitting for approval.');
      return;
    }
    setError(null);
    setSaving(true);
    const budgetApplies = draft.tier === 'T1' || draft.tier === 'T2';
    const budgetRaw = String(draft.budget || '').replace(/[^\d]/g, '');
    const budgetVal = budgetApplies && budgetRaw ? parseInt(budgetRaw, 10) : null;
    const epigramApplies = EPIGRAM_FORMATS.has(draft.preferred_format);

    // Approve overrides the status dropdown — clicking Approve always
    // sets the concept to Approved even if the admin left a different
    // value in the status field.
    const effectiveStatus = approving ? 'approved' : draft.status;

    // Scheduled is a terminal state: flipping to it auto-archives so the
    // concept drops out of the active grid. The reverse (moving away from
    // scheduled) is deliberately NOT auto-unarchived — user unarchives
    // manually from the Archive chip if they want to roll it back.
    const shouldArchive = statusAutoArchives(effectiveStatus)
      ? true
      : (concept?.is_archived ?? false);

    // Caption approval state machine on save.
    const newCaption = draft.caption.trim() || null;
    const oldCaption = concept?.caption || null;
    const captionChanged = (oldCaption || '') !== (newCaption || '');
    const priorCapStatus = concept?.caption_status ?? null;

    let captionStatus = priorCapStatus;
    let captionPrevious = concept?.caption_previous ?? null;
    let captionSubmittedAt = concept?.caption_submitted_at ?? null;
    let captionSubmittedBy = concept?.caption_submitted_by ?? null;
    let captionReviewedAt = concept?.caption_reviewed_at ?? null;
    let notifyEdit = null;
    let notifySubmit = false;

    if (submitting) {
      // Save + Submit in one shot. Persists the (possibly-edited)
      // caption AND flips caption_status to 'proposed' so Carly does
      // not need a separate Save click before submitting.
      captionStatus = 'proposed';
      captionSubmittedAt = new Date().toISOString();
      captionSubmittedBy = currentUserId || captionSubmittedBy;
      captionReviewedAt = null;
      captionPrevious = null;
      notifySubmit = true;
    } else if (approving) {
      captionStatus = 'approved';
      captionReviewedAt = new Date().toISOString();
      captionPrevious = null;
    } else if (priorCapStatus === 'proposed' && captionChanged && newCaption) {
      // Admin edited a proposed caption inline and clicked Save.
      captionStatus = 'edited';
      captionPrevious = oldCaption;
      captionReviewedAt = new Date().toISOString();
      notifyEdit = {
        submitterUserId: concept.caption_submitted_by,
        captionOriginal: oldCaption || '',
        captionEdited: newCaption || '',
      };
    } else if (priorCapStatus === 'approved' && captionChanged) {
      // Approved caption was re-edited — require re-submission.
      captionStatus = null;
      captionReviewedAt = null;
      captionPrevious = null;
    }

    const payload = {
      id: draft.id,
      title: draft.title.trim(),
      description: draft.description.trim() || null,
      pillar: draft.pillar,
      preferred_format: draft.preferred_format || null,
      epigram_type: epigramApplies ? (draft.epigram_type || null) : null,
      tier: draft.tier || null,
      budget: budgetVal,
      status: effectiveStatus,
      is_archived: shouldArchive,
      brief: draft.brief.trim() || null,
      notes: draft.notes.trim() || null,
      caption: newCaption,
      mentions: draft.mentions.trim() || null,
      source: draft.source.trim() || null,
      asset_links: draft.asset_links.trim() || null,
      asset_tags: draft.asset_tags || null,
series: draft.series.trim() || null,
      asset_due_date: draft.asset_due_date || null,
      posting_date: draft.posting_date || null,
      caption_status: captionStatus,
      caption_previous: captionPrevious,
      caption_submitted_at: captionSubmittedAt,
      caption_submitted_by: captionSubmittedBy,
      caption_reviewed_at: captionReviewedAt,
    };

    const { error: saveErr } = await saveConcept(payload, { isNew });
    setSaving(false);
    if (saveErr) { setError(saveErr.message); return; }

    // Manual save also snapshots so Undo can walk back through explicit
    // Save/Approve/Submit points, not just auto-saves. Non-fatal: the
    // DB write is already committed either way. Only fire for existing
    // concepts — a fresh insert has no prior state worth diffing.
    if (!isNew) {
      const snapshot = extractSnapshotFields(payload);
      const { data: newRow } = await writeSnapshotAndTrim(payload.id, snapshot);
      if (newRow) {
        setSnapshots(prev => [...prev, newRow]);
        setCursor(prev => prev + 1);
      }
      setLastSavedAt(Date.now());
      setSaveStatus('saved');
      setDirty(false);
    }

    // Fire the edit-notification email out of band. Non-fatal: the DB
    // write is already committed, so a Resend outage does not block the
    // save. Errors surface in the console but the modal still closes
    // because onSaved() runs regardless.
    if (notifyEdit) {
      const submitter = notifyEdit.submitterUserId
        ? userMap?.[notifyEdit.submitterUserId]
        : null;
      const toEmail = submitter?.email || null;
      if (toEmail) {
        const editor = currentUserId ? userMap?.[currentUserId] : null;
        const { error: emailErr } = await notifyCaptionEdited({
          toEmail,
          submitterName: submitter?.display_name || submitter?.email || null,
          editorName: editor?.display_name || editor?.email || null,
          concept: { id: draft.id, title: draft.title.trim() },
          byId,
          captionOriginal: notifyEdit.captionOriginal,
          captionEdited: notifyEdit.captionEdited,
          appOrigin: window.location.origin,
        });
        if (emailErr) {
          console.warn('[caption edit] email notify failed:', emailErr.message);
        }
      }
    }

    // Slack ping for a fresh caption submission. Also non-fatal.
    if (notifySubmit) {
      const submitter = currentUserId ? userMap?.[currentUserId] : null;
      const { error: slackErr } = await notifyCaptionSubmit({
        concept: { ...concept, ...payload },
        byId,
        submitterLabel: submitter?.display_name || submitter?.email || 'someone',
        appOrigin: window.location.origin,
      });
      if (slackErr) {
        console.warn('[caption submit] slack notify failed:', slackErr.message);
      }
    }

    onSaved(payload);
  }

  async function onApprove() {
    await onSave({ approving: true });
  }

  async function onSubmitCaption() {
    await onSave({ submitting: true });
  }

  async function onDuplicate() {
    if (!concept) return;
    setError(null);
    setSaving(true);
    const { error, concept: dup } = await duplicateConcept(concept, allConcepts);
    setSaving(false);
    if (error) { setError(error.message); return; }
    onDuplicated?.(dup);
  }

  async function onDelete() {
    if (!concept) return;
    if (!confirm(`Permanently remove "${concept.title}" from the boneyard? This cannot be undone. (Use Archive if you just want to shelve it.)`)) return;
    setSaving(true);
    const { error } = await deleteConcept(concept.id);
    setSaving(false);
    if (error) { setError(error.message); return; }
    onDeleted(concept.id);
  }

  async function onToggleArchive() {
    if (!concept) return;
    const nextArchived = !concept.is_archived;
    setSaving(true);
    setError(null);
    const { error } = await setConceptArchived(concept.id, nextArchived);
    setSaving(false);
    if (error) { setError(error.message); return; }
    onArchiveToggled?.(concept.id, nextArchived);
  }

  // Include the loaded format in the dropdown even if it's outside the
  // canonical list, so editing a legacy concept doesn't silently lose it.
  const formatOptions = FORMAT_OPTIONS.includes(draft.preferred_format)
    ? FORMAT_OPTIONS
    : [draft.preferred_format, ...FORMAT_OPTIONS];

  // Same for pillar — the DB may carry "Timely", "Events", etc.
  const pillarOptions = CORE_PILLARS.includes(draft.pillar)
    ? CORE_PILLARS
    : [draft.pillar, ...CORE_PILLARS];

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center px-6 py-12 overflow-y-auto"
      style={{ background: 'rgba(24,24,24,0.35)', backdropFilter: 'blur(8px)' }}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="bg-paw-card border border-strong max-w-[720px] w-full p-8 sm:p-12 mb-12 relative">
        <button
          onClick={onClose}
          aria-label="Close"
          className="absolute top-4 right-4 w-8 h-8 flex items-center justify-center text-bone-dim hover:text-bone text-2xl"
        >
          ×
        </button>

        <div className="flex items-start justify-between gap-4 mb-1 pr-8">
          <div className="font-mono text-[11px] uppercase tracking-[0.18em] text-mud flex items-center gap-2 flex-wrap">
            <span>{isNew ? 'New Concept' : `${byId || draft.id} · ${STATUS_LABELS[draft.status] || draft.status}`}</span>
            {!isNew && <SaveStatusChip status={saveStatus} lastSavedAt={lastSavedAt} />}
          </div>
          <div className="flex items-center gap-2">
            {!isNew && (
              <button
                onClick={onUndo}
                disabled={cursor <= 0 || saving}
                title={cursor <= 0 ? 'Nothing to undo' : 'Restore the previous version (⌘Z)'}
                className="font-mono text-[10px] uppercase tracking-[0.18em] text-mud border border-mud px-3 py-1.5 hover:text-bone hover:border-bone transition-colors disabled:opacity-40 whitespace-nowrap"
              >
                ↶ Undo
              </button>
            )}
            {!isNew && (
              <button
                onClick={onDuplicate}
                disabled={saving}
                title="Create a copy of this concept as a new Idea Proposed"
                className="font-mono text-[10px] uppercase tracking-[0.18em] text-mud border border-mud px-3 py-1.5 hover:text-bone hover:border-bone transition-colors disabled:opacity-60 whitespace-nowrap"
              >
                + Duplicate
              </button>
            )}
            {!isNew && <GetLinkButton concept={concept} />}
          </div>
        </div>
        <h2 className="font-display text-4xl font-light tracking-[-0.02em] opsz-72 mb-2">
          {isNew ? 'Add to the Boneyard' : (concept.title || '(untitled)')}
        </h2>
        {!isNew && (
          <EditedBy concept={concept} userMap={userMap} className="mb-4" />
        )}
        {!isNew && concept?.is_archived && (
          <div
            className="mb-6 font-mono text-[10px] uppercase tracking-[0.18em] px-3 py-2 border"
            style={{ background: 'rgba(191,179,165,0.32)', color: 'var(--bone)', borderColor: 'var(--sand)' }}
          >
            This concept is archived. It stays hidden from the main grid until you unarchive it.
          </div>
        )}
        {isNew && <div className="mb-8" />}

        <Field label="Concept Name">
          <Input value={draft.title} onChange={v => set('title', v)} placeholder='e.g. "Worth It"' />
        </Field>


        <div className="grid sm:grid-cols-3 gap-4">
          <Field label="Pillar">
            <Select value={draft.pillar} onChange={v => set('pillar', v)}>
              {pillarOptions.map(p => <option key={p} value={p}>{pillarLabel(p)}</option>)}
            </Select>
          </Field>
          <Field label="Format">
            <Select value={draft.preferred_format} onChange={v => set('preferred_format', v)}>
              {formatOptions.map(f => <option key={f} value={f}>{f}</option>)}
            </Select>
          </Field>
          <Field label="Status">
            <Select value={draft.status} onChange={v => set('status', v)}>
              {STATUSES.map(s => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}
            </Select>
          </Field>
        </div>

        <div className="grid sm:grid-cols-2 gap-4">
          <Field label="Asset due date">
            <DateInput value={draft.asset_due_date} onChange={v => set('asset_due_date', v)} />
          </Field>
          <Field label="Posting date">
            <DateInput value={draft.posting_date} onChange={v => set('posting_date', v)} />
          </Field>
        </div>

        {EPIGRAM_FORMATS.has(draft.preferred_format) && (
          <Field label="Epigram type">
            <Select value={draft.epigram_type} onChange={v => set('epigram_type', v)}>
              <option value="">— pick one —</option>
              {(EPIGRAM_TYPES.includes(draft.epigram_type) || !draft.epigram_type
                ? EPIGRAM_TYPES
                : [draft.epigram_type, ...EPIGRAM_TYPES]
              ).map(t => <option key={t} value={t}>{t}</option>)}
            </Select>
          </Field>
        )}

        <div className={`grid gap-4 ${(draft.tier === 'T1' || draft.tier === 'T2') ? 'sm:grid-cols-2' : 'sm:grid-cols-1'}`}>
          <div className="mb-6">
            <div className="flex items-center gap-1.5 mb-2">
              <label className="block font-mono text-[10px] uppercase tracking-[0.18em] text-bone-dim">Tier</label>
              <TierInfo />
            </div>
            <Select value={draft.tier} onChange={v => set('tier', v)}>
              {TIERS.map(t => <option key={t} value={t}>{t}</option>)}
            </Select>
          </div>
          {(draft.tier === 'T1' || draft.tier === 'T2') && (
            showBudget ? (
              <Field label="Budget (USD)">
                <CurrencyInput value={draft.budget} onChange={v => set('budget', v)} />
              </Field>
            ) : (
              <div className="mb-6 flex items-end">
                <button
                  type="button"
                  onClick={() => setShowBudget(true)}
                  className="font-mono text-[10px] uppercase tracking-[0.18em] text-mud hover:text-bone border border-strong hover:border-bone px-3 py-2.5 transition-colors"
                >
                  Show budget
                </button>
              </div>
            )
          )}
        </div>

        <Field label="Brief — the case for the idea">
          <LinkableTextarea value={draft.brief} onChange={v => set('brief', v)} placeholder="What is this? Who is it for? Why does it matter?" rows={4} />
        </Field>

        <Field label="Caption">
          <Textarea value={draft.caption} onChange={v => set('caption', v)} placeholder="The post copy as it will read on the feed." rows={3} />
        </Field>

        {!isNew && (
          <CaptionApprovalBlock
            concept={concept}
            draftCaption={draft.caption}
            isAdmin={isAdmin}
            userMap={userMap}
            busy={saving}
            onSubmitCaption={onSubmitCaption}
            onApprove={onApprove}
          />
        )}

        <div className="grid sm:grid-cols-2 gap-4">
          <Field label="Mentions">
            <Textarea value={draft.mentions} onChange={v => set('mentions', v)} placeholder="@dogppl, @collaborator…" rows={1} />
          </Field>
          <Field label="Source">
            <SourceInput value={draft.source} onChange={v => set('source', v)} placeholder="Who or where this came from." />
          </Field>
        </div>

        <Field label="Asset Links — one per line">
          <AssetLinksField value={draft.asset_links} onChange={v => set('asset_links', v)} />
        </Field>

        <Field label='Series — optional grouping ("Meet the Dog", "Rufferee Canine Edu"…)'>
          <Input value={draft.series} onChange={v => set('series', v)} placeholder="Leave blank for one-off concepts." />
        </Field>

        {!isNew && (
<MediaSection
conceptId={draft.id}
conceptTitle={draft.title}
assetTags={draft.asset_tags}
onAssetTagsChange={v => set('asset_tags', v)}
/>
)}

        {!isNew && (
          <RequestSection
            concept={concept}
            byId={byId}
            userMap={userMap}
            highlightOpen={requestFlag === 'open'}
          />
        )}

        {error && (
          <div className="mt-6 text-rust text-sm border border-rust/30 px-3 py-2">{error}</div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 mt-8 pt-6 border-t border-subtle">
          <div className="flex flex-wrap gap-2">
            {!isNew && (
              <button
                onClick={onDelete}
                disabled={saving}
                className="text-rust border border-rust text-xs font-medium uppercase tracking-[0.08em] px-5 py-3 hover:bg-rust hover:text-bone transition-colors disabled:opacity-60"
              >Bury Forever</button>
            )}
            {!isNew && (
              <button
                onClick={onToggleArchive}
                disabled={saving}
                title={concept.is_archived ? 'Restore to the active vault' : 'Hide from the main grid; can be restored later'}
                className="text-bone-dim border border-strong text-xs font-medium uppercase tracking-[0.08em] px-5 py-3 hover:text-bone hover:border-bone transition-colors disabled:opacity-60"
              >{concept.is_archived ? 'Unarchive' : 'Archive'}</button>
            )}
          </div>
          <div className="flex gap-2">
            <button
              onClick={onClose}
              disabled={saving}
              className="text-bone border border-strong text-xs font-medium uppercase tracking-[0.08em] px-5 py-3 hover:border-bone transition-colors"
            >Cancel</button>
            <button
              onClick={onSave}
              disabled={saving}
              className="bg-bone text-paw text-xs font-semibold uppercase tracking-[0.08em] px-5 py-3 hover:bg-mud hover:text-bone transition-colors disabled:opacity-60"
            >{saving ? 'Saving…' : 'Save'}</button>
          </div>
        </div>
      </div>
    </div>
  );
}

// Small ambient status chip near the modal id/status line. Ticks every
// 15s so a "Saved 45s ago" label doesn't get stale while the user reads
// the concept without editing.
function SaveStatusChip({ status, lastSavedAt }) {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!lastSavedAt || status !== 'saved') return;
    const timer = setInterval(() => setTick(t => t + 1), 15000);
    return () => clearInterval(timer);
  }, [lastSavedAt, status]);
  if (status === 'idle') return null;
  if (status === 'saving') {
    return (
      <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-mud">
        Saving…
      </span>
    );
  }
  if (status === 'error') {
    return (
      <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-rust">
        Save failed — retrying on next edit
      </span>
    );
  }
  // 'saved'
  const label = lastSavedAt ? `Saved ${relativeSince(lastSavedAt)}` : 'Saved';
  return (
    <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-grass-bright">
      {label}
    </span>
  );
}

function relativeSince(ms) {
  const diff = Math.max(0, Date.now() - ms);
  const sec = Math.round(diff / 1000);
  if (sec < 5) return 'just now';
  if (sec < 60) return `${sec}s ago`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  return `${hr}h ago`;
}

// Fields the debounced auto-save writes back to concept_details. The
// caption_status state machine columns are intentionally excluded so
// typing never accidentally fires an approval-flow transition — those
// only change on explicit Save / Approve / Submit.
function extractAutoSaveFields(draft, concept) {
  const budgetApplies = draft.tier === 'T1' || draft.tier === 'T2';
  const budgetRaw = String(draft.budget || '').replace(/[^\d]/g, '');
  const budgetVal = budgetApplies && budgetRaw ? parseInt(budgetRaw, 10) : null;
  const epigramApplies = EPIGRAM_FORMATS.has(draft.preferred_format);
  const shouldArchive = statusAutoArchives(draft.status)
    ? true
    : (concept?.is_archived ?? false);
  return {
    title:            draft.title.trim(),
    description:      draft.description.trim() || null,
    pillar:           draft.pillar,
    preferred_format: draft.preferred_format || null,
    epigram_type:     epigramApplies ? (draft.epigram_type || null) : null,
    tier:             draft.tier || null,
    budget:           budgetVal,
    status:           draft.status,
    is_archived:      shouldArchive,
    brief:            draft.brief.trim() || null,
    notes:            draft.notes.trim() || null,
    caption:          draft.caption.trim() || null,
    mentions:         draft.mentions.trim() || null,
    source:           draft.source.trim() || null,
    asset_links:      draft.asset_links.trim() || null,
    asset_tags:         draft.asset_tags || null,
    series:           draft.series.trim() || null,
    asset_due_date:   draft.asset_due_date || null,
    posting_date:     draft.posting_date || null,
  };
}

// Frozen row content captured into concept_history. Explicit column list
// (rather than a plain `...row` spread) so we don't accidentally snapshot
// autoincrementing metadata like updated_at, created_at, ids, or the
// legacy target_date column that Phase 1 retired.
function extractSnapshotFields(row) {
  if (!row) return {};
  return {
    title:                row.title                ?? null,
    description:          row.description          ?? null,
    pillar:               row.pillar               ?? null,
    preferred_format:     row.preferred_format     ?? null,
    epigram_type:         row.epigram_type         ?? null,
    tier:                 row.tier                 ?? null,
    budget:               row.budget               ?? null,
    status:               row.status               ?? null,
    is_archived:          row.is_archived          ?? false,
    brief:                row.brief                ?? null,
    notes:                row.notes                ?? null,
    caption:              row.caption              ?? null,
    mentions:             row.mentions             ?? null,
    source:               row.source               ?? null,
    asset_links:          row.asset_links          ?? null,
    asset_tags:              row.asset_tags              ?? null,
    series:               row.series               ?? null,
    asset_due_date:       row.asset_due_date       ?? null,
    posting_date:         row.posting_date         ?? null,
    caption_status:       row.caption_status       ?? null,
    caption_previous:     row.caption_previous     ?? null,
    caption_submitted_at: row.caption_submitted_at ?? null,
    caption_submitted_by: row.caption_submitted_by ?? null,
    caption_reviewed_at:  row.caption_reviewed_at  ?? null,
  };
}

function Field({ label, children }) {
  return (
    <div className="mb-6">
      <label className="block font-mono text-[10px] uppercase tracking-[0.18em] text-bone-dim mb-2">{label}</label>
      {children}
    </div>
  );
}

function Input({ value, onChange, placeholder }) {
  return (
    <input
      type="text"
      value={value}
      onChange={e => onChange(e.target.value)}
      placeholder={placeholder}
      className="w-full bg-paw-deep border border-strong text-bone text-sm px-3.5 py-3 outline-none focus:border-bone transition-colors"
    />
  );
}

function Textarea({ value, onChange, placeholder, rows = 4 }) {
  const ref = useRef(null);
  useEffect(() => {
    if (ref.current) {
      ref.current.style.height = 'auto';
      ref.current.style.height = ref.current.scrollHeight + 'px';
    }
  }, [value]);
  return (
    <textarea
      ref={ref}
      value={value}
      onChange={e => onChange(e.target.value)}
      placeholder={placeholder}
      rows={rows}
      style={{ overflow: 'hidden', resize: 'none' }}
      className="w-full bg-paw-deep border border-strong text-bone text-sm px-3.5 py-3 outline-none focus:border-bone transition-colors leading-relaxed"
    />
  );
}

function CurrencyInput({ value, onChange }) {
  // Strip non-digits as the user types so the stored draft is always a
  // clean whole-dollar string. Empty string = null on save.
  const handle = e => {
    const cleaned = e.target.value.replace(/[^\d]/g, '');
    onChange(cleaned);
  };
  const display = value === '' || value == null
    ? ''
    : Number(String(value).replace(/[^\d]/g, '')).toLocaleString('en-US');
  return (
    <div className="relative">
      <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-bone-dim text-sm pointer-events-none">$</span>
      <input
        type="text"
        inputMode="numeric"
        value={display}
        onChange={handle}
        placeholder="—"
        className="w-full bg-paw-deep border border-strong text-bone text-sm pl-7 pr-3.5 py-3 outline-none focus:border-bone transition-colors"
      />
    </div>
  );
}

// Renders the caption approval controls (Submit for approval / Approve /
// state pills). Behavior depends on the persisted caption_status on the
// concept and whether the draft caption has drifted from the saved
// caption. Non-admins never see the Approve button, but they do see the
// state (so Carly can tell Alex still hasn't reviewed).
function CaptionApprovalBlock({
  concept,
  draftCaption,
  isAdmin,
  userMap,
  busy,
  onSubmitCaption,
  onApprove,
}) {
  const persisted = (concept?.caption || '').trim();
  const current   = (draftCaption || '').trim();
  const hasCaption = current.length > 0;
  const changedSincePersist = current !== persisted;
  const status = concept?.caption_status ?? null;

  if (status === 'proposed') {
    const submitter = concept?.caption_submitted_by
      ? userMap?.[concept.caption_submitted_by]
      : null;
    const submitterLabel = submitter?.display_name || submitter?.email || 'someone';
    return (
      <div
        className="mb-6 -mt-2 px-4 py-3 border"
        style={{ background: 'rgba(74, 122, 47, 0.10)', borderColor: 'var(--grass)' }}
      >
        <div className="flex items-center gap-3 flex-wrap">
          <span
            className="font-mono text-[10px] uppercase tracking-[0.14em] px-2 py-1"
            style={{ background: 'var(--grass)', color: 'var(--paw)' }}
          >
            Waiting for approval
          </span>
          <span className="font-mono text-[11px] text-mud">
            Submitted by {submitterLabel}
            {concept.caption_submitted_at ? ` · ${relativeTime(concept.caption_submitted_at)}` : ''}
          </span>
          {isAdmin && !changedSincePersist && (
            <button
              type="button"
              onClick={onApprove}
              disabled={busy}
              className="ml-auto bg-grass hover:bg-grass-bright text-paw font-mono text-[11px] uppercase tracking-[0.12em] px-4 py-2 transition-colors disabled:opacity-60"
            >
              {busy ? 'Approving…' : 'Approve'}
            </button>
          )}
        </div>
        {isAdmin && changedSincePersist && (
          <div className="mt-2 font-mono text-[10px] uppercase tracking-[0.14em] text-mud">
            You've edited the caption. Save to send changes back to {submitterLabel}.
          </div>
        )}
      </div>
    );
  }

  if (status === 'approved' && !changedSincePersist) {
    return (
      <div className="mb-6 -mt-2 flex items-center gap-3 flex-wrap">
        <span
          className="font-mono text-[10px] uppercase tracking-[0.14em] px-2 py-1"
          style={{ background: 'var(--grass-bright)', color: 'var(--paw)' }}
        >
          Caption approved
        </span>
        {concept?.caption_reviewed_at && (
          <span className="font-mono text-[11px] text-mud">
            {relativeTime(concept.caption_reviewed_at)}
          </span>
        )}
      </div>
    );
  }

  if (status === 'edited' && !changedSincePersist) {
    return (
      <div className="mb-6 -mt-2 flex items-center gap-3 flex-wrap">
        <span
          className="font-mono text-[10px] uppercase tracking-[0.14em] px-2 py-1"
          style={{ background: 'var(--mud)', color: 'var(--paw)' }}
        >
          Edited by admin
        </span>
        <button
          type="button"
          onClick={onSubmitCaption}
          disabled={busy || !hasCaption}
          className="ml-auto text-mud border border-mud hover:text-bone hover:border-bone font-mono text-[11px] uppercase tracking-[0.12em] px-4 py-2 transition-colors disabled:opacity-50"
        >
          {busy ? 'Submitting…' : 'Resubmit for approval'}
        </button>
      </div>
    );
  }

  // status === null, or status === 'approved' with an unsaved caption
  // change. Submit always saves-then-submits atomically so the button
  // stays enabled whenever there's a caption to send.
  return (
    <div className="mb-6 -mt-2 flex items-center gap-3 flex-wrap">
      <button
        type="button"
        onClick={onSubmitCaption}
        disabled={busy || !hasCaption}
        title="Save your changes and send this caption to Alex for approval."
        className="bg-grass hover:bg-grass-bright text-paw font-mono text-[11px] uppercase tracking-[0.12em] px-4 py-2 transition-colors disabled:opacity-50"
      >
        {busy ? 'Submitting…' : 'Submit for approval'}
      </button>
      {status === 'approved' && changedSincePersist && (
        <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-mud">
          Changed since approval. Submitting will re-open the loop.
        </span>
      )}
      {!hasCaption && (
        <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-bone-dim">
          Add a caption first.
        </span>
      )}
    </div>
  );
}

function LinkableTextarea({ value, onChange, placeholder, rows = 4 }) {
const urlRegex = /https?:\/\/[^\s<>"']+/g;
const urls = [...new Set((value || '').match(urlRegex) || [])];
return (
<div>
<Textarea value={value} onChange={onChange} placeholder={placeholder} rows={rows} />
{urls.length > 0 && (
<div className="mt-1.5 flex flex-col gap-1">
{urls.map((url, i) => (
<a key={i} href={url} target="_blank" rel="noopener noreferrer"
className="font-mono text-[10px] text-mud hover:text-bone flex items-center gap-1.5 min-w-0"
>
<span className="shrink-0">↗</span>
<span className="truncate">{url}</span>
</a>
))}
</div>
)}
</div>
);
}

function SourceInput({ value, onChange, placeholder }) {
  const trimmed = (value || '').trim();
  const href = toOpenableHref(trimmed);
  return (
    <div className="relative">
      <input
        type="text"
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder={placeholder}
        className="w-full bg-paw-deep border border-strong text-bone text-sm pl-3.5 pr-10 py-3 outline-none focus:border-bone transition-colors"
      />
      {href && (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          title="Open source in a new tab"
          aria-label="Open source in a new tab"
          className="absolute right-1 top-1/2 -translate-y-1/2 w-8 h-8 flex items-center justify-center text-mud hover:text-bone text-base"
        >
          ↗
        </a>
      )}
    </div>
  );
}

// Best-effort URL detection so the link icon only appears when the
// source is actually openable. Accepts explicit http/https, bare
// www.foo.com, and simple domain.tld/... patterns; anything else (an
// @-handle, a proper-noun person, freeform text) returns null so the
// icon stays hidden.
function toOpenableHref(value) {
  if (!value) return null;
  if (/^https?:\/\//i.test(value)) return value;
  if (/^www\./i.test(value)) return 'https://' + value;
  if (/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}(?:[/?#]|$)/i.test(value)) return 'https://' + value;
  return null;
}

function TierInfo() {
  const [open, setOpen] = useState(false);
  return (
    <span className="relative inline-block">
      <button
        type="button"
        aria-label="What do the tiers mean?"
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        onClick={() => setOpen(o => !o)}
        className="w-3.5 h-3.5 rounded-full border border-mud text-mud hover:text-bone hover:border-bone text-[9px] leading-none flex items-center justify-center font-mono"
      >
        i
      </button>
      {open && (
        <div
          role="tooltip"
          onMouseEnter={() => setOpen(true)}
          onMouseLeave={() => setOpen(false)}
          className="absolute left-0 top-full mt-2 z-20 w-[320px] bg-paw-deep border border-strong p-4 text-[12px] leading-relaxed text-bone shadow-lg"
        >
          {TIER_TOOLTIP.map(t => (
            <div key={t.tier} className="mb-2.5 last:mb-0">
              <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-mud mb-0.5">{t.tier}</div>
              <div className="text-bone-dim">{t.body}</div>
            </div>
          ))}
        </div>
      )}
    </span>
  );
}

function Select({ value, onChange, children }) {
  return (
    <select
      value={value}
      onChange={e => onChange(e.target.value)}
      className="w-full bg-paw-deep border border-strong text-bone text-sm px-3.5 py-3 outline-none focus:border-bone transition-colors"
    >
      {children}
    </select>
  );
}

function DateInput({ value, onChange }) {
  return (
    <input
      type="date"
      value={value || ''}
      onChange={e => onChange(e.target.value)}
      className="w-full bg-paw-deep border border-strong text-bone text-sm px-3.5 py-3 outline-none focus:border-bone transition-colors"
    />
  );
}

function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function relativeTime(iso) {
  if (!iso) return '';
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return '';
  const diff = Math.max(0, Date.now() - then);
  const min = Math.round(diff / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.round(hr / 24);
  if (day < 30) return `${day}d ago`;
  return formatDate(iso);
}

function EditedBy({ concept, userMap, className = '' }) {
  const editorId = concept?.updated_by || concept?.created_by;
  const editor = editorId ? userMap?.[editorId] : null;
  const name = editor?.display_name || editor?.email || null;
  const when = concept?.updated_at ? relativeTime(concept.updated_at) : '';
  if (!name && !when) return null;
  return (
    <div className={`font-mono text-[10px] uppercase tracking-[0.18em] text-bone-dim ${className}`}>
      {name ? `Edited by ${name}` : 'Edited'}
      {when ? ` · ${when}` : ''}
    </div>
  );
}

function MediaSection({ conceptId, conceptTitle, assetTags, onAssetTagsChange }) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [error, setError] = useState(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkError, setBulkError] = useState(null);
  const [lightboxIndex, setLightboxIndex] = useState(null);
  const fileInputRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    listConceptMedia(conceptId)
      .then(rows => { if (!cancelled) setItems(rows); })
      .catch(e => { if (!cancelled) setError(e.message || String(e)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [conceptId]);

  async function handleFiles(fileList) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;
    setError(null);
    setBusy(true);
    const errs = [];
    const uploaded = [];
    for (const f of files) {
      const v = validateFile(f);
      if (v) { errs.push(v); continue; }
      try {
        const row = await uploadMedia(conceptId, f);
        uploaded.push(row);
      } catch (e) {
        errs.push(`"${f.name}" failed: ${e.message || e}`);
      }
    }
    if (uploaded.length) setItems(prev => [...prev, ...uploaded]);
    if (errs.length) setError(errs.join('  '));
    setBusy(false);
  }

  async function handleRemove(row) {
    if (!confirm('Remove this file? This cannot be undone.')) return;
    setBusy(true);
    try {
      await deleteMedia(row);
      setItems(prev => prev.filter(r => r.id !== row.id));
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setBusy(false);
    }
  }

  function onDrop(e) {
    e.preventDefault();
    setDragOver(false);
    handleFiles(e.dataTransfer.files);
  }

  async function handleDownloadAll() {
    if (items.length === 0) return;
    setBulkError(null);
    // Single-file: skip the zip and hand off to a plain signed download.
    if (items.length === 1) {
      const only = items[0];
      const filename = deriveDownloadName(only.file_path);
      const url = await signedDownloadUrl(only.file_path, filename);
      if (!url) { setBulkError('Could not generate download link.'); return; }
      triggerDownload(url, filename);
      return;
    }
    setBulkBusy(true);
    try {
      const { default: JSZip } = await import('jszip');
      const zip = new JSZip();
      // If two assets slugify to the same base name, suffix -1, -2, ...
      const nameCounts = new Map();
      for (const row of items) {
        const url = await signedUrl(row.file_path);
        if (!url) throw new Error(`Could not sign ${row.file_path}`);
        const res = await fetch(url);
        if (!res.ok) throw new Error(`Fetch ${res.status} for ${row.file_path}`);
        const blob = await res.blob();
        const base = deriveDownloadName(row.file_path);
        const seen = nameCounts.get(base) || 0;
        nameCounts.set(base, seen + 1);
        let name = base;
        if (seen > 0) {
          const dot = base.lastIndexOf('.');
          const stem = dot > 0 ? base.slice(0, dot) : base;
          const ext = dot > 0 ? base.slice(dot) : '';
          name = `${stem}-${seen}${ext}`;
        }
        zip.file(name, blob);
      }
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      const zipUrl = URL.createObjectURL(zipBlob);
      triggerDownload(zipUrl, `${slugifyForFilename(conceptTitle)}-assets.zip`);
      // Revoke on the next tick — Safari sometimes cancels the download
      // if the object URL is revoked before the browser has grabbed it.
      setTimeout(() => URL.revokeObjectURL(zipUrl), 60_000);
    } catch (e) {
      setBulkError(e.message || String(e));
    } finally {
      setBulkBusy(false);
    }
  }

  const bulkLabel = bulkBusy
    ? 'Zipping…'
    : items.length === 1
      ? '↓ Download'
      : `↓ Download all (${items.length})`;

  const tagsObj = (() => { try { return JSON.parse(assetTags || '{}'); } catch { return {}; } })();
  const updateTag = (id, val) => {
    const next = { ...tagsObj };
    if (val.trim()) next[id] = val; else delete next[id];
    onAssetTagsChange?.(JSON.stringify(next));
  };

  return (
    <div className="mt-6 pt-5 border-t border-subtle">
      <div className="flex items-center justify-between gap-3 mb-3">
        <h3 className="font-mono text-[10px] uppercase tracking-[0.18em] text-bone-dim">
          Media
        </h3>
        {items.length > 0 && (
          <button
            type="button"
            onClick={handleDownloadAll}
            disabled={bulkBusy}
            title={items.length === 1 ? 'Download this file' : 'Download every asset as a .zip'}
            className="min-h-[44px] font-mono text-[10px] uppercase tracking-[0.18em] text-mud border border-mud hover:text-bone hover:border-bone px-3 py-2 transition-colors disabled:opacity-60 whitespace-nowrap"
          >
            {bulkLabel}
          </button>
        )}
      </div>

      <div
        onClick={() => fileInputRef.current?.click()}
        onDragOver={e => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
        className={`cursor-pointer border border-dashed px-4 py-6 text-center text-sm transition-colors ${
          dragOver ? 'border-bone text-bone bg-paw-elev' : 'border-strong text-bone-dim hover:border-bone hover:text-bone'
        }`}
      >
        {busy
          ? 'Uploading…'
          : 'Drop images or video here, or click to choose. PNG / JPG / WebP / MP4 / MOV. 50 MB max.'}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="image/png,image/jpeg,image/webp,video/mp4,video/quicktime"
          className="hidden"
          onChange={e => { handleFiles(e.target.files); e.target.value = ''; }}
        />
      </div>

      {error && (
        <div className="mt-2 text-rust text-xs border border-rust/30 px-3 py-2">{error}</div>
      )}
      {bulkError && (
        <div className="mt-2 text-rust text-xs border border-rust/30 px-3 py-2">
          Download failed: {bulkError}
        </div>
      )}

      {loading ? (
        <div className="font-display italic text-bone-dim text-[13px] py-3">Loading media…</div>
      ) : items.length === 0 ? (
        <div className="font-display italic text-bone-dim text-[13px] py-3">No media yet.</div>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-2 mt-3">
          {items.map((row, i) => (
            <MediaThumb
              key={row.id}
              row={row}
              onRemove={() => handleRemove(row)}
              onOpen={() => setLightboxIndex(i)}
              disabled={busy}
            />
          ))}
        </div>
      )}
{items.length > 0 && onAssetTagsChange && (
        <div className="mt-3 border-t border-subtle pt-3">
          <div className="font-mono text-[9px] uppercase tracking-[0.18em] text-bone-dim mb-2">Tag per slide</div>
          <div className="flex flex-col gap-1.5">
            {items.map(row => (
              <div key={row.id} className="flex items-center gap-2">
                <span className="font-mono text-[9px] text-bone-dim truncate shrink-0 w-20" title={deriveDownloadName(row.file_path)}>{deriveDownloadName(row.file_path)}</span>
                <input
                  type="text"
                  value={tagsObj[row.id] || ''}
                  onChange={e => updateTag(row.id, e.target.value)}
                  placeholder="Who to tag? @account…"
                  className="flex-1 bg-paw-deep border border-subtle text-bone text-[11px] font-mono px-2.5 py-1.5 outline-none focus:border-bone transition-colors"
                />
              </div>
            ))}
          </div>
        </div>
      )}


      {lightboxIndex !== null && items[lightboxIndex] && (
        <Lightbox
          items={items}
          index={lightboxIndex}
          onIndex={setLightboxIndex}
          onClose={() => setLightboxIndex(null)}
        />
      )}
    </div>
  );
}

function triggerDownload(url, filename) {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  // Safari needs the anchor in the DOM before .click() to honor the
  // download attribute reliably.
  document.body.appendChild(a);
  a.click();
  a.remove();
}

// Concept titles have arbitrary casing/punctuation; normalize to a
// filesystem-friendly stem for the zip name. Falls back to "concept"
// so we never emit "-assets.zip" with an empty prefix.
function slugifyForFilename(title) {
  const s = (title || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return s || 'concept';
}

function MediaThumb({ row, onRemove, onOpen, disabled }) {
  const [previewUrl, setPreviewUrl] = useState(null);
  const [downloadUrl, setDownloadUrl] = useState(null);
  const [downloadError, setDownloadError] = useState(null);
  const filename = deriveDownloadName(row.file_path);

  useEffect(() => {
    let cancelled = false;
    signedUrl(row.file_path).then(u => { if (!cancelled) setPreviewUrl(u); });
    signedDownloadUrl(row.file_path, filename).then(u => {
      if (cancelled) return;
      if (u) {
        setDownloadUrl(u);
        setDownloadError(null);
      } else {
        setDownloadError('Could not prepare download link.');
      }
    });
    return () => { cancelled = true; };
  }, [row.file_path, filename]);

  const img = isImage(row.file_type);
  const vid = isVideo(row.file_type);

  return (
    <div
      onClick={onOpen}
      onKeyDown={e => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(); }
      }}
      role="button"
      tabIndex={0}
      aria-label={`Preview ${filename}`}
      className="relative group bg-paw-deep border border-subtle aspect-square overflow-hidden cursor-zoom-in focus:outline-none focus:ring-1 focus:ring-bone"
    >
      {previewUrl && img && (
        <img src={previewUrl} alt={row.alt_text || ''} className="w-full h-full object-cover" />
      )}
      {previewUrl && vid && (
        <video src={previewUrl} className="w-full h-full object-cover" muted playsInline preload="metadata" />
      )}
      {!previewUrl && (
        <div className="absolute inset-0 flex items-center justify-center text-bone-dim text-[10px] font-mono">
          loading…
        </div>
      )}
      {/* Download: top-left. Outer button is 44x44 for iOS tap target;
          inner chip matches the visual weight of the × in the opposite
          corner. Always visible on touch (no hover), fades in on hover
          on desktop. */}
      {downloadUrl ? (
        <a
          href={downloadUrl}
          download={filename}
          onClick={e => { e.stopPropagation(); setDownloadError(null); }}
          aria-label={`Download ${filename}`}
          title={`Download ${filename}`}
          className="absolute top-0 left-0 w-11 h-11 flex items-start justify-start p-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity"
        >
          <span className="w-5 h-5 flex items-center justify-center bg-paw/80 text-bone text-base leading-none hover:bg-bone hover:text-paw">
            ↓
          </span>
        </a>
      ) : (
        <button
          type="button"
          disabled
          onClick={e => e.stopPropagation()}
          aria-label="Preparing download"
          className="absolute top-0 left-0 w-11 h-11 flex items-start justify-start p-1 opacity-40"
        >
          <span className="w-5 h-5 flex items-center justify-center bg-paw/80 text-bone text-base leading-none">
            ↓
          </span>
        </button>
      )}
      <button
        type="button"
        onClick={e => { e.stopPropagation(); onRemove(); }}
        disabled={disabled}
        aria-label="Remove media"
        className="absolute top-1 right-1 w-5 h-5 flex items-center justify-center bg-paw/80 text-bone text-base leading-none opacity-0 group-hover:opacity-100 transition-opacity hover:bg-rust"
      >
        ×
      </button>
      <div className="absolute bottom-0 inset-x-0 bg-paw/80 px-1.5 py-0.5 font-mono text-[9px] text-bone-dim opacity-0 group-hover:opacity-100 transition-opacity">
        {formatBytes(row.file_size)}
      </div>
      {downloadError && (
        <div
          className="absolute inset-x-0 bottom-0 bg-rust/90 text-bone text-[9px] font-mono px-1 py-0.5 leading-tight"
          title={downloadError}
        >
          Download failed
        </div>
      )}
    </div>
  );
}

function Lightbox({ items, index, onIndex, onClose }) {
  const row = items[index];
  const filename = row ? deriveDownloadName(row.file_path) : '';
  const [previewUrl, setPreviewUrl] = useState(null);
  const [downloadUrl, setDownloadUrl] = useState(null);
  const touchStartRef = useRef(null);

  useEffect(() => {
    if (!row) return;
    let cancelled = false;
    setPreviewUrl(null);
    setDownloadUrl(null);
    signedUrl(row.file_path).then(u => { if (!cancelled) setPreviewUrl(u); });
    signedDownloadUrl(row.file_path, filename).then(u => { if (!cancelled) setDownloadUrl(u); });
    return () => { cancelled = true; };
  }, [row?.file_path, filename]);

  const canPrev = index > 0;
  const canNext = index < items.length - 1;
  const prev = useCallback(() => { if (canPrev) onIndex(index - 1); }, [canPrev, index, onIndex]);
  const next = useCallback(() => { if (canNext) onIndex(index + 1); }, [canNext, index, onIndex]);

  // Capture-phase + stopPropagation so Escape doesn't also close the
  // parent ConceptModal, which has its own window-level Escape handler.
  // Arrow keys are skipped when a video/input is focused so their native
  // shortcuts (seek, edit) still work.
  useEffect(() => {
    function onKey(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      const active = document.activeElement;
      const tag = active?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'VIDEO' || active?.isContentEditable) return;
      if (e.key === 'ArrowLeft') prev();
      else if (e.key === 'ArrowRight') next();
    }
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose, prev, next]);

  if (!row) return null;

  const img = isImage(row.file_type);
  const vid = isVideo(row.file_type);

  function handleBackdropClick(e) {
    if (e.target === e.currentTarget) onClose();
  }

  function handleTouchStart(e) {
    touchStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  }
  function handleTouchEnd(e) {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (!start) return;
    const dx = e.changedTouches[0].clientX - start.x;
    const dy = e.changedTouches[0].clientY - start.y;
    // Require dominantly-horizontal motion so pinch-zoom and vertical
    // scrolls (on tall images) don't trigger navigation.
    if (Math.abs(dx) > 50 && Math.abs(dy) < 50) {
      if (dx > 0) prev();
      else next();
    }
  }

  if (typeof document === 'undefined') return null;

  // Rendered into <body> because ancestors of ConceptModal establish a
  // containing block (transform / filter / etc.) that traps
  // position: fixed inside the modal's scroll container.
  const navBtnCls = 'shrink-0 min-w-[44px] min-h-[44px] flex items-center justify-center text-bone text-3xl leading-none bg-paw/60 hover:bg-paw/80 border border-mud hover:border-bone transition-colors';
  const spacerCls = 'shrink-0 w-11 h-11';

  return createPortal(
    <div
      className="fixed inset-0 z-[100] bg-paw/95 flex flex-col"
      onClick={handleBackdropClick}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      role="dialog"
      aria-modal="true"
      aria-label={filename}
    >
      <div className="flex items-center justify-between gap-3 px-3 py-3 shrink-0">
        <div className="font-mono text-[10px] uppercase tracking-[0.18em] text-bone-dim min-w-[44px]">
          {items.length > 1 ? `${index + 1} of ${items.length}` : ''}
        </div>
        <div className="flex items-center gap-2">
          {downloadUrl && (
            <a
              href={downloadUrl}
              download={filename}
              onClick={e => e.stopPropagation()}
              className="min-h-[44px] flex items-center font-mono text-[10px] uppercase tracking-[0.18em] text-mud border border-mud hover:text-bone hover:border-bone px-3 py-2 transition-colors"
              aria-label={`Download ${filename}`}
              title={`Download ${filename}`}
            >
              ↓ Download
            </a>
          )}
          <button
            type="button"
            onClick={e => { e.stopPropagation(); onClose(); }}
            aria-label="Close preview"
            className="min-w-[44px] min-h-[44px] flex items-center justify-center text-bone text-2xl leading-none border border-mud hover:border-bone transition-colors"
          >
            ×
          </button>
        </div>
      </div>

      {/* Arrows are flex siblings of the media so they sit adjacent to
          the image edges (tight on mobile, ~64px on desktop) rather
          than pinned to the viewport. Empty spacers preserve horizontal
          centering when there is no prev/next. */}
      <div
        className="flex-1 min-h-0 flex items-center justify-center gap-1 sm:gap-16 px-2 sm:px-4"
        onClick={handleBackdropClick}
      >
        {canPrev ? (
          <button
            type="button"
            onClick={e => { e.stopPropagation(); prev(); }}
            aria-label="Previous"
            className={navBtnCls}
          >
            ‹
          </button>
        ) : (
          <div className={spacerCls} aria-hidden="true" />
        )}

        {!previewUrl && (
          <div className="text-bone-dim text-sm font-mono">Loading…</div>
        )}
        {previewUrl && img && (
          <img
            key={row.id}
            src={previewUrl}
            alt={row.alt_text || filename}
            onClick={e => e.stopPropagation()}
            className="max-w-full max-h-full object-contain min-w-0 min-h-0"
          />
        )}
        {previewUrl && vid && (
          <video
            key={row.id}
            src={previewUrl}
            controls
            playsInline
            onClick={e => e.stopPropagation()}
            className="max-w-full max-h-full min-w-0 min-h-0"
          />
        )}

        {canNext ? (
          <button
            type="button"
            onClick={e => { e.stopPropagation(); next(); }}
            aria-label="Next"
            className={navBtnCls}
          >
            ›
          </button>
        ) : (
          <div className={spacerCls} aria-hidden="true" />
        )}
      </div>

      <div className="px-4 pb-4 pt-2 text-center font-mono text-[11px] text-bone-dim shrink-0 break-all">
        {filename}
      </div>
    </div>,
    document.body,
  );
}

function formatBytes(n) {
  if (!n) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function RequestSection({ concept, byId, userMap, highlightOpen }) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busyType, setBusyType] = useState(null);
  const [error, setError] = useState(null);
  const [currentUserId, setCurrentUserId] = useState(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!supabase) { setLoading(false); return; }
      const { data } = await supabase.auth.getUser();
      if (!cancelled) setCurrentUserId(data?.user?.id || null);
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    loadRequests(concept?.id).then(rows => {
      if (!cancelled) { setItems(rows); setLoading(false); }
    }).catch(err => {
      if (!cancelled) { setError(err.message || String(err)); setLoading(false); }
    });
    return () => { cancelled = true; };
  }, [concept?.id]);

  const openByType = {};
  for (const r of items) {
    if (r.status === 'open' && !openByType[r.type]) openByType[r.type] = r;
  }

  async function submit(type) {
    if (!concept?.id) return;
    setBusyType(type);
    setError(null);
    const { data: row, error: insertErr } = await createRequest({ conceptId: concept.id, type });
    if (insertErr) {
      setError(insertErr.message?.includes('uniq_concept_requests_open_type')
        ? 'There is already an open request of this type for this concept.'
        : (insertErr.message || String(insertErr)));
      setBusyType(null);
      return;
    }
    const requesterLabel = displayNameFor(userMap, row.requested_by) || 'someone';
    const { error: slackErr } = await notifySlack({
      request: row,
      concept,
      byId,
      requesterLabel,
      appOrigin: window.location.origin,
    });
    if (slackErr) {
      // Non-fatal: keep the DB row, just tell the user Slack didn't fire.
      setError(`Request saved, but Slack notification failed: ${slackErr.message}`);
    }
    setItems(prev => [row, ...prev]);
    setBusyType(null);
  }

  return (
    <div
      className={`mt-6 pt-5 border-t transition-colors ${
        highlightOpen ? 'border-grass-bright' : 'border-subtle'
      }`}
    >
      <div className="flex items-center justify-between gap-3 mb-3">
        <h3 className="font-mono text-[10px] uppercase tracking-[0.18em] text-bone-dim">
          Requests
        </h3>
        {highlightOpen && (
          <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-grass-bright">
            Open request highlighted
          </span>
        )}
      </div>

      {loading ? (
        <div className="font-display italic text-bone-dim text-[13px] py-2">Loading requests…</div>
      ) : items.length === 0 ? (
        <div className="font-display italic text-bone-dim text-[13px] py-2">No requests yet.</div>
      ) : (
        <ul className="flex flex-col gap-2 mb-3">
          {items.map(r => (
            <RequestRow key={r.id} request={r} userMap={userMap} highlight={highlightOpen && r.status === 'open'} />
          ))}
        </ul>
      )}

      {error && (
        <div className="mt-2 text-rust text-xs border border-rust/30 px-3 py-2">{error}</div>
      )}

      <div className="flex flex-col sm:flex-row gap-2 mt-2">
        {Object.entries(REQUEST_TYPES).map(([type, meta]) => {
          const alreadyOpen = Boolean(openByType[type]);
          const disabled = busyType !== null || alreadyOpen;
          return (
            <button
              key={type}
              type="button"
              disabled={disabled}
              onClick={() => submit(type)}
              className="flex-1 min-h-[44px] bg-grass hover:bg-grass-bright text-brand-bone font-mono text-[11px] uppercase tracking-[0.12em] px-4 py-3 transition-colors disabled:opacity-50"
            >
              {busyType === type
                ? 'Sending…'
                : alreadyOpen
                  ? `${meta.label} · pending`
                  : `+ ${meta.label}`}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function GetLinkButton({ concept }) {
  const [copied, setCopied] = useState(false);
  function copyLink() {
    const url = `${window.location.origin}/?concept=${concept.id}`;
    navigator.clipboard.writeText(url).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }
  return (
    <button
      type="button"
      onClick={copyLink}
      title="Copy a direct link to this concept"
      className="font-mono text-[10px] uppercase tracking-[0.18em] text-mud border border-mud px-3 py-1.5 hover:text-bone hover:border-bone transition-colors whitespace-nowrap"
    >
      {copied ? '✓ Copied' : '⌁ Get Link'}
    </button>
  );
}

function AssetLinksField({ value, onChange }) {
  const links = (value || '').split('\n').map(l => l.trim()).filter(Boolean).map(raw => ({ raw, href: toOpenableHref(raw) })).filter(l => l.href);
  return (
    <div>
      <Textarea value={value} onChange={onChange} placeholder="Drive folder, Figma, footage, scripts…" rows={3} />
      {links.length > 0 && (
        <div className="mt-1.5 flex flex-col gap-1">
          {links.map((l, i) => (
            <a
              key={i}
              href={l.href}
              target="_blank"
              rel="noopener noreferrer"
              className="font-mono text-[10px] text-mud hover:text-bone flex items-center gap-1.5 min-w-0"
            >
              <span className="shrink-0">↗</span>
              <span className="truncate">{l.raw}</span>
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

function RequestRow({ request, userMap, highlight }) {
  const requester = displayNameFor(userMap, request.requested_by) || '—';
  const isOpen = request.status === 'open';
  const typeLabel = REQUEST_TYPES[request.type]?.label || request.type;
  return (
    <li
      className={`flex items-center justify-between gap-3 border px-3 py-2 ${
        highlight ? 'border-grass-bright bg-paw-elev' : 'border-subtle'
      }`}
    >
      <div className="text-[13px] text-bone flex items-center gap-2 flex-wrap">
        <span
          className="font-mono text-[9px] uppercase tracking-[0.18em] px-2 py-[3px] border"
          style={
            isOpen
              ? { color: 'var(--grass-bright)', borderColor: 'var(--grass-bright)' }
              : { color: 'var(--bone-dim)', borderColor: 'var(--bone-dim)' }
          }
        >
          {isOpen ? 'Open' : 'Resolved'}
        </span>
        <span>{typeLabel}</span>
        <span className="text-bone-dim text-[12px]">· by {requester}</span>
      </div>
      <span className="font-mono text-[10px] text-bone-dim whitespace-nowrap">
        {relativeTime(request.created_at)}
      </span>
    </li>
  );
}
'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  STATUSES,
  STATUS_LABELS,
  TIERS,
  FORMAT_OPTIONS,
  EPIGRAM_FORMATS,
  EPIGRAM_TYPES,
  saveConcept,
  autoSaveConcept,
  loadSnapshots,
  writeSnapshotAndTrim,
  deleteSnapshotsAfter,
  deleteConcept,
  duplicateConcept,
  genConceptId,
  setConceptArchived,
  statusAutoArchives,
} from '@/lib/concepts';
import { CORE_PILLARS, pillarLabel } from '@/lib/pillars';
import {
  listConceptMedia,
  uploadMedia,
  deleteMedia,
  signedUrl,
  signedDownloadUrl,
  deriveDownloadName,
  validateFile,
  isImage,
  isVideo,
} from '@/lib/media';
import {
  REQUEST_TYPES,
  loadRequests,
  createRequest,
  notifySlack,
  getAdminUserId,
  notifyCaptionSubmit,
  notifyCaptionEdited,
} from '@/lib/requests';
import { supabase } from '@/lib/supabase';
import { displayNameFor } from '@/lib/users';

const EMPTY_DRAFT = {
  id: '',
  title: '',
  description: '',
  pillar: 'DOG',
  preferred_format: 'IG Single Image',
  epigram_type: '',
  status: 'idea',
  tier: 'T2',
  budget: '',
  brief: '',
  notes: '',
  caption: '',
  mentions: '',
  source: '',
  asset_links: '',
  series: '',
  asset_due_date: '',
  posting_date: '',
};

const TIER_TOOLTIP = [
  { tier: 'T1 (Heavy lift)', body: 'Anchors the brand. Full production, quarterly cadence. Brand films, anniversary pieces, major partnerships. Typical budget: $25k–100k+.' },
  { tier: 'T2 (Medium lift)', body: 'Recurring series. 1–2 week lead time. Member episodes, Rufferee tips, themed series. Typical budget: $1k–10k per piece.' },
  { tier: 'T3 (Low lift)', body: 'Fast-turn, repeatable. 0–3 day lead. Single images, simple Reels, templates. Typical budget: under $500 / mostly internal team time.' },
];

export default function ConceptModal({ open, concept, byId, allConcepts = [], userMap = {}, currentUserId = null, requestFlag = null, onClose, onSaved, onDeleted, onDuplicated, onArchiveToggled }) {
  const isNew = !concept;
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [showBudget, setShowBudget] = useState(false);
  const [adminUserId, setAdminUserId] = useState(null);

  // Auto-save + history state.
  const [dirty, setDirty] = useState(false);
  const [saveStatus, setSaveStatus] = useState('idle'); // idle | saving | saved | error
  const [lastSavedAt, setLastSavedAt] = useState(null);
  const [snapshots, setSnapshots] = useState([]);
  const [cursor, setCursor] = useState(-1);
  const [snapshotsLoaded, setSnapshotsLoaded] = useState(false);
  const autoSaveInFlightRef = useRef(false);
  // Edit generation counter — bumped on every user keystroke. Captured
  // at auto-save start; if it differs at auto-save completion, the user
  // typed during the save, so we leave dirty=true so the next debounce
  // tick catches the newer edits.
  const editGenerationRef = useRef(0);

  // Resolve the admin user id once per session. Cached inside
  // getAdminUserId so this only hits the DB on the first modal open.
  useEffect(() => {
    let cancelled = false;
    getAdminUserId().then(id => {
      if (!cancelled) setAdminUserId(id);
    });
    return () => { cancelled = true; };
  }, []);

  const isAdmin = Boolean(currentUserId && adminUserId && currentUserId === adminUserId);

  // Reset draft when the modal opens with a different concept.
  useEffect(() => {
    if (!open) return;
    if (concept) {
      setDraft({
        id: concept.id,
        title: concept.title || '',
        description: concept.description || '',
        pillar: concept.pillar || 'DOG',
        preferred_format: concept.preferred_format || 'IG Single Image',
        epigram_type: concept.epigram_type || '',
        status: concept.status || 'approved',
        tier: concept.tier || 'T2',
        budget: concept.budget == null ? '' : String(concept.budget),
        brief: concept.brief || '',
        notes: concept.notes || '',
        caption: concept.caption || '',
        mentions: concept.mentions || '',
        source: concept.source || '',
        asset_links: concept.asset_links || '',
        series: concept.series || '',
        asset_due_date: concept.asset_due_date || '',
        posting_date: concept.posting_date || '',
      });
      // Reveal budget by default when a concept already has one so Alex
      // isn't surprised by a hidden value; otherwise start collapsed.
      setShowBudget(concept.budget != null && Number(concept.budget) > 0);
    } else {
      setDraft({ ...EMPTY_DRAFT, id: genConceptId() });
      setShowBudget(false);
    }
    setError(null);
    // Reset auto-save + history session state for the new modal open.
    setDirty(false);
    setSaveStatus('idle');
    setLastSavedAt(null);
    setSnapshots([]);
    setCursor(-1);
    setSnapshotsLoaded(false);
    autoSaveInFlightRef.current = false;
    // Only reset when the modal opens or a different concept is loaded.
    // Auto-save pushes fresh field values up to the parent grid, which
    // causes the concept prop to change reference — but the id stays
    // the same, so we don't want to wipe the user's in-progress draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, concept?.id]);

  // Load prior history snapshots (or seed one from the current concept
  // if this concept has never been snapshotted). The seed lets Undo
  // walk back to "the state as you opened it" even for the very first
  // edit — otherwise the first auto-save would be the earliest thing
  // Undo could reach.
  useEffect(() => {
    if (!open || isNew || !concept?.id) return;
    let cancelled = false;
    (async () => {
      try {
        const rows = await loadSnapshots(concept.id);
        if (cancelled) return;
        if (rows.length === 0) {
          const seed = extractSnapshotFields(concept);
          const { data: seedRow, error: seedErr } = await writeSnapshotAndTrim(concept.id, seed);
          if (cancelled) return;
          if (seedErr || !seedRow) {
            setSnapshots([]);
            setCursor(-1);
          } else {
            setSnapshots([seedRow]);
            setCursor(0);
          }
        } else {
          setSnapshots(rows);
          setCursor(rows.length - 1);
        }
      } catch (err) {
        console.warn('[history] load failed:', err.message || err);
      } finally {
        if (!cancelled) setSnapshotsLoaded(true);
      }
    })();
    return () => { cancelled = true; };
  }, [open, isNew, concept?.id]);

  // Escape closes.
  useEffect(() => {
    if (!open) return;
    const onKey = e => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const set = useCallback((k, v) => {
    setDraft(d => ({ ...d, [k]: v }));
    setDirty(true);
    editGenerationRef.current += 1;
  }, []);

  // Debounced auto-save. Fires 1s after the last field change while
  // dirty. Skips new concepts (they need explicit Save to exist in DB
  // in the first place) and pauses while snapshots are still loading
  // or a manual save is in flight.
  useEffect(() => {
    if (!open || isNew || !concept?.id) return;
    if (!dirty || !snapshotsLoaded || saving) return;
    if (!draft.title.trim()) return;
    const timer = setTimeout(() => {
      performAutoSave();
    }, 1000);
    return () => clearTimeout(timer);
    // performAutoSave is a stable enclosed closure — it reads latest
    // state via the setters, so we don't need it in deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, dirty, open, isNew, concept?.id, snapshotsLoaded, saving]);

  async function performAutoSave() {
    if (autoSaveInFlightRef.current) return;
    if (!concept?.id) return;
    autoSaveInFlightRef.current = true;
    const generationAtStart = editGenerationRef.current;
    setSaveStatus('saving');
    try {
      const fields = extractAutoSaveFields(draft, concept);

      // If the user is "in the past" (cursor < latest) and made a new
      // edit, truncate the divergent branch before writing the new
      // snapshot so history stays linear.
      if (cursor >= 0 && cursor < snapshots.length - 1) {
        const keepUpTo = snapshots[cursor]?.id;
        if (keepUpTo) {
          await deleteSnapshotsAfter(concept.id, keepUpTo);
          setSnapshots(prev => prev.slice(0, cursor + 1));
        }
      }

      const { error: writeErr } = await autoSaveConcept(concept.id, fields);
      if (writeErr) throw writeErr;

      const snapshot = { ...extractSnapshotFields(concept), ...fields };
      const { data: newRow, error: snapErr } = await writeSnapshotAndTrim(concept.id, snapshot);
      if (snapErr) throw snapErr;

      if (newRow) {
        setSnapshots(prev => [...prev, newRow]);
        setCursor(prev => prev + 1);
      }
      // Push the fresh fields up to the parent grid so the card and any
      // other view reflect the auto-saved state without waiting for a
      // full refresh. keepOpen prevents the modal from closing.
      onSaved({ id: concept.id, ...fields }, { keepOpen: true });
      // Only clear dirty if the user didn't type anything new during the
      // save. Otherwise the newer edits are still pending and the next
      // debounce tick should fire.
      if (editGenerationRef.current === generationAtStart) {
        setDirty(false);
      }
      setSaveStatus('saved');
      setLastSavedAt(Date.now());
    } catch (err) {
      console.warn('[auto-save] failed:', err.message || err);
      setSaveStatus('error');
    } finally {
      autoSaveInFlightRef.current = false;
    }
  }

  const onUndo = useCallback(async () => {
    if (cursor <= 0 || !concept?.id) return;
    const target = snapshots[cursor - 1]?.snapshot;
    if (!target) return;
    setSaveStatus('saving');
    try {
      // Restore the whole snapshot to the DB, including state-machine
      // columns (caption_status etc). Undo is meant to fully revert.
      const { error: saveErr } = await saveConcept({ id: concept.id, ...target });
      if (saveErr) throw saveErr;
      // Reflect the restored values in the draft so the modal shows
      // what the DB now holds. Preserve the concept id.
      setDraft(d => ({
        ...d,
        title:            target.title            ?? '',
        description:      target.description      ?? '',
        pillar:           target.pillar           ?? 'DOG',
        preferred_format: target.preferred_format ?? 'IG Single Image',
        epigram_type:     target.epigram_type     ?? '',
        status:           target.status           ?? 'idea',
        tier:             target.tier             ?? 'T2',
        budget:           target.budget == null ? '' : String(target.budget),
        brief:            target.brief            ?? '',
        notes:            target.notes            ?? '',
        caption:          target.caption          ?? '',
        mentions:         target.mentions         ?? '',
        source:           target.source           ?? '',
        asset_links:      target.asset_links      ?? '',
        series:           target.series           ?? '',
        asset_due_date:   target.asset_due_date   ?? '',
        posting_date:     target.posting_date     ?? '',
      }));
      setCursor(cursor - 1);
      setDirty(false); // restore is not a user edit — don't re-fire auto-save
      setSaveStatus('saved');
      setLastSavedAt(Date.now());
      // Push the restored fields up so the caption approval block and
      // the card reflect the reverted caption_status / values without a
      // page refresh. keepOpen keeps the modal on-screen.
      onSaved({ id: concept.id, ...target }, { keepOpen: true });
    } catch (err) {
      console.warn('[undo] failed:', err.message || err);
      setSaveStatus('error');
    }
  }, [cursor, snapshots, concept?.id, onSaved]);

  // Cmd+Z / Ctrl+Z triggers Undo, but only when focus is NOT inside a
  // text input or textarea — otherwise the browser's native "undo my
  // last typed word" inside the field would be hijacked.
  useEffect(() => {
    if (!open) return;
    const onKey = e => {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.key !== 'z' && e.key !== 'Z') return;
      if (e.shiftKey) return; // reserved for potential redo later
      const tag = e.target?.tagName?.toLowerCase();
      const editable = tag === 'input' || tag === 'textarea' || e.target?.isContentEditable;
      if (editable) return;
      e.preventDefault();
      onUndo();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onUndo]);

  if (!open) return null;

  async function onSave({ approving = false, submitting = false } = {}) {
    if (!draft.title.trim()) { setError('A concept needs a name.'); return; }
    if (submitting && !draft.caption.trim()) {
      setError('Add a caption before submitting for approval.');
      return;
    }
    setError(null);
    setSaving(true);
    const budgetApplies = draft.tier === 'T1' || draft.tier === 'T2';
    const budgetRaw = String(draft.budget || '').replace(/[^\d]/g, '');
    const budgetVal = budgetApplies && budgetRaw ? parseInt(budgetRaw, 10) : null;
    const epigramApplies = EPIGRAM_FORMATS.has(draft.preferred_format);

    // Approve overrides the status dropdown — clicking Approve always
    // sets the concept to Approved even if the admin left a different
    // value in the status field.
    const effectiveStatus = approving ? 'approved' : draft.status;

    // Scheduled is a terminal state: flipping to it auto-archives so the
    // concept drops out of the active grid. The reverse (moving away from
    // scheduled) is deliberately NOT auto-unarchived — user unarchives
    // manually from the Archive chip if they want to roll it back.
    const shouldArchive = statusAutoArchives(effectiveStatus)
      ? true
      : (concept?.is_archived ?? false);

    // Caption approval state machine on save.
    const newCaption = draft.caption.trim() || null;
    const oldCaption = concept?.caption || null;
    const captionChanged = (oldCaption || '') !== (newCaption || '');
    const priorCapStatus = concept?.caption_status ?? null;

    let captionStatus = priorCapStatus;
    let captionPrevious = concept?.caption_previous ?? null;
    let captionSubmittedAt = concept?.caption_submitted_at ?? null;
    let captionSubmittedBy = concept?.caption_submitted_by ?? null;
    let captionReviewedAt = concept?.caption_reviewed_at ?? null;
    let notifyEdit = null;
    let notifySubmit = false;

    if (submitting) {
      // Save + Submit in one shot. Persists the (possibly-edited)
      // caption AND flips caption_status to 'proposed' so Carly does
      // not need a separate Save click before submitting.
      captionStatus = 'proposed';
      captionSubmittedAt = new Date().toISOString();
      captionSubmittedBy = currentUserId || captionSubmittedBy;
      captionReviewedAt = null;
      captionPrevious = null;
      notifySubmit = true;
    } else if (approving) {
      captionStatus = 'approved';
      captionReviewedAt = new Date().toISOString();
      captionPrevious = null;
    } else if (priorCapStatus === 'proposed' && captionChanged && newCaption) {
      // Admin edited a proposed caption inline and clicked Save.
      captionStatus = 'edited';
      captionPrevious = oldCaption;
      captionReviewedAt = new Date().toISOString();
      notifyEdit = {
        submitterUserId: concept.caption_submitted_by,
        captionOriginal: oldCaption || '',
        captionEdited: newCaption || '',
      };
    } else if (priorCapStatus === 'approved' && captionChanged) {
      // Approved caption was re-edited — require re-submission.
      captionStatus = null;
      captionReviewedAt = null;
      captionPrevious = null;
    }

    const payload = {
      id: draft.id,
      title: draft.title.trim(),
      description: draft.description.trim() || null,
      pillar: draft.pillar,
      preferred_format: draft.preferred_format || null,
      epigram_type: epigramApplies ? (draft.epigram_type || null) : null,
      tier: draft.tier || null,
      budget: budgetVal,
      status: effectiveStatus,
      is_archived: shouldArchive,
      brief: draft.brief.trim() || null,
      notes: draft.notes.trim() || null,
      caption: newCaption,
      mentions: draft.mentions.trim() || null,
      source: draft.source.trim() || null,
      asset_links: draft.asset_links.trim() || null,
      series: draft.series.trim() || null,
      asset_due_date: draft.asset_due_date || null,
      posting_date: draft.posting_date || null,
      caption_status: captionStatus,
      caption_previous: captionPrevious,
      caption_submitted_at: captionSubmittedAt,
      caption_submitted_by: captionSubmittedBy,
      caption_reviewed_at: captionReviewedAt,
    };

    const { error: saveErr } = await saveConcept(payload, { isNew });
    setSaving(false);
    if (saveErr) { setError(saveErr.message); return; }

    // Manual save also snapshots so Undo can walk back through explicit
    // Save/Approve/Submit points, not just auto-saves. Non-fatal: the
    // DB write is already committed either way. Only fire for existing
    // concepts — a fresh insert has no prior state worth diffing.
    if (!isNew) {
      const snapshot = extractSnapshotFields(payload);
      const { data: newRow } = await writeSnapshotAndTrim(payload.id, snapshot);
      if (newRow) {
        setSnapshots(prev => [...prev, newRow]);
        setCursor(prev => prev + 1);
      }
      setLastSavedAt(Date.now());
      setSaveStatus('saved');
      setDirty(false);
    }

    // Fire the edit-notification email out of band. Non-fatal: the DB
    // write is already committed, so a Resend outage does not block the
    // save. Errors surface in the console but the modal still closes
    // because onSaved() runs regardless.
    if (notifyEdit) {
      const submitter = notifyEdit.submitterUserId
        ? userMap?.[notifyEdit.submitterUserId]
        : null;
      const toEmail = submitter?.email || null;
      if (toEmail) {
        const editor = currentUserId ? userMap?.[currentUserId] : null;
        const { error: emailErr } = await notifyCaptionEdited({
          toEmail,
          submitterName: submitter?.display_name || submitter?.email || null,
          editorName: editor?.display_name || editor?.email || null,
          concept: { id: draft.id, title: draft.title.trim() },
          byId,
          captionOriginal: notifyEdit.captionOriginal,
          captionEdited: notifyEdit.captionEdited,
          appOrigin: window.location.origin,
        });
        if (emailErr) {
          console.warn('[caption edit] email notify failed:', emailErr.message);
        }
      }
    }

    // Slack ping for a fresh caption submission. Also non-fatal.
    if (notifySubmit) {
      const submitter = currentUserId ? userMap?.[currentUserId] : null;
      const { error: slackErr } = await notifyCaptionSubmit({
        concept: { ...concept, ...payload },
        byId,
        submitterLabel: submitter?.display_name || submitter?.email || 'someone',
        appOrigin: window.location.origin,
      });
      if (slackErr) {
        console.warn('[caption submit] slack notify failed:', slackErr.message);
      }
    }

    onSaved(payload);
  }

  async function onApprove() {
    await onSave({ approving: true });
  }

  async function onSubmitCaption() {
    await onSave({ submitting: true });
  }

  async function onDuplicate() {
    if (!concept) return;
    setError(null);
    setSaving(true);
    const { error, concept: dup } = await duplicateConcept(concept, allConcepts);
    setSaving(false);
    if (error) { setError(error.message); return; }
    onDuplicated?.(dup);
  }

  async function onDelete() {
    if (!concept) return;
    if (!confirm(`Permanently remove "${concept.title}" from the boneyard? This cannot be undone. (Use Archive if you just want to shelve it.)`)) return;
    setSaving(true);
    const { error } = await deleteConcept(concept.id);
    setSaving(false);
    if (error) { setError(error.message); return; }
    onDeleted(concept.id);
  }

  async function onToggleArchive() {
    if (!concept) return;
    const nextArchived = !concept.is_archived;
    setSaving(true);
    setError(null);
    const { error } = await setConceptArchived(concept.id, nextArchived);
    setSaving(false);
    if (error) { setError(error.message); return; }
    onArchiveToggled?.(concept.id, nextArchived);
  }

  // Include the loaded format in the dropdown even if it's outside the
  // canonical list, so editing a legacy concept doesn't silently lose it.
  const formatOptions = FORMAT_OPTIONS.includes(draft.preferred_format)
    ? FORMAT_OPTIONS
    : [draft.preferred_format, ...FORMAT_OPTIONS];

  // Same for pillar — the DB may carry "Timely", "Events", etc.
  const pillarOptions = CORE_PILLARS.includes(draft.pillar)
    ? CORE_PILLARS
    : [draft.pillar, ...CORE_PILLARS];

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center px-6 py-12 overflow-y-auto"
      style={{ background: 'rgba(24,24,24,0.35)', backdropFilter: 'blur(8px)' }}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="bg-paw-card border border-strong max-w-[720px] w-full p-8 sm:p-12 mb-12 relative">
        <button
          onClick={onClose}
          aria-label="Close"
          className="absolute top-4 right-4 w-8 h-8 flex items-center justify-center text-bone-dim hover:text-bone text-2xl"
        >
          ×
        </button>

        <div className="flex items-start justify-between gap-4 mb-1 pr-8">
          <div className="font-mono text-[11px] uppercase tracking-[0.18em] text-mud flex items-center gap-2 flex-wrap">
            <span>{isNew ? 'New Concept' : `${byId || draft.id} · ${STATUS_LABELS[draft.status] || draft.status}`}</span>
            {!isNew && <SaveStatusChip status={saveStatus} lastSavedAt={lastSavedAt} />}
          </div>
          <div className="flex items-center gap-2">
            {!isNew && (
              <button
                onClick={onUndo}
                disabled={cursor <= 0 || saving}
                title={cursor <= 0 ? 'Nothing to undo' : 'Restore the previous version (⌘Z)'}
                className="font-mono text-[10px] uppercase tracking-[0.18em] text-mud border border-mud px-3 py-1.5 hover:text-bone hover:border-bone transition-colors disabled:opacity-40 whitespace-nowrap"
              >
                ↶ Undo
              </button>
            )}
            {!isNew && (
              <button
                onClick={onDuplicate}
                disabled={saving}
                title="Create a copy of this concept as a new Idea Proposed"
                className="font-mono text-[10px] uppercase tracking-[0.18em] text-mud border border-mud px-3 py-1.5 hover:text-bone hover:border-bone transition-colors disabled:opacity-60 whitespace-nowrap"
              >
                + Duplicate
              </button>
            )}
            {!isNew && <GetLinkButton concept={concept} />}
          </div>
        </div>
        <h2 className="font-display text-4xl font-light tracking-[-0.02em] opsz-72 mb-2">
          {isNew ? 'Add to the Boneyard' : (concept.title || '(untitled)')}
        </h2>
        {!isNew && (
          <EditedBy concept={concept} userMap={userMap} className="mb-4" />
        )}
        {!isNew && concept?.is_archived && (
          <div
            className="mb-6 font-mono text-[10px] uppercase tracking-[0.18em] px-3 py-2 border"
            style={{ background: 'rgba(191,179,165,0.32)', color: 'var(--bone)', borderColor: 'var(--sand)' }}
          >
            This concept is archived. It stays hidden from the main grid until you unarchive it.
          </div>
        )}
        {isNew && <div className="mb-8" />}

        <Field label="Concept Name">
          <Input value={draft.title} onChange={v => set('title', v)} placeholder='e.g. "Worth It"' />
        </Field>

        <Field label="One-Liner">
          <Input value={draft.description} onChange={v => set('description', v)} placeholder="The shortest version of the idea." />
        </Field>

        <div className="grid sm:grid-cols-3 gap-4">
          <Field label="Pillar">
            <Select value={draft.pillar} onChange={v => set('pillar', v)}>
              {pillarOptions.map(p => <option key={p} value={p}>{pillarLabel(p)}</option>)}
            </Select>
          </Field>
          <Field label="Format">
            <Select value={draft.preferred_format} onChange={v => set('preferred_format', v)}>
              {formatOptions.map(f => <option key={f} value={f}>{f}</option>)}
            </Select>
          </Field>
          <Field label="Status">
            <Select value={draft.status} onChange={v => set('status', v)}>
              {STATUSES.map(s => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}
            </Select>
          </Field>
        </div>

        <div className="grid sm:grid-cols-2 gap-4">
          <Field label="Asset due date">
            <DateInput value={draft.asset_due_date} onChange={v => set('asset_due_date', v)} />
          </Field>
          <Field label="Posting date">
            <DateInput value={draft.posting_date} onChange={v => set('posting_date', v)} />
          </Field>
        </div>

        {EPIGRAM_FORMATS.has(draft.preferred_format) && (
          <Field label="Epigram type">
            <Select value={draft.epigram_type} onChange={v => set('epigram_type', v)}>
              <option value="">— pick one —</option>
              {(EPIGRAM_TYPES.includes(draft.epigram_type) || !draft.epigram_type
                ? EPIGRAM_TYPES
                : [draft.epigram_type, ...EPIGRAM_TYPES]
              ).map(t => <option key={t} value={t}>{t}</option>)}
            </Select>
          </Field>
        )}

        <div className={`grid gap-4 ${(draft.tier === 'T1' || draft.tier === 'T2') ? 'sm:grid-cols-2' : 'sm:grid-cols-1'}`}>
          <div className="mb-6">
            <div className="flex items-center gap-1.5 mb-2">
              <label className="block font-mono text-[10px] uppercase tracking-[0.18em] text-bone-dim">Tier</label>
              <TierInfo />
            </div>
            <Select value={draft.tier} onChange={v => set('tier', v)}>
              {TIERS.map(t => <option key={t} value={t}>{t}</option>)}
            </Select>
          </div>
          {(draft.tier === 'T1' || draft.tier === 'T2') && (
            showBudget ? (
              <Field label="Budget (USD)">
                <CurrencyInput value={draft.budget} onChange={v => set('budget', v)} />
              </Field>
            ) : (
              <div className="mb-6 flex items-end">
                <button
                  type="button"
                  onClick={() => setShowBudget(true)}
                  className="font-mono text-[10px] uppercase tracking-[0.18em] text-mud hover:text-bone border border-strong hover:border-bone px-3 py-2.5 transition-colors"
                >
                  Show budget
                </button>
              </div>
            )
          )}
        </div>

        <Field label="Brief — the case for the idea">
          <Textarea value={draft.brief} onChange={v => set('brief', v)} placeholder="What is this? Who is it for? Why does it matter?" rows={4} />
        </Field>

        <Field label="Caption">
          <Textarea value={draft.caption} onChange={v => set('caption', v)} placeholder="The post copy as it will read on the feed." rows={3} />
        </Field>

        {!isNew && (
          <CaptionApprovalBlock
            concept={concept}
            draftCaption={draft.caption}
            isAdmin={isAdmin}
            userMap={userMap}
            busy={saving}
            onSubmitCaption={onSubmitCaption}
            onApprove={onApprove}
          />
        )}

        <div className="grid sm:grid-cols-2 gap-4">
          <Field label="Mentions">
            <Input value={draft.mentions} onChange={v => set('mentions', v)} placeholder="@dogppl, @collaborator…" />
          </Field>
          <Field label="Source">
            <SourceInput value={draft.source} onChange={v => set('source', v)} placeholder="Who or where this came from." />
          </Field>
        </div>

        <Field label="Asset Links — one per line">
          <AssetLinksField value={draft.asset_links} onChange={v => set('asset_links', v)} />
        </Field>

        <Field label='Series — optional grouping ("Meet the Dog", "Rufferee Canine Edu"…)'>
          <Input value={draft.series} onChange={v => set('series', v)} placeholder="Leave blank for one-off concepts." />
        </Field>

        {!isNew && <MediaSection conceptId={draft.id} conceptTitle={draft.title} />}

        {!isNew && (
          <RequestSection
            concept={concept}
            byId={byId}
            userMap={userMap}
            highlightOpen={requestFlag === 'open'}
          />
        )}

        {error && (
          <div className="mt-6 text-rust text-sm border border-rust/30 px-3 py-2">{error}</div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 mt-8 pt-6 border-t border-subtle">
          <div className="flex flex-wrap gap-2">
            {!isNew && (
              <button
                onClick={onDelete}
                disabled={saving}
                className="text-rust border border-rust text-xs font-medium uppercase tracking-[0.08em] px-5 py-3 hover:bg-rust hover:text-bone transition-colors disabled:opacity-60"
              >Bury Forever</button>
            )}
            {!isNew && (
              <button
                onClick={onToggleArchive}
                disabled={saving}
                title={concept.is_archived ? 'Restore to the active vault' : 'Hide from the main grid; can be restored later'}
                className="text-bone-dim border border-strong text-xs font-medium uppercase tracking-[0.08em] px-5 py-3 hover:text-bone hover:border-bone transition-colors disabled:opacity-60"
              >{concept.is_archived ? 'Unarchive' : 'Archive'}</button>
            )}
          </div>
          <div className="flex gap-2">
            <button
              onClick={onClose}
              disabled={saving}
              className="text-bone border border-strong text-xs font-medium uppercase tracking-[0.08em] px-5 py-3 hover:border-bone transition-colors"
            >Cancel</button>
            <button
              onClick={onSave}
              disabled={saving}
              className="bg-bone text-paw text-xs font-semibold uppercase tracking-[0.08em] px-5 py-3 hover:bg-mud hover:text-bone transition-colors disabled:opacity-60"
            >{saving ? 'Saving…' : 'Save'}</button>
          </div>
        </div>
      </div>
    </div>
  );
}

// Small ambient status chip near the modal id/status line. Ticks every
// 15s so a "Saved 45s ago" label doesn't get stale while the user reads
// the concept without editing.
function SaveStatusChip({ status, lastSavedAt }) {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!lastSavedAt || status !== 'saved') return;
    const timer = setInterval(() => setTick(t => t + 1), 15000);
    return () => clearInterval(timer);
  }, [lastSavedAt, status]);
  if (status === 'idle') return null;
  if (status === 'saving') {
    return (
      <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-mud">
        Saving…
      </span>
    );
  }
  if (status === 'error') {
    return (
      <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-rust">
        Save failed — retrying on next edit
      </span>
    );
  }
  // 'saved'
  const label = lastSavedAt ? `Saved ${relativeSince(lastSavedAt)}` : 'Saved';
  return (
    <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-grass-bright">
      {label}
    </span>
  );
}

function relativeSince(ms) {
  const diff = Math.max(0, Date.now() - ms);
  const sec = Math.round(diff / 1000);
  if (sec < 5) return 'just now';
  if (sec < 60) return `${sec}s ago`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  return `${hr}h ago`;
}

// Fields the debounced auto-save writes back to concept_details. The
// caption_status state machine columns are intentionally excluded so
// typing never accidentally fires an approval-flow transition — those
// only change on explicit Save / Approve / Submit.
function extractAutoSaveFields(draft, concept) {
  const budgetApplies = draft.tier === 'T1' || draft.tier === 'T2';
  const budgetRaw = String(draft.budget || '').replace(/[^\d]/g, '');
  const budgetVal = budgetApplies && budgetRaw ? parseInt(budgetRaw, 10) : null;
  const epigramApplies = EPIGRAM_FORMATS.has(draft.preferred_format);
  const shouldArchive = statusAutoArchives(draft.status)
    ? true
    : (concept?.is_archived ?? false);
  return {
    title:            draft.title.trim(),
    description:      draft.description.trim() || null,
    pillar:           draft.pillar,
    preferred_format: draft.preferred_format || null,
    epigram_type:     epigramApplies ? (draft.epigram_type || null) : null,
    tier:             draft.tier || null,
    budget:           budgetVal,
    status:           draft.status,
    is_archived:      shouldArchive,
    brief:            draft.brief.trim() || null,
    notes:            draft.notes.trim() || null,
    caption:          draft.caption.trim() || null,
    mentions:         draft.mentions.trim() || null,
    source:           draft.source.trim() || null,
    asset_links:      draft.asset_links.trim() || null,
    series:           draft.series.trim() || null,
    asset_due_date:   draft.asset_due_date || null,
    posting_date:     draft.posting_date || null,
  };
}

// Frozen row content captured into concept_history. Explicit column list
// (rather than a plain `...row` spread) so we don't accidentally snapshot
// autoincrementing metadata like updated_at, created_at, ids, or the
// legacy target_date column that Phase 1 retired.
function extractSnapshotFields(row) {
  if (!row) return {};
  return {
    title:                row.title                ?? null,
    description:          row.description          ?? null,
    pillar:               row.pillar               ?? null,
    preferred_format:     row.preferred_format     ?? null,
    epigram_type:         row.epigram_type         ?? null,
    tier:                 row.tier                 ?? null,
    budget:               row.budget               ?? null,
    status:               row.status               ?? null,
    is_archived:          row.is_archived          ?? false,
    brief:                row.brief                ?? null,
    notes:                row.notes                ?? null,
    caption:              row.caption              ?? null,
    mentions:             row.mentions             ?? null,
    source:               row.source               ?? null,
    asset_links:          row.asset_links          ?? null,
    series:               row.series               ?? null,
    asset_due_date:       row.asset_due_date       ?? null,
    posting_date:         row.posting_date         ?? null,
    caption_status:       row.caption_status       ?? null,
    caption_previous:     row.caption_previous     ?? null,
    caption_submitted_at: row.caption_submitted_at ?? null,
    caption_submitted_by: row.caption_submitted_by ?? null,
    caption_reviewed_at:  row.caption_reviewed_at  ?? null,
  };
}

function Field({ label, children }) {
  return (
    <div className="mb-6">
      <label className="block font-mono text-[10px] uppercase tracking-[0.18em] text-bone-dim mb-2">{label}</label>
      {children}
    </div>
  );
}

function Input({ value, onChange, placeholder }) {
  return (
    <input
      type="text"
      value={value}
      onChange={e => onChange(e.target.value)}
      placeholder={placeholder}
      className="w-full bg-paw-deep border border-strong text-bone text-sm px-3.5 py-3 outline-none focus:border-bone transition-colors"
    />
  );
}

function Textarea({ value, onChange, placeholder, rows = 4 }) {
  return (
    <textarea
      value={value}
      onChange={e => onChange(e.target.value)}
      placeholder={placeholder}
      rows={rows}
      className="w-full bg-paw-deep border border-strong text-bone text-sm px-3.5 py-3 outline-none focus:border-bone transition-colors resize-y leading-relaxed"
    />
  );
}

function CurrencyInput({ value, onChange }) {
  // Strip non-digits as the user types so the stored draft is always a
  // clean whole-dollar string. Empty string = null on save.
  const handle = e => {
    const cleaned = e.target.value.replace(/[^\d]/g, '');
    onChange(cleaned);
  };
  const display = value === '' || value == null
    ? ''
    : Number(String(value).replace(/[^\d]/g, '')).toLocaleString('en-US');
  return (
    <div className="relative">
      <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-bone-dim text-sm pointer-events-none">$</span>
      <input
        type="text"
        inputMode="numeric"
        value={display}
        onChange={handle}
        placeholder="—"
        className="w-full bg-paw-deep border border-strong text-bone text-sm pl-7 pr-3.5 py-3 outline-none focus:border-bone transition-colors"
      />
    </div>
  );
}

// Renders the caption approval controls (Submit for approval / Approve /
// state pills). Behavior depends on the persisted caption_status on the
// concept and whether the draft caption has drifted from the saved
// caption. Non-admins never see the Approve button, but they do see the
// state (so Carly can tell Alex still hasn't reviewed).
function CaptionApprovalBlock({
  concept,
  draftCaption,
  isAdmin,
  userMap,
  busy,
  onSubmitCaption,
  onApprove,
}) {
  const persisted = (concept?.caption || '').trim();
  const current   = (draftCaption || '').trim();
  const hasCaption = current.length > 0;
  const changedSincePersist = current !== persisted;
  const status = concept?.caption_status ?? null;

  if (status === 'proposed') {
    const submitter = concept?.caption_submitted_by
      ? userMap?.[concept.caption_submitted_by]
      : null;
    const submitterLabel = submitter?.display_name || submitter?.email || 'someone';
    return (
      <div
        className="mb-6 -mt-2 px-4 py-3 border"
        style={{ background: 'rgba(74, 122, 47, 0.10)', borderColor: 'var(--grass)' }}
      >
        <div className="flex items-center gap-3 flex-wrap">
          <span
            className="font-mono text-[10px] uppercase tracking-[0.14em] px-2 py-1"
            style={{ background: 'var(--grass)', color: 'var(--paw)' }}
          >
            Waiting for approval
          </span>
          <span className="font-mono text-[11px] text-mud">
            Submitted by {submitterLabel}
            {concept.caption_submitted_at ? ` · ${relativeTime(concept.caption_submitted_at)}` : ''}
          </span>
          {isAdmin && !changedSincePersist && (
            <button
              type="button"
              onClick={onApprove}
              disabled={busy}
              className="ml-auto bg-grass hover:bg-grass-bright text-paw font-mono text-[11px] uppercase tracking-[0.12em] px-4 py-2 transition-colors disabled:opacity-60"
            >
              {busy ? 'Approving…' : 'Approve'}
            </button>
          )}
        </div>
        {isAdmin && changedSincePersist && (
          <div className="mt-2 font-mono text-[10px] uppercase tracking-[0.14em] text-mud">
            You've edited the caption. Save to send changes back to {submitterLabel}.
          </div>
        )}
      </div>
    );
  }

  if (status === 'approved' && !changedSincePersist) {
    return (
      <div className="mb-6 -mt-2 flex items-center gap-3 flex-wrap">
        <span
          className="font-mono text-[10px] uppercase tracking-[0.14em] px-2 py-1"
          style={{ background: 'var(--grass-bright)', color: 'var(--paw)' }}
        >
          Caption approved
        </span>
        {concept?.caption_reviewed_at && (
          <span className="font-mono text-[11px] text-mud">
            {relativeTime(concept.caption_reviewed_at)}
          </span>
        )}
      </div>
    );
  }

  if (status === 'edited' && !changedSincePersist) {
    return (
      <div className="mb-6 -mt-2 flex items-center gap-3 flex-wrap">
        <span
          className="font-mono text-[10px] uppercase tracking-[0.14em] px-2 py-1"
          style={{ background: 'var(--mud)', color: 'var(--paw)' }}
        >
          Edited by admin
        </span>
        <button
          type="button"
          onClick={onSubmitCaption}
          disabled={busy || !hasCaption}
          className="ml-auto text-mud border border-mud hover:text-bone hover:border-bone font-mono text-[11px] uppercase tracking-[0.12em] px-4 py-2 transition-colors disabled:opacity-50"
        >
          {busy ? 'Submitting…' : 'Resubmit for approval'}
        </button>
      </div>
    );
  }

  // status === null, or status === 'approved' with an unsaved caption
  // change. Submit always saves-then-submits atomically so the button
  // stays enabled whenever there's a caption to send.
  return (
    <div className="mb-6 -mt-2 flex items-center gap-3 flex-wrap">
      <button
        type="button"
        onClick={onSubmitCaption}
        disabled={busy || !hasCaption}
        title="Save your changes and send this caption to Alex for approval."
        className="bg-grass hover:bg-grass-bright text-paw font-mono text-[11px] uppercase tracking-[0.12em] px-4 py-2 transition-colors disabled:opacity-50"
      >
        {busy ? 'Submitting…' : 'Submit for approval'}
      </button>
      {status === 'approved' && changedSincePersist && (
        <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-mud">
          Changed since approval. Submitting will re-open the loop.
        </span>
      )}
      {!hasCaption && (
        <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-bone-dim">
          Add a caption first.
        </span>
      )}
    </div>
  );
}

function SourceInput({ value, onChange, placeholder }) {
  const trimmed = (value || '').trim();
  const href = toOpenableHref(trimmed);
  return (
    <div className="relative">
      <input
        type="text"
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder={placeholder}
        className="w-full bg-paw-deep border border-strong text-bone text-sm pl-3.5 pr-10 py-3 outline-none focus:border-bone transition-colors"
      />
      {href && (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          title="Open source in a new tab"
          aria-label="Open source in a new tab"
          className="absolute right-1 top-1/2 -translate-y-1/2 w-8 h-8 flex items-center justify-center text-mud hover:text-bone text-base"
        >
          ↗
        </a>
      )}
    </div>
  );
}

// Best-effort URL detection so the link icon only appears when the
// source is actually openable. Accepts explicit http/https, bare
// www.foo.com, and simple domain.tld/... patterns; anything else (an
// @-handle, a proper-noun person, freeform text) returns null so the
// icon stays hidden.
function toOpenableHref(value) {
  if (!value) return null;
  if (/^https?:\/\//i.test(value)) return value;
  if (/^www\./i.test(value)) return 'https://' + value;
  if (/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}(?:[/?#]|$)/i.test(value)) return 'https://' + value;
  return null;
}

function TierInfo() {
  const [open, setOpen] = useState(false);
  return (
    <span className="relative inline-block">
      <button
        type="button"
        aria-label="What do the tiers mean?"
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        onClick={() => setOpen(o => !o)}
        className="w-3.5 h-3.5 rounded-full border border-mud text-mud hover:text-bone hover:border-bone text-[9px] leading-none flex items-center justify-center font-mono"
      >
        i
      </button>
      {open && (
        <div
          role="tooltip"
          onMouseEnter={() => setOpen(true)}
          onMouseLeave={() => setOpen(false)}
          className="absolute left-0 top-full mt-2 z-20 w-[320px] bg-paw-deep border border-strong p-4 text-[12px] leading-relaxed text-bone shadow-lg"
        >
          {TIER_TOOLTIP.map(t => (
            <div key={t.tier} className="mb-2.5 last:mb-0">
              <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-mud mb-0.5">{t.tier}</div>
              <div className="text-bone-dim">{t.body}</div>
            </div>
          ))}
        </div>
      )}
    </span>
  );
}

function Select({ value, onChange, children }) {
  return (
    <select
      value={value}
      onChange={e => onChange(e.target.value)}
      className="w-full bg-paw-deep border border-strong text-bone text-sm px-3.5 py-3 outline-none focus:border-bone transition-colors"
    >
      {children}
    </select>
  );
}

function DateInput({ value, onChange }) {
  return (
    <input
      type="date"
      value={value || ''}
      onChange={e => onChange(e.target.value)}
      className="w-full bg-paw-deep border border-strong text-bone text-sm px-3.5 py-3 outline-none focus:border-bone transition-colors"
    />
  );
}

function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function relativeTime(iso) {
  if (!iso) return '';
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return '';
  const diff = Math.max(0, Date.now() - then);
  const min = Math.round(diff / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.round(hr / 24);
  if (day < 30) return `${day}d ago`;
  return formatDate(iso);
}

function EditedBy({ concept, userMap, className = '' }) {
  const editorId = concept?.updated_by || concept?.created_by;
  const editor = editorId ? userMap?.[editorId] : null;
  const name = editor?.display_name || editor?.email || null;
  const when = concept?.updated_at ? relativeTime(concept.updated_at) : '';
  if (!name && !when) return null;
  return (
    <div className={`font-mono text-[10px] uppercase tracking-[0.18em] text-bone-dim ${className}`}>
      {name ? `Edited by ${name}` : 'Edited'}
      {when ? ` · ${when}` : ''}
    </div>
  );
}

function MediaSection({ conceptId, conceptTitle }) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [error, setError] = useState(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkError, setBulkError] = useState(null);
  const [lightboxIndex, setLightboxIndex] = useState(null);
  const fileInputRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    listConceptMedia(conceptId)
      .then(rows => { if (!cancelled) setItems(rows); })
      .catch(e => { if (!cancelled) setError(e.message || String(e)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [conceptId]);

  async function handleFiles(fileList) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;
    setError(null);
    setBusy(true);
    const errs = [];
    const uploaded = [];
    for (const f of files) {
      const v = validateFile(f);
      if (v) { errs.push(v); continue; }
      try {
        const row = await uploadMedia(conceptId, f);
        uploaded.push(row);
      } catch (e) {
        errs.push(`"${f.name}" failed: ${e.message || e}`);
      }
    }
    if (uploaded.length) setItems(prev => [...prev, ...uploaded]);
    if (errs.length) setError(errs.join('  '));
    setBusy(false);
  }

  async function handleRemove(row) {
    if (!confirm('Remove this file? This cannot be undone.')) return;
    setBusy(true);
    try {
      await deleteMedia(row);
      setItems(prev => prev.filter(r => r.id !== row.id));
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setBusy(false);
    }
  }

  function onDrop(e) {
    e.preventDefault();
    setDragOver(false);
    handleFiles(e.dataTransfer.files);
  }

  async function handleDownloadAll() {
    if (items.length === 0) return;
    setBulkError(null);
    // Single-file: skip the zip and hand off to a plain signed download.
    if (items.length === 1) {
      const only = items[0];
      const filename = deriveDownloadName(only.file_path);
      const url = await signedDownloadUrl(only.file_path, filename);
      if (!url) { setBulkError('Could not generate download link.'); return; }
      triggerDownload(url, filename);
      return;
    }
    setBulkBusy(true);
    try {
      const { default: JSZip } = await import('jszip');
      const zip = new JSZip();
      // If two assets slugify to the same base name, suffix -1, -2, ...
      const nameCounts = new Map();
      for (const row of items) {
        const url = await signedUrl(row.file_path);
        if (!url) throw new Error(`Could not sign ${row.file_path}`);
        const res = await fetch(url);
        if (!res.ok) throw new Error(`Fetch ${res.status} for ${row.file_path}`);
        const blob = await res.blob();
        const base = deriveDownloadName(row.file_path);
        const seen = nameCounts.get(base) || 0;
        nameCounts.set(base, seen + 1);
        let name = base;
        if (seen > 0) {
          const dot = base.lastIndexOf('.');
          const stem = dot > 0 ? base.slice(0, dot) : base;
          const ext = dot > 0 ? base.slice(dot) : '';
          name = `${stem}-${seen}${ext}`;
        }
        zip.file(name, blob);
      }
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      const zipUrl = URL.createObjectURL(zipBlob);
      triggerDownload(zipUrl, `${slugifyForFilename(conceptTitle)}-assets.zip`);
      // Revoke on the next tick — Safari sometimes cancels the download
      // if the object URL is revoked before the browser has grabbed it.
      setTimeout(() => URL.revokeObjectURL(zipUrl), 60_000);
    } catch (e) {
      setBulkError(e.message || String(e));
    } finally {
      setBulkBusy(false);
    }
  }

  const bulkLabel = bulkBusy
    ? 'Zipping…'
    : items.length === 1
      ? '↓ Download'
      : `↓ Download all (${items.length})`;

  return (
    <div className="mt-6 pt-5 border-t border-subtle">
      <div className="flex items-center justify-between gap-3 mb-3">
        <h3 className="font-mono text-[10px] uppercase tracking-[0.18em] text-bone-dim">
          Media
        </h3>
        {items.length > 0 && (
          <button
            type="button"
            onClick={handleDownloadAll}
            disabled={bulkBusy}
            title={items.length === 1 ? 'Download this file' : 'Download every asset as a .zip'}
            className="min-h-[44px] font-mono text-[10px] uppercase tracking-[0.18em] text-mud border border-mud hover:text-bone hover:border-bone px-3 py-2 transition-colors disabled:opacity-60 whitespace-nowrap"
          >
            {bulkLabel}
          </button>
        )}
      </div>

      <div
        onClick={() => fileInputRef.current?.click()}
        onDragOver={e => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
        className={`cursor-pointer border border-dashed px-4 py-6 text-center text-sm transition-colors ${
          dragOver ? 'border-bone text-bone bg-paw-elev' : 'border-strong text-bone-dim hover:border-bone hover:text-bone'
        }`}
      >
        {busy
          ? 'Uploading…'
          : 'Drop images or video here, or click to choose. PNG / JPG / WebP / MP4 / MOV. 50 MB max.'}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="image/png,image/jpeg,image/webp,video/mp4,video/quicktime"
          className="hidden"
          onChange={e => { handleFiles(e.target.files); e.target.value = ''; }}
        />
      </div>

      {error && (
        <div className="mt-2 text-rust text-xs border border-rust/30 px-3 py-2">{error}</div>
      )}
      {bulkError && (
        <div className="mt-2 text-rust text-xs border border-rust/30 px-3 py-2">
          Download failed: {bulkError}
        </div>
      )}

      {loading ? (
        <div className="font-display italic text-bone-dim text-[13px] py-3">Loading media…</div>
      ) : items.length === 0 ? (
        <div className="font-display italic text-bone-dim text-[13px] py-3">No media yet.</div>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-2 mt-3">
          {items.map((row, i) => (
            <MediaThumb
              key={row.id}
              row={row}
              onRemove={() => handleRemove(row)}
              onOpen={() => setLightboxIndex(i)}
              disabled={busy}
            />
          ))}
        </div>
      )}

      {lightboxIndex !== null && items[lightboxIndex] && (
        <Lightbox
          items={items}
          index={lightboxIndex}
          onIndex={setLightboxIndex}
          onClose={() => setLightboxIndex(null)}
        />
      )}
    </div>
  );
}

function triggerDownload(url, filename) {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  // Safari needs the anchor in the DOM before .click() to honor the
  // download attribute reliably.
  document.body.appendChild(a);
  a.click();
  a.remove();
}

// Concept titles have arbitrary casing/punctuation; normalize to a
// filesystem-friendly stem for the zip name. Falls back to "concept"
// so we never emit "-assets.zip" with an empty prefix.
function slugifyForFilename(title) {
  const s = (title || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return s || 'concept';
}

function MediaThumb({ row, onRemove, onOpen, disabled }) {
  const [previewUrl, setPreviewUrl] = useState(null);
  const [downloadUrl, setDownloadUrl] = useState(null);
  const [downloadError, setDownloadError] = useState(null);
  const filename = deriveDownloadName(row.file_path);

  useEffect(() => {
    let cancelled = false;
    signedUrl(row.file_path).then(u => { if (!cancelled) setPreviewUrl(u); });
    signedDownloadUrl(row.file_path, filename).then(u => {
      if (cancelled) return;
      if (u) {
        setDownloadUrl(u);
        setDownloadError(null);
      } else {
        setDownloadError('Could not prepare download link.');
      }
    });
    return () => { cancelled = true; };
  }, [row.file_path, filename]);

  const img = isImage(row.file_type);
  const vid = isVideo(row.file_type);

  return (
    <div
      onClick={onOpen}
      onKeyDown={e => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(); }
      }}
      role="button"
      tabIndex={0}
      aria-label={`Preview ${filename}`}
      className="relative group bg-paw-deep border border-subtle aspect-square overflow-hidden cursor-zoom-in focus:outline-none focus:ring-1 focus:ring-bone"
    >
      {previewUrl && img && (
        <img src={previewUrl} alt={row.alt_text || ''} className="w-full h-full object-cover" />
      )}
      {previewUrl && vid && (
        <video src={previewUrl} className="w-full h-full object-cover" muted playsInline preload="metadata" />
      )}
      {!previewUrl && (
        <div className="absolute inset-0 flex items-center justify-center text-bone-dim text-[10px] font-mono">
          loading…
        </div>
      )}
      {/* Download: top-left. Outer button is 44x44 for iOS tap target;
          inner chip matches the visual weight of the × in the opposite
          corner. Always visible on touch (no hover), fades in on hover
          on desktop. */}
      {downloadUrl ? (
        <a
          href={downloadUrl}
          download={filename}
          onClick={e => { e.stopPropagation(); setDownloadError(null); }}
          aria-label={`Download ${filename}`}
          title={`Download ${filename}`}
          className="absolute top-0 left-0 w-11 h-11 flex items-start justify-start p-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity"
        >
          <span className="w-5 h-5 flex items-center justify-center bg-paw/80 text-bone text-base leading-none hover:bg-bone hover:text-paw">
            ↓
          </span>
        </a>
      ) : (
        <button
          type="button"
          disabled
          onClick={e => e.stopPropagation()}
          aria-label="Preparing download"
          className="absolute top-0 left-0 w-11 h-11 flex items-start justify-start p-1 opacity-40"
        >
          <span className="w-5 h-5 flex items-center justify-center bg-paw/80 text-bone text-base leading-none">
            ↓
          </span>
        </button>
      )}
      <button
        type="button"
        onClick={e => { e.stopPropagation(); onRemove(); }}
        disabled={disabled}
        aria-label="Remove media"
        className="absolute top-1 right-1 w-5 h-5 flex items-center justify-center bg-paw/80 text-bone text-base leading-none opacity-0 group-hover:opacity-100 transition-opacity hover:bg-rust"
      >
        ×
      </button>
      <div className="absolute bottom-0 inset-x-0 bg-paw/80 px-1.5 py-0.5 font-mono text-[9px] text-bone-dim opacity-0 group-hover:opacity-100 transition-opacity">
        {formatBytes(row.file_size)}
      </div>
      {downloadError && (
        <div
          className="absolute inset-x-0 bottom-0 bg-rust/90 text-bone text-[9px] font-mono px-1 py-0.5 leading-tight"
          title={downloadError}
        >
          Download failed
        </div>
      )}
    </div>
  );
}

function Lightbox({ items, index, onIndex, onClose }) {
  const row = items[index];
  const filename = row ? deriveDownloadName(row.file_path) : '';
  const [previewUrl, setPreviewUrl] = useState(null);
  const [downloadUrl, setDownloadUrl] = useState(null);
  const touchStartRef = useRef(null);

  useEffect(() => {
    if (!row) return;
    let cancelled = false;
    setPreviewUrl(null);
    setDownloadUrl(null);
    signedUrl(row.file_path).then(u => { if (!cancelled) setPreviewUrl(u); });
    signedDownloadUrl(row.file_path, filename).then(u => { if (!cancelled) setDownloadUrl(u); });
    return () => { cancelled = true; };
  }, [row?.file_path, filename]);

  const canPrev = index > 0;
  const canNext = index < items.length - 1;
  const prev = useCallback(() => { if (canPrev) onIndex(index - 1); }, [canPrev, index, onIndex]);
  const next = useCallback(() => { if (canNext) onIndex(index + 1); }, [canNext, index, onIndex]);

  // Capture-phase + stopPropagation so Escape doesn't also close the
  // parent ConceptModal, which has its own window-level Escape handler.
  // Arrow keys are skipped when a video/input is focused so their native
  // shortcuts (seek, edit) still work.
  useEffect(() => {
    function onKey(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      const active = document.activeElement;
      const tag = active?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'VIDEO' || active?.isContentEditable) return;
      if (e.key === 'ArrowLeft') prev();
      else if (e.key === 'ArrowRight') next();
    }
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose, prev, next]);

  if (!row) return null;

  const img = isImage(row.file_type);
  const vid = isVideo(row.file_type);

  function handleBackdropClick(e) {
    if (e.target === e.currentTarget) onClose();
  }

  function handleTouchStart(e) {
    touchStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  }
  function handleTouchEnd(e) {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (!start) return;
    const dx = e.changedTouches[0].clientX - start.x;
    const dy = e.changedTouches[0].clientY - start.y;
    // Require dominantly-horizontal motion so pinch-zoom and vertical
    // scrolls (on tall images) don't trigger navigation.
    if (Math.abs(dx) > 50 && Math.abs(dy) < 50) {
      if (dx > 0) prev();
      else next();
    }
  }

  if (typeof document === 'undefined') return null;

  // Rendered into <body> because ancestors of ConceptModal establish a
  // containing block (transform / filter / etc.) that traps
  // position: fixed inside the modal's scroll container.
  const navBtnCls = 'shrink-0 min-w-[44px] min-h-[44px] flex items-center justify-center text-bone text-3xl leading-none bg-paw/60 hover:bg-paw/80 border border-mud hover:border-bone transition-colors';
  const spacerCls = 'shrink-0 w-11 h-11';

  return createPortal(
    <div
      className="fixed inset-0 z-[100] bg-paw/95 flex flex-col"
      onClick={handleBackdropClick}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      role="dialog"
      aria-modal="true"
      aria-label={filename}
    >
      <div className="flex items-center justify-between gap-3 px-3 py-3 shrink-0">
        <div className="font-mono text-[10px] uppercase tracking-[0.18em] text-bone-dim min-w-[44px]">
          {items.length > 1 ? `${index + 1} of ${items.length}` : ''}
        </div>
        <div className="flex items-center gap-2">
          {downloadUrl && (
            <a
              href={downloadUrl}
              download={filename}
              onClick={e => e.stopPropagation()}
              className="min-h-[44px] flex items-center font-mono text-[10px] uppercase tracking-[0.18em] text-mud border border-mud hover:text-bone hover:border-bone px-3 py-2 transition-colors"
              aria-label={`Download ${filename}`}
              title={`Download ${filename}`}
            >
              ↓ Download
            </a>
          )}
          <button
            type="button"
            onClick={e => { e.stopPropagation(); onClose(); }}
            aria-label="Close preview"
            className="min-w-[44px] min-h-[44px] flex items-center justify-center text-bone text-2xl leading-none border border-mud hover:border-bone transition-colors"
          >
            ×
          </button>
        </div>
      </div>

      {/* Arrows are flex siblings of the media so they sit adjacent to
          the image edges (tight on mobile, ~64px on desktop) rather
          than pinned to the viewport. Empty spacers preserve horizontal
          centering when there is no prev/next. */}
      <div
        className="flex-1 min-h-0 flex items-center justify-center gap-1 sm:gap-16 px-2 sm:px-4"
        onClick={handleBackdropClick}
      >
        {canPrev ? (
          <button
            type="button"
            onClick={e => { e.stopPropagation(); prev(); }}
            aria-label="Previous"
            className={navBtnCls}
          >
            ‹
          </button>
        ) : (
          <div className={spacerCls} aria-hidden="true" />
        )}

        {!previewUrl && (
          <div className="text-bone-dim text-sm font-mono">Loading…</div>
        )}
        {previewUrl && img && (
          <img
            key={row.id}
            src={previewUrl}
            alt={row.alt_text || filename}
            onClick={e => e.stopPropagation()}
            className="max-w-full max-h-full object-contain min-w-0 min-h-0"
          />
        )}
        {previewUrl && vid && (
          <video
            key={row.id}
            src={previewUrl}
            controls
            playsInline
            onClick={e => e.stopPropagation()}
            className="max-w-full max-h-full min-w-0 min-h-0"
          />
        )}

        {canNext ? (
          <button
            type="button"
            onClick={e => { e.stopPropagation(); next(); }}
            aria-label="Next"
            className={navBtnCls}
          >
            ›
          </button>
        ) : (
          <div className={spacerCls} aria-hidden="true" />
        )}
      </div>

      <div className="px-4 pb-4 pt-2 text-center font-mono text-[11px] text-bone-dim shrink-0 break-all">
        {filename}
      </div>
    </div>,
    document.body,
  );
}

function formatBytes(n) {
  if (!n) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function RequestSection({ concept, byId, userMap, highlightOpen }) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busyType, setBusyType] = useState(null);
  const [error, setError] = useState(null);
  const [currentUserId, setCurrentUserId] = useState(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!supabase) { setLoading(false); return; }
      const { data } = await supabase.auth.getUser();
      if (!cancelled) setCurrentUserId(data?.user?.id || null);
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    loadRequests(concept?.id).then(rows => {
      if (!cancelled) { setItems(rows); setLoading(false); }
    }).catch(err => {
      if (!cancelled) { setError(err.message || String(err)); setLoading(false); }
    });
    return () => { cancelled = true; };
  }, [concept?.id]);

  const openByType = {};
  for (const r of items) {
    if (r.status === 'open' && !openByType[r.type]) openByType[r.type] = r;
  }

  async function submit(type) {
    if (!concept?.id) return;
    setBusyType(type);
    setError(null);
    const { data: row, error: insertErr } = await createRequest({ conceptId: concept.id, type });
    if (insertErr) {
      setError(insertErr.message?.includes('uniq_concept_requests_open_type')
        ? 'There is already an open request of this type for this concept.'
        : (insertErr.message || String(insertErr)));
      setBusyType(null);
      return;
    }
    const requesterLabel = displayNameFor(userMap, row.requested_by) || 'someone';
    const { error: slackErr } = await notifySlack({
      request: row,
      concept,
      byId,
      requesterLabel,
      appOrigin: window.location.origin,
    });
    if (slackErr) {
      // Non-fatal: keep the DB row, just tell the user Slack didn't fire.
      setError(`Request saved, but Slack notification failed: ${slackErr.message}`);
    }
    setItems(prev => [row, ...prev]);
    setBusyType(null);
  }

  return (
    <div
      className={`mt-6 pt-5 border-t transition-colors ${
        highlightOpen ? 'border-grass-bright' : 'border-subtle'
      }`}
    >
      <div className="flex items-center justify-between gap-3 mb-3">
        <h3 className="font-mono text-[10px] uppercase tracking-[0.18em] text-bone-dim">
          Requests
        </h3>
        {highlightOpen && (
          <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-grass-bright">
            Open request highlighted
          </span>
        )}
      </div>

      {loading ? (
        <div className="font-display italic text-bone-dim text-[13px] py-2">Loading requests…</div>
      ) : items.length === 0 ? (
        <div className="font-display italic text-bone-dim text-[13px] py-2">No requests yet.</div>
      ) : (
        <ul className="flex flex-col gap-2 mb-3">
          {items.map(r => (
            <RequestRow key={r.id} request={r} userMap={userMap} highlight={highlightOpen && r.status === 'open'} />
          ))}
        </ul>
      )}

      {error && (
        <div className="mt-2 text-rust text-xs border border-rust/30 px-3 py-2">{error}</div>
      )}

      <div className="flex flex-col sm:flex-row gap-2 mt-2">
        {Object.entries(REQUEST_TYPES).map(([type, meta]) => {
          const alreadyOpen = Boolean(openByType[type]);
          const disabled = busyType !== null || alreadyOpen;
          return (
            <button
              key={type}
              type="button"
              disabled={disabled}
              onClick={() => submit(type)}
              className="flex-1 min-h-[44px] bg-grass hover:bg-grass-bright text-brand-bone font-mono text-[11px] uppercase tracking-[0.12em] px-4 py-3 transition-colors disabled:opacity-50"
            >
              {busyType === type
                ? 'Sending…'
                : alreadyOpen
                  ? `${meta.label} · pending`
                  : `+ ${meta.label}`}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function GetLinkButton({ concept }) {
  const [copied, setCopied] = useState(false);
  function copyLink() {
    const url = `${window.location.origin}/?concept=${concept.id}`;
    navigator.clipboard.writeText(url).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }
  return (
    <button
      type="button"
      onClick={copyLink}
      title="Copy a direct link to this concept"
      className="font-mono text-[10px] uppercase tracking-[0.18em] text-mud border border-mud px-3 py-1.5 hover:text-bone hover:border-bone transition-colors whitespace-nowrap"
    >
      {copied ? '✓ Copied' : '⌁ Get Link'}
    </button>
  );
}

function AssetLinksField({ value, onChange }) {
  const links = (value || '').split('\n').map(l => l.trim()).filter(Boolean).map(raw => ({ raw, href: toOpenableHref(raw) })).filter(l => l.href);
  return (
    <div>
      <Textarea value={value} onChange={onChange} placeholder="Drive folder, Figma, footage, scripts…" rows={3} />
      {links.length > 0 && (
        <div className="mt-1.5 flex flex-col gap-1">
          {links.map((l, i) => (
            <a
              key={i}
              href={l.href}
              target="_blank"
              rel="noopener noreferrer"
              className="font-mono text-[10px] text-mud hover:text-bone flex items-center gap-1.5 min-w-0"
            >
              <span className="shrink-0">↗</span>
              <span className="truncate">{l.raw}</span>
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

function GetLinkButton({ concept }) {
  const [copied, setCopied] = useState(false);
  function copyLink() {
    const url = `${window.location.origin}/?concept=${concept.id}`;
    navigator.clipboard.writeText(url).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }
  return (
    <button
      type="button"
      onClick={copyLink}
      title="Copy a direct link to this concept"
      className="font-mono text-[10px] uppercase tracking-[0.18em] text-mud border border-mud px-3 py-1.5 hover:text-bone hover:border-bone transition-colors whitespace-nowrap"
    >
      {copied ? '✓ Copied' : '⌁ Get Link'}
    </button>
  );
}

function AssetLinksField({ value, onChange }) {
  const links = (value || '').split('\n').map(l => l.trim()).filter(Boolean).map(raw => ({ raw, href: toOpenableHref(raw) })).filter(l => l.href);
  return (
    <div>
      <Textarea value={value} onChange={onChange} placeholder="Drive folder, Figma, footage, scripts…" rows={3} />
      {links.length > 0 && (
        <div className="mt-1.5 flex flex-col gap-1">
          {links.map((l, i) => (
            <a key={i} href={l.href} target="_blank" rel="noopener noreferrer"
              className="font-mono text-[10px] text-mud hover:text-bone flex items-center gap-1.5 min-w-0"
            >
              <span className="shrink-0">↗</span>
              <span className="truncate">{l.raw}</span>
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

function RequestRow({ request, userMap, highlight }) {
  const requester = displayNameFor(userMap, request.requested_by) || '—';
  const isOpen = request.status === 'open';
  const typeLabel = REQUEST_TYPES[request.type]?.label || request.type;
  return (
    <li
      className={`flex items-center justify-between gap-3 border px-3 py-2 ${
        highlight ? 'border-grass-bright bg-paw-elev' : 'border-subtle'
      }`}
    >
      <div className="text-[13px] text-bone flex items-center gap-2 flex-wrap">
        <span
          className="font-mono text-[9px] uppercase tracking-[0.18em] px-2 py-[3px] border"
          style={
            isOpen
              ? { color: 'var(--grass-bright)', borderColor: 'var(--grass-bright)' }
              : { color: 'var(--bone-dim)', borderColor: 'var(--bone-dim)' }
          }
        >
          {isOpen ? 'Open' : 'Resolved'}
        </span>
        <span>{typeLabel}</span>
        <span className="text-bone-dim text-[12px]">· by {requester}</span>
      </div>
      <span className="font-mono text-[10px] text-bone-dim whitespace-nowrap">
        {relativeTime(request.created_at)}
      </span>
    </li>
  );
}
