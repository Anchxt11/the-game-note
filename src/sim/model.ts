import type { Element } from '../types';

export const SIM_ELEMENT_TYPES = ['variable', 'curve', 'collection', 'simulation', 'matrix', 'sweep'] as const;
export type SimElementType = typeof SIM_ELEMENT_TYPES[number];
export const isSimDefinition = (el: Element) =>
  (SIM_ELEMENT_TYPES as readonly string[]).includes(el.element_type);

// ---------------------------------------------------------------------------
// Variable

export interface VariableContent {
  name: string;
  /** A number ("12"), text in quotes, or any formula ("base * 1.2"). */
  expr: string;
  unit?: string;
  description?: string;
  /** When both are set the card shows a slider. */
  min?: number | null;
  max?: number | null;
  step?: number | null;
}

// ---------------------------------------------------------------------------
// Curve

export type CurveKind = 'linear' | 'exponential' | 'power' | 'logistic' | 'points';

export interface CurvePoint { x: number; y: number }

export interface CurveContent {
  name: string;
  kind: CurveKind;
  /** Parameter values are formulas, so they can use variables. */
  params: Record<string, string>;
  points?: CurvePoint[];
  interpolation?: 'linear' | 'step';
  x_min: string;
  x_max: string;
  x_label?: string;
  y_label?: string;
  /** Snap the hover read-out to whole numbers (levels, days…). */
  integer_x?: boolean;
  /** Other curves (by name) drawn dashed on the same chart. */
  overlay?: string[];
  description?: string;
}

export interface CurveParamSpec { key: string; label: string; default: string; hint: string }

export const CURVE_KINDS: Record<CurveKind, { label: string; formula: string; params: CurveParamSpec[] }> = {
  linear: {
    label: 'Linear',
    formula: 'start + slope × x',
    params: [
      { key: 'start', label: 'Start', default: '0', hint: 'Value at x = 0' },
      { key: 'slope', label: 'Slope', default: '10', hint: 'Added per step of x' },
    ],
  },
  exponential: {
    label: 'Exponential',
    formula: 'start × rate ^ x',
    params: [
      { key: 'start', label: 'Start', default: '100', hint: 'Value at x = 0' },
      { key: 'rate', label: 'Rate', default: '1.15', hint: 'Multiplier per step (1.15 = +15%)' },
    ],
  },
  power: {
    label: 'Power',
    formula: 'scale × x ^ power + offset',
    params: [
      { key: 'scale', label: 'Scale', default: '10', hint: 'Overall size' },
      { key: 'power', label: 'Power', default: '1.5', hint: '>1 speeds up, <1 slows down' },
      { key: 'offset', label: 'Offset', default: '0', hint: 'Added to every value' },
    ],
  },
  logistic: {
    label: 'S-curve',
    formula: 'min + (max − min) / (1 + e^(−steepness × (x − midpoint)))',
    params: [
      { key: 'min', label: 'Min', default: '0', hint: 'Lower limit' },
      { key: 'max', label: 'Max', default: '100', hint: 'Upper limit' },
      { key: 'midpoint', label: 'Midpoint', default: '25', hint: 'x where it is halfway' },
      { key: 'steepness', label: 'Steepness', default: '0.25', hint: 'How sharp the S is' },
    ],
  },
  points: {
    label: 'Custom points',
    formula: 'through the points you place',
    params: [],
  },
};

export const defaultCurveParams = (kind: CurveKind): Record<string, string> =>
  Object.fromEntries(CURVE_KINDS[kind].params.map((p) => [p.key, p.default]));

// ---------------------------------------------------------------------------
// Collection

export type FieldType = 'text' | 'number' | 'bool' | 'select' | 'link' | 'formula';

export interface CollectionField {
  id: string;
  name: string;
  type: FieldType;
  /** select */
  options?: string[];
  /** link: id of the target collection element */
  target?: string | null;
  /** link: a list of rows, each with a quantity (e.g. recipe inputs) */
  multi?: boolean;
  /** formula */
  expr?: string;
}

export interface LinkEntry { row: string; qty: number }

export interface CollectionRow {
  id: string;
  values: Record<string, any>;
}

export interface CollectionContent {
  name: string;
  fields: CollectionField[];
  rows: CollectionRow[];
  description?: string;
}

export const FIELD_TYPE_LABELS: Record<FieldType, string> = {
  text: 'Text',
  number: 'Number',
  bool: 'Yes / No',
  select: 'Choice',
  link: 'Link to collection',
  formula: 'Formula',
};

// ---------------------------------------------------------------------------
// Record card (a single collection row placed on the canvas)

export interface RecordContent {
  collection_id: string;
  row_id: string;
}

// ---------------------------------------------------------------------------
// Simulation (step-by-step run, e.g. one step per batch sold)

/**
 * A "state" row carries a value from one step to the next (start value, then `expr` gives
 * the value for the next step). A "calc" row is worked out fresh each step from the
 * state and the rows above it.
 */
export interface SimRow {
  id: string;
  name: string;
  kind: 'state' | 'calc';
  /** state only: value at step 1 */
  start?: string;
  /** state: next step's value. calc: this step's value. */
  expr: string;
  unit?: string;
  /** Draw this row as a chart. */
  plot?: boolean;
}

/** A named set of values to try, e.g. "Cheap build": build_cost = 8. */
export interface Scenario {
  id: string;
  name: string;
  /** name → formula. Names can be project variables or this card's state rows (start value). */
  values: Record<string, string>;
}

export interface SimulationContent {
  name: string;
  /** How many steps to run (a formula). */
  steps: string;
  step_label?: string;
  rows: SimRow[];
  scenarios: Scenario[];
  /** Which runs are drawn: 'base' and/or scenario ids. */
  shown?: string[];
  description?: string;
}

