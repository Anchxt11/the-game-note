import type { Element } from '../types';

export const SIM_ELEMENT_TYPES = ['variable', 'curve', 'collection'] as const;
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

export const newId = () =>
  (typeof crypto !== 'undefined' && 'randomUUID' in crypto)
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
