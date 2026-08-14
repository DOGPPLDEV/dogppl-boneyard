'use client';

import { STATUS_ACCENT, STATUS_LABELS } from '@/lib/concepts';
import { pillarLabel, pillarTagStyle } from '@/lib/pillars';

export default function ConceptCard({ concept, byId, deploymentCount = 0, onOpen, onToggleArchive, archiveBusy = false }) {
  const status = concept.status || 'approved';
  const accent = STATUS_ACCENT[status] || 'var(--grass)';
  const buried = status === 'buried';
  const archived = Boolean(concept.is_archived);

  function open() { onOpen(concept.id); }

  function handleKeyDown(e) {
    if (e.target !== e.currentTarget) return; // don't hijack keys in nested controls
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      open();
    }
  }

  function handleArchiveClick(e) {
    e.stopPropagation();
    if (!onToggleArchive || archiveBusy) return;
    onToggleArchive(concept.id, !archived);
  }

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={open}
      onKeyDown={handleKeyDown}
      data-status={status}
      data-archived={archived}
      className="group relative text-left bg-paw-card border border-subtle pl-7 pr-6 py-6 cursor-pointer flex flex-col min-h-[220px] hover:bg-paw-elev hover:border-strong hover:-translate-y-0.5 transition-all duration-200 focus:outline-none focus:border-bone"
      style={{ opacity: buried || archived ? 0.55 : 1, animation: 'fadeUp 0.4s ease backwards' }}
    >
      <span
        aria-hidden
        className="absolute left-0 top-0 bottom-0 w-[3px] group-hover:w-[5px] transition-[width]"
        style={{ background: accent, opacity: buried || archived ? 0.4 : 1 }}
      />

      <div className="flex items-start justify-between gap-3 mb-3">
        <span className="font-mono text-[10px] tracking-[0.1em] text-bone-dim">{byId}</span>
        <div className="flex items-center gap-2">
          <span
            className="font-mono text-[9px] uppercase tracking-[0.18em] px-2 py-[3px] border whitespace-nowrap"
            style={{ color: accent, borderColor: accent }}
          >
            {STATUS_LABELS[status] || status}
          </span>
          {onToggleArchive && (
            <button
              type="button"
              onClick={handleArchiveClick}
              disabled={archiveBusy}
              title={archived ? 'Unarchive concept' : 'Archive concept'}
              aria-label={archived ? 'Unarchive concept' : 'Archive concept'}
              className="font-mono text-[10px] uppercase tracking-[0.14em] text-bone-dim hover:text-bone border border-strong hover:border-bone px-2 py-[3px] min-h-[28px] transition-colors disabled:opacity-50"
            >
              {archived ? 'Unarchive' : 'Archive'}
            </button>
          )}
        </div>
      </div>

      <h3 className="font-display text-2xl font-normal leading-[1.15] tracking-[-0.02em] opsz-48 mb-2.5">
        {concept.title || '(untitled)'}
      </h3>

      <p className="font-display italic font-light text-[15px] text-bone-dim leading-[1.4] mb-auto">
        {concept.description || ''}
      </p>

      <div className="flex flex-wrap gap-2 mt-5">
        <Tag style={pillarTagStyle(concept.pillar)}>{pillarLabel(concept.pillar)}</Tag>
        {concept.preferred_format && <Tag>{concept.preferred_format}</Tag>}
        {concept.tier && <Tag>{concept.tier}</Tag>}
        {concept.series && (
          <Tag style={{ background: 'rgba(164,126,92,0.18)', color: 'var(--mud)' }}>
            {concept.series}
          </Tag>
        )}
        {concept.is_scheduled && status !== 'deployed' && status !== 'buried' && (
          <Tag style={{ background: 'rgba(164,126,92,0.18)', color: 'var(--mud)' }}>Scheduled</Tag>
        )}
        {archived && (
          <Tag style={{ background: 'rgba(191,179,165,0.32)', color: 'var(--bone)' }}>Archived</Tag>
        )}
        {deploymentCount > 0 && (
          <Tag>{deploymentCount} deploy{deploymentCount > 1 ? 's' : ''}</Tag>
        )}
      </div>
    </div>
  );
}

function Tag({ children, style }) {
  const defaultStyle = { background: 'rgba(24,24,24,0.06)', color: 'var(--bone)' };
  return (
    <span
      className="font-mono text-[10px] uppercase tracking-[0.08em] px-2 py-1"
      style={style || defaultStyle}
    >
      {children}
    </span>
  );
}
