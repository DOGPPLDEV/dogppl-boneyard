'use client';

import { pillarBalance, computeBudgetSummary } from '@/lib/concepts';
import { pillarLabel } from '@/lib/pillars';

export default function HeaderSection({
  concepts,
  onAddConcept,
  currentUserLabel = null,
  onSignOut,
  collapsed = false,
  onToggleCollapsed,
}) {
  let activeCount = 0;
  let archivedCount = 0;
  for (const c of concepts) {
    if (c.is_archived) archivedCount++;
    else activeCount++;
  }
  const bars = pillarBalance(concepts);
  const budget = computeBudgetSummary(concepts);

  return (
    <header className="border-b border-subtle">
      {(onSignOut || onToggleCollapsed) && (
        <div className="px-6 sm:px-12 pt-4 pb-2 flex items-center justify-end gap-3 flex-wrap">
          {currentUserLabel && (
            <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-bone-dim truncate max-w-[200px] mr-auto sm:mr-0">
              Signed in as {currentUserLabel}
            </span>
          )}
          {collapsed && onAddConcept && (
            <button
              type="button"
              onClick={onAddConcept}
              className="bg-bone text-paw font-semibold uppercase tracking-[0.08em] text-[11px] px-4 py-2 hover:bg-mud hover:text-bone transition-all min-h-[44px] sm:min-h-0 sm:py-1.5 inline-flex items-center gap-1.5"
            >
              <span className="text-base leading-none font-normal">+</span> New
            </button>
          )}
          {onToggleCollapsed && (
            <button
              type="button"
              onClick={onToggleCollapsed}
              aria-expanded={!collapsed}
              className="font-mono text-[10px] uppercase tracking-[0.18em] text-bone-dim hover:text-bone border border-strong hover:border-bone px-3 py-2 transition-colors min-h-[44px] sm:min-h-0 sm:py-1.5"
            >
              {collapsed ? 'Show stats ▾' : 'Hide stats ▴'}
            </button>
          )}
          {onSignOut && (
            <button
              type="button"
              onClick={onSignOut}
              className="font-mono text-[10px] uppercase tracking-[0.18em] text-mud hover:text-bone border border-mud hover:border-bone px-3 py-2 transition-colors min-h-[44px] sm:min-h-0 sm:py-1.5"
            >
              Sign out
            </button>
          )}
        </div>
      )}
    <div className={`px-6 sm:px-12 ${collapsed ? 'pt-4 pb-6' : 'pt-6 pb-8'}`}>
      <div className="flex flex-wrap items-end justify-between gap-8">
        <div>
          <div className="font-mono text-[11px] uppercase tracking-[0.18em] text-mud">
            DOG PPL · Concept Vault
          </div>
          <h1 className="font-display font-light tracking-[-0.04em] leading-[0.95] opsz-144 text-[clamp(48px,7vw,96px)] mt-2 text-bone">
            The <em className="italic font-light">Boneyard</em>
          </h1>
        </div>
        <p className="font-display italic font-light text-bone-dim text-base max-w-[320px] text-left md:text-right leading-snug">
          A working archive of every idea worth keeping. Propose it, produce it, approve it, ship it.
        </p>
      </div>

      {!collapsed && (
        <>
          <div className="grid grid-cols-1 md:grid-cols-[auto_1fr_auto] gap-6 md:gap-12 items-center mt-10 pt-6 border-t border-subtle">
            <div className="flex items-baseline gap-3">
              <div className="font-display font-light opsz-144 text-[56px] leading-none">{activeCount}</div>
              <div className="font-mono text-[11px] uppercase tracking-[0.18em] text-bone-dim leading-tight">
                Active<br />Concepts
              </div>
              {archivedCount > 0 && (
                <div className="font-mono text-[11px] uppercase tracking-[0.18em] text-bone-dim leading-tight ml-2 pl-3 border-l border-subtle">
                  <span className="text-mud">{archivedCount}</span> archived
                </div>
              )}
            </div>

            <div className="flex flex-col gap-2">
              <div className="font-mono text-[10px] uppercase tracking-[0.2em] text-bone-dim">
                Pillar Balance · Active concepts vs 3-2-2-2-1 target
              </div>
              <div className="grid grid-cols-5 gap-1.5 h-9">
                {bars.map(b => (
                  <BalanceBar key={b.pillar} {...b} />
                ))}
              </div>
            </div>

            <button
              onClick={onAddConcept}
              className="bg-bone text-paw font-semibold uppercase tracking-[0.08em] text-[13px] px-7 py-[18px] w-full md:w-auto flex items-center justify-center md:justify-start gap-2.5 hover:bg-mud hover:text-bone hover:-translate-y-px transition-all"
            >
              <span className="text-lg leading-none font-normal">+</span> New Concept
            </button>
          </div>

          {budget.allocated > 0 && (
            <div className="mt-6 pt-6 border-t border-subtle flex items-baseline gap-4">
              <div className="font-mono text-[11px] uppercase tracking-[0.18em] text-bone-dim">
                Allocated
              </div>
              <div className="font-display font-light text-[28px] leading-none text-sand">
                {formatUSD(budget.allocated)}
              </div>
              <div className="font-mono text-[10px] uppercase tracking-[0.18em] text-mud">
                Approved + in production
              </div>
            </div>
          )}
        </>
      )}
    </div>
    </header>
  );
}

function BalanceBar({ pillar, count, target, state }) {
  const heightPct = target > 0 ? Math.min(100, (count / target) * 100) : 0;
  const fillBg =
    state === 'over'  ? 'rgba(181, 83, 42, 0.6)' :          // rust @ 0.6
    state === 'match' ? 'var(--grass-bright)' :
                        'var(--grass)';
  return (
    <div className="relative bg-brand-paw border border-strong overflow-hidden flex flex-col justify-between px-1.5 py-1">
      <div
        className="absolute inset-x-0 bottom-0 transition-[height] duration-[400ms] ease-out"
        style={{ height: `${heightPct}%`, background: fillBg }}
      />
      <span className="relative z-10 font-mono text-[9px] uppercase tracking-[0.1em] text-brand-bone">
        {pillarLabel(pillar)}
      </span>
      <span className="relative z-10 font-display text-sm text-brand-bone font-normal">
        {count}
        <span className="font-display text-[10px] text-sand ml-0.5">/{target}</span>
      </span>
    </div>
  );
}

function formatUSD(n) {
  if (!n) return '$0';
  return '$' + Number(n).toLocaleString('en-US');
}
