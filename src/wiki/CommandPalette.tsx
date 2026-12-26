import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search, Folder, StickyNote, Plus, Archive, Settings2, PanelLeft, Home, Link2, CornerDownLeft } from 'lucide-react';
import { useBackButton } from '../utils/backButton';
import { useWiki } from './WikiContext';
import { wikiApi } from './api';
import { WikiIcon } from './wikiUtils';
import { bestScore, fuzzyScore, normalize } from './fuzzy';
import { typeLook } from './MentionLayer';
import { ipcService } from '../services/ipc';
import type { BoardTreeNode } from '../types';
import type { EntryType, SearchHit } from './types';

interface Props {
  onOpenBoard: (boardId: string) => void;
  onOpenElement: (boardId: string, elementId: string) => void;
  onGoHome: () => void;
}

interface Item {
  key: string;
  section: 'Entries' | 'Boards' | 'Commands' | 'Cards' | 'Recent';
  label: string;
  sub?: string;
  /** Snippet with \u0002…\u0003 highlights. */
  snippet?: string;
  icon: React.ReactNode;
  score: number;
  run: () => void;
}

const SECTION_ORDER: Item['section'][] = ['Recent', 'Entries', 'Boards', 'Commands', 'Cards'];
const CARD_LABELS: Record<string, string> = {
  note: 'Note', comment: 'Comment', task_list: 'To-do list', link: 'Link', image: 'Image', table: 'Table', column: 'Column',
  variable: 'Variable', curve: 'Curve', collection: 'Collection', record: 'Record',
};

/** Text with search highlights. */
export const Highlighted: React.FC<{ text: string }> = ({ text }) => {
  const parts: React.ReactNode[] = [];
  const re = /\u0002([^\u0003]*)\u0003/g;
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    parts.push(<mark key={m.index}>{m[1]}</mark>);
    last = m.index + m[0].length;
  }
  parts.push(text.slice(last));
  return <>{parts}</>;
};

/**
 * Ctrl+K: jump to an entry, board or card, or run a command such as "New Recipe".
 * Tolerates typos and accents for names; card text comes from the full-text index.
 */
