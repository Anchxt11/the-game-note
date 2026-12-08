import React, { useMemo, useState } from 'react';
import { Database, Plus, X, ArrowUpRight, ChevronLeft, ChevronRight, Trash2, AlertTriangle, Link2 } from 'lucide-react';
import type { Element } from '../../types';
import { useSim } from '../../sim/SimContext';
import { validateName, parse, renameIdentifier } from '../../sim/expr';
import {
  CollectionContent, CollectionField, CollectionRow, FieldType, FIELD_TYPE_LABELS, newId,
} from '../../sim/model';
import { CommitInput, FormulaInput, stopDrag } from './simUi';
import { CellEditor, CellView, FIELD_GLYPH } from './collectionCells';

interface Props {
  el: Element;
  isEditing: boolean;
  onSetEditingElement: (id: string | null) => void;
}

export const CollectionCard: React.FC<Props> = ({ el, isEditing, onSetEditingElement }) => {
  const { registry, updateContent, createRecordCard, renameReferences } = useSim();
  const c = el.content as CollectionContent;
  const fields = c.fields || [];
  const rows = c.rows || [];
  const save = (patch: Partial<CollectionContent>) => updateContent(el.id, { ...el.content, ...patch });

  const [openField, setOpenField] = useState<string | null>(null);
  const [focusTarget, setFocusTarget] = useState<{ row: string; field: string } | null>(null);

  const nameProblem = registry.nameProblems.get(el.id) || validateName(c.name || '');
  const usedBy = useMemo(() => (nameProblem ? [] : registry.usedBy(c.name)), [registry, c.name, nameProblem]);

  const setCell = (rowId: string, fieldId: string, value: any) => {
    save({ rows: rows.map((r) => (r.id === rowId ? { ...r, values: { ...r.values, [fieldId]: value } } : r)) });
  };

  const addRow = () => {
    const row: CollectionRow = { id: newId(), values: {} };
    save({ rows: [...rows, row] });
    if (fields[0]) setFocusTarget({ row: row.id, field: fields[0].id });
    if (!isEditing) onSetEditingElement(el.id);
  };

  const deleteRow = (rowId: string) => save({ rows: rows.filter((r) => r.id !== rowId) });

  const addField = () => {
    const field: CollectionField = { id: newId(), name: uniqueFieldName(fields, 'Field'), type: 'number' };
    save({ fields: [...fields, field] });
    setOpenField(field.id);
    if (!isEditing) onSetEditingElement(el.id);
  };

  const updateField = (id: string, patch: Partial<CollectionField>) => {
    const old = fields.find((f) => f.id === id);
    let nextFields = fields.map((f) => (f.id === id ? { ...f, ...patch } : f));
    // Renaming a field keeps this collection's formulas pointing at it.
    if (old && patch.name !== undefined && patch.name !== old.name) {
      nextFields = nextFields.map((f) => (f.type === 'formula' && f.expr ? { ...f, expr: renameIdentifier(f.expr, old.name, patch.name!) } : f));
    }
    save({ fields: nextFields });
  };

  const deleteField = (id: string) => {
    save({
      fields: fields.filter((f) => f.id !== id),
      rows: rows.map((r) => {
        const { [id]: _removed, ...rest } = r.values || {};
        return { ...r, values: rest };
      }),
    });
    setOpenField(null);
  };

  const moveField = (id: string, dir: -1 | 1) => {
    const i = fields.findIndex((f) => f.id === id);
    const j = i + dir;
    if (i <= 0 || j <= 0 || j >= fields.length) return; // the first (name) field stays first
    const next = [...fields];
    [next[i], next[j]] = [next[j], next[i]];
    save({ fields: next });
  };

  const commitName = (raw: string) => {
    const next = raw.trim();
    if (next === c.name) return;
    const oldName = c.name;
    const oldWasMine = Boolean(oldName) && registry.get(oldName)?.el.id === el.id;
    save({ name: next });
    if (oldWasMine && !validateName(next) && registry.isNameFree(next, el.id)) renameReferences(oldName, next, el.id);
  };

  const editingField = fields.find((f) => f.id === openField) || null;
  const recordAt = { x: el.x + (el.width || 420) + 40, y: el.y };

  return (
    <div className={`gn-sim-card gn-coll-card ${isEditing ? 'editing' : ''}`}>
      <div className="gn-sim-head">
        <span className="gn-sim-badge coll" aria-hidden><Database size={13} /></span>
        {isEditing ? (
          <div {...stopDrag} style={{ flex: '0 1 200px', minWidth: 0 }}>
            <CommitInput value={c.name || ''} onCommit={commitName} invalid={Boolean(nameProblem)} className="mono compact" ariaLabel="Collection name" />
          </div>
        ) : (
          <span className={`gn-sim-name mono ${nameProblem ? 'bad' : ''}`} title={nameProblem || `Use in formulas, e.g. ${c.name}["${rows[0] ? registry.rowName(el.id, rows[0].id) : 'Row'}"].${fields[1]?.name ? fields[1].name.toLowerCase().replace(/[^a-z0-9]+/g, '_') : 'field'}`}>
            {c.name || 'unnamed'}
          </span>
        )}
        {nameProblem && <AlertTriangle size={13} className="gn-sim-warn-icon" aria-label={nameProblem} />}
        <span className="gn-sim-head-meta">{rows.length} {rows.length === 1 ? 'row' : 'rows'}</span>
        <span style={{ flex: 1 }} />
        <button type="button" className="gn-sim-btn ghost small" onClick={addField} {...stopDrag} title="Add a field (column)">
          <Plus size={13} /> Field
        </button>
        {isEditing && (
          <button type="button" className="gn-sim-btn primary small" onClick={() => { setOpenField(null); onSetEditingElement(null); }} {...stopDrag}>Done</button>
        )}
      </div>
      {isEditing && nameProblem && <div className="gn-sim-field-error" style={{ margin: '0 0 6px' }}>{nameProblem}</div>}

      {isEditing && editingField && (
        <FieldSettings
          key={editingField.id}
          field={editingField}
          index={fields.indexOf(editingField)}
          fieldCount={fields.length}
          collectionId={el.id}
          siblingFields={fields}
          onChange={(patch) => updateField(editingField.id, patch)}
          onDelete={() => deleteField(editingField.id)}
          onMove={(d) => moveField(editingField.id, d)}
          onClose={() => setOpenField(null)}
        />
      )}

      <div className="gn-coll-scroll">
        <table className="gn-coll-table">
          <thead>
            <tr>
              {fields.map((f, i) => (
                <th
                  key={f.id}
                  className={`${i === 0 ? 'primary' : ''} ${openField === f.id ? 'open' : ''} type-${f.type}`}
                  onClick={(e) => {
                    if (!isEditing) return;
                    e.stopPropagation();
                    setOpenField(openField === f.id ? null : f.id);
                  }}
                  onDoubleClick={() => setOpenField(f.id)}
                  title={isEditing ? 'Field settings' : `${FIELD_TYPE_LABELS[f.type]}${f.type === 'formula' && f.expr ? ` = ${f.expr}` : ''}`}
                >
                  <span className="gn-coll-glyph">{FIELD_GLYPH[f.type]}</span>
                  <span className="gn-coll-th-name">{f.name}</span>
                </th>
              ))}
              <th className="gn-coll-actions-col" aria-label="Row actions" />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                {fields.map((f, i) => (
                  <td
                    key={f.id}
                    className={`${i === 0 ? 'primary' : ''} type-${f.type}`}
                    onDoubleClick={() => { if (!isEditing) setFocusTarget({ row: r.id, field: f.id }); }}
                  >
                    {isEditing ? (
                      <CellEditor
                        registry={registry}
                        collection={el}
                        row={r}
                        field={f}
                        onChange={(v) => setCell(r.id, f.id, v)}
                        autoFocus={focusTarget?.row === r.id && focusTarget?.field === f.id}
                      />
                    ) : (
                      <CellView registry={registry} collection={el} row={r} field={f} />
                    )}
                  </td>
                ))}
                <td className="gn-coll-actions-col">
                  <div className="gn-coll-row-actions" {...stopDrag}>
                    <button type="button" className="gn-coll-icon-btn" title="Place this row on the board as a card" onClick={() => createRecordCard(el.id, r.id, recordAt)}>
                      <ArrowUpRight size={13} />
                    </button>
                    {isEditing && (
                      <button type="button" className="gn-coll-icon-btn danger" title="Delete row" onClick={() => deleteRow(r.id)}>
                        <X size={13} />
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && <div className="gn-coll-empty">No rows yet.</div>}
      </div>

      <button type="button" className="gn-coll-add-row" onClick={addRow} {...stopDrag}>
        <Plus size={13} /> Add row
      </button>

      {!isEditing && usedBy.length > 0 && (
        <div className="gn-sim-usedby" title={usedBy.map((u) => u.content.name).join(', ')}>
          <Link2 size={11} />
          <span>Used by {usedBy.length === 1 ? String(usedBy[0].content.name) : `${usedBy.length} items`}</span>
        </div>
      )}
    </div>
  );
};

const uniqueFieldName = (fields: CollectionField[], base: string) => {
  const taken = new Set(fields.map((f) => f.name.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base} ${i}`.toLowerCase())) return `${base} ${i}`;
};

const FieldSettings: React.FC<{
  field: CollectionField;
  index: number;
  fieldCount: number;
  collectionId: string;
  siblingFields: CollectionField[];
  onChange: (patch: Partial<CollectionField>) => void;
  onDelete: () => void;
  onMove: (dir: -1 | 1) => void;
  onClose: () => void;
}> = ({ field, index, fieldCount, collectionId, siblingFields, onChange, onDelete, onMove, onClose }) => {
  const { registry } = useSim();
  const isPrimary = index === 0;
  const [confirmDelete, setConfirmDelete] = useState(false);
  const collections = registry.list('collection');
  const nameClash = siblingFields.some((f) => f.id !== field.id && f.name.trim().toLowerCase() === field.name.trim().toLowerCase());

  let formulaError: string | null = null;
  if (field.type === 'formula' && field.expr?.trim()) {
    try { parse(field.expr); } catch (e) { formulaError = (e as Error).message; }
  }
  const fieldNames = siblingFields.filter((f) => f.id !== field.id).map((f) => ({ name: f.name, kind: 'field' }));

  return (
    <div className="gn-coll-field-panel" {...stopDrag}>
      <div className="gn-sim-grid2">
        <div>
          <label className="gn-sim-label">Field name</label>
          <CommitInput value={field.name} onCommit={(v) => v.trim() && onChange({ name: v.trim() })} invalid={nameClash} ariaLabel="Field name" autoFocus selectOnFocus />
        </div>
        <div>
          <label className="gn-sim-label">Type</label>
          <select
            className="gn-sim-select"
            value={field.type}
            disabled={isPrimary}
            title={isPrimary ? 'The first field is each row\'s name' : undefined}
            onChange={(e) => {
              const type = e.target.value as FieldType;
              const patch: Partial<CollectionField> = { type };
              if (type === 'select' && !field.options?.length) patch.options = ['Option A', 'Option B'];
              if (type === 'link' && !field.target) patch.target = collections.find((x) => x.id !== collectionId)?.id || collectionId;
              if (type === 'formula' && !field.expr) patch.expr = '';
              onChange(patch);
            }}
            aria-label="Field type"
          >
            {(Object.keys(FIELD_TYPE_LABELS) as FieldType[]).map((t) => <option key={t} value={t}>{FIELD_TYPE_LABELS[t]}</option>)}
          </select>
        </div>
      </div>
      {nameClash && <div className="gn-sim-field-error">Another field already has this name.</div>}
      {isPrimary && <div className="gn-sim-hint">The first field names each row — formulas find rows by it.</div>}

      {field.type === 'select' && (
        <>
          <label className="gn-sim-label">Choices (comma separated)</label>
          <CommitInput
            value={(field.options || []).join(', ')}
            onCommit={(v) => onChange({ options: v.split(',').map((s) => s.trim()).filter(Boolean) })}
            ariaLabel="Choices"
          />
        </>
      )}

      {field.type === 'link' && (
        <div className="gn-sim-grid2">
          <div>
            <label className="gn-sim-label">Links to</label>
            <select className="gn-sim-select" value={field.target || ''} onChange={(e) => onChange({ target: e.target.value || null })} aria-label="Target collection">
              <option value="">Choose…</option>
              {collections.map((x) => <option key={x.id} value={x.id}>{String(x.content.name)}{x.id === collectionId ? ' (this one)' : ''}</option>)}
            </select>
          </div>
          <label className="gn-sim-check" style={{ alignSelf: 'end' }}>
            <input type="checkbox" checked={Boolean(field.multi)} onChange={(e) => onChange({ multi: e.target.checked })} />
            <span>Several, each with a quantity</span>
          </label>
        </div>
      )}

      {field.type === 'formula' && (
        <>
          <label className="gn-sim-label">Formula for every row</label>
          <FormulaInput
            value={field.expr || ''}
            onCommit={(v) => onChange({ expr: v })}
            placeholder="e.g. cost * markup"
            extraNames={fieldNames}
            invalid={Boolean(formulaError)}
            autoFocus={!field.expr}
            ariaLabel="Field formula"
          />
          {formulaError && <div className="gn-sim-field-error">{formulaError}</div>}
          <div className="gn-sim-hint">
            Use this row's fields by name (<span className="mono">[Sell Price]</span> if it has spaces) plus any variable or curve.
            For quantities in a link field: <span className="mono">LINKSUM(inputs, "cost")</span>.
          </div>
        </>
      )}

      <div className="gn-sim-form-footer">
        <div style={{ display: 'flex', gap: 4 }}>
          <button type="button" className="gn-sim-btn ghost small" disabled={isPrimary || index <= 1} onClick={() => onMove(-1)} title="Move left" aria-label="Move left"><ChevronLeft size={14} /></button>
          <button type="button" className="gn-sim-btn ghost small" disabled={isPrimary || index >= fieldCount - 1} onClick={() => onMove(1)} title="Move right" aria-label="Move right"><ChevronRight size={14} /></button>
          {!isPrimary && (
            <button
              type="button"
              className={`gn-sim-btn small ${confirmDelete ? 'danger' : 'ghost'}`}
              onClick={() => (confirmDelete ? onDelete() : setConfirmDelete(true))}
              onBlur={() => setConfirmDelete(false)}
            >
              <Trash2 size={13} /> {confirmDelete ? 'Delete field and its values?' : 'Delete'}
            </button>
          )}
        </div>
        <button type="button" className="gn-sim-btn secondary small" onClick={onClose}>Close</button>
      </div>
    </div>
  );
};
