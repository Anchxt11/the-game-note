/**
 * The maths behind the simulation, matrix and sweep cards. Everything here is pure: it
 * takes a registry (the project's variables, curves and collections) and card content,
 * and returns numbers, so it can be reused by several cards and tested on its own.
 */
import type { Element } from '../types';
import { toNumber, type Value, type EvalResult } from './expr';
import type { Locals, SimRegistry } from './registry';
import type { MatrixContent, MatrixMeasure, SimulationContent, SweepAxis, SweepContent } from './model';

export const MAX_STEPS = 2000;
export const MAX_SWEEP = 25;

const evalNumber = (registry: SimRegistry, src: string, locals?: Locals): number => {
  const res = registry.evaluate(src, locals ? { locals } : {});
  if (!res.ok) throw new Error(res.error);
  const n = toNumber(res.value);
  if (!Number.isFinite(n)) throw new Error('Not a finite number');
  return n;
};

const key = (name: string) => name.trim().toLowerCase();

// ---------------------------------------------------------------------------
// Simulation

export interface SimRun {
  /** Number of steps actually run. */
  steps: number;
  /**
   * row name → value at each step (index 0 = step 1). Calc rows: the value during that
   * step. State rows: the value after that step.
   */
  series: Record<string, number[]>;
  error?: { row?: string; step?: number; message: string };
}

/**
 * Splits "what if" values into project variables (applied to a registry copy) and this
 * card's own state rows (used as their start value).
 */
const splitOverrides = (registry: SimRegistry, c: SimulationContent, values: Record<string, Value>) => {
  const stateNames = new Set((c.rows || []).filter((r) => r.kind === 'state').map((r) => key(r.name)));
  const calcNames = new Set((c.rows || []).filter((r) => r.kind === 'calc').map((r) => key(r.name)));
  const starts = new Map<string, Value>();
  const pinned = new Map<string, Value>();
  const vars: Record<string, Value> = {};
  for (const [name, v] of Object.entries(values)) {
    if (stateNames.has(key(name))) starts.set(key(name), v);
    else if (calcNames.has(key(name))) pinned.set(key(name), v);
    else vars[name] = v;
  }
  return { reg: registry.withOverrides(vars), starts, pinned };
};

/** Evaluates a scenario's values (formulas) in the base project. */
export const scenarioValues = (registry: SimRegistry, values: Record<string, string>): { values: Record<string, Value>; error?: string } => {
  const out: Record<string, Value> = {};
  for (const [name, src] of Object.entries(values || {})) {
    if (!name.trim() || !String(src).trim()) continue;
    const res = registry.evaluate(String(src));
    if (!res.ok) return { values: out, error: `${name}: ${res.error}` };
    out[name] = res.value;
  }
  return { values: out };
};

export const runSimulation = (registry: SimRegistry, c: SimulationContent, overrides: Record<string, Value> = {}): SimRun => {
  const rows = (c.rows || []).filter((r) => r.name?.trim());
  const series: Record<string, number[]> = {};
  rows.forEach((r) => { series[r.name] = []; });
  const { reg, starts, pinned } = splitOverrides(registry, c, overrides);

  let steps: number;
  try {
    steps = Math.round(evalNumber(reg, String(c.steps || '0') || '0'));
  } catch (e) {
    return { steps: 0, series, error: { message: `Steps: ${(e as Error).message}` } };
  }
  steps = Math.max(0, Math.min(MAX_STEPS, steps));

  const state = new Map<string, Value>();
  const locals: Locals = new Map();
  // Start values may use project names and earlier state rows.
  for (const r of rows) {
    if (r.kind !== 'state') continue;
    const k = key(r.name);
    if (starts.has(k)) { state.set(k, starts.get(k)!); locals.set(k, starts.get(k)!); continue; }
    const res = reg.evaluate(String(r.start ?? '0') || '0', { locals });
    if (!res.ok) return { steps: 0, series, error: { row: r.name, step: 1, message: `start: ${res.error}` } };
    state.set(k, res.value);
    locals.set(k, res.value);
  }

  for (let t = 1; t <= steps; t++) {
    locals.clear();
    state.forEach((v, k) => locals.set(k, v));
    locals.set('step', t);
    // This step's values.
    for (const r of rows) {
      if (r.kind !== 'calc') continue;
      // A scenario or sweep can fix a calc row to one value (e.g. build_cost = 8).
      if (pinned.has(key(r.name))) { locals.set(key(r.name), pinned.get(key(r.name))!); continue; }
      const res = reg.evaluate(String(r.expr || '0') || '0', { locals });
      if (!res.ok) return { steps: t - 1, series, error: { row: r.name, step: t, message: res.error } };
      locals.set(key(r.name), res.value);
    }
    // Next step's state, all from this step's values.
    const next = new Map<string, Value>();
    for (const r of rows) {
      if (r.kind !== 'state') continue;
      const src = String(r.expr ?? '').trim();
      if (!src) { next.set(key(r.name), state.get(key(r.name)) ?? 0); continue; }
      const res = reg.evaluate(src, { locals });
      if (!res.ok) return { steps: t, series, error: { row: r.name, step: t, message: res.error } };
      next.set(key(r.name), res.value);
    }
    next.forEach((v, k) => state.set(k, v));
    // Calc rows show this step's value; state rows show where they ended up after it.
    for (const r of rows) {
      const v = r.kind === 'state' ? state.get(key(r.name)) : locals.get(key(r.name));
      series[r.name].push(v === undefined ? NaN : safeNumber(v));
    }
  }
  return { steps, series };
};

const safeNumber = (v: Value): number => {
  try { return toNumber(v); } catch { return NaN; }
};

