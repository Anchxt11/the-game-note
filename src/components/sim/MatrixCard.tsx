import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Grid3x3, AlertTriangle, Plus, Trash2, X, RotateCcw } from 'lucide-react';
import type { Element } from '../../types';
import { isTouchPrimary } from '../../utils/platform';
import { useSim } from '../../sim/SimContext';
import { validateName } from '../../sim/expr';
import { newId, type MatrixAxisItem, type MatrixContent, type MatrixMeasure } from '../../sim/model';
import { computeMatrix, formatMeasure, overrideKey } from '../../sim/runs';
import { CommitInput, FormulaInput, stopDrag, stopMouseDrag } from './simUi';
import { SimPanel } from './SimPanel';

interface Props {
  el: Element;
  isEditing: boolean;
  onContentChange: (id: string, content: any) => void;
  onSetEditingElement: (id: string | null) => void;
}

/** Loss → red, profit → teal. Mixed signs centre on zero; one sign scales low → high. */
export const heatColor = (v: number, min: number, max: number): string | undefined => {
  if (!Number.isFinite(v)) return undefined;
  if (min < 0 && max > 0) {
    const t = v < 0 ? Math.min(1, v / min) : Math.min(1, v / max);
    return v < 0 ? `rgba(230, 107, 107, ${0.12 + 0.5 * t})` : `rgba(14, 165, 151, ${0.12 + 0.5 * t})`;
  }
  const t = max === min ? 1 : (v - min) / (max - min);
  if (max <= 0) return `rgba(230, 107, 107, ${0.12 + 0.5 * (1 - t)})`;
  return `rgba(14, 165, 151, ${0.08 + 0.52 * t})`;
};

const splitParams = (raw: string) => raw.split(',').map((s) => s.trim()).filter(Boolean);