export const CommandPalette: React.FC<Props> = ({ onOpenBoard, onOpenElement, onGoHome }) => {
  const wiki = useWiki();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [boards, setBoards] = useState<{ id: string; title: string; path: string }[]>([]);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const listRef = useRef<HTMLDivElement>(null);
  const close = () => wiki.setPaletteOpen(false);

  useEffect(() => {
    ipcService.getBoardTree().then((tree: BoardTreeNode[]) => {
      const flat: { id: string; title: string; path: string }[] = [];
      const walk = (nodes: BoardTreeNode[], path: string[]) => {
        for (const n of nodes) {
          const title = n.board.title || 'Untitled board';
          flat.push({ id: n.board.id, title, path: path.join(' / ') });
          if (n.children) walk(n.children, [...path, title]);
        }
      };
      walk(tree, []);
      setBoards(flat);
    }).catch(console.warn);
  }, []);

  // Full-text search, shortly after typing stops.
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) { setHits([]); return; }
    const t = setTimeout(() => {
      wikiApi.searchAll(q, 60).then(setHits).catch((e) => { console.warn('Search failed', e); setHits([]); });
    }, 140);
    return () => clearTimeout(t);
  }, [query]);

  const types = useMemo(() => {
    const list: EntryType[] = [];
    const tree = [...wiki.typeTree].sort((a, b) => (a.type.pack === 'sim' ? -1 : 0) - (b.type.pack === 'sim' ? -1 : 0));
    tree.forEach(({ type, children }) => { list.push(type, ...children); });
    return list;
  }, [wiki.typeTree]);

  const items = useMemo(() => {
    const q = query.trim();
    const out: Item[] = [];
    const badge = (icon: string | null, color: string) => (
      <span className="gn-entry-badge" style={{ background: color }}><WikiIcon name={icon} size={11} color="#fff" /></span>
    );

    // Entries: names matched loosely, plus full-text hits in bodies and other games.
    const seen = new Set<string>();
    const entryItem = (id: string, score: number, snippet?: string, fallbackTitle?: string) => {
      if (seen.has(id)) return;
      seen.add(id);
      const e = wiki.entries.get(id);
      const look = typeLook(wiki, wiki.getType(e?.entry.type_id));
      const shared = e && e.entry.game_board_id === wiki.sharedBoardId && wiki.sharedBoardId !== wiki.gameBoardId;
      const other = !e;
      out.push({
        key: `e-${id}`,
        section: q ? 'Entries' : 'Recent',
        label: e?.entry.title || fallbackTitle || 'Untitled',
        sub: other ? 'Another game' : `${look.label}${shared ? ' · Shared' : ''}`,
        snippet,
        icon: badge(e?.entry.icon || look.icon, look.color),
        score,
        run: () => { wiki.openEntry(id); close(); },
      });
    };
    if (!q) {
      [...wiki.entries.values()]
        .filter((e) => !e.entry.archived_at)
        .sort((a, b) => b.entry.updated_at.localeCompare(a.entry.updated_at))
        .slice(0, 6)
        .forEach((e, i) => entryItem(e.entry.id, 100 - i));
    } else {
      for (const e of wiki.entries.values()) {
        if (e.entry.archived_at) continue;
        const s = bestScore(q, [e.entry.title, ...e.entry.aliases, e.entry.code_name]);
        if (s !== null) entryItem(e.entry.id, s + 50);
      }
      hits.filter((h) => h.kind === 'entry').forEach((h) => {
        const snippet = h.snippet.includes('\u0002') && normalize(h.snippet) !== normalize(h.title) ? h.snippet : undefined;
        if (seen.has(h.id)) {
          const it = out.find((x) => x.key === `e-${h.id}`);
          if (it && snippet && !it.snippet) it.snippet = snippet;
          return;
        }
        entryItem(h.id, 30 - h.score, snippet, h.title);
      });
    }

    // Boards.
    for (const b of boards) {
      const s = q ? fuzzyScore(q, b.title) : null;
      if (s === null) continue;
      out.push({
        key: `b-${b.id}`, section: 'Boards', label: b.title, sub: b.path || 'Home', score: s,
        icon: <Folder size={15} className="gn-pal-icon" />,
        run: () => { onOpenBoard(b.id); close(); },
      });
    }

    // Commands.
    const cmds: { key: string; label: string; sub?: string; icon: React.ReactNode; run: () => void; keywords?: string }[] = [];
    const m = /^(?:new|create|add)\s+(.*)$/i.exec(q);
    const rest = m ? m[1] : '';
    for (const t of types) {
      const look = typeLook(wiki, t);
      let title = '';
      if (m) {
        // "new recipe iron plate": type name first, the rest becomes the title.
        const tn = normalize(t.name);
        const r = normalize(rest);
        if (r.startsWith(tn)) title = rest.slice(t.name.length).trim();
      }
      cmds.push({
        key: `new-${t.id}`,
        label: `New ${t.name}${title ? `: “${title}”` : ''}`,
        sub: look.label,
        keywords: look.label, // "create"/"add" are handled by the prefix match above
        icon: badge(look.icon, look.color),
        run: () => { wiki.createAndOpen(t.id, title || undefined); close(); },
      });
    }
    cmds.push(
      { key: 'sidebar', label: wiki.sidebarOpen ? 'Hide wiki sidebar' : 'Show wiki sidebar', keywords: 'wiki sidebar panel entries list browse', icon: <PanelLeft size={15} className="gn-pal-icon" />, run: () => { wiki.setSidebarOpen(!wiki.sidebarOpen); close(); } },
      { key: 'archive', label: 'Open Archive', sub: 'Restore deleted boards, cards and entries', keywords: 'archive trash deleted restore bin', icon: <Archive size={15} className="gn-pal-icon" />, run: () => { wiki.setArchiveOpen(true); close(); } },
      { key: 'types', label: 'Edit types and properties', keywords: 'types properties fields templates packs settings', icon: <Settings2 size={15} className="gn-pal-icon" />, run: () => { wiki.setTypesDialogOpen(true); close(); } },
      { key: 'unlinked', label: wiki.unlinkedMentions ? 'Stop highlighting unlinked mentions' : 'Highlight unlinked mentions', keywords: 'unlinked mentions highlight links', icon: <Link2 size={15} className="gn-pal-icon" />, run: () => { wiki.setUnlinkedMentions(!wiki.unlinkedMentions); close(); } },
      { key: 'home', label: 'Go to Home', keywords: 'home root top', icon: <Home size={15} className="gn-pal-icon" />, run: () => { onGoHome(); close(); } },
    );
    for (const c of cmds) {
      const s = q ? (m && c.key.startsWith('new-') ? fuzzyScore(rest || 'new', c.label.slice(4)) ?? (rest ? null : 10) : bestScore(q, [c.label, c.keywords])) : null;
      if (s === null) continue;
      out.push({ key: `c-${c.key}`, section: 'Commands', label: c.label, sub: c.sub, icon: c.icon, score: s + (m ? 500 : 0), run: c.run });
    }

    // Cards found by their text.
    hits.filter((h) => h.kind === 'element' && h.board_id).forEach((h) => {
      out.push({
        key: `el-${h.id}`, section: 'Cards',
        label: CARD_LABELS[h.subtype ?? ''] ?? 'Card',
        sub: boards.find((b) => b.id === h.board_id)?.title,
        snippet: h.snippet,
        icon: <StickyNote size={15} className="gn-pal-icon" />,
        score: 30 - h.score,
        run: () => { onOpenElement(h.board_id!, h.id); close(); },
      });
    });
    // Boards whose title only the index found (rare: accents handled both ways).
    hits.filter((h) => h.kind === 'board' && !out.some((o) => o.key === `b-${h.id}`)).forEach((h) => {
      out.push({ key: `b-${h.id}`, section: 'Boards', label: h.title, score: 10, icon: <Folder size={15} className="gn-pal-icon" />, run: () => { onOpenBoard(h.id); close(); } });
    });

    // Group by section, best first, a few per section.
    const limits: Record<Item['section'], number> = { Recent: 6, Entries: 8, Boards: 5, Commands: m ? 8 : 4, Cards: 8 };
    const order = m ? (['Commands', 'Entries', 'Boards', 'Cards', 'Recent'] as Item['section'][]) : SECTION_ORDER;
    const grouped: Item[] = [];
    for (const sec of order) {
      grouped.push(...out.filter((x) => x.section === sec).sort((a, b) => b.score - a.score).slice(0, limits[sec]));
    }
    if (!q) {
      grouped.push(...cmds.filter((c) => !c.key.startsWith('new-')).map((c) => ({ key: `c-${c.key}`, section: 'Commands' as const, label: c.label, sub: c.sub, icon: c.icon, score: 0, run: c.run })));
    }
    return grouped;
  }, [query, hits, boards, wiki.entries, wiki.typeTree, wiki.sidebarOpen, wiki.unlinkedMentions]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { setActive(0); }, [query]);
  useEffect(() => { listRef.current?.querySelector('.on')?.scrollIntoView({ block: 'nearest' }); }, [active]);

  const onKey = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(items.length - 1, a + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); items[active]?.run(); }
  };

  let lastSection = '';
  useBackButton(true, close);

  return (
    <div className="gn-modal-backdrop gn-palette-backdrop" onMouseDown={close} onClick={(e) => e.stopPropagation()}>
      <div className="gn-modal gn-palette" onMouseDown={(e) => e.stopPropagation()} onKeyDown={onKey} onWheel={(e) => e.stopPropagation()}>
        <div className="gn-palette-input">
          <Search size={17} />
          <input
            autoFocus
            placeholder="Search entries, boards and notes, or type “new recipe”…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <kbd>Esc</kbd>
        </div>
        <div className="gn-palette-list" ref={listRef}>
          {items.length === 0 && <div className="gn-muted gn-palette-empty">{query.trim() ? `Nothing matches “${query.trim()}”.` : 'Start typing.'}</div>}
          {items.map((it, i) => {
            const head = it.section !== lastSection ? (lastSection = it.section) : null;
            return (
              <React.Fragment key={it.key}>
                {head && <div className="gn-palette-section">{head === 'Recent' ? 'Recently edited' : head}</div>}
                <button className={`gn-palette-item ${i === active ? 'on' : ''}`} onMouseMove={() => setActive(i)} onClick={() => it.run()}>
                  <span className="gn-palette-item-icon">{it.icon}</span>
                  <span className="gn-palette-item-text">
                    <span className="gn-palette-item-label">{it.label}</span>
                    {it.snippet && <span className="gn-palette-item-snippet"><Highlighted text={it.snippet} /></span>}
                  </span>
                  {it.sub && <span className="gn-palette-item-sub">{it.sub}</span>}
                  {i === active && <CornerDownLeft size={13} className="gn-palette-enter" />}
                </button>
              </React.Fragment>
            );
          })}
        </div>
        <div className="gn-palette-foot">
          <span>↑↓ move · Enter open · Esc close</span>
          <span><Plus size={11} /> “new &lt;type&gt; &lt;name&gt;” creates an entry</span>
        </div>
      </div>
    </div>
  );
};