export type Reduce = NonNullable<SweepContent['reduce']>;
export const REDUCE_LABELS: Record<Reduce, string> = {
  final: 'at the last step',
  total: 'added up over all steps',
  max: 'highest',
  min: 'lowest',
  average: 'average',
};

export const reduceSeries = (values: number[], how: Reduce = 'final'): number => {
  const xs = values.filter((v) => Number.isFinite(v));
  if (xs.length === 0) return NaN;
  switch (how) {
    case 'final': return xs[xs.length - 1];
    case 'total': return xs.reduce((a, b) => a + b, 0);
    case 'max': return Math.max(...xs);
    case 'min': return Math.min(...xs);
    case 'average': return xs.reduce((a, b) => a + b, 0) / xs.length;
  }
  return NaN;
};

// ---------------------------------------------------------------------------
// Matrix

export interface MatrixCell {
  /** measure id → result */
  values: Record<string, EvalResult>;
  /** measure ids set by hand */
  manual: Set<string>;
}

export const overrideKey = (rowId: string, colId: string, measureId: string) => `${rowId}:${colId}:${measureId}`;

/**
 * Works out every measure for every row × column. Inside a cell, formulas can use the
 * row's and column's parameters by name, `row` / `col` (their labels), `row_index` /
 * `col_index` (from 1), every measure above, and anything in the project.
 */
export const computeMatrix = (registry: SimRegistry, c: MatrixContent): { cells: MatrixCell[][]; axisErrors: string[] } => {
  const axisErrors: string[] = [];
  const axisValues = (items: MatrixContent['rows'], params: string[], what: string) =>
    (items || []).map((item) => {
      const vals = new Map<string, Value>();
      for (const p of params || []) {
        if (!p.trim()) continue;
        const src = String(item.values?.[p] ?? '').trim();
        if (!src) { vals.set(key(p), null); continue; }
        const res = registry.evaluate(src);
        if (!res.ok) { axisErrors.push(`${what} "${item.label}", ${p}: ${res.error}`); vals.set(key(p), null); continue; }
        vals.set(key(p), res.value);
      }
      return vals;
    });
  const rowVals = axisValues(c.rows, c.row_params, c.row_label || 'Row');
  const colVals = axisValues(c.cols, c.col_params, c.col_label || 'Column');

  const cells = (c.rows || []).map((row, ri) => (c.cols || []).map((col, ci) => {
    const locals: Locals = new Map();
    rowVals[ri].forEach((v, k) => locals.set(k, v));
    colVals[ci].forEach((v, k) => locals.set(k, v));
    locals.set('row', row.label);
    locals.set('col', col.label);
    locals.set('row_index', ri + 1);
    locals.set('col_index', ci + 1);
    const cell: MatrixCell = { values: {}, manual: new Set() };
    for (const m of c.measures || []) {
      const manual = c.overrides?.[overrideKey(row.id, col.id, m.id)];
      const src = manual !== undefined && String(manual).trim() !== '' ? String(manual) : String(m.expr || '');
      if (manual !== undefined && String(manual).trim() !== '') cell.manual.add(m.id);
      const res: EvalResult = src.trim()
        ? registry.evaluate(src, { locals })
        : { ok: false, error: 'No formula yet', code: '#EMPTY' };
      cell.values[m.id] = res;
      if (res.ok && m.name.trim()) locals.set(key(m.name), res.value);
    }
    return cell;
  }));
  return { cells, axisErrors };
};

export const formatMeasure = (registry: SimRegistry, m: MatrixMeasure | undefined, res: EvalResult | undefined): string => {
  if (!res) return '';
  if (!res.ok) return res.code;
  if (m?.format === 'percent' && typeof res.value === 'number') return `${(res.value * 100).toFixed(Math.abs(res.value) < 0.1 ? 1 : 0)}%`;
  if (m?.format === 'money' && typeof res.value === 'number') {
    return res.value.toLocaleString(undefined, { maximumFractionDigits: Math.abs(res.value) >= 100 ? 0 : 2 });
  }
  return registry.format(res.value);
};

// ---------------------------------------------------------------------------
// Sweep

export const axisValues = (registry: SimRegistry, a: SweepAxis): { values: number[]; error?: string } => {
  try {
    const from = evalNumber(registry, String(a.from || '0') || '0');
    const to = evalNumber(registry, String(a.to || '0') || '0');
    const n = Math.max(1, Math.min(MAX_SWEEP, Math.round(a.count || 1)));
    if (n === 1) return { values: [from] };
    const out: number[] = [];
    for (let i = 0; i < n; i++) out.push(Number((from + ((to - from) * i) / (n - 1)).toPrecision(10)));
    return { values: out };
  } catch (e) {
    return { values: [], error: `${a.name || 'Range'}: ${(e as Error).message}` };
  }
};

/** The value a sweep measures for one combination of inputs. */
export const sweepPoint = (registry: SimRegistry, c: SweepContent, sim: Element | undefined, values: Record<string, Value>): number => {
  if (c.mode === 'simulation') {
    if (!sim) throw new Error('Pick a simulation');
    const run = runSimulation(registry, sim.content as SimulationContent, values);
    if (run.error) throw new Error(run.error.message);
    const s = run.series[c.series || ''];
    if (!s) throw new Error('Pick what to measure');
    return reduceSeries(s, c.reduce || 'final');
  }
  const reg = registry.withOverrides(values);
  // Names that aren't project variables still work inside the formula.
  const locals: Locals = new Map(Object.entries(values).map(([k, v]) => [key(k), v]));
  return evalNumber(reg, String(c.expr || '').trim() || '0', locals);
};
