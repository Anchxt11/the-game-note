import React from 'react';
import { Check, X, Plus } from 'lucide-react';
import type { Element } from '../../types';
import type { SimRegistry } from '../../sim/registry';
import type { CollectionContent, CollectionField, CollectionRow, LinkEntry } from '../../sim/model';
import { formatNumber } from '../../sim/expr';
import { CommitInput, stopDrag } from './simUi';

export const FIELD_GLYPH: Record<string, string> = {
  text: 'Aa',
  number: '#',
  bool: '✓',
  select: '▾',
  link: '↗',
  formula: 'ƒ',
};

/** Rows of the collection a link field points to, for pickers. */
export const targetRows = (registry: SimRegistry, field: CollectionField): { id: string; name: string }[] => {
  if (!field.target) return [];
  const target = registry.getById(field.target);
  if (!target || target.element_type !== 'collection') return [];
  return ((target.content as CollectionContent).rows || []).map((r) => ({ id: r.id, name: registry.rowName(target.id, r.id) }));
};

const numberFromInput = (v: string): number | string => {
  const t = v.trim();
  if (t === '') return '';
  const n = Number(t.replace(/,/g, ''));
  return Number.isNaN(n) ? v : n;
};

/** Read-only rendering of one field of one row. */
export const CellView: React.FC<{ registry: SimRegistry; collection: Element; row: CollectionRow; field: CollectionField }> = ({ registry, collection, row, field }) => {
  if (field.type === 'formula') {
    const res = registry.formulaCell(collection, row, field);
    if (!res.ok) return <span className={`gn-coll-err ${res.code === '#EMPTY' ? 'empty' : ''}`} title={res.error}>{res.code === '#EMPTY' ? '—' : res.code}</span>;
    return <span className="gn-coll-num">{registry.format(res.value)}</span>;
  }
  const raw = row.values?.[field.id];
  if (field.type === 'bool') return raw ? <Check size={14} className="gn-coll-check" aria-label="Yes" /> : <span className="gn-coll-muted" aria-label="No">–</span>;
  if (field.type === 'number') {
    if (raw === '' || raw === undefined || raw === null) return <span className="gn-coll-muted">—</span>;
    const n = typeof raw === 'number' ? raw : Number(String(raw).replace(/,/g, ''));
    return Number.isNaN(n)
      ? <span className="gn-coll-err" title={`"${raw}" is not a number`}>{String(raw)}</span>
      : <span className="gn-coll-num">{formatNumber(n)}</span>;
  }
  if (field.type === 'link') {
    if (!field.target) return <span className="gn-coll-muted">Pick a collection</span>;
    let text = '';
    try { text = registry.format(registry.fieldValue(collection, row, field)); } catch { text = '?'; }
    return text ? <span className="gn-coll-link">{text}</span> : <span className="gn-coll-muted">—</span>;
  }
  const s = raw === undefined || raw === null ? '' : String(raw);
  if (field.type === 'select' && s) return <span className="gn-coll-tag">{s}</span>;
  return s ? <span>{s}</span> : <span className="gn-coll-muted">—</span>;
};

/** Editable control for one field of one row. Calls `onChange` with the stored value. */
export const CellEditor: React.FC<{
  registry: SimRegistry;
  collection: Element;
  row: CollectionRow;
  field: CollectionField;
  onChange: (value: any) => void;
  autoFocus?: boolean;
}> = ({ registry, collection, row, field, onChange, autoFocus }) => {
  const raw = row.values?.[field.id];
  switch (field.type) {
    case 'formula':
      return <div className="gn-coll-readonly" title="Calculated by the field's formula"><CellView registry={registry} collection={collection} row={row} field={field} /></div>;
    case 'bool':
      return (
        <label className="gn-coll-bool" {...stopDrag}>
          <input type="checkbox" checked={Boolean(raw)} autoFocus={autoFocus} onChange={(e) => onChange(e.target.checked)} aria-label={field.name} />
        </label>
      );
    case 'select':
      return (
        <select className="gn-sim-select compact" value={raw ?? ''} autoFocus={autoFocus} onChange={(e) => onChange(e.target.value)} aria-label={field.name} {...stopDrag}>
          <option value="">—</option>
          {(field.options || []).map((o) => <option key={o} value={o}>{o}</option>)}
          {raw && !(field.options || []).includes(raw) && <option value={raw}>{raw}</option>}
        </select>
      );
    case 'link': {
      if (!field.target) return <span className="gn-coll-muted">Pick a collection in the field settings</span>;
      const options = targetRows(registry, field);
      if (!field.multi) {
        return (
          <select className="gn-sim-select compact" value={typeof raw === 'string' ? raw : ''} autoFocus={autoFocus} onChange={(e) => onChange(e.target.value || null)} aria-label={field.name} {...stopDrag}>
            <option value="">—</option>
            {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
        );
      }
      const items: LinkEntry[] = Array.isArray(raw) ? raw : [];
      const setItems = (next: LinkEntry[]) => onChange(next);
      const unused = options.filter((o) => !items.some((it) => it.row === o.id));
      return (
        <div className="gn-coll-links" {...stopDrag}>
          {items.map((it, i) => (
            <span key={`${it.row}-${i}`} className="gn-coll-link-chip">
              <CommitInput
                className="gn-coll-qty"
                value={String(it.qty ?? 1)}
                onCommit={(v) => {
                  const q = Number(v);
                  setItems(items.map((x, j) => (j === i ? { ...x, qty: Number.isFinite(q) ? q : 1 } : x)));
                }}
                ariaLabel="Quantity"
                selectOnFocus
              />
              <span className="gn-coll-link-x">×</span>
              <span className="gn-coll-link-name">{options.find((o) => o.id === it.row)?.name ?? 'Deleted row'}</span>
              <button type="button" className="gn-coll-icon-btn" onClick={() => setItems(items.filter((_, j) => j !== i))} aria-label="Remove">
                <X size={11} />
              </button>
            </span>
          ))}
          {unused.length > 0 && (
            <span className="gn-coll-link-add">
              <Plus size={11} />
              <select
                value=""
                autoFocus={autoFocus}
                onChange={(e) => { if (e.target.value) setItems([...items, { row: e.target.value, qty: 1 }]); }}
                aria-label={`Add to ${field.name}`}
              >
                <option value="">Add…</option>
                {unused.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
              </select>
            </span>
          )}
        </div>
      );
    }
    case 'number':
      return (
        <CommitInput
          className="gn-coll-input num"
          value={raw === undefined || raw === null ? '' : String(raw)}
          onCommit={(v) => onChange(numberFromInput(v))}
          autoFocus={autoFocus}
          ariaLabel={field.name}
          selectOnFocus
        />
      );
    default:
      return (
        <CommitInput
          className="gn-coll-input"
          value={raw === undefined || raw === null ? '' : String(raw)}
          onCommit={(v) => onChange(v)}
          autoFocus={autoFocus}
          ariaLabel={field.name}
          selectOnFocus
        />
      );
  }
};
