import React, { useEffect, useMemo, useState } from 'react';
import { X, Plus, ArrowUp, ArrowDown, Trash2, Archive, Package, Search } from 'lucide-react';
import { useBackButton } from '../utils/backButton';
import { commitFocusedField } from '../utils/commitField';
import { useWiki } from './WikiContext';
import { wikiApi } from './api';
import { WikiIcon, ICON_NAMES } from './wikiUtils';
import { RichBody } from './EntryPanel';
import { PACK_LABELS } from './NewEntryDialog';
import type { EntryField, EntryTemplate, EntryType, FieldKind, TypePackInfo } from './types';
import { newId } from '../sim/model';

const KIND_LABELS: Record<FieldKind, string> = {
  text: 'Text',
  long_text: 'Long text',
  number: 'Number',
  bool: 'Yes / No',
  select: 'Choice',
  multi_select: 'Several choices',
  date: 'Date',
  url: 'Link (URL)',
  ref: 'Link to entries',
  formula: 'Formula',
  image: 'Image',
  checklist: 'Checklist',
};

const orderKey = (i: number) => `a${String(i).padStart(4, '0')}`;

/** Manage a game's entry types: properties, templates and packs. */
export const TypesDialog: React.FC = () => {
  const wiki = useWiki();
  const schema = wiki.schema;
  const [tab, setTab] = useState<'types' | 'packs'>('types');
  const [selected, setSelected] = useState<string | null>(wiki.typesDialogFocus);
  const [query, setQuery] = useState('');
  const [packs, setPacks] = useState<TypePackInfo[]>([]);
  const [busyPack, setBusyPack] = useState<string | null>(null);

  useEffect(() => { wikiApi.listTypePacks().then(setPacks).catch(console.warn); }, []);
  useEffect(() => {
    if (!selected && wiki.typeTree[0]) setSelected(wiki.typeTree[0].type.id);
  }, [wiki.typeTree, selected]);

  const refresh = async () => {
    if (!wiki.gameBoardId) return;
    wiki.setSchema(await wikiApi.getWikiSchema(wiki.gameBoardId));
  };

  const close = () => {
    commitFocusedField();
    wiki.setTypesDialogOpen(false);
  };
  useBackButton(true, close);
  if (!schema || !wiki.gameBoardId) return null;
  const gameId = wiki.gameBoardId;
  const type = schema.types.find((t) => t.id === selected) ?? null;

  const addType = async (parent: EntryType | null) => {
    const ts = new Date().toISOString();
    const siblings = schema.types.filter((t) => (t.parent_type_id ?? null) === (parent?.id ?? null));
    const t: EntryType = {
      id: newId(),
      game_board_id: gameId,
      name: parent ? 'New subtype' : 'New type',
      icon: parent?.icon ?? 'book-open',
      color: parent?.color ?? '#5e60ce',
      parent_type_id: parent?.id ?? null,
      pack: null,
      order_index: orderKey(siblings.length + 1000),
      archived_at: null,
      created_at: ts,
      updated_at: ts,
    };
    await wikiApi.upsertEntryType(t);
    await wikiApi.upsertEntryTemplate({ id: newId(), type_id: t.id, name: `Blank ${t.name}`, body_html: '', defaults: {}, order_index: 'a0000', archived_at: null });
    await refresh();
    setSelected(t.id);
  };

  const filteredTree = wiki.typeTree.filter(({ type: t, children }) => {
    const q = query.trim().toLowerCase();
    return !q || t.name.toLowerCase().includes(q) || children.some((c) => c.name.toLowerCase().includes(q));
  });

  return (
    <div className="gn-modal-backdrop" onMouseDown={close} onClick={(e) => e.stopPropagation()}>
      <div className="gn-modal gn-types-dialog" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') close(); }}>
        <div className="gn-modal-head">
          <div className="gn-tabs">
            <button className={tab === 'types' ? 'on' : ''} onClick={() => setTab('types')}>Types and properties</button>
            <button className={tab === 'packs' ? 'on' : ''} onClick={() => setTab('packs')}>Packs and settings</button>
          </div>
          <button className="gn-icon-btn" onClick={close}><X size={16} /></button>
        </div>

        {tab === 'packs' ? (
          <div className="gn-packs">
            <label className="gn-setting-row">
              <input type="checkbox" checked={wiki.unlinkedMentions} onChange={(e) => wiki.setUnlinkedMentions(e.target.checked)} />
              <span>
                <span className="gn-pack-name">Highlight unlinked mentions</span>
                <span className="gn-muted"> · Notes that name an entry without linking it show the name underlined. Click it to link.</span>
              </span>
            </label>
            <p className="gn-muted">Packs add ready-made types to this game's wiki. Installing one again restores any of its types you archived.</p>
            {packs.map((p) => {
              const installed = schema.installed_packs.includes(p.id);
              return (
                <div key={p.id} className="gn-pack-row">
                  <Package size={16} />
                  <div className="gn-pack-text">
                    <div className="gn-pack-name">{p.name} <span className="gn-muted">· {p.type_count} types</span></div>
                    <div className="gn-muted">{p.description}</div>
                  </div>
                  <button
                    className={installed ? 'gn-secondary-btn' : 'gn-primary-btn'}
                    disabled={busyPack === p.id}
                    onClick={async () => {
                      setBusyPack(p.id);
                      try { wiki.setSchema(await wikiApi.installTypePack(gameId, p.id)); } finally { setBusyPack(null); }
                    }}
                  >{installed ? 'Reinstall' : 'Install'}</button>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="gn-types-body">
            <div className="gn-types-list">
              <div className="gn-search-box small"><Search size={13} /><input placeholder="Find a type…" value={query} onChange={(e) => setQuery(e.target.value)} /></div>
              <div className="gn-types-scroll">
                {filteredTree.map(({ type: t, children }) => (
                  <React.Fragment key={t.id}>
                    <button className={`gn-type-option ${selected === t.id ? 'on' : ''}`} onClick={() => setSelected(t.id)}>
                      <span className="gn-entry-badge" style={{ background: t.color || '#8a8f98' }}><WikiIcon name={t.icon} size={11} color="#fff" /></span>
                      <span>{t.name}</span>
                      {t.pack && <span className="gn-type-pack">{PACK_LABELS[t.pack] ?? t.pack}</span>}
                    </button>
                    {(selected === t.id || children.some((c) => c.id === selected)) && children.map((c) => (
                      <button key={c.id} className={`gn-type-option sub ${selected === c.id ? 'on' : ''}`} onClick={() => setSelected(c.id)}>
                        <span>{c.name}</span>
                      </button>
                    ))}
                  </React.Fragment>
                ))}
              </div>
              <button className="gn-link-btn" onClick={() => addType(null)}><Plus size={13} /> New type</button>
            </div>
            <div className="gn-types-editor">
              {type ? <TypeEditor key={type.id} type={type} onChanged={refresh} onAddSubtype={() => addType(type)} onArchived={async () => { await refresh(); setSelected(null); }} /> : <div className="gn-muted">Pick a type.</div>}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

const TypeEditor: React.FC<{ type: EntryType; onChanged: () => Promise<void>; onAddSubtype: () => void; onArchived: () => void }> = ({ type, onChanged, onAddSubtype, onArchived }) => {
  const wiki = useWiki();
  const schema = wiki.schema!;
  const [draft, setDraft] = useState(type);
  const [iconQuery, setIconQuery] = useState('');
  const [showIcons, setShowIcons] = useState(false);
  const parent = type.parent_type_id ? schema.types.find((t) => t.id === type.parent_type_id) : undefined;
  const ownFields = schema.fields.filter((f) => f.type_id === type.id).sort((a, b) => a.order_index.localeCompare(b.order_index));
  const inherited = parent ? schema.fields.filter((f) => f.type_id === parent.id) : [];
  const templates = schema.templates.filter((t) => t.type_id === type.id);

  const save = async (patch: Partial<EntryType>) => {
    const next = { ...draft, ...patch, updated_at: new Date().toISOString() };
    setDraft(next);
    await wikiApi.upsertEntryType(next);
    await onChanged();
  };

  const saveField = async (f: EntryField) => { await wikiApi.upsertEntryField(f); await onChanged(); };
  const addField = async () => {
    await saveField({
      id: newId(), type_id: type.id, name: 'New property', kind: 'text', options: {}, target_type_id: null,
      expr: null, unit: null, order_index: orderKey(ownFields.length), archived_at: null,
    });
  };
  const move = async (idx: number, dir: -1 | 1) => {
    const j = idx + dir;
    if (j < 0 || j >= ownFields.length) return;
    const list = [...ownFields];
    [list[idx], list[j]] = [list[j], list[idx]];
    for (let i = 0; i < list.length; i++) {
      if (list[i].order_index !== orderKey(i)) await wikiApi.upsertEntryField({ ...list[i], order_index: orderKey(i) });
    }
    await onChanged();
  };

  const icons = useMemo(() => {
    const q = iconQuery.trim().toLowerCase();
    return (q ? ICON_NAMES.filter((n) => n.includes(q)) : ICON_NAMES).slice(0, 120);
  }, [iconQuery]);

  return (
    <div className="gn-type-editor">
      <div className="gn-type-editor-head">
        <button className="gn-entry-badge big" style={{ background: draft.color || '#8a8f98' }} title="Change icon" onClick={() => setShowIcons((s) => !s)}>
          <WikiIcon name={draft.icon} size={16} color="#fff" />
        </button>
        <input className="gn-type-name-input" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} onBlur={() => draft.name !== type.name && save({ name: draft.name.trim() || type.name })} />
        <input type="color" className="gn-color-input" value={draft.color || '#8a8f98'} onChange={(e) => setDraft({ ...draft, color: e.target.value })} onBlur={() => save({ color: draft.color })} title="Colour" />
        <button className="gn-icon-btn" title="Archive this type" onClick={async () => { await wikiApi.archiveEntryType(type.id); onArchived(); }}><Archive size={15} /></button>
      </div>
      {showIcons && (
        <div className="gn-icon-picker">
          <input className="gn-prop-input" placeholder="Search icons…" value={iconQuery} onChange={(e) => setIconQuery(e.target.value)} autoFocus />
          <div className="gn-icon-grid">
            {icons.map((n) => (
              <button key={n} title={n} className={draft.icon === n ? 'on' : ''} onClick={() => { save({ icon: n }); setShowIcons(false); }}>
                <WikiIcon name={n} size={16} />
              </button>
            ))}
          </div>
        </div>
      )}
      {parent ? (
        <div className="gn-muted">Subtype of <b>{parent.name}</b>. It has all of {parent.name}'s properties, plus its own below.</div>
      ) : (
        <button className="gn-link-btn" onClick={onAddSubtype}><Plus size={13} /> Add subtype</button>
      )}

      <div className="gn-section-title">Properties</div>
      {inherited.length > 0 && <div className="gn-muted small">From {parent!.name}: {inherited.map((f) => f.name).join(', ')}</div>}
      <div className="gn-field-list">
        {ownFields.map((f, i) => (
          <FieldRow key={f.id} field={f} onSave={saveField} onUp={() => move(i, -1)} onDown={() => move(i, 1)} />
        ))}
      </div>
      <button className="gn-link-btn" onClick={addField}><Plus size={13} /> Add property</button>

      <div className="gn-section-title">Templates</div>
      <p className="gn-muted small">A template is the starting text and values for a new entry of this type.</p>
      {templates.map((t) => <TemplateRow key={t.id} template={t} onChanged={onChanged} />)}
      <button className="gn-link-btn" onClick={async () => {
        await wikiApi.upsertEntryTemplate({ id: newId(), type_id: type.id, name: `${type.name} template`, body_html: '', defaults: {}, order_index: orderKey(templates.length), archived_at: null });
        await onChanged();
      }}><Plus size={13} /> Add template</button>
    </div>
  );
};

const FieldRow: React.FC<{ field: EntryField; onSave: (f: EntryField) => Promise<void>; onUp: () => void; onDown: () => void }> = ({ field, onSave, onUp, onDown }) => {
  const wiki = useWiki();
  const [f, setF] = useState(field);
  useEffect(() => setF(field), [field]);
  const commit = (patch: Partial<EntryField> = {}) => {
    const next = { ...f, ...patch };
    setF(next);
    if (JSON.stringify(next) !== JSON.stringify(field)) onSave(next);
  };
  return (
    <div className="gn-field-row">
      <div className="gn-field-main">
        <input className="gn-prop-input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} onBlur={() => commit()} />
        <select className="gn-prop-input" value={f.kind} onChange={(e) => commit({ kind: e.target.value as FieldKind })}>
          {Object.entries(KIND_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <button className="gn-icon-btn" title="Move up" onClick={onUp}><ArrowUp size={13} /></button>
        <button className="gn-icon-btn" title="Move down" onClick={onDown}><ArrowDown size={13} /></button>
        <button className="gn-icon-btn" title="Remove property" onClick={() => commit({ archived_at: new Date().toISOString() })}><Trash2 size={13} /></button>
      </div>
      <div className="gn-field-extra">
        {(f.kind === 'select' || f.kind === 'multi_select') && (
          <input
            className="gn-prop-input"
            placeholder="Choices, separated by commas"
            defaultValue={(f.options?.choices ?? []).join(', ')}
            onBlur={(e) => commit({ options: { ...f.options, choices: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) } })}
          />
        )}
        {f.kind === 'ref' && (
          <>
            <select className="gn-prop-input" value={f.target_type_id ?? ''} onChange={(e) => commit({ target_type_id: e.target.value || null })}>
              <option value="">Any type</option>
              {wiki.typeTree.map(({ type: t }) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
            <label className="gn-check"><input type="checkbox" checked={Boolean(f.options?.multi)} onChange={(e) => commit({ options: { ...f.options, multi: e.target.checked } })} /> Several</label>
            <label className="gn-check"><input type="checkbox" checked={Boolean(f.options?.qty)} onChange={(e) => commit({ options: { ...f.options, qty: e.target.checked, multi: e.target.checked || f.options?.multi } })} /> Quantities</label>
          </>
        )}
        {(f.kind === 'number' || f.kind === 'formula') && (
          <input className="gn-prop-input unit" placeholder="Unit" defaultValue={f.unit ?? ''} onBlur={(e) => commit({ unit: e.target.value.trim() || null })} />
        )}
        {f.kind === 'formula' && (
          <input className="gn-prop-input mono" placeholder="e.g. 60 / craft_time" defaultValue={f.expr ?? ''} onBlur={(e) => commit({ expr: e.target.value.trim() || null })} />
        )}
      </div>
    </div>
  );
};

const TemplateRow: React.FC<{ template: EntryTemplate; onChanged: () => Promise<void> }> = ({ template, onChanged }) => {
  const [open, setOpen] = useState(false);
  const html = React.useRef<string | null>(null);
  const save = async (patch: Partial<EntryTemplate>) => { await wikiApi.upsertEntryTemplate({ ...template, ...patch }); await onChanged(); };
  const flush = () => {
    if (html.current !== null && html.current !== template.body_html) save({ body_html: html.current });
    html.current = null;
  };
  // Save edits if the dialog closes while the editor is open.
  useEffect(() => () => {
    if (html.current !== null && html.current !== template.body_html) {
      wikiApi.upsertEntryTemplate({ ...template, body_html: html.current }).catch(console.warn);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="gn-template-row">
      <div className="gn-field-main">
        <input className="gn-prop-input" defaultValue={template.name} onBlur={(e) => e.target.value !== template.name && save({ name: e.target.value })} />
        <button className="gn-secondary-btn" onClick={() => { if (open) flush(); setOpen((o) => !o); }}>{open ? 'Done' : 'Edit text'}</button>
        <button className="gn-icon-btn" title="Remove template" onClick={() => save({ archived_at: new Date().toISOString() })}><Trash2 size={13} /></button>
      </div>
      {open && <RichBody html={template.body_html} placeholder="Headings and prompts every new entry starts with…" onChange={(h) => { html.current = h; }} />}
    </div>
  );
};