export const MatrixCard: React.FC<Props> = ({ el, isEditing, onContentChange, onSetEditingElement }) => {
  const { registry, renameReferences } = useSim();
  const c = el.content as MatrixContent;
  const save = (patch: Partial<MatrixContent>) => onContentChange(el.id, { ...el.content, ...patch });
  const closePanel = useCallback(() => onSetEditingElement(null), [onSetEditingElement]);
  const nameProblem = registry.nameProblems.get(el.id) || validateName(c.name || '');
  const rows = c.rows || [];
  const cols = c.cols || [];
  const measures = c.measures || [];
  const shownMeasure = measures.find((m) => m.id === c.shown) || measures[0];
  const [picked, setPicked] = useState<{ r: string; c: string } | null>(null);
  // The picked cell belongs to the open panel.
  useEffect(() => { if (!isEditing) setPicked(null); }, [isEditing]);

  const { cells, axisErrors } = useMemo(() => computeMatrix(registry, c), [registry, c]);

  const range = useMemo(() => {
    let min = Infinity;
    let max = -Infinity;
    if (shownMeasure) cells.forEach((row) => row.forEach((cell) => {
      const r = cell.values[shownMeasure.id];
      if (r?.ok && typeof r.value === 'number' && Number.isFinite(r.value)) { min = Math.min(min, r.value); max = Math.max(max, r.value); }
    }));
    return { min, max };
  }, [cells, shownMeasure]);

  const commitName = (raw: string) => {
    const next = raw.trim();
    if (next === c.name) return;
    const oldName = c.name;
    const oldWasMine = Boolean(oldName) && registry.get(oldName)?.el.id === el.id;
    save({ name: next });
    if (oldWasMine && !validateName(next) && registry.isNameFree(next, el.id)) renameReferences(oldName, next, el.id);
  };

  const pickedRow = picked ? rows.findIndex((r) => r.id === picked.r) : -1;
  const pickedCol = picked ? cols.findIndex((x) => x.id === picked.c) : -1;
  const pickedCell = pickedRow >= 0 && pickedCol >= 0 ? cells[pickedRow]?.[pickedCol] : undefined;

  const setOverride = (rowId: string, colId: string, measureId: string, src: string) => {
    const next = { ...(c.overrides || {}) };
    const k = overrideKey(rowId, colId, measureId);
    if (src.trim()) next[k] = src; else delete next[k];
    save({ overrides: next });
  };

  // ---- axis editing ----
  const axisEditor = (which: 'rows' | 'cols') => {
    const items = which === 'rows' ? rows : cols;
    const params = (which === 'rows' ? c.row_params : c.col_params) || [];
    const label = which === 'rows' ? (c.row_label || 'Row') : (c.col_label || 'Column');
    const setItems = (next: MatrixAxisItem[]) => save(which === 'rows' ? { rows: next } : { cols: next });
    const setItem = (id: string, patch: Partial<MatrixAxisItem>) => setItems(items.map((it) => (it.id === id ? { ...it, ...patch } : it)));
    return (
      <div className="gn-mx-axis">
        <div className="gn-mx-axis-grid" style={{ gridTemplateColumns: `minmax(70px, 1fr) repeat(${params.length}, minmax(60px, 1fr)) 26px` }}>
          <span className="gn-run-formula-label">{label}</span>
          {params.map((p) => <span key={p} className="gn-run-formula-label mono">{p}</span>)}
          <span />
          {items.map((it) => (
            <React.Fragment key={it.id}>
              <CommitInput value={it.label} onCommit={(v) => setItem(it.id, { label: v })} ariaLabel={`${label} name`} />
              {params.map((p) => (
                <FormulaInput
                  key={p}
                  value={it.values?.[p] || ''}
                  onCommit={(v) => setItem(it.id, { values: { ...it.values, [p]: v } })}
                  ariaLabel={`${p} for ${it.label}`}
                />
              ))}
              <button type="button" className="gn-coll-icon-btn danger" title={`Remove ${it.label}`} onClick={() => setItems(items.filter((x) => x.id !== it.id))}><Trash2 size={13} /></button>
            </React.Fragment>
          ))}
        </div>
        <button
          type="button"
          className="gn-sim-btn secondary small"
          onClick={() => setItems([...items, { id: newId(), label: `${label} ${items.length + 1}`, values: {} }])}
        ><Plus size={13} /> {label}</button>
      </div>
    );
  };

  const localNames = useMemo(() => [
    ...(c.row_params || []).map((p) => ({ name: p, kind: 'row value' })),
    ...(c.col_params || []).map((p) => ({ name: p, kind: 'column value' })),
    ...measures.filter((m) => m.name.trim()).map((m) => ({ name: m.name, kind: 'measure' })),
    { name: 'row_index', kind: 'number' },
    { name: 'col_index', kind: 'number' },
  ], [c.row_params, c.col_params, measures]);

  const setMeasure = (id: string, patch: Partial<MatrixMeasure>) => save({ measures: measures.map((m) => (m.id === id ? { ...m, ...patch } : m)) });

  const cellSection = pickedCell && pickedRow >= 0 && pickedCol >= 0 ? (
        <div className="gn-mx-detail">
          <div className="gn-mx-detail-head">
            <strong>{rows[pickedRow].label} · {cols[pickedCol].label}</strong>
            <button type="button" className="gn-coll-icon-btn" title="Back to the settings" onClick={() => setPicked(null)}><X size={13} /></button>
          </div>
          <div className="gn-sim-hint">Type a value to set it by hand. Leave it empty to use the formula.</div>
          {measures.map((m) => {
            const res = pickedCell.values[m.id];
            const manualSrc = c.overrides?.[overrideKey(rows[pickedRow].id, cols[pickedCol].id, m.id)] || '';
            return (
              <div key={m.id} className="gn-mx-detail-row">
                <span className="mono">{m.name}</span>
                <span className={`gn-mx-detail-val ${res && !res.ok ? 'bad' : ''}`} title={res && !res.ok ? res.error : undefined}>{formatMeasure(registry, m, res)}</span>
                <FormulaInput
                  value={manualSrc}
                  placeholder={m.expr || 'formula'}
                  onCommit={(v) => setOverride(rows[pickedRow].id, cols[pickedCol].id, m.id, v)}
                  extraNames={localNames}
                  ariaLabel={`${m.name} by hand`}
                />
                <button
                  type="button"
                  className="gn-coll-icon-btn"
                  title="Back to the formula"
                  disabled={!manualSrc}
                  onClick={() => setOverride(rows[pickedRow].id, cols[pickedCol].id, m.id, '')}
                ><RotateCcw size={12} /></button>
                {res && !res.ok && <span className="gn-mx-detail-error">{res.error}</span>}
              </div>
            );
          })}
        </div>
  ) : null;

  return (
    <div className={`gn-sim-card gn-mx-card ${isEditing ? 'editing' : ''}`}>
      <div className="gn-sim-head">
        <span className="gn-sim-badge mx" aria-hidden><Grid3x3 size={13} /></span>
        <span className={`gn-sim-name mono ${nameProblem ? 'bad' : ''}`} title={nameProblem || 'Matrix'}>{c.name || 'unnamed'}</span>
        {nameProblem && <AlertTriangle size={13} className="gn-sim-warn-icon" aria-label={nameProblem} />}
      </div>

      {measures.length > 1 && (
        <div className="gn-run-chips" {...stopDrag}>
          {measures.map((m) => (
            <button key={m.id} type="button" className={`gn-run-chip ${shownMeasure?.id === m.id ? 'on solid' : ''}`} onClick={() => save({ shown: m.id })}>
              {m.name || 'measure'}
            </button>
          ))}
        </div>
      )}

      {axisErrors.length > 0 && <div className="gn-sim-error-text">{axisErrors[0]}</div>}

      {rows.length && cols.length ? (
        <div className="gn-mx-wrap" {...stopMouseDrag}>
          <table className="gn-mx-table">
            <thead>
              <tr>
                <th className="gn-mx-corner">
                  <span>{c.row_label || 'Row'}</span>
                  <span className="gn-coll-muted"> \ {c.col_label || 'Column'}</span>
                </th>
                {cols.map((col) => <th key={col.id}>{col.label}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, ri) => (
                <tr key={row.id}>
                  <th>{row.label}</th>
                  {cols.map((col, ci) => {
                    const cell = cells[ri]?.[ci];
                    const res = shownMeasure ? cell?.values[shownMeasure.id] : undefined;
                    const num = res?.ok && typeof res.value === 'number' ? res.value : NaN;
                    const manual = shownMeasure ? cell?.manual.has(shownMeasure.id) : false;
                    const isPicked = picked?.r === row.id && picked?.c === col.id;
                    return (
                      <td
                        key={col.id}
                        className={`gn-mx-cell ${isPicked ? 'picked' : ''} ${res && !res.ok ? 'bad' : ''}`}
                        style={{ background: heatColor(num, range.min, range.max) }}
                        title={res && !res.ok ? res.error : manual ? 'Set by hand' : undefined}
                        onClick={() => {
                          setPicked(isPicked && isEditing ? null : { r: row.id, c: col.id });
                          // After the canvas has finished selecting the card on this click.
                          if (!isEditing) setTimeout(() => onSetEditingElement(el.id), 0);
                        }}
                      >
                        {formatMeasure(registry, shownMeasure, res)}
                        {manual && <span className="gn-mx-manual" aria-label="set by hand" />}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        !isEditing && <div className="gn-sim-hint">{isTouchPrimary() ? 'Double-tap' : 'Double-click'} to add {c.row_label || 'rows'} and {c.col_label || 'columns'}.</div>
      )}


      {c.description && !isEditing && <div className="gn-sim-desc">{c.description}</div>}

      {isEditing && (
        <SimPanel elId={el.id} icon={<Grid3x3 size={13} />} badge="mx" kicker="Matrix" title={c.name} onClose={closePanel}>
          {cellSection}
        <div className="gn-sim-form gn-sim-form-panel">
          <div className="gn-run-form-grid">
            <div>
              <label className="gn-sim-label">Name</label>
              <CommitInput value={c.name || ''} onCommit={commitName} invalid={Boolean(nameProblem)} className="mono" ariaLabel="Matrix name" />
            </div>
            <div>
              <label className="gn-sim-label">Rows are</label>
              <CommitInput value={c.row_label || ''} onCommit={(v) => save({ row_label: v })} placeholder="Denomination" ariaLabel="Rows are" />
            </div>
            <div>
              <label className="gn-sim-label">Columns are</label>
              <CommitInput value={c.col_label || ''} onCommit={(v) => save({ col_label: v })} placeholder="Quality" ariaLabel="Columns are" />
            </div>
          </div>
          {nameProblem && <div className="gn-sim-field-error">{nameProblem}</div>}

          <div className="gn-sim-grid2">
            <div>
              <label className="gn-sim-label">Values each {(c.row_label || 'row').toLowerCase()} sets</label>
              <CommitInput value={(c.row_params || []).join(', ')} onCommit={(v) => save({ row_params: splitParams(v) })} placeholder="face" className="mono" ariaLabel="Row values" />
            </div>
            <div>
              <label className="gn-sim-label">Values each {(c.col_label || 'column').toLowerCase()} sets</label>
              <CommitInput value={(c.col_params || []).join(', ')} onCommit={(v) => save({ col_params: splitParams(v) })} placeholder="quality, cost_factor" className="mono" ariaLabel="Column values" />
            </div>
          </div>

          <label className="gn-sim-label">{c.row_label || 'Rows'}</label>
          {axisEditor('rows')}
          <label className="gn-sim-label">{c.col_label || 'Columns'}</label>
          {axisEditor('cols')}

          <label className="gn-sim-label">Measures <span className="gn-sim-label-hint">worked out in order for every cell; each can use the values above and earlier measures</span></label>
          <div className="gn-mx-measures">
            {measures.map((m) => (
              <div key={m.id} className="gn-mx-measure">
                <CommitInput value={m.name} onCommit={(v) => setMeasure(m.id, { name: v.trim() })} className="mono" invalid={Boolean(validateName(m.name))} ariaLabel="Measure name" />
                <span className="gn-run-formula-label">=</span>
                <FormulaInput value={m.expr} onCommit={(v) => setMeasure(m.id, { expr: v })} extraNames={localNames} ariaLabel={`${m.name} formula`} />
                <select className="gn-sim-select compact" value={m.format || 'number'} onChange={(e) => setMeasure(m.id, { format: e.target.value as MatrixMeasure['format'] })} aria-label="Format">
                  <option value="number">123</option>
                  <option value="money">1,234</option>
                  <option value="percent">%</option>
                </select>
                <button type="button" className="gn-coll-icon-btn danger" title="Remove measure" onClick={() => save({ measures: measures.filter((x) => x.id !== m.id) })}><Trash2 size={13} /></button>
              </div>
            ))}
          </div>
          <div className="gn-run-add">
            <button type="button" className="gn-sim-btn secondary small" onClick={() => save({ measures: [...measures, { id: newId(), name: `measure_${measures.length + 1}`, expr: '0' }] })}><Plus size={13} /> Measure</button>
          </div>

          <label className="gn-sim-label">Notes</label>
          <CommitInput value={c.description || ''} onCommit={(v) => save({ description: v })} placeholder="What this compares" ariaLabel="Notes" />
          <div className="gn-sim-form-footer">
            <span className="gn-sim-hint" style={{ margin: 0 }}>{Object.keys(c.overrides || {}).length} cell value(s) set by hand</span>
            <button type="button" className="gn-sim-btn primary" onClick={() => onSetEditingElement(null)}>Done</button>
          </div>
        </div>
        </SimPanel>
      )}
    </div>
  );
};
