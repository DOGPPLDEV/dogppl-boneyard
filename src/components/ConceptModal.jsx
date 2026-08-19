'use client';

import { useEffect, useRef, useState } from 'react';
import {
  STATUSES,
  STATUS_LABELS,
  TIERS,
  FORMAT_OPTIONS,
  EPIGRAM_FORMATS,
  EPIGRAM_TYPES,
  saveConcept,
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
  submitCaptionForApproval,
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
  const [submittingCaption, setSubmittingCaption] = useState(false);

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
  }, [open, concept]);

  // Escape closes.
  useEffect(() => {
    if (!open) return;
    const onKey = e => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const set = (k, v) => setDraft(d => ({ ...d, [k]: v }));

  async function onSave({ approving = false } = {}) {
    if (!draft.title.trim()) { setError('A concept needs a name.'); return; }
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
    let captionReviewedAt = concept?.caption_reviewed_at ?? null;
    let notifyEdit = null;

    if (approving) {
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
      caption_reviewed_at: captionReviewedAt,
    };

    const { error: saveErr } = await saveConcept(payload, { isNew });
    setSaving(false);
    if (saveErr) { setError(saveErr.message); return; }

    // Fire the edit-notification email out of band. Non-fatal: the DB
    // write is already committed, so a Resend outage does not block the
    // save. Errors surface in-modal but the modal still closes on the
    // next tick because onSaved() runs regardless.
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

    onSaved(payload);
  }

  async function onApprove() {
    await onSave({ approving: true });
  }

  async function onSubmitCaption() {
    if (!concept?.id) return;
    if (!draft.caption.trim()) { setError('Add a caption before submitting for approval.'); return; }
    setError(null);
    setSubmittingCaption(true);
    const { data, error: submitErr } = await submitCaptionForApproval(concept.id);
    if (submitErr) {
      setSubmittingCaption(false);
      setError(submitErr.message);
      return;
    }
    // Update the parent grid so caption_status flips locally without a
    // page refresh. Slack ping fires next; failures are non-fatal.
    onSaved(data || { ...concept, caption_status: 'proposed' });
    const submitter = currentUserId ? userMap?.[currentUserId] : null;
    const { error: slackErr } = await notifyCaptionSubmit({
      concept,
      byId,
      submitterLabel: submitter?.display_name || submitter?.email || 'someone',
      appOrigin: window.location.origin,
    });
    setSubmittingCaption(false);
    if (slackErr) {
      setError(`Submitted, but Slack notification failed: ${slackErr.message}`);
    }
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
          </div>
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
            submittingCaption={submittingCaption}
            saving={saving}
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
          <Textarea value={draft.asset_links} onChange={v => set('asset_links', v)} placeholder="Drive folder, Figma, footage, scripts…" rows={3} />
        </Field>

        <Field label='Series — optional grouping ("Meet the Dog", "Rufferee Canine Edu"…)'>
          <Input value={draft.series} onChange={v => set('series', v)} placeholder="Leave blank for one-off concepts." />
        </Field>

        {!isNew && <MediaSection conceptId={draft.id} />}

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
  submittingCaption,
  saving,
  onSubmitCaption,
  onApprove,
}) {
  const persisted = (concept?.caption || '').trim();
  const current   = (draftCaption || '').trim();
  const hasCaption = current.length > 0;
  const changedSincePersist = current !== persisted;
  const status = concept?.caption_status ?? null;
  const busy = saving || submittingCaption;

  // caption_status is derived from the persisted row, so a caption edit
  // that flips the state (e.g. approved -> null on re-edit) shows in the
  // UI only after save. We render an "unsaved changes" hint in the two
  // paths where that gap would confuse the reader.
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
            style={{ background: 'var(--grass)', color: 'var(--bone)' }}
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
              className="ml-auto bg-grass hover:bg-grass-bright text-bone font-mono text-[11px] uppercase tracking-[0.12em] px-4 py-2 transition-colors disabled:opacity-60"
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
          style={{ background: 'var(--mud)', color: 'var(--bone)' }}
        >
          Edited by admin
        </span>
        <button
          type="button"
          onClick={onSubmitCaption}
          disabled={busy || !hasCaption}
          className="ml-auto text-mud border border-mud hover:text-bone hover:border-bone font-mono text-[11px] uppercase tracking-[0.12em] px-4 py-2 transition-colors disabled:opacity-50"
        >
          {submittingCaption ? 'Submitting…' : 'Resubmit for approval'}
        </button>
      </div>
    );
  }

  // status === null, or status === 'approved'/'edited' with an unsaved
  // caption change. Show Submit and, if drift, a note about it.
  return (
    <div className="mb-6 -mt-2 flex items-center gap-3 flex-wrap">
      <button
        type="button"
        onClick={onSubmitCaption}
        disabled={busy || !hasCaption || changedSincePersist}
        title={changedSincePersist ? 'Save the caption first, then submit.' : 'Send this caption to Alex for approval'}
        className="bg-grass hover:bg-grass-bright text-bone font-mono text-[11px] uppercase tracking-[0.12em] px-4 py-2 transition-colors disabled:opacity-50"
      >
        {submittingCaption ? 'Submitting…' : 'Submit for approval'}
      </button>
      {status === 'approved' && changedSincePersist && (
        <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-mud">
          Changed since approval. Save, then resubmit.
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

function MediaSection({ conceptId }) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [error, setError] = useState(null);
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

  return (
    <div className="mt-6 pt-5 border-t border-subtle">
      <h3 className="font-mono text-[10px] uppercase tracking-[0.18em] text-bone-dim mb-3">
        Media
      </h3>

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

      {loading ? (
        <div className="font-display italic text-bone-dim text-[13px] py-3">Loading media…</div>
      ) : items.length === 0 ? (
        <div className="font-display italic text-bone-dim text-[13px] py-3">No media yet.</div>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-2 mt-3">
          {items.map(row => (
            <MediaThumb key={row.id} row={row} onRemove={() => handleRemove(row)} disabled={busy} />
          ))}
        </div>
      )}
    </div>
  );
}

function MediaThumb({ row, onRemove, disabled }) {
  const [url, setUrl] = useState(null);

  useEffect(() => {
    let cancelled = false;
    signedUrl(row.file_path).then(u => { if (!cancelled) setUrl(u); });
    return () => { cancelled = true; };
  }, [row.file_path]);

  const img = isImage(row.file_type);
  const vid = isVideo(row.file_type);

  return (
    <div className="relative group bg-paw-deep border border-subtle aspect-square overflow-hidden">
      {url && img && (
        <img src={url} alt={row.alt_text || ''} className="w-full h-full object-cover" />
      )}
      {url && vid && (
        <video src={url} className="w-full h-full object-cover" muted playsInline preload="metadata" />
      )}
      {!url && (
        <div className="absolute inset-0 flex items-center justify-center text-bone-dim text-[10px] font-mono">
          loading…
        </div>
      )}
      <button
        type="button"
        onClick={onRemove}
        disabled={disabled}
        aria-label="Remove media"
        className="absolute top-1 right-1 w-5 h-5 flex items-center justify-center bg-paw/80 text-bone text-base leading-none opacity-0 group-hover:opacity-100 transition-opacity hover:bg-rust"
      >
        ×
      </button>
      <div className="absolute bottom-0 inset-x-0 bg-paw/80 px-1.5 py-0.5 font-mono text-[9px] text-bone-dim opacity-0 group-hover:opacity-100 transition-opacity">
        {formatBytes(row.file_size)}
      </div>
    </div>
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
