import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Plus, ArrowUpRight, Link2 } from 'lucide-react';
import { useWiki, type WikiApi } from './WikiContext';
import { isTouchPrimary } from '../utils/platform';
import { useSim } from '../sim/SimContext';
import { WikiIcon, displayValue } from './wikiUtils';
import { htmlToText, mentionElement, rankEntries } from './mentionUtils';
import type { EntryType, EntryWithValues } from './types';

const RECENT_KEY = 'gn_wiki_recent_types';
/** "@query" right before the caret: @ at the start or after a space or bracket. */
const AT_RE = /(?:^|[\s\u00a0([])@([^@\n]{0,40})$/;
const HOVER_DELAY = 350;
const LONG_PRESS = 500;

/** The contentEditable that holds a node, if mentions are allowed there. */
const editableRoot = (node: Node | null): HTMLElement | null => {
  const el = node instanceof HTMLElement ? node : node?.parentElement ?? null;
  const root = el?.closest('[contenteditable="true"]') as HTMLElement | null;
  if (!root || !root.isContentEditable || root.closest('[data-no-mentions]')) return null;
  return root;
};

/** The entry whose page holds this editor, so it doesn't offer itself. */
const ownerEntry = (root: HTMLElement) => root.closest('[data-entry-page]')?.getAttribute('data-entry-page') ?? null;

export const typeLook = (wiki: WikiApi, t: EntryType | undefined) => {
  const parent = t?.parent_type_id ? wiki.getType(t.parent_type_id) : undefined;
  return {
    label: t ? (parent ? `${parent.name} · ${t.name}` : t.name) : 'Entry',
    icon: t?.icon || parent?.icon || null,
    color: t?.color || parent?.color || '#8a8f98',
  };
};

interface AtState {
  mode: 'mention';
  root: HTMLElement;
  node: Text;
  at: number;
  query: string;
  rect: DOMRect;
}
interface TypeState {
  /** 'create': from the @ picker. 'make': from selected text. */
  mode: 'create' | 'make';
  root: HTMLElement;
  range: Range;
  title: string;
  rect: DOMRect;
}
type PickerState = AtState | TypeState;

interface PickItem { key: string; label: string; sub?: string; icon?: string | null; color?: string; run: () => void; create?: boolean }

/**
 * Wiki links in any rich-text editor: the @ picker, "Make entry" from selected text,
 * opening mentions on click and previews on hover or long press.
 */
export const MentionLayer: React.FC = () => {
  const wiki = useWiki();
  const wikiRef = useRef(wiki);
  wikiRef.current = wiki;

  const [picker, setPicker] = useState<PickerState | null>(null);
  const [active, setActive] = useState(0);
  const [typeFilter, setTypeFilter] = useState('');
  const pickerRef = useRef<PickerState | null>(null);
  pickerRef.current = picker;
  const itemsRef = useRef<PickItem[]>([]);
  const activeRef = useRef(0);
  activeRef.current = active;
  const lastSelection = useRef<{ root: HTMLElement; range: Range } | null>(null);

  const [preview, setPreview] = useState<{ id: string; rect: DOMRect; unlinked: boolean } | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pressInfo = useRef<{ id: string; x: number; y: number; long: boolean } | null>(null);
  const swallowClick = useRef(false);

  const close = useCallback(() => { setPicker(null); setTypeFilter(''); setActive(0); }, []);

  // ---- Inserting ----------------------------------------------------------

  const placeMention = (root: HTMLElement, range: Range, entryId: string, title: string, trailingSpace: boolean) => {
    range.deleteContents();
    const a = mentionElement(document, entryId, title, true);
    let after: Node = a;
    if (trailingSpace) {
      after = document.createTextNode('\u00a0');
      range.insertNode(after);
    }
    range.insertNode(a);
    const sel = window.getSelection();
    if (sel) {
      const r = document.createRange();
      r.setStartAfter(after);
      r.collapse(true);
      sel.removeAllRanges();
      sel.addRange(r);
    }
    // Let the editor save as if the user typed it.
    root.dispatchEvent(new Event('input', { bubbles: true }));
  };

  /** The "@query" text before the caret, found again from the live selection: editors
   *  may have replaced the text node since the picker opened. */
  const atRange = (p: AtState): Range | null => {
    const sel = window.getSelection();
    const node = sel?.anchorNode;
    if (sel && sel.isCollapsed && node instanceof Text && p.root.contains(node)) {
      const before = node.data.slice(0, sel.anchorOffset);
      const m = AT_RE.exec(before);
      if (m) {
        const r = document.createRange();
        r.setStart(node, sel.anchorOffset - m[1].length - 1);
        r.setEnd(node, sel.anchorOffset);
        return r;
      }
    }
    if (!p.node.isConnected) return null;
    const end = Math.min(p.node.length, p.at + 1 + p.query.length);
    const r = document.createRange();
    r.setStart(p.node, Math.min(p.at, end));
    r.setEnd(p.node, end);
    return r;
  };

  const chooseEntry = (p: AtState, e: EntryWithValues) => {
    const r = atRange(p);
    close();
    if (r) placeMention(p.root, r, e.entry.id, e.entry.title, true);
  };

  const createAs = async (p: TypeState, typeId: string | null) => {
    const w = wikiRef.current;
    close();
    if (!w.gameBoardId) return;
    try {
      const created = await w.createEntry({ gameBoardId: w.gameBoardId, typeId, templateId: null, title: p.title || 'New entry' });
      if (typeId) {
        let recent: string[] = [];
        try { recent = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch { /* ignore */ }
        localStorage.setItem(RECENT_KEY, JSON.stringify([typeId, ...recent.filter((r) => r !== typeId)].slice(0, 6)));
      }
      if (p.root.isConnected) {
        p.root.focus();
        placeMention(p.root, p.range, created.entry.id, created.entry.title, p.mode === 'create');
      }
    } catch (err) {
      console.error('Creating entry failed', err);
    }
  };

  const openMake = useCallback(() => {
    const sel = window.getSelection();
    let root: HTMLElement | null = null;
    let range: Range | null = null;
    if (sel && sel.rangeCount && !sel.isCollapsed) {
      root = editableRoot(sel.anchorNode);
      if (root && root.contains(sel.focusNode)) range = sel.getRangeAt(0).cloneRange();
    }
    if (!range && lastSelection.current?.root.isConnected) {
      ({ root, range } = lastSelection.current);
    }
    if (!root || !range) return;
    const title = range.toString().replace(/\s+/g, ' ').trim();
    if (!title || title.length > 120) return;
    setPreview(null);
    setTypeFilter('');
    setActive(0);
    setPicker({ mode: 'make', root, range, title, rect: range.getBoundingClientRect() });
  }, []);

  // ---- Picker items -------------------------------------------------------

  const typeItems = (p: TypeState): PickItem[] => {
    const types = wiki.schema?.types ?? [];
    const byId = new Map(types.map((t) => [t.id, t]));
    let recent: string[] = [];
    try { recent = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch { /* ignore */ }
    const ordered: EntryType[] = [];
    const seen = new Set<string>();
    const push = (t?: EntryType) => { if (t && !seen.has(t.id)) { seen.add(t.id); ordered.push(t); } };
    recent.forEach((id) => push(byId.get(id)));
    const sorted = [...wiki.typeTree].sort((a, b) => (a.type.pack === 'sim' ? -1 : 0) - (b.type.pack === 'sim' ? -1 : 0));
    sorted.forEach(({ type, children }) => { push(type); children.forEach(push); });
    const q = typeFilter.trim().toLowerCase();
    const list = ordered.filter((t) => !q || typeLook(wiki, t).label.toLowerCase().includes(q));
    const items: PickItem[] = list.slice(0, 40).map((t) => {
      const look = typeLook(wiki, t);
      return { key: t.id, label: look.label, icon: look.icon, color: look.color, run: () => createAs(p, t.id) };
    });
    if (!q) items.push({ key: '__none', label: 'No type', run: () => createAs(p, null) });
    return items;
  };

  const items: PickItem[] = useMemo(() => {
    if (!picker) return [];
    if (picker.mode !== 'mention') return typeItems(picker);
    const self = ownerEntry(picker.root);
    const pool = [...wiki.entries.values()].filter((e) => e.entry.id !== self);
    const found = rankEntries(pool, picker.query, 8);
    const out: PickItem[] = found.map((e) => {
      const look = typeLook(wiki, wiki.getType(e.entry.type_id));
      return {
        key: e.entry.id,
        label: e.entry.title || 'Untitled',
        sub: look.label + (e.entry.game_board_id === wiki.sharedBoardId && wiki.sharedBoardId !== wiki.gameBoardId ? ' · Shared' : ''),
        icon: e.entry.icon || look.icon,
        color: look.color,
        run: () => chooseEntry(picker, e),
      };
    });
    const q = picker.query.trim();
    if (q && wiki.gameBoardId && !found.some((e) => e.entry.title.toLowerCase() === q.toLowerCase())) {
      out.push({
        key: '__create',
        label: `Create “${q}”`,
        sub: 'New wiki entry',
        create: true,
        run: () => {
          const r = atRange(picker);
          if (!r) return close();
          setActive(0);
          setTypeFilter('');
          setPicker({ mode: 'create', root: picker.root, range: r, title: q, rect: picker.rect });
        },
      });
    }
    return out;
  }, [picker, wiki.entries, wiki.schema, typeFilter]); // eslint-disable-line react-hooks/exhaustive-deps
  itemsRef.current = items;

  useEffect(() => { if (active >= items.length) setActive(Math.max(0, items.length - 1)); }, [items.length, active]);

  // ---- Document listeners -------------------------------------------------

  useEffect(() => {
    const detect = () => {
      const cur = pickerRef.current;
      if (cur && cur.mode !== 'mention') return;
      const sel = window.getSelection();
      const node = sel?.anchorNode;
      if (!sel || !sel.isCollapsed || !(node instanceof Text)) { if (cur) close(); return; }
      const root = editableRoot(node);
      if (!root) { if (cur) close(); return; }
      const before = node.data.slice(0, sel.anchorOffset);
      const m = AT_RE.exec(before);
      if (!m || /^\s/.test(m[1]) || /\s\s/.test(m[1])) { if (cur) close(); return; }
      const query = m[1];
      const at = sel.anchorOffset - query.length - 1;
      const r = document.createRange();
      r.setStart(node, at);
      r.setEnd(node, sel.anchorOffset);
      const rect = r.getBoundingClientRect();
      if (!cur) setActive(0);
      setPreview(null);
      setPicker({ mode: 'mention', root, node, at, query, rect });
    };

    const onInput = (e: Event) => {
      if (!(e.target instanceof HTMLElement) || !e.target.isContentEditable) return;
      detect();
    };

    const onSelection = () => {
      const sel = window.getSelection();
      if (sel && sel.rangeCount && !sel.isCollapsed) {
        const root = editableRoot(sel.anchorNode);
        if (root && root.contains(sel.focusNode)) lastSelection.current = { root, range: sel.getRangeAt(0).cloneRange() };
      }
      if (pickerRef.current?.mode === 'mention') detect();
    };

    const onKey = (e: KeyboardEvent) => {
      const p = pickerRef.current;
      if (!p) {
        if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'E' || e.key === 'e')) {
          const sel = window.getSelection();
          if (sel && !sel.isCollapsed && editableRoot(sel.anchorNode)) {
            e.preventDefault();
            e.stopPropagation();
            openMake();
          }
        }
        return;
      }
      const list = itemsRef.current;
      const stop = () => { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); };
      if (e.key === 'ArrowDown') { stop(); setActive((a) => (list.length ? (a + 1) % list.length : 0)); return; }
      if (e.key === 'ArrowUp') { stop(); setActive((a) => (list.length ? (a - 1 + list.length) % list.length : 0)); return; }
      if (e.key === 'Escape') { stop(); close(); return; }
      if (e.key === 'Enter' || e.key === 'Tab') {
        const item = list[activeRef.current];
        if (item) { stop(); item.run(); } else if (p.mode !== 'mention') { stop(); }
        return;
      }
      if (p.mode !== 'mention') {
        // The type list takes the keyboard: typing filters it.
        if (e.key === 'Backspace') { stop(); setTypeFilter((f) => f.slice(0, -1)); setActive(0); return; }
        if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) { stop(); setTypeFilter((f) => f + e.key); setActive(0); return; }
      }
    };

    const onDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (pickerRef.current && !t.closest('.gn-mention-picker')) close();
    };

    const mentionAt = (t: EventTarget | null) =>
      t instanceof Element ? (t.closest('.gn-mention[data-entry], .gn-unlinked[data-entry]') as HTMLElement | null) : null;

    // Opening is done on pointer up, and the press is kept from the card underneath, so a
    // note that re-renders between press and click (or starts editing) can't swallow it.
    const onClick = (e: MouseEvent) => {
      if (!swallowClick.current) return;
      swallowClick.current = false;
      e.preventDefault();
      e.stopPropagation();
    };
    const onMouseDownStop = (e: MouseEvent) => {
      if (e.button === 0 && mentionAt(e.target)?.classList.contains('gn-mention')) e.stopPropagation();
    };

    const show = (el: HTMLElement) => {
      const id = el.getAttribute('data-entry');
      if (!id || pickerRef.current) return;
      wikiRef.current.ensureEntry(id);
      setPreview({ id, rect: el.getBoundingClientRect(), unlinked: el.classList.contains('gn-unlinked') });
    };

    const onOver = (e: MouseEvent) => {
      const el = mentionAt(e.target);
      if (!el) return;
      if (hideTimer.current) { clearTimeout(hideTimer.current); hideTimer.current = null; }
      if (hoverTimer.current) clearTimeout(hoverTimer.current);
      hoverTimer.current = setTimeout(() => show(el), HOVER_DELAY);
    };
    const onOut = (e: MouseEvent) => {
      const el = mentionAt(e.target);
      if (!el) return;
      const to = e.relatedTarget as Node | null;
      if (to && (el.contains(to) || (to instanceof Element && to.closest('.gn-mention-preview')))) return;
      if (hoverTimer.current) { clearTimeout(hoverTimer.current); hoverTimer.current = null; }
      if (hideTimer.current) clearTimeout(hideTimer.current);
      hideTimer.current = setTimeout(() => setPreview(null), 200);
    };

    const press = pressInfo;
    const onPointerDown = (e: PointerEvent) => {
      const el = mentionAt(e.target);
      if (!el) {
        if (e.pointerType !== 'mouse' && !(e.target as Element).closest?.('.gn-mention-preview')) setPreview(null);
        return;
      }
      if (e.button !== 0 || !el.classList.contains('gn-mention')) return;
      e.stopPropagation();
      press.current = { id: el.getAttribute('data-entry') || '', x: e.clientX, y: e.clientY, long: false };
      if (e.pointerType !== 'mouse') {
        if (pressTimer.current) clearTimeout(pressTimer.current);
        pressTimer.current = setTimeout(() => { if (press.current) press.current.long = true; show(el); }, LONG_PRESS);
      }
    };
    const cancelPress = () => { if (pressTimer.current) { clearTimeout(pressTimer.current); pressTimer.current = null; } };
    const onPointerMove = (e: PointerEvent) => {
      const p = press.current;
      if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 8) { cancelPress(); press.current = null; }
    };
    const onPointerUp = (e: PointerEvent) => {
      cancelPress();
      const p = press.current;
      press.current = null;
      if (!p) return;
      e.stopPropagation();
      swallowClick.current = true;
      setTimeout(() => { swallowClick.current = false; }, 400);
      if (p.long || !p.id) return; // long press shows the preview instead
      if (hoverTimer.current) { clearTimeout(hoverTimer.current); hoverTimer.current = null; }
      setPreview(null);
      wikiRef.current.openEntry(p.id);
    };
    const onWheel = () => setPreview(null);
    const onMake = () => openMake();

    document.addEventListener('input', onInput, true);
    document.addEventListener('selectionchange', onSelection);
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('mouseover', onOver);
    document.addEventListener('mouseout', onOut);
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('pointermove', onPointerMove, true);
    document.addEventListener('pointerup', onPointerUp, true);
    document.addEventListener('mousedown', onMouseDownStop, true);
    document.addEventListener('pointercancel', cancelPress, true);
    document.addEventListener('wheel', onWheel, { passive: true });
    window.addEventListener('gn-make-entry', onMake);
    return () => {
      document.removeEventListener('input', onInput, true);
      document.removeEventListener('selectionchange', onSelection);
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('mouseover', onOver);
      document.removeEventListener('mouseout', onOut);
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('pointermove', onPointerMove, true);
      document.removeEventListener('pointerup', onPointerUp, true);
    document.removeEventListener('mousedown', onMouseDownStop, true);
      document.removeEventListener('pointercancel', cancelPress, true);
      document.removeEventListener('wheel', onWheel);
      window.removeEventListener('gn-make-entry', onMake);
    };
  }, [close, openMake]);

  // Keep the active row in view.
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    listRef.current?.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
  }, [active, picker]);

  return (
    <>
      {picker && (
        <FloatingBox rect={picker.rect} className="gn-modal gn-mention-picker" width={300}>
          <div className="gn-mention-picker-head">
            {picker.mode === 'mention' ? (
              <span>Link a wiki entry{picker.query ? ` · “${picker.query}”` : ''}</span>
            ) : (
              <span>
                {picker.mode === 'make' ? 'Make entry' : 'Create'} “{picker.title.length > 28 ? `${picker.title.slice(0, 28)}…` : picker.title}” as…
                {typeFilter && <b className="gn-mention-filter"> {typeFilter}</b>}
              </span>
            )}
          </div>
          <div className="gn-mention-picker-list" ref={listRef} onMouseDown={(e) => e.preventDefault()}>
            {items.length === 0 && (
              <div className="gn-muted gn-mention-empty">
                {picker.mode === 'mention' ? (wiki.gameBoardId ? 'Type a name to find or create an entry.' : 'No wiki here yet.') : 'No type matches.'}
              </div>
            )}
            {items.map((it, i) => (
              <button
                key={it.key}
                className={`gn-mention-option ${i === active ? 'on' : ''}`}
                onMouseEnter={() => setActive(i)}
                onClick={() => it.run()}
              >
                <span className="gn-entry-badge" style={{ background: it.create ? 'transparent' : it.color ?? '#8a8f98' }}>
                  {it.create ? <Plus size={12} color="#cfd2ff" /> : <WikiIcon name={it.icon} size={11} color="#fff" />}
                </span>
                <span className="gn-mention-option-label">{it.label}</span>
                {it.sub && <span className="gn-mention-option-sub">{it.sub}</span>}
              </button>
            ))}
          </div>
          <div className="gn-mention-picker-foot">{isTouchPrimary() ? 'Tap an entry to link it' : '↑↓ choose · Enter pick · Esc close'}</div>
        </FloatingBox>
      )}
      {preview && !picker && (
        <MentionPreview
          id={preview.id}
          rect={preview.rect}
          unlinked={preview.unlinked}
          onEnter={() => { if (hideTimer.current) { clearTimeout(hideTimer.current); hideTimer.current = null; } }}
          onLeave={() => { hideTimer.current = setTimeout(() => setPreview(null), 200); }}
          onOpen={() => { setPreview(null); wiki.openEntry(preview.id); }}
        />
      )}
    </>
  );
};

