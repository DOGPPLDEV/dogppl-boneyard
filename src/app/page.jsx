'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import AuthGate from '@/components/AuthGate';
import HeaderSection from '@/components/HeaderSection';
import FilterRow from '@/components/FilterRow';
import ConceptCard from '@/components/ConceptCard';
import ConceptModal from '@/components/ConceptModal';
import FooterUtility from '@/components/FooterUtility';
import { loadConcepts, loadPlacementData, filterAndSearch, byNumber, compareForGrid, getComparator, setConceptArchived } from '@/lib/concepts';
import { loadUserDisplayMap, displayNameFor } from '@/lib/users';
import { supabase } from '@/lib/supabase';

export default function Page() {
  return (
    <AuthGate>
      <Vault />
    </AuthGate>
  );
}

function Vault() {
  const router = useRouter();
  const params = useSearchParams();
  const wantedConceptId = params.get('concept');
  const requestFlag = params.get('request');

  const [concepts, setConcepts] = useState([]);
  const [priorityIds, setPriorityIds] = useState(new Set());
  const [userMap, setUserMap] = useState({});
  const [currentUserId, setCurrentUserId] = useState(null);
  const [headerCollapsed, setHeaderCollapsed] = useState(false);
  const [filters, setFilters] = useState({ pillar: [], status: 'all', tier: 'all', scheduled: 'all', archive: 'active', prioritizing: false, sort: 'newest' });
  const [archiveBusyId, setArchiveBusyId] = useState(null);
  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [modalConceptId, setModalConceptId] = useState(null); // null = new concept
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => { refresh(); }, []);

  useEffect(() => {
    if (!supabase) return;
    supabase.auth.getUser().then(({ data }) => {
      setCurrentUserId(data?.user?.id || null);
    });
  }, []);

  // Restore per-user "header collapsed" preference from localStorage once
  // we know who is signed in.
  useEffect(() => {
    if (!currentUserId) return;
    try {
      const stored = localStorage.getItem(`boneyard:header-collapsed:${currentUserId}`);
      if (stored === '1') setHeaderCollapsed(true);
    } catch { /* localStorage disabled — ignore */ }
  }, [currentUserId]);

  function toggleHeaderCollapsed() {
    setHeaderCollapsed(prev => {
      const next = !prev;
      if (currentUserId) {
        try {
          localStorage.setItem(`boneyard:header-collapsed:${currentUserId}`, next ? '1' : '0');
        } catch { /* ignore */ }
      }
      return next;
    });
  }

  async function signOut() {
    if (!supabase) return;
    await supabase.auth.signOut();
    // AuthGate will observe the session change and swap back to the Login screen.
  }

  async function refresh() {
    setLoading(true);
    try {
      const [data, places, users] = await Promise.all([
        loadConcepts(),
        loadPlacementData(),
        loadUserDisplayMap(),
      ]);
      setConcepts(data);
      setPriorityIds(places.priorityIds);
      setUserMap(users);
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setLoading(false);
    }
  }

  // /c/[id] redirects here with ?concept=<id> — open the modal once
  // concepts load. Tracked via ref so that a subsequent concepts-state
  // change (e.g. after saving from inside the deep-linked modal) does
  // not re-trigger the auto-open. Without this guard, hitting Approve
  // on a Slack-linked concept would immediately reopen the modal since
  // router.replace clears wantedConceptId asynchronously.
  const autoOpenedFor = useRef(null);
  useEffect(() => {
    if (!wantedConceptId || loading) return;
    if (autoOpenedFor.current === wantedConceptId) return;
    // Accept a concept UUID, or a concept title (used by Quarry rocks
    // that link back here, since titles are readable and stable).
    const norm = s => (s || '').trim().toLowerCase();
    const match = concepts.find(c => c.id === wantedConceptId)
      || concepts.find(c => norm(c.title) === norm(wantedConceptId));
    if (match) {
      autoOpenedFor.current = wantedConceptId;
      openExisting(match.id);
    }
  }, [wantedConceptId, loading, concepts]);

  function openExisting(id)  { setModalConceptId(id); setModalOpen(true); }
  function openNew()         { setModalConceptId(null); setModalOpen(true); }
  function closeModal() {
    setModalOpen(false);
    setModalConceptId(null);
    if (wantedConceptId) router.replace('/', { scroll: false });
  }

  function onSaved(saved, { keepOpen = false } = {}) {
    setConcepts(prev => {
      const idx = prev.findIndex(c => c.id === saved.id);
      const merged = idx >= 0
        ? prev.map(c => c.id === saved.id ? { ...c, ...saved, updated_at: new Date().toISOString() } : c)
        : [{ ...saved, updated_at: new Date().toISOString() }, ...prev];
      return merged.sort(compareForGrid);
    });
    if (!keepOpen) closeModal();
  }

  function onDuplicated(dup) {
    setConcepts(prev => [{ ...dup }, ...prev].sort(compareForGrid));
    setModalConceptId(dup.id);
  }

  function onDeleted(id) {
    setConcepts(prev => prev.filter(c => c.id !== id));
    closeModal();
  }

  // Fired from either the card corner button or the modal footer.
  // Updates the row locally after Supabase confirms so the grid
  // (and the pillar/budget totals) recompute immediately.
  async function onToggleArchive(id, nextArchived) {
    setArchiveBusyId(id);
    const { error } = await setConceptArchived(id, nextArchived);
    setArchiveBusyId(null);
    if (error) { alert(`Archive failed: ${error.message}`); return; }
    setConcepts(prev => prev.map(c => c.id === id ? { ...c, is_archived: nextArchived, updated_at: new Date().toISOString() } : c));
  }

  // Modal path calls into the same handler and closes the modal after.
  async function onArchiveToggledFromModal(id, nextArchived) {
    setConcepts(prev => prev.map(c => c.id === id ? { ...c, is_archived: nextArchived, updated_at: new Date().toISOString() } : c));
    closeModal();
  }

  const filtered = useMemo(() => {
    const list = filterAndSearch(concepts, { ...filters, search, priorityIds });
    return [...list].sort(getComparator(filters.sort));
  }, [concepts, filters, search, priorityIds]);

  const editingConcept = modalConceptId ? concepts.find(c => c.id === modalConceptId) || null : null;
  const editingByNumber = editingConcept ? byNumber(concepts, editingConcept.id) : '';

  return (
    <>
      <HeaderSection
        concepts={concepts}
        onAddConcept={openNew}
        currentUserLabel={displayNameFor(userMap, currentUserId)}
        onSignOut={signOut}
        collapsed={headerCollapsed}
        onToggleCollapsed={toggleHeaderCollapsed}
      />

      <FilterRow
        filters={filters}
        setFilters={setFilters}
        search={search}
        setSearch={setSearch}
      />

      <section className="px-6 sm:px-12 py-8 pb-24 min-h-[40vh]">
        {loading && (
          <div className="font-display italic text-bone-dim text-lg font-light">Loading the vault…</div>
        )}
        {error && (
          <div className="text-rust text-sm">Error: {error}</div>
        )}
        {!loading && !error && filtered.length === 0 && (
          <div className="text-center py-24">
            <h3 className="font-display italic text-2xl font-light text-sand mb-3">
              {concepts.length === 0 ? 'The boneyard is empty.' : 'Nothing here.'}
            </h3>
            <p className="text-bone-dim text-sm">
              {concepts.length === 0 ? 'Add your first concept to begin.' : 'Try a different filter.'}
            </p>
          </div>
        )}
        {!loading && !error && filtered.length > 0 && (
          <div className="grid gap-5" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 360px), 1fr))' }}>
            {filtered.map(c => (
              <ConceptCard
                key={c.id}
                concept={c}
                byId={byNumber(concepts, c.id)}
                onOpen={openExisting}
                onToggleArchive={onToggleArchive}
                archiveBusy={archiveBusyId === c.id}
              />
            ))}
          </div>
        )}
      </section>

      <FooterUtility onAfterImport={refresh} />

      <ConceptModal
        open={modalOpen}
        concept={editingConcept}
        byId={editingByNumber}
        allConcepts={concepts}
        userMap={userMap}
        currentUserId={currentUserId}
        requestFlag={requestFlag}
        onClose={closeModal}
        onSaved={onSaved}
        onDuplicated={onDuplicated}
        onDeleted={onDeleted}
        onArchiveToggled={onArchiveToggledFromModal}
      />
    </>
  );
}
