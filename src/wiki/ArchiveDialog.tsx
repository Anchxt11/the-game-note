import React, { useEffect, useMemo, useState } from 'react';
import { X, Search, RotateCcw, Trash2, Folder, StickyNote, BookOpen, Shapes, Archive } from 'lucide-react';
import { useBackButton } from '../utils/backButton';
import { useWiki } from './WikiContext';
import { wikiApi } from './api';
import { fuzzyScore } from './fuzzy';
import type { ArchiveKind, ArchivedItem } from './types';

/** Items left in the Archive this long are deleted for good at startup. */
export const ARCHIVE_DAYS = 30;

const KINDS: { id: ArchiveKind | 'all'; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'board', label: 'Boards' },
  { id: 'element', label: 'Cards' },
  { id: 'entry', label: 'Entries' },
  { id: 'entry_type', label: 'Types' },
];
const ICONS: Record<ArchiveKind, typeof Folder> = {
  board: Folder, element: StickyNote, entry: BookOpen, entry_type: Shapes,
};

const DAY = 86_400_000;
const ago = (iso: string) => {
  const d = Math.floor((Date.now() - new Date(iso).getTime()) / DAY);
  return d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`;
};
const daysLeft = (iso: string) => Math.max(0, ARCHIVE_DAYS - Math.floor((Date.now() - new Date(iso).getTime()) / DAY));

/** Deleted boards, cards, entries and types: restore them, or delete them for good. */
export const ArchiveDialog: React.FC = () => {
  const wiki = useWiki();
  const [items, setItems] = useState<ArchivedItem[] | null>(null);
  const [kind, setKind] = useState<ArchiveKind | 'all'>('all');
  const [query, setQuery] = useState('');
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const close = () => wiki.setArchiveOpen(false);

  const load = () => wikiApi.listArchive().then((list) => {
    list.sort((a, b) => b.archived_at.localeCompare(a.archived_at));
    setItems(list);
  }).catch((e) => { console.error('Archive failed to load', e); setItems([]); });
  useEffect(() => { load(); }, []);

  const shown = useMemo(() => {
    const q = query.trim();
    return (items ?? []).filter((i) => (kind === 'all' || i.kind === kind) && (!q || fuzzyScore(q, `${i.title} ${i.detail ?? ''}`) !== null));
  }, [items, kind, query]);

  const keyOf = (i: ArchivedItem) => `${i.kind}:${i.id}`;
  const act = async (i: ArchivedItem, what: 'restore' | 'purge') => {
    setBusy(keyOf(i));
    try {
      if (what === 'restore') await wikiApi.restoreArchived(i.kind, i.id);
      else await wikiApi.purgeArchived(i.kind, i.id);
      await load();
      wiki.notifyArchiveChanged();
    } catch (e) {
      console.error(`${what} failed`, e);
    } finally {
      setBusy(null);
      setConfirm(null);
    }
  };
  const emptyShown = async () => {
    setBusy('all');
    try {
      for (const i of shown) await wikiApi.purgeArchived(i.kind, i.id);
      await load();
      wiki.notifyArchiveChanged();
    } finally {
      setBusy(null);
      setConfirm(null);
    }
  };

  const counts = (k: ArchiveKind | 'all') => (items ?? []).filter((i) => k === 'all' || i.kind === k).length;

  useBackButton(true, close);

  return (
    <div className="gn-modal-backdrop" onMouseDown={close} onClick={(e) => e.stopPropagation()}>
      <div
        className="gn-modal gn-archive"
        onMouseDown={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') close(); }}
      >
        <div className="gn-modal-head">
          <Archive size={16} />
          <span>Archive</span>
          <span className="gn-muted gn-archive-note">Deleted items wait here for {ARCHIVE_DAYS} days, then go for good.</span>
          <button className="gn-icon-btn" onClick={close} title="Close (Esc)"><X size={16} /></button>
        </div>
        <div className="gn-archive-tools">
          <div className="gn-tabs">
            {KINDS.map((k) => (
              <button key={k.id} className={kind === k.id ? 'on' : ''} onClick={() => setKind(k.id)}>
                {k.label}{items ? ` ${counts(k.id)}` : ''}
              </button>
            ))}
          </div>
          <div className="gn-search-box gn-archive-search">
            <Search size={13} />
            <input autoFocus placeholder="Find…" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
        </div>
        <div className="gn-archive-list">
          {items === null && <div className="gn-muted gn-archive-empty">Loading…</div>}
          {items && shown.length === 0 && <div className="gn-muted gn-archive-empty">{items.length ? 'Nothing matches.' : 'The Archive is empty.'}</div>}
          {shown.map((i) => {
            const Icon = ICONS[i.kind] ?? StickyNote;
            const k = keyOf(i);
            const left = daysLeft(i.archived_at);
            return (
              <div key={k} className="gn-archive-row">
                <span className="gn-archive-icon"><Icon size={15} /></span>
                <span className="gn-archive-text">
                  <span className="gn-archive-title">{i.title || 'Untitled'}</span>
                  <span className="gn-archive-detail">
                    {i.detail ? `${i.detail} · ` : ''}deleted {ago(i.archived_at)} · {left === 0 ? 'goes at next start' : `${left} day${left === 1 ? '' : 's'} left`}
                  </span>
                </span>
                {confirm === k ? (
                  <>
                    <button className="gn-danger-btn" disabled={busy === k} onClick={() => act(i, 'purge')}>Delete for good</button>
                    <button className="gn-secondary-btn" onClick={() => setConfirm(null)}>Keep</button>
                  </>
                ) : (
                  <>
                    <button className="gn-secondary-btn" disabled={busy === k} onClick={() => act(i, 'restore')}><RotateCcw size={13} /> Restore</button>
                    <button className="gn-icon-btn" title="Delete for good" onClick={() => setConfirm(k)}><Trash2 size={14} /></button>
                  </>
                )}
              </div>
            );
          })}
        </div>
        {items && shown.length > 0 && (
          <div className="gn-archive-foot">
            {confirm === '__all' ? (
              <>
                <span>Delete {shown.length} item{shown.length === 1 ? '' : 's'} for good? This can't be undone.</span>
                <button className="gn-danger-btn" disabled={busy === 'all'} onClick={emptyShown}>Delete for good</button>
                <button className="gn-secondary-btn" onClick={() => setConfirm(null)}>Cancel</button>
              </>
            ) : (
              <button className="gn-secondary-btn" onClick={() => setConfirm('__all')}>
                <Trash2 size={13} /> Delete {kind === 'all' && !query ? 'everything' : 'these'} for good…
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
