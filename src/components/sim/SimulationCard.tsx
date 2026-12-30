import React, { useCallback, useMemo, useState } from 'react';
import { Activity, AlertTriangle, Plus, Trash2, ArrowUp, ArrowDown, X } from 'lucide-react';
import type { Element } from '../../types';
import { isTouchPrimary } from '../../utils/platform';
import { useSim } from '../../sim/SimContext';
import { validateName, formatNumber } from '../../sim/expr';
import { newId, type Scenario, type SimRow, type SimulationContent } from '../../sim/model';
import { runSimulation, scenarioValues, type SimRun } from '../../sim/runs';
import { CommitInput, FormulaInput, stopDrag, stopMouseDrag } from './simUi';
import { SimPanel } from './SimPanel';
import { PickList } from './PickList';
import { RUN_COLORS, StepChart } from './simChart';

interface Props {
  el: Element;
  isEditing: boolean;
  onContentChange: (id: string, content: any) => void;
  onSetEditingElement: (id: string | null) => void;
}

const plural = (word: string, n: number) =>
  n === 1 ? word : /(s|sh|ch|x|z)$/.test(word) ? `${word}es` : /[^aeiou]y$/.test(word) ? `${word.slice(0, -1)}ies` : `${word}s`;

interface RunView { id: string; label: string; color: string; run: SimRun; error?: string }

