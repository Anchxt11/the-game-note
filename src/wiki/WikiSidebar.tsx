import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  X, Plus, Search, Settings2, Archive, Pin, PinOff, FolderPlus, Folder, FolderOpen, ChevronDown, ChevronRight,
  Pencil, Trash2, CheckSquare, Square, SquarePlus,
} from 'lucide-react';
import { useWiki } from './WikiContext';
import { useBackButton } from '../utils/backButton';
import { isTouchPrimary } from '../utils/platform';
import { wikiApi } from './api';
import { WikiIcon } from './wikiUtils';
import { bestScore } from './fuzzy';
import { typeLook } from './MentionLayer';
import { newId } from '../sim/model';
import type { EntryType, EntryWithValues, WikiFolder } from './types';

interface Props {
  /** An entry row was dragged out of the sidebar and dropped at this screen point. */
  onDropEntry: (entryId: string, clientX: number, clientY: number) => void;
  /** Places cards for these entries in the middle of the screen. */
  onPlaceEntries: (entryIds: string[]) => void;
}

type GroupBy = 'type' | 'folder';
type SortBy = 'name' | 'edited' | 'created';

const PREFS_KEY = 'gn_wiki_sidebar_prefs';
const readPrefs = (): { groupBy: GroupBy; sortBy: SortBy } => {
  try { return { groupBy: 'type', sortBy: 'name', ...JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') }; } catch { return { groupBy: 'type', sortBy: 'name' }; }
};

const DRAG_THRESHOLD = 6;

/**
 * The wiki of the open game as a list: pinned entries, then entries grouped by type or
 * by folder. Filter, sort, select several and act on them, or drag one onto the board.
 */
export const WikiSidebar: React.FC<Props> = ({ onDropEntry, onPlaceEntries }) => {
  const wiki = useWiki();
  const [scope, setScope] = useState<'game' | 'shared'>('game');
  const [filter, setFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [prefs, setPrefs] = useState(readPrefs);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [lastClicked, setLastClicked] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ id: string; label: string; x: number; y: number; overFolder: string | null } | null>(null);
  const [newMenu, setNewMenu] = useState(false);
  const press = useRef<{ id: string; label: string; x: number; y: number; started: boolean } | null>(null);
  const asideRef = useRef<HTMLElement>(null);

  // Dock right next to the tool bar, whatever height the board header has.
  useLayoutEffect(() => {
    const aside = asideRef.current;
    if (!aside || !wiki.sidebarOpen) return;
    const place = () => {
      const bar = document.querySelector('.milanote-toolbar') as HTMLElement | null;
      if (!bar || window.innerWidth <= 720) { aside.style.top = ''; aside.style.left = ''; return; }
      const r = bar.getBoundingClientRect();
      aside.style.top = `${r.top}px`;
      aside.style.left = `${r.right}px`;
    };
    place();
    const bar = document.querySelector('.milanote-toolbar');
    const ro = new ResizeObserver(place);
    if (bar) ro.observe(bar);
    ro.observe(document.body);
    window.addEventListener('resize', place);
    return () => { ro.disconnect(); window.removeEventListener('resize', place); };
  });

  useEffect(() => { try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* ignore */ } }, [prefs]);

  const hasShared = !!wiki.sharedBoardId && wiki.sharedBoardId !== wiki.gameBoardId;
  const scopeId = scope === 'shared' && hasShared ? wiki.sharedBoardId : wiki.gameBoardId;
  useEffect(() => { setSelected(new Set()); }, [scopeId]);

  const all = useMemo(
    () => [...wiki.entries.values()].filter((e) => !e.entry.archived_at && e.entry.game_board_id === scopeId),
    [wiki.entries, scopeId],
  );
  const folders = (scope === 'game' ? wiki.schema?.folders : undefined) ?? [];
  const types: EntryType[] = wiki.schema?.types ?? [];

  // Filter (forgiving), type filter (with subtypes), sort.
  const visible = useMemo(() => {
    const q = filter.trim();
    let list = all.map((e) => ({ e, s: q ? bestScore(q, [e.entry.title, ...e.entry.aliases, e.entry.code_name]) : 0 }))
      .filter((x) => x.s !== null) as { e: EntryWithValues; s: number }[];
    if (typeFilter) {
      list = list.filter(({ e }) => {
        const t = wiki.getType(e.entry.type_id);
        return t && (t.id === typeFilter || t.parent_type_id === typeFilter);
      });
    }
    const cmp = (a: EntryWithValues, b: EntryWithValues) =>
      prefs.sortBy === 'edited' ? b.entry.updated_at.localeCompare(a.entry.updated_at)
        : prefs.sortBy === 'created' ? b.entry.created_at.localeCompare(a.entry.created_at)
          : a.entry.title.localeCompare(b.entry.title, undefined, { sensitivity: 'base', numeric: true });
    list.sort((a, b) => (q ? b.s - a.s : 0) || cmp(a.e, b.e));
    return list.map((x) => x.e);
  }, [all, filter, typeFilter, prefs.sortBy, wiki.getType]); // eslint-disable-line react-hooks/exhaustive-deps

  const filtering = !!filter.trim() || !!typeFilter;
  const pinned = visible.filter((e) => e.entry.pinned);

  interface Group { key: string; label: string; icon?: string | null; color?: string; entries: EntryWithValues[]; folder?: WikiFolder; depth: number }
  const groups: Group[] = useMemo(() => {
    const out: Group[] = [];
    const rest = visible.filter((e) => !e.entry.pinned || filtering);
    if (prefs.groupBy === 'type') {
      const byType = new Map<string, EntryWithValues[]>();
      for (const e of rest) {
        const k = e.entry.type_id && wiki.getType(e.entry.type_id) ? e.entry.type_id : '';
        if (!byType.has(k)) byType.set(k, []);
        byType.get(k)!.push(e);
      }
      // Types in the wiki's order, subtypes under their parent.
      const ordered: EntryType[] = [];
      wiki.typeTree.forEach(({ type, children }) => ordered.push(type, ...children));
      // Shared entries may use Shared types that aren't in the game's tree.
      byType.forEach((_, k) => { const t = k ? wiki.getType(k) : undefined; if (t && !ordered.includes(t)) ordered.push(t); });
      for (const t of ordered) {
        const list = byType.get(t.id);
        if (!list?.length) continue;
        const look = typeLook(wiki, t);
        out.push({ key: `t-${t.id}`, label: look.label, icon: look.icon, color: look.color, entries: list, depth: 0 });
      }
      if (byType.get('')?.length) out.push({ key: 't-none', label: 'No type', entries: byType.get('')!, depth: 0 });
    } else {
      const known = new Set(folders.map((f) => f.id));
      const addFolder = (parent: string | null, depth: number) => {
        folders
          .filter((f) => (f.parent_id || null) === parent)
          .sort((a, b) => a.order_index.localeCompare(b.order_index) || a.name.localeCompare(b.name))
          .forEach((f) => {
            out.push({ key: `f-${f.id}`, label: f.name, entries: rest.filter((e) => e.entry.folder_id === f.id), folder: f, depth, color: f.color ?? undefined, icon: f.icon });
            addFolder(f.id, depth + 1);
          });
      };
      addFolder(null, 0);
      const loose = rest.filter((e) => !e.entry.folder_id || !known.has(e.entry.folder_id));
      if (loose.length) out.push({ key: 'f-none', label: 'Not in a folder', entries: loose, depth: 0 });
    }
    return out;
  }, [visible, filtering, prefs.groupBy, folders, wiki.typeTree, wiki.getType]); // eslint-disable-line react-hooks/exhaustive-deps

  const flatOrder = useMemo(() => [...pinned, ...groups.flatMap((g) => g.entries)].map((e) => e.entry.id), [pinned, groups]);

  // ---- Folders -------------------------------------------------------------

  const saveFolder = async (f: WikiFolder) => {
    if (!wiki.schema) return;
    const others = wiki.schema.folders.filter((x) => x.id !== f.id);
    wiki.setSchema({ ...wiki.schema, folders: f.archived_at ? others : [...others, f] });
    try { await wikiApi.upsertWikiFolder(f); } catch (e) { console.error('Saving folder failed', e); }
  };
  const newFolder = async (parent: string | null = null) => {
    if (!wiki.gameBoardId) return;
    const f: WikiFolder = { id: newId(), game_board_id: wiki.gameBoardId, parent_id: parent, name: 'New folder', icon: null, color: null, order_index: `a${Date.now().toString(36)}`, archived_at: null };
    setPrefs((p) => ({ ...p, groupBy: 'folder' }));
    await saveFolder(f);
    setRenaming(f.id);
  };
  const removeFolder = async (f: WikiFolder) => {
    // Entries and subfolders move up a level; nothing is lost.
    all.filter((e) => e.entry.folder_id === f.id).forEach((e) => wiki.updateEntry(e.entry.id, { folder_id: f.parent_id }));
    for (const sub of folders.filter((x) => x.parent_id === f.id)) await saveFolder({ ...sub, parent_id: f.parent_id });
    await saveFolder({ ...f, archived_at: new Date().toISOString() });
  };

  // ---- Selection and bulk actions -----------------------------------------

  const clickRow = (e: React.MouseEvent, id: string) => {
    if (e.shiftKey && lastClicked) {
      const a = flatOrder.indexOf(lastClicked);
      const b = flatOrder.indexOf(id);
      if (a >= 0 && b >= 0) {
        const range = flatOrder.slice(Math.min(a, b), Math.max(a, b) + 1);
        setSelected((cur) => new Set([...cur, ...range]));
        return;
      }
    }
    if (e.ctrlKey || e.metaKey || selected.size > 0) {
      setSelected((cur) => { const n = new Set(cur); if (n.has(id)) n.delete(id); else n.add(id); return n; });
      setLastClicked(id);
      return;
    }
    setLastClicked(id);
    wiki.openEntry(id);
  };
  const toggleSelect = (id: string) => {
    setSelected((cur) => { const n = new Set(cur); if (n.has(id)) n.delete(id); else n.add(id); return n; });
    setLastClicked(id);
  };
  const bulk = (patch: Parameters<typeof wiki.updateEntry>[1]) => selected.forEach((id) => wiki.updateEntry(id, patch));
  const bulkArchive = async () => {
    for (const id of selected) await wiki.archiveEntry(id);
    setSelected(new Set());
  };

  // ---- Dragging rows: onto a folder, or out onto the board ----------------

  useEffect(() => {
    const move = (e: PointerEvent) => {
      const p = press.current;
      if (!p) return;
      if (!p.started && Math.hypot(e.clientX - p.x, e.clientY - p.y) < DRAG_THRESHOLD) return;
      p.started = true;
      const under = document.elementFromPoint(e.clientX, e.clientY);
      const folderEl = under?.closest('[data-drop-folder]') as HTMLElement | null;
      setDrag({ id: p.id, label: p.label, x: e.clientX, y: e.clientY, overFolder: folderEl ? folderEl.getAttribute('data-drop-folder') : null });
    };
    const up = (e: PointerEvent) => {
      const p = press.current;
      press.current = null;
      if (!p?.started) { setDrag(null); return; }
      const under = document.elementFromPoint(e.clientX, e.clientY);
      const folderEl = under?.closest('[data-drop-folder]') as HTMLElement | null;
      const ids = selected.has(p.id) ? [...selected] : [p.id];
      if (folderEl) {
        const fid = folderEl.getAttribute('data-drop-folder') || null;
        ids.forEach((id) => wiki.updateEntry(id, { folder_id: fid === 'none' ? null : fid }));
      } else if (!asideRef.current?.contains(under)) {
        ids.forEach((id, i) => onDropEntry(id, e.clientX + i * 24, e.clientY + i * 24));
      }
      setDrag(null);
      // The click that follows a drag must not open the entry.
      const swallow = (ev: MouseEvent) => { ev.stopPropagation(); ev.preventDefault(); };
      window.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 50);
    };
    // A touch that turns into scrolling the list ends with a cancel, not an up.
    const cancel = () => { press.current = null; setDrag(null); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
    };
  }, [selected, onDropEntry]); // eslint-disable-line react-hooks/exhaustive-deps

  useBackButton(wiki.sidebarOpen, () => { if (selected.size > 0) setSelected(new Set()); else wiki.setSidebarOpen(false); });

  if (!wiki.sidebarOpen) return null;

  const renderRow = (e: EntryWithValues, key: string) => {
    const t = wiki.getType(e.entry.type_id);
    const look = typeLook(wiki, t);
    const isSel = selected.has(e.entry.id);
    return (
      <div
        key={key}
        className={`gn-ws-row ${isSel ? 'sel' : ''} ${wiki.openEntryId === e.entry.id ? 'open' : ''}`}
        onPointerDown={(ev) => {
          if (ev.button !== 0 || (ev.target as HTMLElement).closest('button')) return;
          press.current = { id: e.entry.id, label: e.entry.title || 'Untitled', x: ev.clientX, y: ev.clientY, started: false };
        }}
        onMouseDown={(ev) => { if (!(ev.target as HTMLElement).closest('button')) ev.preventDefault(); }}
        onClick={(ev) => clickRow(ev, e.entry.id)}
        title={e.entry.aliases.length ? `Also: ${e.entry.aliases.join(', ')}` : undefined}
      >
        <button className="gn-ws-check" onClick={(ev) => { ev.stopPropagation(); toggleSelect(e.entry.id); }} title="Select">
          {isSel ? <CheckSquare size={13} /> : <Square size={13} />}
        </button>
        <span className="gn-entry-badge" style={{ background: look.color }}><WikiIcon name={e.entry.icon || look.icon} size={10} color="#fff" /></span>
        <span className="gn-ws-title">{e.entry.title || 'Untitled'}</span>
        {prefs.groupBy === 'folder' || filtering ? <span className="gn-ws-sub">{t?.name}</span> : null}
        <button className="gn-ws-pin" title={e.entry.pinned ? 'Unpin' : 'Pin'} onClick={(ev) => { ev.stopPropagation(); wiki.updateEntry(e.entry.id, { pinned: !e.entry.pinned }); }}>
          {e.entry.pinned ? <PinOff size={12} /> : <Pin size={12} />}
        </button>
      </div>
    );
  };

  const renderGroupHead = (g: Group) => {
    const open = !collapsed.has(g.key) || filtering;
    const f = g.folder;
    const dropId = prefs.groupBy === 'folder' ? (f ? f.id : 'none') : undefined;
    return (
      <div
        key={`h-${g.key}`}
        className={`gn-ws-group ${drag && dropId !== undefined && drag.overFolder === dropId ? 'drop' : ''}`}
        style={{ paddingLeft: 6 + g.depth * 14 }}
        data-drop-folder={dropId}
        onClick={() => setCollapsed((c) => { const n = new Set(c); if (n.has(g.key)) n.delete(g.key); else n.add(g.key); return n; })}
      >
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        {prefs.groupBy === 'folder'
          ? (open ? <FolderOpen size={13} color={g.color} /> : <Folder size={13} color={g.color} />)
          : g.color ? <span className="gn-entry-badge tiny" style={{ background: g.color }}><WikiIcon name={g.icon} size={9} color="#fff" /></span> : null}
        {f && renaming === f.id ? (
          <input
            className="gn-ws-rename"
            autoFocus
            defaultValue={f.name}
            onClick={(e) => e.stopPropagation()}
            onFocus={(e) => e.currentTarget.select()}
            onBlur={(e) => { const name = e.currentTarget.value.trim(); setRenaming(null); if (name && name !== f.name) saveFolder({ ...f, name }); }}
            onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { e.currentTarget.value = f.name; e.currentTarget.blur(); } }}
          />
        ) : (
          <span className="gn-ws-group-label">{g.label}</span>
        )}
        <span className="gn-ws-count">{g.entries.length}</span>
        {f && (
          <span className="gn-ws-group-actions" onClick={(e) => e.stopPropagation()}>
            <button title="New subfolder" onClick={() => newFolder(f.id)}><FolderPlus size={12} /></button>
            <button title="Rename" onClick={() => setRenaming(f.id)}><Pencil size={12} /></button>
            <button title="Remove folder (its entries move up a level)" onClick={() => removeFolder(f)}><Trash2 size={12} /></button>
          </span>
        )}
      </div>
    );
  };

  const total = all.length;
  return (
    <aside
      ref={asideRef}
      className="gn-modal gn-wiki-sidebar"
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <div className="gn-ws-head">
        <span className="gn-ws-heading">Wiki</span>
        {hasShared && (
          <div className="gn-tabs gn-ws-scope">
            <button className={scope === 'game' ? 'on' : ''} onClick={() => setScope('game')}>This game</button>
            <button className={scope === 'shared' ? 'on' : ''} onClick={() => setScope('shared')}>Shared</button>
          </div>
        )}
        <div className="gn-ws-head-actions">
          <div className="gn-ws-new">
            <button className="gn-icon-btn" title="New entry" disabled={scope === 'shared'} onClick={() => setNewMenu((v) => !v)}><Plus size={15} /></button>
            {newMenu && (
              <div className="gn-ws-new-menu" onMouseLeave={() => setNewMenu(false)}>
                {(() => {
                  let recent: string[] = [];
                  try { recent = JSON.parse(localStorage.getItem('gn_wiki_recent_types') || '[]'); } catch { /* ignore */ }
                  const pick = [...recent.map((id) => wiki.getType(id)).filter(Boolean) as EntryType[], ...types.filter((t) => !t.parent_type_id)]
                    .filter((t, i, arr) => arr.findIndex((x) => x.id === t.id) === i).slice(0, 12);
                  return pick.map((t) => {
                    const look = typeLook(wiki, t);
                    return (
                      <button key={t.id} onClick={() => { setNewMenu(false); wiki.createAndOpen(t.id); }}>
                        <span className="gn-entry-badge" style={{ background: look.color }}><WikiIcon name={look.icon} size={10} color="#fff" /></span>
                        {look.label}
                      </button>
                    );
                  });
                })()}
                <button onClick={() => { setNewMenu(false); wiki.setPaletteOpen(true); }} className="gn-muted">{isTouchPrimary() ? 'More types… (search “new …”)' : 'More types… (Ctrl+K, “new …”)'}</button>
              </div>
            )}
          </div>
          {scope === 'game' && <button className="gn-icon-btn" title="New folder" onClick={() => newFolder(null)}><FolderPlus size={15} /></button>}
          <button className="gn-icon-btn" title="Types and properties" onClick={() => wiki.setTypesDialogOpen(true)}><Settings2 size={15} /></button>
          <button className="gn-icon-btn" title="Archive" onClick={() => wiki.setArchiveOpen(true)}><Archive size={15} /></button>
          <button className="gn-icon-btn" title="Close" onClick={() => wiki.setSidebarOpen(false)}><X size={16} /></button>
        </div>
      </div>

      <div className="gn-ws-tools">
        <div className="gn-search-box gn-ws-search">
          <Search size={13} />
          <input placeholder={`Filter ${total} entries…`} value={filter} onChange={(e) => setFilter(e.target.value)} />
          {filter && <button className="gn-icon-btn" onClick={() => setFilter('')}><X size={12} /></button>}
        </div>
        <div className="gn-ws-selects">
          <select className="gn-prop-input" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} title="Show one type">
            <option value="">All types</option>
            {wiki.typeTree.map(({ type, children }) => (
              <React.Fragment key={type.id}>
                <option value={type.id}>{type.name}</option>
                {children.map((c) => <option key={c.id} value={c.id}>{'\u00a0\u00a0'}{c.name}</option>)}
              </React.Fragment>
            ))}
          </select>
          <select className="gn-prop-input" value={prefs.groupBy} onChange={(e) => setPrefs((p) => ({ ...p, groupBy: e.target.value as GroupBy }))} title="Group by">
            <option value="type">By type</option>
            <option value="folder">By folder</option>
          </select>
          <select className="gn-prop-input" value={prefs.sortBy} onChange={(e) => setPrefs((p) => ({ ...p, sortBy: e.target.value as SortBy }))} title="Sort">
            <option value="name">A–Z</option>
            <option value="edited">Last edited</option>
            <option value="created">Newest</option>
          </select>
        </div>
      </div>

      {selected.size > 0 && (
        <div className="gn-ws-bulk">
          <span>{selected.size} selected</span>
          {scope === 'game' && (
            <select className="gn-prop-input" value="" onChange={(e) => { if (e.target.value) bulk({ folder_id: e.target.value === 'none' ? null : e.target.value }); }} title="Move to folder">
              <option value="">Move to…</option>
              <option value="none">No folder</option>
              {folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          )}
          <select className="gn-prop-input" value="" onChange={(e) => { if (e.target.value) bulk({ type_id: e.target.value === 'none' ? null : e.target.value }); }} title="Change type">
            <option value="">Type…</option>
            <option value="none">No type</option>
            {wiki.typeTree.map(({ type, children }) => (
              <React.Fragment key={type.id}>
                <option value={type.id}>{type.name}</option>
                {children.map((c) => <option key={c.id} value={c.id}>{'\u00a0\u00a0'}{c.name}</option>)}
              </React.Fragment>
            ))}
          </select>
          <button className="gn-icon-btn" title="Place on the board" onClick={() => { onPlaceEntries([...selected]); setSelected(new Set()); }}><SquarePlus size={13} /></button>
          <button className="gn-icon-btn" title="Pin" onClick={() => bulk({ pinned: true })}><Pin size={13} /></button>
          <button className="gn-icon-btn" title="Unpin" onClick={() => bulk({ pinned: false })}><PinOff size={13} /></button>
          <button className="gn-icon-btn" title="Move to Archive" onClick={bulkArchive}><Archive size={13} /></button>
          <button className="gn-icon-btn" title="Clear selection" onClick={() => setSelected(new Set())}><X size={13} /></button>
        </div>
      )}

      <div className="gn-ws-list">
        {!wiki.schema && <div className="gn-muted gn-ws-empty">Loading the wiki…</div>}
        {wiki.schema && total === 0 && (
          <div className="gn-muted gn-ws-empty">
            No entries yet. Press + above, drag “Wiki entry” from the toolbar, or type @ in a note.
          </div>
        )}
        {total > 0 && visible.length === 0 && <div className="gn-muted gn-ws-empty">No entry matches.</div>}
        {pinned.length > 0 && !filtering && (
          <>
            <div className="gn-ws-group static"><Pin size={12} /><span className="gn-ws-group-label">Pinned</span><span className="gn-ws-count">{pinned.length}</span></div>
            {pinned.map((e) => renderRow(e, `p-${e.entry.id}`))}
          </>
        )}
        {groups.map((g) => (
          <React.Fragment key={g.key}>
            {renderGroupHead(g)}
            {(!collapsed.has(g.key) || filtering) && g.entries.map((e) => renderRow(e, e.entry.id))}
          </React.Fragment>
        ))}
      </div>
      <div className="gn-ws-foot gn-muted">{isTouchPrimary()
        ? 'Tick entries to place them on the board, move them or archive them.'
        : 'Drag an entry onto the board to place its card. Ctrl-click or Shift-click to select several.'}</div>

      {drag && (
        <div className="gn-ws-ghost" style={{ left: drag.x + 12, top: drag.y + 8 }}>
          {selected.has(drag.id) && selected.size > 1 ? `${selected.size} entries` : drag.label}
        </div>
      )}
    </aside>
  );
};
