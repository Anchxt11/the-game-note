import React, { useMemo, useRef, useState } from 'react';
import { X, Plus, Check } from 'lucide-react';
import { useSim } from '../sim/SimContext';
import { useWiki } from './WikiContext';
import type { EntryField, EntryWithValues } from './types';
import { WikiIcon, evaluateEntryFormula, refItems, valueOf } from './wikiUtils';

interface Props {
  data: EntryWithValues;
  field: EntryField;
  fields: EntryField[];
}

/** Edits one property of an entry, by kind. */
export const PropertyEditor: React.FC<Props> = ({ data, field, fields }) => {
  const wiki = useWiki();
  const { registry } = useSim();
  const raw = valueOf(data, field.id);
  const set = (v: unknown) => wiki.setValue(data.entry.id, field.id, v);
  const titleOf = (id: string) => wiki.entries.get(id)?.entry.title;

  switch (field.kind) {
    case 'number':
      return (
        <div className="gn-prop-row-inline">
          <NumberInput value={typeof raw === 'number' ? raw : raw == null ? null : Number(raw)} onChange={set} />
          {field.unit && <span className="gn-prop-unit">{field.unit}</span>}
        </div>
      );
    case 'bool':
      return (
        <button className={`gn-prop-toggle ${raw ? 'on' : ''}`} onClick={() => set(!raw)}>
          {raw ? <><Check size={12} /> Yes</> : 'No'}
        </button>
      );
    case 'select': {
      const choices = field.options?.choices ?? [];
      return (
        <select className="gn-prop-input" value={typeof raw === 'string' ? raw : ''} onChange={(e) => set(e.target.value || null)}>
          <option value="">—</option>
          {choices.map((c) => <option key={c} value={c}>{c}</option>)}
          {typeof raw === 'string' && raw && !choices.includes(raw) && <option value={raw}>{raw}</option>}
        </select>
      );
    }
    case 'multi_select': {
      const choices = field.options?.choices ?? [];
      const cur: string[] = Array.isArray(raw) ? (raw as string[]) : [];
      return (
        <div className="gn-prop-chips">
          {choices.map((c) => (
            <button
              key={c}
              className={`gn-chip ${cur.includes(c) ? 'on' : ''}`}
              onClick={() => set(cur.includes(c) ? cur.filter((x) => x !== c) : [...cur, c])}
            >{c}</button>
          ))}
        </div>
      );
    }
    case 'date':
      return <input type="date" className="gn-prop-input" value={typeof raw === 'string' ? raw : ''} onChange={(e) => set(e.target.value || null)} />;
    case 'url':
    case 'image':
      return (
        <div className="gn-prop-col">
          <TextInput value={typeof raw === 'string' ? raw : ''} placeholder={field.kind === 'image' ? 'Image URL' : 'https://…'} onCommit={set} />
          {field.kind === 'image' && typeof raw === 'string' && raw && <img className="gn-prop-image" src={raw} alt="" />}
        </div>
      );
    case 'long_text':
      return <TextArea value={typeof raw === 'string' ? raw : ''} onCommit={set} />;
    case 'formula': {
      const r = evaluateEntryFormula(data, field, fields, registry, titleOf);
      return (
        <div className={`gn-prop-formula ${r.ok || r.missing ? '' : 'error'}`} title={`= ${field.expr ?? ''}`}>
          <span className="mono">{r.ok ? r.text : r.missing ? <span className="gn-muted">needs {r.missing}</span> : r.text || '—'}</span>
          {r.ok && field.unit && <span className="gn-prop-unit">{field.unit}</span>}
          <span className="gn-prop-expr mono">= {field.expr}</span>
        </div>
      );
    }
    case 'checklist': {
      const list: { text: string; done: boolean }[] = Array.isArray(raw) ? (raw as any) : [];
      return (
        <div className="gn-prop-col">
          {list.map((item, i) => (
            <div key={i} className="gn-prop-check">
              <input type="checkbox" checked={item.done} onChange={() => set(list.map((x, j) => (j === i ? { ...x, done: !x.done } : x)))} />
              <TextInput value={item.text} onCommit={(t) => set(list.map((x, j) => (j === i ? { ...x, text: String(t ?? '') } : x)))} />
              <button className="gn-icon-btn" onClick={() => set(list.filter((_, j) => j !== i))}><X size={12} /></button>
            </div>
          ))}
          <button className="gn-link-btn" onClick={() => set([...list, { text: '', done: false }])}><Plus size={12} /> Add item</button>
        </div>
      );
    }
    case 'ref':
      return <RefEditor data={data} field={field} raw={raw} onChange={set} />;
    default:
      return <TextInput value={raw == null ? '' : String(raw)} onCommit={set} />;
  }
};

const NumberInput: React.FC<{ value: number | null; onChange: (v: number | null) => void }> = ({ value, onChange }) => {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const t = draft.trim();
    onChange(t === '' ? null : Number.isFinite(Number(t)) ? Number(t) : value);
    setDraft(null);
  };
  return (
    <input
      className="gn-prop-input mono"
      inputMode="decimal"
      value={draft ?? (value == null || Number.isNaN(value) ? '' : String(value))}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
    />
  );
};