// ---------------------------------------------------------------------------
// Matrix (e.g. denominations × quality levels)

export interface MatrixAxisItem {
  id: string;
  label: string;
  /** param name → formula, e.g. { face: "100" } */
  values: Record<string, string>;
}

export interface MatrixMeasure {
  id: string;
  name: string;
  expr: string;
  format?: 'number' | 'percent' | 'money';
}

export interface MatrixContent {
  name: string;
  row_label: string;
  col_label: string;
  /** Parameter names each row / column defines. */
  row_params: string[];
  col_params: string[];
  rows: MatrixAxisItem[];
  cols: MatrixAxisItem[];
  measures: MatrixMeasure[];
  /** The measure the grid shows and colours by. */
  shown?: string;
  /** Hand-set cell values: `${rowId}:${colId}:${measureId}` → formula. */
  overrides?: Record<string, string>;
  description?: string;
}

// ---------------------------------------------------------------------------
// Sweep (try a range of values for one or two inputs)

export interface SweepAxis {
  /** A project variable, or a state row of the chosen simulation. */
  name: string;
  from: string;
  to: string;
  count: number;
}

export interface SweepContent {
  name: string;
  x: SweepAxis;
  y?: SweepAxis | null;
  /** What to measure: a formula, or a row of a simulation. */
  mode: 'formula' | 'simulation';
  expr?: string;
  sim_id?: string | null;
  series?: string;
  reduce?: 'final' | 'total' | 'max' | 'min' | 'average';
  description?: string;
}

export const newId = () =>
  (typeof crypto !== 'undefined' && 'randomUUID' in crypto)
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** Starting content for a new matrix, simulation or sweep card (a worked example to edit). */
export const defaultBalancingContent = (
  type: 'simulation' | 'matrix' | 'sweep',
  uniqueName: (base: string) => string,
): { content: Record<string, any>; width: number; height: number } => {
  if (type === 'matrix') {
    const denom = (face: number): MatrixAxisItem => ({ id: newId(), label: String(face), values: { face: String(face) } });
    const quality = (label: string, q: string, cf: string, secs: string): MatrixAxisItem =>
      ({ id: newId(), label, values: { quality: q, cost_factor: cf, build_secs: secs } });
    const m = (name: string, expr: string, format: MatrixMeasure['format']): MatrixMeasure => ({ id: newId(), name, expr, format });
    const measures = [
      m('build_cost', 'face * cost_factor', 'money'),
      m('sell_price', 'face * quality', 'money'),
      m('profit', 'sell_price - build_cost', 'money'),
      m('margin', 'profit / sell_price', 'percent'),
      m('profit_per_min', 'profit * 60 / build_secs', 'money'),
    ];
    const content: MatrixContent = {
      name: uniqueName('products'),
      row_label: 'Denomination',
      col_label: 'Quality',
      row_params: ['face'],
      col_params: ['quality', 'cost_factor', 'build_secs'],
      rows: [denom(10), denom(20), denom(50), denom(100)],
      cols: [quality('Low', '0.55', '0.15', '30'), quality('Mid', '0.75', '0.25', '60'), quality('High', '0.95', '0.4', '120')],
      measures,
      shown: measures[2].id,
      overrides: {},
    };
    return { content, width: 520, height: 260 };
  }
  if (type === 'simulation') {
    const row = (name: string, kind: SimRow['kind'], expr: string, start?: string, plot = false, unit = ''): SimRow =>
      ({ id: newId(), name, kind, expr, start, plot, unit });
    const cheap = newId();
    const premium = newId();
    const content: SimulationContent = {
      name: uniqueName('selling'),
      steps: '50',
      step_label: 'Batch',
      rows: [
        row('batches_sold', 'state', 'batches_sold + 1', '0'),
        row('trust', 'state', 'MAX(0, MIN(100, trust + 3 - batches_sold * 0.1))', '20', true),
        row('build_cost', 'calc', '10'),
        row('price', 'calc', '6 + trust * 0.2', undefined, true),
        row('profit', 'calc', 'price - build_cost'),
        row('total_profit', 'state', 'total_profit + profit', '0', true),
      ],
      scenarios: [
        { id: cheap, name: 'Cheap build, slow trust', values: { build_cost: '6', trust: '10' } },
        { id: premium, name: 'Premium build, fast trust', values: { build_cost: '16', trust: '50' } },
      ],
      shown: ['base', cheap, premium],
    };
    return { content, width: 480, height: 520 };
  }
  const content: SweepContent = {
    name: uniqueName('profit_sweep'),
    mode: 'simulation',
    sim_id: null,
    series: 'total_profit',
    reduce: 'final',
    x: { name: 'build_cost', from: '5', to: '20', count: 6 },
    y: { name: 'trust', from: '0', to: '100', count: 6 },
  };
  return { content, width: 560, height: 300 };
};

export const BALANCING_TYPES = ['simulation', 'matrix', 'sweep'] as const;
export const isBalancingCard = (type: string | undefined) => (BALANCING_TYPES as readonly string[]).includes(type || '');

/**
 * The width these cards lay out their table or charts at. The card then scales that
 * layout evenly to whatever width it is resized to, so the contents keep their shape.
 */
export const balancingLayoutWidth = (el: Element): number => {
  const c = el.content || {};
  if (el.element_type === 'matrix') return Math.max(488, 150 + (c.cols?.length || 0) * 84);
  if (el.element_type === 'sweep') {
    const n = Math.max(1, Math.min(25, Math.round(c.x?.count || 1)));
    return Math.max(528, 150 + n * 58);
  }
  return 448;
};
