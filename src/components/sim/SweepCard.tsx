import React, { useCallback, useMemo, useState } from 'react';
import { ScanLine, AlertTriangle, ArrowLeftRight } from 'lucide-react';
import type { Element } from '../../types';
import type { Value } from '../../sim/expr';
import { useSim } from '../../sim/SimContext';
import { validateName, formatNumber } from '../../sim/expr';
import type { SimulationContent, SweepAxis, SweepContent } from '../../sim/model';
import { axisValues, REDUCE_LABELS, sweepPoint, type Reduce } from '../../sim/runs';
import { CommitInput, FormulaInput, stopMouseDrag } from './simUi';
import { SimPanel } from './SimPanel';
import { heatColor } from './MatrixCard';
import { shortNum } from './simChart';

interface Props {
  el: Element;
  isEditing: boolean;
  onContentChange: (id: string, content: any) => void;
  onSetEditingElement: (id: string | null) => void;
}

interface Point { v: number; err?: string }

const DEFAULT_Y: SweepAxis = { name: '', from: '0', to: '100', count: 6 };

export const SweepCard: React.FC<Props> = ({ el, isEditing, onContentChange, onSetEditingElement }) => {
  const { registry, renameReferences } = useSim();
  const c = el.content as SweepContent;
  const save = (patch: Partial<SweepContent>) => onContentChange(el.id, { ...el.content, ...patch });
  const closePanel = useCallback(() => onSetEditingElement(null), [onSetEditingElement]);
  const nameProblem = registry.nameProblems.get(el.id) || validateName(c.name || '');
  const [hover, setHover] = useState<{ xi: number; yi: number } | null>(null);

  const sims = registry.list('simulation');
  // With no simulation picked yet, use the only one there is.
  const sim = c.mode === 'simulation'
    ? (c.sim_id ? registry.getById(c.sim_id) : sims.length === 1 ? sims[0] : undefined)
    : undefined;
  const simContent = sim?.content as SimulationContent | undefined;
  const simRows = (simContent?.rows || []).filter((r) => r.name.trim());
  const series = c.series && simRows.some((r) => r.name === c.series) ? c.series : simRows[simRows.length - 1]?.name;

  const result = useMemo(() => {
    const xs = axisValues(registry, c.x || { name: '', from: '0', to: '0', count: 1 });
    const ys = c.y ? axisValues(registry, c.y) : { values: [NaN] };
    const error = xs.error || ys.error
      || (!c.x?.name?.trim() ? 'Pick the input to change' : undefined)
      || (c.y && !c.y.name.trim() ? 'Pick the second input' : undefined);
    if (error) return { xs: [], ys: [], grid: [] as Point[][], error };
    const content = { ...c, series };
    const grid = ys.values.map((y) => xs.values.map((x) => {
      const values: Record<string, Value> = { [c.x.name]: x };
      if (c.y) values[c.y.name] = y;
      try { return { v: sweepPoint(registry, content, sim, values) }; } catch (e) { return { v: NaN, err: (e as Error).message }; }
    }));
    return { xs: xs.values, ys: ys.values, grid, error: undefined as string | undefined };
  }, [registry, c, sim, series]); // eslint-disable-line react-hooks/exhaustive-deps

  const range = useMemo(() => {
    let min = Infinity;
    let max = -Infinity;
    result.grid.forEach((r) => r.forEach((p) => { if (Number.isFinite(p.v)) { min = Math.min(min, p.v); max = Math.max(max, p.v); } }));
    return { min, max };
  }, [result]);
  const firstErr = result.error || result.grid.flat().find((p) => p.err)?.err;

  const best = useMemo(() => {
    let b: { xi: number; yi: number; v: number } | null = null;
    result.grid.forEach((r, yi) => r.forEach((p, xi) => { if (Number.isFinite(p.v) && (!b || p.v > b.v)) b = { xi, yi, v: p.v }; }));
    return b as { xi: number; yi: number; v: number } | null;
  }, [result]);

  const commitName = (raw: string) => {
    const next = raw.trim();
    if (next === c.name) return;
    const oldName = c.name;
    const oldWasMine = Boolean(oldName) && registry.get(oldName)?.el.id === el.id;
    save({ name: next });
    if (oldWasMine && !validateName(next) && registry.isNameFree(next, el.id)) renameReferences(oldName, next, el.id);
  };

  const measureLabel = c.mode === 'simulation'
    ? `${series || '?'} (${REDUCE_LABELS[(c.reduce || 'final') as Reduce].toLowerCase()}${simContent ? `, ${simContent.name}` : ''})`
    : (c.expr || '?');

  const inputOptions = useMemo(() => {
    const out: { name: string; hint: string }[] = [];
    if (c.mode === 'simulation') simRows.forEach((r) => out.push({ name: r.name, hint: r.kind === 'state' ? 'start value' : 'fixed value' }));
    registry.list('variable').forEach((v) => out.push({ name: String(v.content.name), hint: 'variable' }));
    return out;
  }, [c.mode, simRows, registry]);

  const axisForm = (which: 'x' | 'y') => {
    const a = (which === 'x' ? c.x : c.y) || DEFAULT_Y;
    const setA = (patch: Partial<SweepAxis>) => save({ [which]: { ...a, ...patch } } as Partial<SweepContent>);
    return (
      <div className="gn-sweep-axis">
        <div className="gn-sweep-axis-grid">
          <CommitInput value={a.name} onCommit={(v) => setA({ name: v.trim() })} placeholder="input name" className="mono" ariaLabel={`${which} input`} />
          <FormulaInput value={a.from} onCommit={(v) => setA({ from: v })} placeholder="from" ariaLabel="From" />
          <span className="gn-sim-range-dash">to</span>
          <FormulaInput value={a.to} onCommit={(v) => setA({ to: v })} placeholder="to" ariaLabel="To" />
          <CommitInput
            value={String(a.count || 6)}
            type="number"
            onCommit={(v) => setA({ count: Math.max(2, Math.min(25, Math.round(Number(v) || 6))) })}
            title="How many values to try (2-25)"
            ariaLabel="Steps"
          />
        </div>
        {inputOptions.length > 0 && (
          <div className="gn-sim-chips">
            {inputOptions.filter((o) => o.name !== a.name).slice(0, 10).map((o) => (
              <button key={o.name} type="button" className="gn-sim-chip" title={o.hint} onClick={() => setA({ name: o.name })}>{o.name}</button>
            ))}
          </div>
        )}
      </div>
    );
  };

  const fmt = (v: number) => (Number.isFinite(v) ? shortNum(v) : '—');
  const cellNum = (v: number) => {
    if (!Number.isFinite(v)) return '—';
    const a = Math.abs(v);
    return a >= 1e5 ? shortNum(v) : formatNumber(v, a >= 100 ? 0 : a >= 10 ? 1 : 2);
  };
  const hovered = hover ? result.grid[hover.yi]?.[hover.xi] : undefined;

  return (
    <div className={`gn-sim-card gn-sweep-card ${isEditing ? 'editing' : ''}`}>
      <div className="gn-sim-head">
        <span className="gn-sim-badge sweep" aria-hidden><ScanLine size={13} /></span>
        <span className={`gn-sim-name mono ${nameProblem ? 'bad' : ''}`} title={nameProblem || 'Sweep'}>{c.name || 'unnamed'}</span>
        {nameProblem && <AlertTriangle size={13} className="gn-sim-warn-icon" aria-label={nameProblem} />}
      </div>
      <div className="gn-sweep-measure">
        <span className="gn-coll-muted">Result:</span> <span className="mono">{measureLabel}</span>
      </div>

      {firstErr && <div className="gn-sim-error-text">{firstErr}</div>}

      {!result.error && result.grid.length > 0 && (
        <div className="gn-mx-wrap" {...stopMouseDrag} onMouseLeave={() => setHover(null)}>
          <table className="gn-mx-table gn-sweep-table">
            <thead>
              <tr>
                <th className="gn-mx-corner">
                  {c.y ? <><span className="mono">{c.y.name}</span><span className="gn-coll-muted"> \ </span></> : null}
                  <span className="mono">{c.x.name}</span>
                </th>
                {result.xs.map((x, xi) => <th key={xi} className={hover?.xi === xi ? 'hl' : ''}>{fmt(x)}</th>)}
              </tr>
            </thead>
            <tbody>
              {result.grid.map((row, yi) => (
                <tr key={yi}>
                  <th className={hover?.yi === yi ? 'hl' : ''}>{c.y ? fmt(result.ys[yi]) : <span className="gn-coll-muted">result</span>}</th>
                  {row.map((p, xi) => (
                    <td
                      key={xi}
                      className={`gn-mx-cell ${p.err ? 'bad' : ''} ${best && best.xi === xi && best.yi === yi ? 'best' : ''}`}
                      style={{ background: heatColor(p.v, range.min, range.max) }}
                      onMouseEnter={() => setHover({ xi, yi })}
                      title={p.err}
                    >{p.err ? '#ERR' : cellNum(p.v)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!result.error && result.grid.length > 0 && (
        <div className="gn-sweep-foot">
          {hover && hovered ? (
            <span>
              <span className="mono">{c.x.name}</span> = {formatNumber(result.xs[hover.xi], 3)}
              {c.y ? <>, <span className="mono">{c.y.name}</span> = {formatNumber(result.ys[hover.yi], 3)}</> : null}
              {' → '}<strong>{Number.isFinite(hovered.v) ? formatNumber(hovered.v, 2) : '—'}</strong>
            </span>
          ) : best ? (
            <span>
              Best: <span className="mono">{c.x.name}</span> = {formatNumber(result.xs[best.xi], 3)}
              {c.y ? <>, <span className="mono">{c.y.name}</span> = {formatNumber(result.ys[best.yi], 3)}</> : null}
              {' → '}<strong>{formatNumber(best.v, 2)}</strong>
            </span>
          ) : null}
          <span className="gn-sweep-legend">
            <span className="loss">loss</span><span className="gain">profit</span>
          </span>
        </div>
      )}

      {c.description && !isEditing && <div className="gn-sim-desc">{c.description}</div>}

      {isEditing && (
        <SimPanel elId={el.id} icon={<ScanLine size={13} />} badge="sweep" kicker="Sweep" title={c.name} onClose={closePanel}>
        <div className="gn-sim-form gn-sim-form-panel">
          <label className="gn-sim-label">Name</label>
          <CommitInput value={c.name || ''} onCommit={commitName} invalid={Boolean(nameProblem)} className="mono" ariaLabel="Sweep name" />
          {nameProblem && <div className="gn-sim-field-error">{nameProblem}</div>}

          <label className="gn-sim-label">Result to measure</label>
          <div className="gn-sim-seg" role="radiogroup" aria-label="Result from">
            <button type="button" className={c.mode === 'simulation' ? 'active' : ''} onClick={() => save({ mode: 'simulation' })}>From a simulation</button>
            <button type="button" className={c.mode !== 'simulation' ? 'active' : ''} onClick={() => save({ mode: 'formula' })}>A formula</button>
          </div>
          {c.mode === 'simulation' ? (
            <div className="gn-sweep-sim">
              <select className="gn-sim-select" value={sim?.id || ''} onChange={(e) => save({ sim_id: e.target.value || null })} aria-label="Simulation">
                <option value="">{sims.length ? 'Pick a simulation…' : 'No simulation cards yet'}</option>
                {sims.map((s) => <option key={s.id} value={s.id}>{String(s.content.name)}</option>)}
              </select>
              <select className="gn-sim-select" value={series || ''} onChange={(e) => save({ series: e.target.value })} aria-label="Row" disabled={!simRows.length}>
                {simRows.map((r) => <option key={r.id} value={r.name}>{r.name}</option>)}
              </select>
              <select className="gn-sim-select" value={c.reduce || 'final'} onChange={(e) => save({ reduce: e.target.value as Reduce })} aria-label="Which value">
                {(Object.keys(REDUCE_LABELS) as Reduce[]).map((k) => <option key={k} value={k}>{REDUCE_LABELS[k]}</option>)}
              </select>
            </div>
          ) : (
            <FormulaInput
              value={c.expr || ''}
              onCommit={(v) => save({ expr: v })}
              placeholder="sell_price - build_cost"
              extraNames={[c.x?.name, c.y?.name].filter(Boolean).map((n) => ({ name: n as string, kind: 'input' }))}
              ariaLabel="Result formula"
            />
          )}

          <label className="gn-sim-label">Change this input <span className="gn-sim-label-hint">name, from, to, how many values</span></label>
          {axisForm('x')}
          <label className="gn-sim-check">
            <input type="checkbox" checked={Boolean(c.y)} onChange={(e) => save({ y: e.target.checked ? { ...DEFAULT_Y } : null })} /> and a second input (makes a grid)
          </label>
          {c.y && (
            <>
              {axisForm('y')}
              <button type="button" className="gn-sim-btn secondary small" onClick={() => save({ x: c.y!, y: c.x })}><ArrowLeftRight size={13} /> Swap</button>
            </>
          )}

          <label className="gn-sim-label">Notes</label>
          <CommitInput value={c.description || ''} onCommit={(v) => save({ description: v })} placeholder="What this tests" ariaLabel="Notes" />
          <div className="gn-sim-form-footer" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="gn-sim-btn primary" onClick={() => onSetEditingElement(null)}>Done</button>
          </div>
        </div>
        </SimPanel>
      )}
    </div>
  );
};