export const TextInput: React.FC<{ value: string; placeholder?: string; className?: string; onCommit: (v: string | null) => void }> = ({ value, placeholder, className, onCommit }) => {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft !== null && draft !== value) onCommit(draft === '' ? null : draft);
    setDraft(null);
  };
  return (
    <input
      className={className || 'gn-prop-input'}
      value={draft ?? value}
      placeholder={placeholder}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
    />
  );
};

const TextArea: React.FC<{ value: string; onCommit: (v: string | null) => void }> = ({ value, onCommit }) => {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <textarea
      className="gn-prop-input gn-prop-textarea"
      rows={3}
      value={draft ?? value}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => { if (draft !== null && draft !== value) onCommit(draft === '' ? null : draft); setDraft(null); }}
    />
  );
};

/** Picks entries for a reference property, with quantities when the field asks for them. */
const RefEditor: React.FC<{ data: EntryWithValues; field: EntryField; raw: unknown; onChange: (v: unknown) => void }> = ({ data, field, raw, onChange }) => {
  const wiki = useWiki();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const multi = Boolean(field.options?.multi);
  const qty = Boolean(field.options?.qty);
  const items = refItems(raw);

  const targetIds = useMemo(() => {
    if (!field.target_type_id) return null;
    const ids = new Set([field.target_type_id]);
    wiki.schema?.types.forEach((t) => { if (t.parent_type_id === field.target_type_id) ids.add(t.id); });
    return ids;
  }, [field.target_type_id, wiki.schema]);

  const candidates = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list: { id: string; title: string; icon: string | null | undefined; color: string | null | undefined }[] = [];
    wiki.entries.forEach((e) => {
      if (e.entry.id === data.entry.id) return;
      if (targetIds && !(e.entry.type_id && targetIds.has(e.entry.type_id))) return;
      if (items.some((i) => i.id === e.entry.id)) return;
      const hay = [e.entry.title, ...e.entry.aliases].join(' ').toLowerCase();
      if (q && !hay.includes(q)) return;
      const t = wiki.getType(e.entry.type_id);
      list.push({ id: e.entry.id, title: e.entry.title, icon: e.entry.icon || t?.icon, color: t?.color });
    });
    return list.sort((a, b) => a.title.localeCompare(b.title)).slice(0, 30);
  }, [wiki.entries, query, targetIds, items, data.entry.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const write = (next: { id: string; qty: number }[]) => {
    if (qty) onChange(next);
    else if (multi) onChange(next.map((i) => i.id));
    else onChange(next[0]?.id ?? null);
  };
  const add = (id: string) => {
    write(multi ? [...items, { id, qty: 1 }] : [{ id, qty: 1 }]);
    setQuery('');
    setOpen(multi);
  };
  const createAndAdd = async () => {
    const title = query.trim();
    if (!title || !wiki.gameBoardId) return;
    const created = await wiki.createEntry({ gameBoardId: wiki.gameBoardId, typeId: field.target_type_id, templateId: null, title });
    add(created.entry.id);
  };
  const exact = candidates.some((c) => c.title.toLowerCase() === query.trim().toLowerCase());
  const targetName = wiki.getType(field.target_type_id)?.name;

  return (
    <div className="gn-ref">
      {items.map((it, idx) => {
        const e = wiki.entries.get(it.id);
        const t = wiki.getType(e?.entry.type_id);
        return (
          <div key={`${it.id}-${idx}`} className="gn-ref-item">
            {qty && (
              <input
                className="gn-ref-qty mono"
                inputMode="decimal"
                value={String(it.qty)}
                onChange={(ev) => write(items.map((x, j) => (j === idx ? { ...x, qty: Number(ev.target.value) || 0 } : x)))}
              />
            )}
            {qty && <span className="gn-ref-times">×</span>}
            <button className="gn-ref-chip" style={{ ['--gn-entry-color' as any]: t?.color || '#8a8f98' }} onClick={() => e && wiki.openEntry(it.id)}>
              <WikiIcon name={e?.entry.icon || t?.icon} size={11} />
              <span>{e?.entry.title ?? 'Missing entry'}</span>
            </button>
            <button className="gn-icon-btn" title="Remove" onClick={() => write(items.filter((_, j) => j !== idx))}><X size={12} /></button>
          </div>
        );
      })}
      {(multi || items.length === 0) && (
        <div className="gn-ref-add">
          <input
            ref={inputRef}
            className="gn-prop-input"
            placeholder={`Add ${targetName ? targetName.toLowerCase() : 'entry'}…`}
            value={query}
            onFocus={() => setOpen(true)}
            onBlur={() => setTimeout(() => setOpen(false), 150)}
            onChange={(e) => { setQuery(e.target.value); setOpen(true); }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                if (candidates[0]) add(candidates[0].id);
                else createAndAdd();
              }
            }}
          />
          {open && (candidates.length > 0 || query.trim()) && (
            <div className="gn-ref-menu">
              {candidates.map((c) => (
                <button key={c.id} className="gn-ref-option" onMouseDown={(e) => { e.preventDefault(); add(c.id); }}>
                  <span className="gn-entry-badge" style={{ background: c.color || '#8a8f98' }}><WikiIcon name={c.icon} size={11} color="#fff" /></span>
                  {c.title}
                </button>
              ))}
              {query.trim() && !exact && (
                <button className="gn-ref-option create" onMouseDown={(e) => { e.preventDefault(); createAndAdd(); }}>
                  <Plus size={12} /> Create “{query.trim()}”{targetName ? ` as ${targetName}` : ''}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