export const SimulationCard: React.FC<Props> = ({ el, isEditing, onContentChange, onSetEditingElement }) => {
  const { registry, renameReferences } = useSim();
  const c = el.content as SimulationContent;
  const save = (patch: Partial<SimulationContent>) => onContentChange(el.id, { ...el.content, ...patch });
  const closePanel = useCallback(() => onSetEditingElement(null), [onSetEditingElement]);
  const nameProblem = registry.nameProblems.get(el.id) || validateName(c.name || '');
  const rows = c.rows || [];
  const scenarios = c.scenarios || [];
  const shown = c.shown && c.shown.length ? c.shown : ['base'];
  const [hoverStep, setHoverStep] = useState<number | null>(null);

  const runs: RunView[] = useMemo(() => {
    const out: RunView[] = [];
    const all = [{ id: 'base', name: 'Base', values: {} as Record<string, string> }, ...scenarios];
    all.forEach((s, i) => {
      if (!shown.includes(s.id)) return;
      const vals = scenarioValues(registry, s.values);
      out.push({
        id: s.id,
        label: s.name || `Scenario ${i}`,
        color: RUN_COLORS[i % RUN_COLORS.length],
        run: runSimulation(registry, c, vals.values),
        error: vals.error,
      });
    });
    return out;
  }, [registry, c, scenarios, shown]); // eslint-disable-line react-hooks/exhaustive-deps

  const plotted = rows.filter((r) => r.plot && r.name.trim());
  // Laid out at a fixed width; the card scales it (see ScaledCard).
  const chartW = 434;
  const stepLabel = c.step_label || 'Step';
  const firstError = runs.find((r) => r.error || r.run.error);

  const commitName = (raw: string) => {
    const next = raw.trim();
    if (next === c.name) return;
    const oldName = c.name;
    const oldWasMine = Boolean(oldName) && registry.get(oldName)?.el.id === el.id;
    save({ name: next });
    if (oldWasMine && !validateName(next) && registry.isNameFree(next, el.id)) renameReferences(oldName, next, el.id);
  };

  const toggleShown = (id: string) => {
    const next = shown.includes(id) ? shown.filter((x) => x !== id) : [...shown, id];
    save({ shown: next.length ? next : ['base'] });
  };

  // ---- row editing ----
  const setRow = (id: string, patch: Partial<SimRow>) => save({ rows: rows.map((r) => (r.id === id ? { ...r, ...patch } : r)) });
  const moveRow = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= rows.length) return;
    const next = [...rows];
    [next[i], next[j]] = [next[j], next[i]];
    save({ rows: next });
  };
  const addRow = (kind: SimRow['kind']) => {
    const taken = new Set(rows.map((r) => r.name.toLowerCase()));
    let name = kind === 'state' ? 'value' : 'result';
    for (let i = 2; taken.has(name); i++) name = `${kind === 'state' ? 'value' : 'result'}_${i}`;
    save({ rows: [...rows, { id: newId(), name, kind, start: kind === 'state' ? '0' : undefined, expr: kind === 'state' ? name : '0', plot: true }] });
  };
  const rowNames = useMemo(() => [
    ...rows.filter((r) => r.name.trim()).map((r) => ({ name: r.name, kind: r.kind === 'state' ? 'state' : 'step value' })),
    { name: 'step', kind: 'step number' },
  ], [rows]);

  // ---- scenario editing ----
  const setScenario = (id: string, patch: Partial<Scenario>) => save({ scenarios: scenarios.map((s) => (s.id === id ? { ...s, ...patch } : s)) });
  const addScenario = () => {
    const id = newId();
    const firstState = rows.find((r) => r.kind === 'state' && r.name.trim());
    const values: Record<string, string> = firstState ? { [firstState.name]: String(firstState.start || '0') } : {};
    save({ scenarios: [...scenarios, { id, name: `Scenario ${scenarios.length + 1}`, values }], shown: [...shown, id] });
  };
  const scenarioNameOptions = useMemo(() => [
    ...rows.filter((r) => r.name.trim()).map((r) => ({ name: r.name, hint: r.kind === 'state' ? 'start value' : 'fixed value' })),
    ...registry.list('variable').map((v) => ({ name: String(v.content.name), hint: 'variable' })),
  ], [rows, registry]);

  return (
    <div className={`gn-sim-card gn-run-card ${isEditing ? 'editing' : ''}`}>
      <div className="gn-sim-head">
        <span className="gn-sim-badge run" aria-hidden><Activity size={13} /></span>
        <span className={`gn-sim-name mono ${nameProblem ? 'bad' : ''}`} title={nameProblem || 'Simulation'}>{c.name || 'unnamed'}</span>
        {nameProblem && <AlertTriangle size={13} className="gn-sim-warn-icon" aria-label={nameProblem} />}
        <span className="gn-sim-head-meta">{runs[0] ? `${runs[0].run.steps} ${plural(stepLabel.toLowerCase(), runs[0].run.steps)}` : ''}</span>
      </div>

      <div className="gn-run-chips" {...stopDrag}>
        {[{ id: 'base', name: 'Base' }, ...scenarios].map((s, i) => {
          const on = shown.includes(s.id);
          return (
            <button
              key={s.id}
              type="button"
              className={`gn-run-chip ${on ? 'on' : ''}`}
              style={on ? { borderColor: RUN_COLORS[i % RUN_COLORS.length], color: RUN_COLORS[i % RUN_COLORS.length] } : undefined}
              onClick={() => toggleShown(s.id)}
              title={on ? 'Hide this run' : 'Show this run'}
            >
              <span className="gn-run-dot" style={{ background: RUN_COLORS[i % RUN_COLORS.length] }} />
              {s.name || 'Scenario'}
            </button>
          );
        })}
      </div>

      {firstError && (
        <div className="gn-sim-error-text">
          {firstError.label}: {firstError.error || (firstError.run.error && `${firstError.run.error.row ? `${firstError.run.error.row}` : ''}${firstError.run.error.step ? ` (${stepLabel.toLowerCase()} ${firstError.run.error.step})` : ''}: ${firstError.run.error.message}`)}
        </div>
      )}

      {plotted.length === 0 && !isEditing && (
        <div className="gn-sim-hint">{isTouchPrimary() ? 'Double-tap' : 'Double-click'} to set up the rows, then tick “chart” on the ones to draw.</div>
      )}
      <div className="gn-run-charts" {...stopMouseDrag}>
        {plotted.map((r) => (
          <StepChart
            key={r.id}
            title={r.name}
            unit={r.unit}
            width={chartW}
            xLabel={stepLabel}
            hoverStep={hoverStep}
            onHoverStep={setHoverStep}
            lines={runs.map((rv) => ({ label: rv.label, color: rv.color, values: rv.run.series[r.name] || [] }))}
          />
        ))}
      </div>

      {rows.length > 0 && runs.length > 0 && (
        <div className="gn-run-summary" {...stopMouseDrag}>
          <table>
            <thead>
              <tr>
                <th>{hoverStep !== null ? `${stepLabel} ${hoverStep}` : `After ${runs[0].run.steps}`}</th>
                {runs.map((rv) => <th key={rv.id} style={{ color: rv.color }}>{rv.label}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.filter((r) => r.name.trim()).map((r) => (
                <tr key={r.id}>
                  <td className="mono">{r.name}{r.unit ? <span className="gn-coll-muted"> {r.unit}</span> : null}</td>
                  {runs.map((rv) => {
                    const s = rv.run.series[r.name] || [];
                    const v = hoverStep !== null ? s[hoverStep - 1] : s[s.length - 1];
                    return <td key={rv.id} className="gn-coll-num">{Number.isFinite(v) ? formatNumber(v, 2) : '—'}</td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {c.description && !isEditing && <div className="gn-sim-desc">{c.description}</div>}

      {isEditing && (
        <SimPanel elId={el.id} icon={<Activity size={13} />} badge="run" kicker="Simulation" title={c.name} onClose={closePanel}>
        <div className="gn-sim-form gn-sim-form-panel">
          <div className="gn-run-form-grid">
            <div>
              <label className="gn-sim-label">Name</label>
              <CommitInput value={c.name || ''} onCommit={commitName} invalid={Boolean(nameProblem)} className="mono" ariaLabel="Simulation name" />
            </div>
            <div>
              <label className="gn-sim-label">Steps</label>
              <FormulaInput value={c.steps || ''} onCommit={(v) => save({ steps: v })} placeholder="50" ariaLabel="Number of steps" />
            </div>
            <div>
              <label className="gn-sim-label">One step is a…</label>
              <CommitInput value={c.step_label || ''} onCommit={(v) => save({ step_label: v })} placeholder="Batch, Day, Level…" ariaLabel="Step name" />
            </div>
          </div>
          {nameProblem && <div className="gn-sim-field-error">{nameProblem}</div>}

          <label className="gn-sim-label">Rows</label>
          <div className="gn-sim-hint">
            A <strong>state</strong> row carries over: it has a start value, and its formula gives the value for the next {stepLabel.toLowerCase()}.
            A <strong>calc</strong> row is worked out fresh every {stepLabel.toLowerCase()} from the rows above it. Formulas can use any row, <span className="mono">step</span>, and your project variables.
          </div>
          <div className="gn-run-rows">
            {rows.map((r, i) => (
              <div key={r.id} className={`gn-run-row ${r.kind}`}>
                <div className="gn-run-row-top">
                  <div className="gn-sim-seg small" role="radiogroup" aria-label="Row kind">
                    <button type="button" className={r.kind === 'state' ? 'active' : ''} onClick={() => setRow(r.id, { kind: 'state', start: r.start ?? '0' })}>State</button>
                    <button type="button" className={r.kind === 'calc' ? 'active' : ''} onClick={() => setRow(r.id, { kind: 'calc' })}>Calc</button>
                  </div>
                  <CommitInput
                    value={r.name}
                    onCommit={(v) => setRow(r.id, { name: v.trim() })}
                    className="mono gn-run-row-name"
                    invalid={Boolean(validateName(r.name))}
                    ariaLabel="Row name"
                  />
                  <CommitInput value={r.unit || ''} onCommit={(v) => setRow(r.id, { unit: v })} placeholder="unit" className="gn-run-row-unit" ariaLabel="Unit" />
                  <label className="gn-sim-check" title="Draw this row as a chart">
                    <input type="checkbox" checked={Boolean(r.plot)} onChange={(e) => setRow(r.id, { plot: e.target.checked })} /> chart
                  </label>
                  <button type="button" className="gn-coll-icon-btn" title="Move up" onClick={() => moveRow(i, -1)} disabled={i === 0}><ArrowUp size={13} /></button>
                  <button type="button" className="gn-coll-icon-btn" title="Move down" onClick={() => moveRow(i, 1)} disabled={i === rows.length - 1}><ArrowDown size={13} /></button>
                  <button type="button" className="gn-coll-icon-btn danger" title="Remove row" onClick={() => save({ rows: rows.filter((x) => x.id !== r.id) })}><Trash2 size={13} /></button>
                </div>
                <div className="gn-run-row-formulas">
                  {r.kind === 'state' && (
                    <div className="gn-run-formula-cell start">
                      <span className="gn-run-formula-label">starts at</span>
                      <FormulaInput value={r.start || ''} onCommit={(v) => setRow(r.id, { start: v })} placeholder="0" extraNames={rowNames} ariaLabel={`${r.name} start value`} />
                    </div>
                  )}
                  <div className="gn-run-formula-cell">
                    <span className="gn-run-formula-label">{r.kind === 'state' ? 'next =' : '='}</span>
                    <FormulaInput
                      value={r.expr || ''}
                      onCommit={(v) => setRow(r.id, { expr: v })}
                      placeholder={r.kind === 'state' ? `${r.name || 'value'} + 1` : 'price - build_cost'}
                      extraNames={rowNames}
                      ariaLabel={`${r.name} formula`}
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>
          <div className="gn-run-add">
            <button type="button" className="gn-sim-btn secondary small" onClick={() => addRow('state')}><Plus size={13} /> State row</button>
            <button type="button" className="gn-sim-btn secondary small" onClick={() => addRow('calc')}><Plus size={13} /> Calc row</button>
          </div>

          <label className="gn-sim-label">Scenarios <span className="gn-sim-label-hint">runs with different values, drawn on the same charts</span></label>
          <div className="gn-run-scenarios">
            {scenarios.map((s, si) => (
              <div key={s.id} className="gn-run-scenario">
                <div className="gn-run-row-top">
                  <span className="gn-run-dot" style={{ background: RUN_COLORS[(si + 1) % RUN_COLORS.length] }} />
                  <CommitInput value={s.name} onCommit={(v) => setScenario(s.id, { name: v })} ariaLabel="Scenario name" className="gn-run-row-name" />
                  <button
                    type="button"
                    className="gn-coll-icon-btn danger"
                    title="Remove scenario"
                    onClick={() => save({ scenarios: scenarios.filter((x) => x.id !== s.id), shown: shown.filter((x) => x !== s.id) })}
                  ><Trash2 size={13} /></button>
                </div>
                {Object.entries(s.values || {}).map(([name, src]) => (
                  <div key={name} className="gn-run-scenario-value">
                    <span className="mono">{name}</span>
                    <span className="gn-run-formula-label">=</span>
                    <FormulaInput
                      value={src}
                      onCommit={(v) => setScenario(s.id, { values: { ...s.values, [name]: v } })}
                      ariaLabel={`${name} in ${s.name}`}
                    />
                    <button
                      type="button"
                      className="gn-coll-icon-btn"
                      title="Remove"
                      onClick={() => { const { [name]: _gone, ...rest } = s.values; setScenario(s.id, { values: rest }); }}
                    ><X size={12} /></button>
                  </div>
                ))}
                <PickList
                  label="+ Change a value…"
                  options={scenarioNameOptions.filter((o) => !(o.name in (s.values || {})))}
                  onPick={(name) => {
                    const row = rows.find((r) => r.name === name);
                    const variable = registry.get(name);
                    // A calc row's formula may use other rows, which a scenario can't, so start from its first value.
                    const firstCalc = row?.kind === 'calc' ? runSimulation(registry, c, {}).series[row.name]?.[0] : undefined;
                    const current = row
                      ? (row.kind === 'state' ? String(row.start || '0') : Number.isFinite(firstCalc) ? String(Number((firstCalc as number).toPrecision(6))) : '0')
                      : variable ? String(variable.el.content.expr ?? '') : '';
                    setScenario(s.id, { values: { ...s.values, [name]: current } });
                  }}
                />
              </div>
            ))}
          </div>
          <div className="gn-run-add">
            <button type="button" className="gn-sim-btn secondary small" onClick={addScenario}><Plus size={13} /> Scenario</button>
          </div>

          <label className="gn-sim-label">Notes</label>
          <CommitInput value={c.description || ''} onCommit={(v) => save({ description: v })} placeholder="What this simulates" ariaLabel="Notes" />
          <div className="gn-sim-form-footer" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="gn-sim-btn primary" onClick={() => onSetEditingElement(null)}>Done</button>
          </div>
        </div>
        </SimPanel>
      )}
    </div>
  );
};
