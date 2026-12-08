import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Variable as VariableIcon, Link2, AlertTriangle } from 'lucide-react';
import type { Element } from '../../types';
import { useSim } from '../../sim/SimContext';
import { validateName, parse } from '../../sim/expr';
import type { VariableContent } from '../../sim/model';
import { CommitInput, FormulaInput, stopDrag } from './simUi';

interface Props {
  el: Element;
  isEditing: boolean;
  onContentChange: (id: string, content: any) => void;
  onSetEditingElement: (id: string | null) => void;
}

const isPlainNumber = (s: string) => /^\s*=?\s*-?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?\s*%?\s*$/.test(s || '');

const parseOptionalNumber = (v: string): number | null => {
  const t = v.trim().replace(/,/g, '');
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
};

const decimalsOf = (n: number) => {
  const s = String(n);
  const i = s.indexOf('.');
  return i < 0 ? 0 : s.length - i - 1;
};

export const VariableCard: React.FC<Props> = ({ el, isEditing, onContentChange, onSetEditingElement }) => {
  const { registry, renameReferences } = useSim();
  const c = el.content as VariableContent;
  const save = (patch: Partial<VariableContent>) => onContentChange(el.id, { ...el.content, ...patch });

  const result = registry.variableResult(el);
  const nameProblem = registry.nameProblems.get(el.id) || validateName(c.name || '');
  const usedBy = useMemo(() => (nameProblem ? [] : registry.usedBy(c.name)), [registry, c.name, nameProblem]);

  const hasRange = typeof c.min === 'number' && typeof c.max === 'number' && c.max > c.min;
  const constant = isPlainNumber(c.expr);
  const sliderValue = result.ok && typeof result.value === 'number' ? result.value : (c.min ?? 0);
  const step = c.step && c.step > 0 ? c.step : (hasRange ? Math.max((c.max! - c.min!) / 100, 0.0001) : 1);

  // Slider drags update the card live but are written at most every ~80ms.
  const [liveValue, setLiveValue] = useState<number | null>(null);
  const pending = useRef<number | null>(null);
  const timer = useRef<number | null>(null);
  const flush = () => {
    timer.current = null;
    if (pending.current === null) return;
    const v = pending.current;
    pending.current = null;
    const rounded = Number(v.toFixed(Math.min(6, decimalsOf(step) + 1)));
    onContentChange(el.id, { ...el.content, expr: String(rounded) });
  };
  useEffect(() => () => { if (timer.current) window.clearTimeout(timer.current); }, []);
  const onSlide = (v: number) => {
    setLiveValue(v);
    pending.current = v;
    if (!timer.current) timer.current = window.setTimeout(flush, 80);
  };
  const endSlide = () => {
    if (timer.current) { window.clearTimeout(timer.current); flush(); }
    setLiveValue(null);
  };

  const commitName = (raw: string) => {
    const next = raw.trim();
    if (next === c.name) return;
    const oldName = c.name;
    const oldWasMine = Boolean(oldName) && registry.get(oldName)?.el.id === el.id;
    save({ name: next });
    if (oldWasMine && !validateName(next) && registry.isNameFree(next, el.id)) renameReferences(oldName, next, el.id);
  };

  let formulaError: string | null = null;
  if (isEditing && c.expr?.trim()) {
    try { parse(c.expr); } catch (e) { formulaError = (e as Error).message; }
  }

  const displayValue = liveValue !== null
    ? registry.format(Number(liveValue.toFixed(Math.min(6, decimalsOf(step) + 1))))
    : (result.ok ? registry.format(result.value) : null);

  return (
    <div className={`gn-sim-card gn-var-card ${isEditing ? 'editing' : ''}`}>
      <div className="gn-sim-head">
        <span className="gn-sim-badge var" aria-hidden><VariableIcon size={13} /></span>
        <span className={`gn-sim-name mono ${nameProblem ? 'bad' : ''}`} title={nameProblem || 'Use this name in any formula'}>
          {c.name || 'unnamed'}
        </span>
        {nameProblem && <AlertTriangle size={13} className="gn-sim-warn-icon" aria-label={nameProblem} />}
      </div>

      <div className="gn-var-value-row">
        {displayValue !== null ? (
          <span className="gn-var-value">{displayValue === '' ? '—' : displayValue}</span>
        ) : (
          <span className="gn-var-value error" title={!result.ok ? result.error : ''}>{!result.ok ? result.code : ''}</span>
        )}
        {c.unit && <span className="gn-var-unit">{c.unit}</span>}
      </div>

      {!result.ok && !isEditing && <div className="gn-sim-error-text">{result.error}</div>}
      {result.ok && !constant && !isEditing && <div className="gn-var-formula mono" title="Formula">= {String(c.expr).replace(/^\s*=\s*/, '')}</div>}

      {hasRange && constant && (
        <div className="gn-var-slider" {...stopDrag}>
          <input
            type="range"
            min={c.min!}
            max={c.max!}
            step={step}
            value={liveValue ?? sliderValue}
            aria-label={`${c.name} value`}
            onChange={(e) => onSlide(Number(e.target.value))}
            onPointerUp={endSlide}
            onKeyUp={endSlide}
            onBlur={endSlide}
            onKeyDown={(e) => e.stopPropagation()}
          />
          <div className="gn-var-slider-range">
            <span>{registry.format(c.min!)}</span>
            <span>{registry.format(c.max!)}</span>
          </div>
        </div>
      )}

      {c.description && !isEditing && <div className="gn-sim-desc">{c.description}</div>}

      {isEditing && (
        <div className="gn-sim-form" {...stopDrag}>
          <label className="gn-sim-label">Name</label>
          <CommitInput
            value={c.name || ''}
            onCommit={commitName}
            invalid={Boolean(nameProblem)}
            ariaLabel="Variable name"
            className="mono"
            autoFocus
            selectOnFocus
          />
          {nameProblem && <div className="gn-sim-field-error">{nameProblem}</div>}

          <label className="gn-sim-label">Value or formula</label>
          <FormulaInput
            value={c.expr || ''}
            onCommit={(v) => save({ expr: v })}
            placeholder="e.g. 12, 15%, base_price * 1.2"
            invalid={Boolean(formulaError)}
            ariaLabel="Value or formula"
          />
          {formulaError && <div className="gn-sim-field-error">{formulaError}</div>}

          <label className="gn-sim-label">Unit</label>
          <CommitInput value={c.unit || ''} onCommit={(v) => save({ unit: v })} placeholder="coins, %, seconds…" ariaLabel="Unit" />

          <label className="gn-sim-label">Slider range <span className="gn-sim-label-hint">optional</span></label>
          <div className="gn-sim-range-inputs">
            <CommitInput
              value={c.min == null ? '' : String(c.min)}
              onCommit={(v) => save({ min: parseOptionalNumber(v) })}
              placeholder="min"
              ariaLabel="Slider minimum"
            />
            <span className="gn-sim-range-dash">to</span>
            <CommitInput
              value={c.max == null ? '' : String(c.max)}
              onCommit={(v) => save({ max: parseOptionalNumber(v) })}
              placeholder="max"
              ariaLabel="Slider maximum"
            />
            <CommitInput
              value={c.step == null ? '' : String(c.step)}
              onCommit={(v) => save({ step: parseOptionalNumber(v) })}
              placeholder="step"
              ariaLabel="Slider step"
            />
          </div>
          {(c.min != null || c.max != null) && !constant && (
            <div className="gn-sim-hint">The slider shows when the value is a plain number.</div>
          )}

          <label className="gn-sim-label">Notes</label>
          <CommitInput value={c.description || ''} onCommit={(v) => save({ description: v })} placeholder="What this controls" ariaLabel="Notes" />

          <div className="gn-sim-hint" style={{ marginTop: 8 }}>
            Use it in any formula or table, or write <span className="mono">{'{{'}{c.name || 'name'}{'}}'}</span> in a note.
          </div>
          <div className="gn-sim-form-footer" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="gn-sim-btn primary" onClick={() => onSetEditingElement(null)}>Done</button>
          </div>
        </div>
      )}

      {!isEditing && usedBy.length > 0 && (
        <div className="gn-sim-usedby" title={usedBy.map((u) => u.content.name).join(', ')}>
          <Link2 size={11} />
          <span>Used by {usedBy.length === 1 ? String(usedBy[0].content.name) : `${usedBy.length} items`}</span>
        </div>
      )}
    </div>
  );
};
