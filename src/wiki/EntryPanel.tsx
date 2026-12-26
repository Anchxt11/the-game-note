import React, { useEffect, useRef, useState } from 'react';
import { X, Archive, Settings2, Bold, Italic, Heading2, Heading3, List, ListOrdered, Pin, PinOff, RefreshCw, StickyNote, SquarePlus, BookOpen, ListTree } from 'lucide-react';
import { useWiki } from './WikiContext';
import { useBackButton } from '../utils/backButton';
import { wikiApi } from './api';
import { PropertyEditor, TextInput } from './PropertyEditor';
import { WikiIcon } from './wikiUtils';
import { EntryHistory } from './EntryHistory';
import { ImagePicker } from './ImagePicker';
import type { Backlink, EntryWithValues } from './types';

/** How long after the last edit a version-history snapshot is taken. */
const REVISION_IDLE_MS = 30_000;

/** The entry page: a side panel on desktop, full screen on phones. */
export const EntryPanel: React.FC<{ onPlace: (entryId: string) => void }> = ({ onPlace }) => {
  const wiki = useWiki();
  const id = wiki.openEntryId;
  const data = id ? wiki.entries.get(id) : undefined;
  const [tab, setTab] = useState<'page' | 'history'>('page');
  useEffect(() => { setTab('page'); }, [id]);

  useEffect(() => {
    if (id && !data) wiki.ensureEntry(id);
  }, [id, data]); // eslint-disable-line react-hooks/exhaustive-deps

  // Version history: snapshot after a quiet period, and when the panel closes or switches entry.
  const lastSaved = useRef<string>('');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const trackedId = useRef<string | null>(null);
  const latest = useRef<EntryWithValues | undefined>(undefined);
  // Only track the entry the effects below were set up for, so the cleanup that runs
  // when switching entries snapshots the previous one.
  if (data && data.entry.id === trackedId.current) latest.current = data;
  const snapshot = () => {
    const cur = latest.current;
    if (!cur) return;
    const key = JSON.stringify(cur);
    if (key === lastSaved.current) return;
    lastSaved.current = key;
    wikiApi.addRevision('entry', cur.entry.id, cur).catch(console.warn);
  };
  useEffect(() => {
    trackedId.current = id;
    latest.current = data;
    lastSaved.current = data ? JSON.stringify(data) : '';
    return () => {
      if (timer.current) clearTimeout(timer.current);
      snapshot();
    };
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  // The first time an entry is opened, keep how it looks as a starting version, so the
  // first edits can be compared and undone from History.
  const baselineFor = useRef<string | null>(null);
  useEffect(() => {
    if (!data || baselineFor.current === data.entry.id) return;
    baselineFor.current = data.entry.id;
    const snap = data;
    wikiApi.listRevisions('entry', snap.entry.id)
      .then((revs) => { if (revs.length === 0) return wikiApi.addRevision('entry', snap.entry.id, snap); })
      .catch(console.warn);
  }, [data]);
  useEffect(() => {
    if (!data) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(snapshot, REVISION_IDLE_MS);
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!id) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !wiki.typesDialogOpen) wiki.openEntry(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [id, wiki.typesDialogOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  useBackButton(!!id, () => wiki.openEntry(null));

  if (!id) return null;
  if (!data) {
    return (
      <aside className="gn-entry-panel" onClick={(e) => e.stopPropagation()}>
        <div className="gn-entry-panel-head">
          <span className="gn-entry-panel-kicker">Loading…</span>
          <button className="gn-icon-btn" onClick={() => wiki.openEntry(null)}><X size={16} /></button>
        </div>
      </aside>
    );
  }

  const { entry } = data;
  const type = wiki.getType(entry.type_id);
  const parent = type?.parent_type_id ? wiki.getType(type.parent_type_id) : undefined;
  const color = type?.color || parent?.color || '#8a8f98';
  const fields = wiki.fieldsForType(entry.type_id);

  return (
    <aside
      className="gn-entry-panel"
      data-entry-page={entry.id}
      style={{ ['--gn-entry-color' as any]: color }}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="gn-entry-panel-head">
        <span className="gn-entry-badge big"><WikiIcon name={entry.icon || type?.icon || parent?.icon} size={16} color="#fff" /></span>
        <select
          className="gn-entry-type-select"
          value={entry.type_id ?? ''}
          onChange={(e) => wiki.updateEntry(entry.id, { type_id: e.target.value || null })}
          title="Type"
        >
          <option value="">No type</option>
          {wiki.typeTree.map(({ type: t, children }) => (
            <React.Fragment key={t.id}>
              <option value={t.id}>{t.name}</option>
              {children.map((c) => <option key={c.id} value={c.id}>{'\u00a0\u00a0\u00a0'}{t.name} · {c.name}</option>)}
            </React.Fragment>
          ))}
          {type && !wiki.schema?.types.some((t) => t.id === type.id) && <option value={type.id}>{type.name} (Shared)</option>}
        </select>
        <div className="gn-entry-panel-actions">
          <button className="gn-icon-btn" title={entry.pinned ? 'Unpin' : 'Pin to the top of the wiki'} onClick={() => wiki.updateEntry(entry.id, { pinned: !entry.pinned })}>
            {entry.pinned ? <PinOff size={15} /> : <Pin size={15} />}
          </button>
          <button className="gn-icon-btn" title="Place a card on the board" onClick={() => onPlace(entry.id)}><SquarePlus size={15} /></button>
          <button className="gn-icon-btn" title="Edit types and properties" onClick={() => wiki.setTypesDialogOpen(true, entry.type_id)}><Settings2 size={15} /></button>
          <button className="gn-icon-btn" title="Move to Archive" onClick={() => wiki.archiveEntry(entry.id)}><Archive size={15} /></button>
          <button className="gn-icon-btn" title="Close (Esc)" onClick={() => wiki.openEntry(null)}><X size={16} /></button>
        </div>
      </div>

      <div className="gn-tabs gn-entry-tabs">
        <button className={tab === 'page' ? 'on' : ''} onClick={() => setTab('page')}>Page</button>
        <button className={tab === 'history' ? 'on' : ''} onClick={() => { snapshot(); setTab('history'); }}>History</button>
      </div>

      {tab === 'history' ? (
        <div className="gn-entry-panel-body"><EntryHistory data={data} /></div>
      ) : (
      <div className="gn-entry-panel-body">
        <ImagePicker variant="cover" value={entry.image_ref} onChange={(image_ref) => wiki.updateEntry(entry.id, { image_ref })} />
        <input
          className="gn-entry-title-input"
          value={entry.title}
          placeholder="Untitled"
          onChange={(e) => wiki.updateEntry(entry.id, { title: e.target.value })}
        />
        <AliasEditor aliases={entry.aliases} onChange={(aliases) => wiki.updateEntry(entry.id, { aliases })} />
        <div className="gn-entry-meta">
          <span className="gn-entry-meta-label">Code name</span>
          <TextInput
            className="gn-entry-code-input mono"
            value={entry.code_name}
            placeholder="from title"
            onCommit={(v) => wiki.updateEntry(entry.id, { code_name: (v ?? '').trim() })}
          />
        </div>

        {fields.length > 0 && (
          <div className="gn-entry-props">
            {fields.map((f) => (
              <div key={f.id} className={`gn-entry-prop kind-${f.kind}`}>
                <label className="gn-entry-prop-label" title={f.name}>{f.name}</label>
                <div className="gn-entry-prop-value"><PropertyEditor data={data} field={f} fields={fields} /></div>
              </div>
            ))}
          </div>
        )}

        <RichBody key={entry.id} html={entry.body_html} onChange={(html) => wiki.updateEntry(entry.id, { body_html: html })} />

        <Backlinks entryId={entry.id} />

        <div className="gn-entry-footer">
          Created {new Date(entry.created_at).toLocaleString()} · Edited {new Date(entry.updated_at).toLocaleString()}
        </div>
      </div>
      )}
    </aside>
  );
};

const BACKLINK_ICON = { element: StickyNote, entry: BookOpen, property: ListTree } as const;

/** "Mentioned in": notes, other entries and reference properties that point here. */
const Backlinks: React.FC<{ entryId: string }> = ({ entryId }) => {
  const wiki = useWiki();
  const [links, setLinks] = useState<Backlink[] | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async () => {
    setBusy(true);
    try {
      setLinks(await wikiApi.getBacklinks(entryId));
    } catch (e) {
      console.warn('Backlinks failed', e);
      setLinks([]);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    setLinks(null);
    // Give pending note and entry saves a moment to land first.
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [entryId]); // eslint-disable-line react-hooks/exhaustive-deps

  const open = (b: Backlink) => {
    if (b.source_kind === 'element') {
      if (b.board_id) wiki.openElement(b.board_id, b.source_id);
    } else {
      wiki.openEntry(b.source_id);
    }
  };
  const label = (b: Backlink) => {
    if (b.source_kind === 'property') return `${b.context ?? 'Entry'} · ${b.snippet}`;
    if (b.source_kind === 'entry') return b.context ?? 'Entry';
    return b.context ? `Note on ${b.context}` : 'Note';
  };

  return (
    <div className="gn-backlinks">
      <div className="gn-backlinks-head">
        <span>Mentioned in{links && links.length > 0 ? ` (${links.length})` : ''}</span>
        <button className="gn-icon-btn" title="Refresh" onClick={load} disabled={busy}><RefreshCw size={13} className={busy ? 'gn-spin' : ''} /></button>
      </div>
      {links === null ? (
        <div className="gn-muted">Looking…</div>
      ) : links.length === 0 ? (
        <div className="gn-muted">Nothing links here yet. Type @ in a note or another entry to link it.</div>
      ) : (
        links.map((b, i) => {
          const Icon = BACKLINK_ICON[b.source_kind] ?? StickyNote;
          return (
            <button key={`${b.source_kind}-${b.source_id}-${i}`} className="gn-backlink" onClick={() => open(b)}>
              <Icon size={13} className="gn-backlink-icon" />
              <span className="gn-backlink-text">
                <span className="gn-backlink-label">{label(b)}</span>
                {b.source_kind !== 'property' && b.snippet && <span className="gn-backlink-snippet">{b.snippet}</span>}
              </span>
            </button>
          );
        })
      )}
    </div>
  );
};

const AliasEditor: React.FC<{ aliases: string[]; onChange: (a: string[]) => void }> = ({ aliases, onChange }) => {
  const [draft, setDraft] = useState('');
  const add = () => {
    const v = draft.trim();
    if (v && !aliases.includes(v)) onChange([...aliases, v]);
    setDraft('');
  };
  return (
    <div className="gn-alias-row">
      <span className="gn-entry-meta-label">Also known as</span>
      {aliases.map((a) => (
        <span key={a} className="gn-chip on">
          {a}
          <button onClick={() => onChange(aliases.filter((x) => x !== a))} title="Remove alias"><X size={10} /></button>
        </span>
      ))}
      <input
        className="gn-alias-input"
        placeholder="Add alias…"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={add}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(); } }}
      />
    </div>
  );
};

/** Rich-text body: a small contentEditable editor with the basic formats. */
export const RichBody: React.FC<{ html: string; onChange: (html: string) => void; placeholder?: string }> = ({ html, onChange, placeholder }) => {
  const ref = useRef<HTMLDivElement>(null);
  const lastHtml = useRef(html);

  useEffect(() => {
    // Only overwrite the DOM when the change came from outside (sync, restore), and not
    // while the user is typing in it: a late echo of an older save would undo keystrokes.
    if (ref.current && html !== lastHtml.current && document.activeElement !== ref.current) {
      ref.current.innerHTML = html;
      lastHtml.current = html;
    }
  }, [html]);
  useEffect(() => {
    if (ref.current) ref.current.innerHTML = html;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const exec = (cmd: string, arg?: string) => {
    ref.current?.focus();
    document.execCommand(cmd, false, arg);
    emit();
  };
  const emit = () => {
    const h = ref.current?.innerHTML ?? '';
    lastHtml.current = h;
    onChange(h);
  };
  return (
    <div className="gn-rich">
      <div className="gn-rich-toolbar" onMouseDown={(e) => e.preventDefault()}>
        <button title="Bold" onClick={() => exec('bold')}><Bold size={13} /></button>
        <button title="Italic" onClick={() => exec('italic')}><Italic size={13} /></button>
        <button title="Heading" onClick={() => exec('formatBlock', 'h2')}><Heading2 size={13} /></button>
        <button title="Subheading" onClick={() => exec('formatBlock', 'h3')}><Heading3 size={13} /></button>
        <button title="Bullet list" onClick={() => exec('insertUnorderedList')}><List size={13} /></button>
        <button title="Numbered list" onClick={() => exec('insertOrderedList')}><ListOrdered size={13} /></button>
      </div>
      <div
        ref={ref}
        className="gn-rich-body"
        contentEditable
        suppressContentEditableWarning
        data-placeholder={placeholder ?? 'Write about it…'}
        onInput={emit}
      />
    </div>
  );
};