/** A box placed under a rect, or above it when there is no room below. */
const FloatingBox: React.FC<{ rect: DOMRect; className: string; width: number; children: React.ReactNode; onMouseEnter?: () => void; onMouseLeave?: () => void }> = ({
  rect, className, width, children, onMouseEnter, onMouseLeave,
}) => {
  // The on-screen keyboard, and on phones the bar above it, cover the bottom of the window.
  const viewport = window.visualViewport;
  const bar = document.querySelector('.mobile-main-bottom-bar') as HTMLElement | null;
  const visibleBottom = (viewport ? viewport.offsetTop + viewport.height : window.innerHeight) - (bar?.offsetHeight ?? 0);
  const roomBelow = visibleBottom - rect.bottom - 14;
  const below = roomBelow > 280 || roomBelow >= rect.top;
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
  const style: React.CSSProperties = below
    ? { left, top: rect.bottom + 6, width, maxHeight: Math.min(320, Math.max(140, roomBelow)) }
    : { left, bottom: window.innerHeight - rect.top + 6, width, maxHeight: Math.min(320, Math.max(140, rect.top - 14)) };
  return (
    <div
      className={className}
      style={style}
      onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      {children}
    </div>
  );
};

const MentionPreview: React.FC<{ id: string; rect: DOMRect; unlinked: boolean; onEnter: () => void; onLeave: () => void; onOpen: () => void }> = ({
  id, rect, unlinked, onEnter, onLeave, onOpen,
}) => {
  const wiki = useWiki();
  const { registry } = useSim();
  const data = wiki.entries.get(id);
  const lookupTitle = (eid: string) => wiki.entries.get(eid)?.entry.title;
  if (!data) {
    return (
      <FloatingBox rect={rect} className="gn-modal gn-mention-preview" width={300} onMouseEnter={onEnter} onMouseLeave={onLeave}>
        <div className="gn-muted" style={{ padding: 12 }}>This entry isn't available. It may be archived.</div>
      </FloatingBox>
    );
  }
  const { entry } = data;
  const type = wiki.getType(entry.type_id);
  const look = typeLook(wiki, type);
  const fields = wiki.fieldsForType(entry.type_id);
  const props = fields
    .filter((f) => f.kind !== 'long_text' && f.kind !== 'checklist')
    .map((f) => ({ f, v: displayValue(data, f, fields, registry, lookupTitle) }))
    .filter((x) => x.v)
    .slice(0, 5);
  const text = htmlToText(entry.body_html);
  return (
    <FloatingBox rect={rect} className="gn-modal gn-mention-preview" width={300} onMouseEnter={onEnter} onMouseLeave={onLeave}>
      <div className="gn-mention-preview-head" style={{ borderTopColor: look.color }}>
        <span className="gn-entry-badge" style={{ background: look.color }}><WikiIcon name={entry.icon || look.icon} size={12} color="#fff" /></span>
        <div className="gn-mention-preview-titles">
          <div className="gn-mention-preview-title">{entry.title || 'Untitled'}</div>
          <div className="gn-mention-option-sub">{look.label}</div>
        </div>
        <button className="gn-icon-btn" title="Open entry" onClick={onOpen}><ArrowUpRight size={15} /></button>
      </div>
      {props.length > 0 && (
        <div className="gn-mention-preview-props">
          {props.map(({ f, v }) => (
            <React.Fragment key={f.id}>
              <span className="gn-muted">{f.name}</span>
              <span>{v}</span>
            </React.Fragment>
          ))}
        </div>
      )}
      {text && <div className="gn-mention-preview-body">{text.length > 200 ? `${text.slice(0, 200)}…` : text}</div>}
      {unlinked && <div className="gn-mention-preview-hint"><Link2 size={12} /> {isTouchPrimary() ? 'Tap' : 'Click'} the highlighted words to link them.</div>}
    </FloatingBox>
  );
};
