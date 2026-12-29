import type { Element } from '../types';
import {
  Env, EvalResult, ExprError, Value, CollectionValue, RowValue, LinksValue,
  evaluate, collectNames, toNumber, slugify, formatValue, isCollectionValue, isRowValue, isLinksValue,
  valueToText,
} from './expr';
import {
  CollectionContent, CollectionField, CollectionRow, CurveContent, CurveKind, VariableContent,
  LinkEntry,
} from './model';

type EntryKind = 'variable' | 'curve' | 'collection' | 'simulation' | 'matrix' | 'sweep';
interface Entry { kind: EntryKind; el: Element }

interface RowScope { collection: Element; row: CollectionRow }
interface TableScope { cell(ref: string): Value; range(from: string, to: string): Value[] }
/** Names local to one evaluation (a simulation step, a matrix cell); they win over project names. */
export type Locals = Map<string, Value>;
interface Scope { row?: RowScope; table?: TableScope; locals?: Locals }

const MAX_DEPTH = 64;

const colLetterToIndex = (letters: string) =>
  letters.split('').reduce((acc, c) => acc * 26 + (c.charCodeAt(0) - 64), 0) - 1;

const parseCellRef = (ref: string) => {
  const m = /^([A-Z]+)(\d+)$/.exec(ref.toUpperCase());
  if (!m) throw new ExprError(`Bad cell "${ref}"`, '#REF!');
  return { col: colLetterToIndex(m[1]), row: parseInt(m[2], 10) - 1 };
};

/** Plain cell text → value: numbers become numbers, blanks become null. */
const literalValue = (raw: any): Value => {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'number' || typeof raw === 'boolean') return raw;
  const s = String(raw).trim();
  if (s === '') return null;
  const n = Number(s.replace(/,/g, ''));
  if (!Number.isNaN(n)) return n;
  if (/^-?[\d.,]+%$/.test(s)) return Number(s.slice(0, -1).replace(/,/g, '')) / 100;
  return String(raw);
};

/**
 * Everything design data can reference, built from every variable/curve/collection card
 * in the project. Values are computed lazily and memoised for the lifetime of the registry
 * (a new registry is built whenever any of those cards changes).
 */
export class SimRegistry {
  private names = new Map<string, Entry>();
  private byId = new Map<string, Entry>();
  /** element id → why its name is unusable (duplicate, invalid…) */
  readonly nameProblems = new Map<string, string>();
  private varCache = new Map<string, EvalResult>();
  private cellCache = new Map<string, EvalResult>();
  private curveParamCache = new Map<string, { values: Record<string, number>; error?: string }>();
  private curveDomainCache = new Map<string, { min: number; max: number; error?: string }>();
  private namesUsedCache = new Map<string, Set<string>>();
  private stack: string[] = [];

  constructor(readonly elements: Element[]) {
    const sorted = [...elements].sort((a, b) =>
      (a.created_at || '').localeCompare(b.created_at || '') || a.id.localeCompare(b.id));
    for (const el of sorted) {
      const kind = el.element_type as EntryKind;
      const entry: Entry = { kind, el };
      this.byId.set(el.id, entry);
      const name = String(el.content?.name || '').trim();
      if (!name) continue;
      const key = name.toLowerCase();
      const existing = this.names.get(key);
      if (existing) {
        this.nameProblems.set(el.id, `"${name}" is already used by another ${existing.kind}`);
        continue;
      }
      this.names.set(key, entry);
    }
  }

  // ----- lookup ------------------------------------------------------------

  get(name: string): Entry | undefined {
    return this.names.get(name.trim().toLowerCase());
  }

  getById(id: string): Element | undefined {
    return this.byId.get(id)?.el;
  }

  list(kind: EntryKind): Element[] {
    return [...this.names.values()].filter((e) => e.kind === kind).map((e) => e.el);
  }

  /** True when `name` is free, or only used by `selfId`. */
  isNameFree(name: string, selfId?: string): boolean {
    const e = this.get(name);
    return !e || e.el.id === selfId;
  }

  uniqueName(base: string): string {
    if (!this.get(base)) return base;
    for (let i = 2; ; i++) {
      const candidate = `${base}_${i}`;
      if (!this.get(candidate)) return candidate;
    }
  }

  /** Names known to the registry, for autocomplete. */
  allNames(): { name: string; kind: EntryKind }[] {
    return [...this.names.values()].map((e) => ({ name: String(e.el.content.name), kind: e.kind }));
  }

  // ----- evaluation core ----------------------------------------------------

  private guard<T>(key: string, fn: () => T): T {
    if (this.stack.includes(key)) throw new ExprError('Circular reference — this depends on itself', '#CYCLE');
    if (this.stack.length > MAX_DEPTH) throw new ExprError('Too many nested references', '#CYCLE');
    this.stack.push(key);
    try {
      return fn();
    } finally {
      this.stack.pop();
    }
  }

  private env(scope: Scope): Env {
    return {
      name: (n) => this.resolveName(n, scope),
      callUser: (n, args) => {
        const entry = this.get(n);
        if (!entry || entry.kind !== 'curve') return undefined;
        if (args.length !== 1) throw new ExprError(`${n}() takes one x value`);
        return this.curveY(entry.el, toNumber(args[0]));
      },
      cell: scope.table?.cell,
      range: scope.table?.range,
      member: (obj, field) => this.member(obj, field),
      index: (obj, key) => this.index(obj, key),
      lookup: (coll, key, field) => this.member(this.index(coll, key), field),
      linkSum: (links, field) => this.linkSum(links, field),
      rowCount: (coll) => (isCollectionValue(coll) ? this.collectionContent(coll.id).rows.length : 0),
    };
  }

  private resolveName(name: string, scope: Scope): Value | undefined {
    if (scope.locals) {
      const local = scope.locals.get(name.toLowerCase());
      if (local !== undefined) return local;
    }
    if (scope.row) {
      const field = this.findField(scope.row.collection, name);
      if (field) return this.fieldValue(scope.row.collection, scope.row.row, field);
    }
    const entry = this.get(name);
    if (!entry) return undefined;
    if (entry.kind === 'collection') return { kind: 'collection', id: entry.el.id };
    if (entry.kind === 'curve') {
      throw new ExprError(`"${name}" is a curve — use it like ${name}(x)`);
    }
    if (entry.kind !== 'variable') {
      throw new ExprError(`"${name}" is a ${entry.kind} card, not a value`);
    }
    const res = this.variableResult(entry.el);
    if (!res.ok) {
      throw new ExprError(res.code === '#CYCLE' ? res.error : `"${name}" has an error: ${res.error}`, res.code);
    }
    return res.value;
  }

  private overrideCache = new Map<string, SimRegistry>();

  /**
   * A copy of the project where some variables have fixed values, for "what if" runs
   * (scenarios, sweeps). Names that aren't variables are ignored here.
   */
  withOverrides(values: Record<string, Value>): SimRegistry {
    const keys = Object.keys(values).filter((k) => this.get(k)?.kind === 'variable');
    if (keys.length === 0) return this;
    const cacheKey = keys.map((k) => `${k.toLowerCase()}=${JSON.stringify(values[k])}`).sort().join('&');
    const hit = this.overrideCache.get(cacheKey);
    if (hit) return hit;
    const byId = new Map<string, Value>();
    for (const k of keys) byId.set(this.get(k)!.el.id, values[k]);
    const literal = (v: Value) => (typeof v === 'number' ? String(v) : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : JSON.stringify(v === null ? '' : String(v)));
    const els = this.elements.map((el) => (byId.has(el.id) ? { ...el, content: { ...el.content, expr: literal(byId.get(el.id)!) } } : el));
    const next = new SimRegistry(els);
    if (this.overrideCache.size > 2000) this.overrideCache.clear();
    this.overrideCache.set(cacheKey, next);
    return next;
  }

  /** Evaluate any formula in project scope (optionally as a row of a collection). */
  evaluate(src: string, scope: Scope = {}): EvalResult {
    return evaluate(src, this.env(scope));
  }

  // ----- variables ------------------------------------------------------------

  variableResult(el: Element): EvalResult {
    const cached = this.varCache.get(el.id);
    if (cached) return cached;
    const c = el.content as VariableContent;
    let res: EvalResult;
    try {
      res = this.guard(`var:${el.id}`, () => {
        const src = String(c.expr ?? '').trim();
        if (src === '') return { ok: false as const, error: 'No value yet', code: '#EMPTY' };
        return this.evaluate(src);
      });
    } catch (e) {
      res = { ok: false, error: (e as Error).message, code: (e as ExprError).code || '#ERR' };
    }
    // Only memoise results computed outside a cycle probe, so an error seen mid-cycle by
    // one participant doesn't stick to an unrelated evaluation order.
    if (this.stack.length === 0 || res.ok) this.varCache.set(el.id, res);
    return res;
  }

  // ----- curves ---------------------------------------------------------------

  curveParams(el: Element): { values: Record<string, number>; error?: string } {
    const cached = this.curveParamCache.get(el.id);
    if (cached) return cached;
    const c = el.content as CurveContent;
    const values: Record<string, number> = {};
    let error: string | undefined;
    for (const [key, src] of Object.entries(c.params || {})) {
      let res: EvalResult;
      try {
        res = this.guard(`curveparam:${el.id}`, () => this.evaluate(String(src ?? '0') || '0'));
      } catch (e) {
        res = { ok: false, error: (e as Error).message, code: (e as ExprError).code || '#ERR' };
      }
      if (res.ok) {
        try { values[key] = toNumber(res.value); } catch (e) { error = `${key}: ${(e as Error).message}`; values[key] = 0; }
      } else {
        error = `${key}: ${res.error}`;
        values[key] = 0;
      }
    }
    const out = { values, error };
    if (this.stack.length === 0 || !error) this.curveParamCache.set(el.id, out);
    return out;
  }

  curveDomain(el: Element): { min: number; max: number; error?: string } {
    const cached = this.curveDomainCache.get(el.id);
    if (cached) return cached;
    const c = el.content as CurveContent;
    const read = (src: string | undefined, fallback: number) => {
      const res = this.evaluate(String(src ?? '') || String(fallback));
      if (!res.ok) return { n: fallback, err: res.error };
      try { return { n: toNumber(res.value), err: undefined }; } catch (e) { return { n: fallback, err: (e as Error).message }; }
    };
    const lo = read(c.x_min, 0);
    const hi = read(c.x_max, 10);
    let min = lo.n;
    let max = hi.n;
    if (max === min) max = min + 1;
    if (max < min) [min, max] = [max, min];
    const out = { min, max, error: lo.err || hi.err };
    this.curveDomainCache.set(el.id, out);
    return out;
  }

  curveY(el: Element, x: number): number {
    return this.guard(`curve:${el.id}`, () => {
      const c = el.content as CurveContent;
      const kind: CurveKind = c.kind || 'linear';
      const params = this.curveParams(el);
      if (params.error) throw new ExprError(`Curve "${c.name}" — ${params.error}`, '#CURVE');
      const p = params.values;
      const v = (k: string) => p[k] ?? 0;
      switch (kind) {
        case 'linear': return v('start') + v('slope') * x;
        case 'exponential': return v('start') * Math.pow(v('rate'), x);
        case 'power': return v('scale') * Math.pow(Math.max(0, x), v('power')) + v('offset');
        case 'logistic': return v('min') + (v('max') - v('min')) / (1 + Math.exp(-v('steepness') * (x - v('midpoint'))));
        case 'points': {
          const pts = [...(c.points || [])].sort((a, b) => a.x - b.x);
          if (pts.length === 0) return 0;
          if (x <= pts[0].x) return pts[0].y;
          const last = pts[pts.length - 1];
          if (x >= last.x) return last.y;
          for (let i = 0; i < pts.length - 1; i++) {
            const a = pts[i];
            const b = pts[i + 1];
            if (x >= a.x && x <= b.x) {
              if (c.interpolation === 'step') return x === b.x ? b.y : a.y;
              const t = b.x === a.x ? 0 : (x - a.x) / (b.x - a.x);
              return a.y + (b.y - a.y) * t;
            }
          }
          return last.y;
        }
      }
      return 0;
    });
  }

  // ----- collections ----------------------------------------------------------

  collectionContent(id: string): CollectionContent {
    const el = this.byId.get(id)?.el;
    if (!el || el.element_type !== 'collection') throw new ExprError('That collection no longer exists', '#REF!');
    return el.content as CollectionContent;
  }

  findField(collection: Element, name: string): CollectionField | undefined {
    const fields = (collection.content as CollectionContent).fields || [];
    const lower = name.trim().toLowerCase();
    return fields.find((f) => f.name.trim().toLowerCase() === lower)
      || fields.find((f) => slugify(f.name) === slugify(name));
  }

  rowName(collectionId: string, rowId: string): string {
    const el = this.byId.get(collectionId)?.el;
    if (!el) return '?';
    const content = el.content as CollectionContent;
    const row = content.rows?.find((r) => r.id === rowId);
    const primary = content.fields?.[0];
    if (!row || !primary) return '?';
    const raw = row.values?.[primary.id];
    return raw === undefined || raw === null || raw === '' ? 'Untitled' : String(raw);
  }

  /** The value of one field in one row. Formula fields are computed (and may throw). */
  fieldValue(collection: Element, row: CollectionRow, field: CollectionField): Value {
    const raw = row.values?.[field.id];
    switch (field.type) {
      case 'number': return literalValue(raw);
      case 'bool': return Boolean(raw);
      case 'text':
      case 'select': return raw === undefined || raw === null ? '' : String(raw);
      case 'link': {
        if (!field.target) return null;
        if (field.multi) {
          const items = (Array.isArray(raw) ? raw : []) as LinkEntry[];
          return {
            kind: 'links',
            collectionId: field.target,
            items: items.filter((it) => it && it.row).map((it) => ({ rowId: it.row, qty: Number(it.qty) || 0 })),
          } as LinksValue;
        }
        return typeof raw === 'string' && raw ? { kind: 'row', collectionId: field.target, rowId: raw } as RowValue : null;
      }
      case 'formula': {
        const res = this.formulaCell(collection, row, field);
        if (!res.ok) throw new ExprError(res.code === '#CYCLE' ? res.error : `${field.name}: ${res.error}`, res.code);
        return res.value;
      }
    }
    return null;
  }

  /** Result of a formula field for display (never throws). */
  formulaCell(collection: Element, row: CollectionRow, field: CollectionField): EvalResult {
    const key = `${collection.id}:${row.id}:${field.id}`;
    const cached = this.cellCache.get(key);
    if (cached) return cached;
    let res: EvalResult;
    try {
      res = this.guard(`cell:${key}`, () => {
        const src = String(field.expr || '').trim();
        if (!src) return { ok: false as const, error: 'No formula yet', code: '#EMPTY' };
        return this.evaluate(src, { row: { collection, row } });
      });
    } catch (e) {
      res = { ok: false, error: (e as Error).message, code: (e as ExprError).code || '#ERR' };
    }
    if (this.stack.length === 0 || res.ok) this.cellCache.set(key, res);
    return res;
  }

  private rowsOf(v: CollectionValue) {
    const el = this.byId.get(v.id)?.el;
    if (!el) throw new ExprError('That collection no longer exists', '#REF!');
    return { el, content: el.content as CollectionContent };
  }

  private member(obj: Value, fieldName: string): Value {
    if (isCollectionValue(obj)) {
      const { el, content } = this.rowsOf(obj);
      const field = this.findField(el, fieldName);
      if (!field) throw new ExprError(`"${content.name}" has no field "${fieldName}"`, '#NAME?');
      return (content.rows || []).map((r) => this.fieldValue(el, r, field));
    }
    if (isRowValue(obj)) {
      const { el, content } = this.rowsOf({ kind: 'collection', id: obj.collectionId });
      const row = content.rows?.find((r) => r.id === obj.rowId);
      if (!row) throw new ExprError('Linked row no longer exists', '#REF!');
      const field = this.findField(el, fieldName);
      if (!field) throw new ExprError(`"${content.name}" has no field "${fieldName}"`, '#NAME?');
      return this.fieldValue(el, row, field);
    }
    if (isLinksValue(obj)) {
      return obj.items.map((it) => this.member({ kind: 'row', collectionId: obj.collectionId, rowId: it.rowId }, fieldName));
    }
    if (obj === null) throw new ExprError(`Nothing linked, so there's no "${fieldName}"`, '#REF!');
    throw new ExprError(`Can't read ".${fieldName}" from ${formatValue(obj) || 'this value'}`);
  }

  private index(obj: Value, key: Value): Value {
    if (isCollectionValue(obj)) {
      const { content } = this.rowsOf(obj);
      const rows = content.rows || [];
      if (typeof key === 'number') {
        const i = Math.round(key);
        if (i < 1 || i > rows.length) throw new ExprError(`Row ${i} is out of range (1–${rows.length})`, '#REF!');
        return { kind: 'row', collectionId: obj.id, rowId: rows[i - 1].id };
      }
      const wanted = valueToText(key).trim().toLowerCase();
      const primary = content.fields?.[0];
      const row = primary && rows.find((r) => String(r.values?.[primary.id] ?? '').trim().toLowerCase() === wanted);
      if (!row) throw new ExprError(`No row "${valueToText(key)}" in "${content.name}"`, '#REF!');
      return { kind: 'row', collectionId: obj.id, rowId: row.id };
    }
    if (isRowValue(obj)) return this.member(obj, valueToText(key));
    throw new ExprError('[ ] works on collections and rows');
  }

  private linkSum(links: Value, fieldName: string): Value {
    if (isRowValue(links)) return toNumber(this.member(links, fieldName));
    if (links === null) return 0;
    if (!isLinksValue(links)) throw new ExprError('LINKSUM() needs a link field with quantities');
    let total = 0;
    for (const it of links.items) {
      total += it.qty * toNumber(this.member({ kind: 'row', collectionId: links.collectionId, rowId: it.rowId }, fieldName));
    }
    return total;
  }

  // ----- tables ---------------------------------------------------------------

  /** Evaluates a table cell formula with A1-style references plus everything above. */
  evaluateTableFormula(table: Element, formula: string): EvalResult {
    const cells: Record<string, any> = table.content?.cells || {};
    const cols: number = table.content?.columns || 4;
    const rows: number = table.content?.rows || 4;
    const memo = new Map<number, Value>();
    const self = this;

    const cellAt = (r: number, c: number): Value => {
      if (r < 0 || c < 0 || r >= rows || c >= cols) throw new ExprError('Cell is outside the table', '#REF!');
      const idx = r * cols + c + 1;
      if (memo.has(idx)) return memo.get(idx)!;
      const raw = cells[idx];
      let v: Value;
      if (typeof raw === 'string' && raw.trim().startsWith('=')) {
        v = self.guard(`table:${table.id}:${idx}`, () => {
          const res = self.evaluate(raw, { table: scope });
          if (!res.ok) throw new ExprError(res.error, res.code);
          return res.value;
        });
      } else {
        v = literalValue(raw);
      }
      memo.set(idx, v);
      return v;
    };

    const scope: TableScope = {
      cell(ref) {
        const { row, col } = parseCellRef(ref);
        return cellAt(row, col);
      },
      range(from, to) {
        const a = parseCellRef(from);
        const b = parseCellRef(to);
        const out: Value[] = [];
        for (let r = Math.min(a.row, b.row); r <= Math.max(a.row, b.row); r++) {
          for (let c = Math.min(a.col, b.col); c <= Math.max(a.col, b.col); c++) {
            if (r < rows && c < cols) out.push(cellAt(r, c));
          }
        }
        return out;
      },
    };
    return this.evaluate(formula, { table: scope });
  }

  // ----- display --------------------------------------------------------------

  describe = (v: Value): string | undefined => {
    if (isRowValue(v)) return this.rowName(v.collectionId, v.rowId);
    if (isLinksValue(v)) {
      return v.items.map((it) => `${it.qty !== 1 ? `${formatValue(it.qty)}× ` : ''}${this.rowName(v.collectionId, it.rowId)}`).join(', ');
    }
    if (isCollectionValue(v)) {
      const el = this.byId.get(v.id)?.el;
      return el ? `${el.content.name} (${(el.content.rows || []).length} rows)` : '?';
    }
    return undefined;
  };

  format(v: Value): string {
    return formatValue(v, this.describe);
  }

  /** Display text for a formula result; errors become a short code. */
  display(res: EvalResult): string {
    return res.ok ? this.format(res.value) : res.code;
  }

  // ----- usage ----------------------------------------------------------------

  private namesUsedBy(el: Element): Set<string> {
    const cached = this.namesUsedCache.get(el.id);
    if (cached) return cached;
    const out = new Set<string>();
    const add = (src: unknown) => { if (typeof src === 'string' && src.trim()) collectNames(src).forEach((n) => out.add(n)); };
    if (el.element_type === 'variable') add(el.content.expr);
    if (el.element_type === 'curve') {
      Object.values(el.content.params || {}).forEach(add);
      add(el.content.x_min);
      add(el.content.x_max);
      (el.content.overlay || []).forEach((n: string) => out.add(String(n).toLowerCase()));
    }
    if (el.element_type === 'collection') {
      (el.content.fields || []).forEach((f: CollectionField) => { if (f.type === 'formula') add(f.expr); });
    }
    if (el.element_type === 'simulation' || el.element_type === 'matrix' || el.element_type === 'sweep') {
      formulasOf(el).forEach(add);
      if (el.element_type === 'simulation') {
        (el.content.scenarios || []).forEach((sc: any) => Object.keys(sc.values || {}).forEach((n) => out.add(n.toLowerCase())));
      }
      if (el.element_type === 'sweep') {
        [el.content.x?.name, el.content.y?.name].forEach((n) => { if (n) out.add(String(n).toLowerCase()); });
        const sim = el.content.mode === 'simulation' && el.content.sim_id ? this.getById(el.content.sim_id) : undefined;
        if (sim?.content?.name) out.add(String(sim.content.name).toLowerCase());
      }
    }
    this.namesUsedCache.set(el.id, out);
    return out;
  }

  /** Design cards whose formulas mention `name`. */
  usedBy(name: string): Element[] {
    const key = name.trim().toLowerCase();
    if (!key) return [];
    return this.elements.filter((el) => String(el.content?.name || '').toLowerCase() !== key && this.namesUsedBy(el).has(key));
  }
}

export const EMPTY_REGISTRY = new SimRegistry([]);


/** Every formula in a simulation, matrix or sweep card. */
export const formulasOf = (el: Element): string[] => {
  const c = el.content || {};
  const out: unknown[] = [];
  if (el.element_type === 'simulation') {
    out.push(c.steps);
    (c.rows || []).forEach((r: any) => { out.push(r.start, r.expr); });
    (c.scenarios || []).forEach((sc: any) => Object.values(sc.values || {}).forEach((v) => out.push(v)));
  } else if (el.element_type === 'matrix') {
    [...(c.rows || []), ...(c.cols || [])].forEach((it: any) => Object.values(it.values || {}).forEach((v) => out.push(v)));
    (c.measures || []).forEach((m: any) => out.push(m.expr));
    Object.values(c.overrides || {}).forEach((v) => out.push(v));
  } else if (el.element_type === 'sweep') {
    [c.x, c.y].forEach((a: any) => { if (a) out.push(a.from, a.to); });
    out.push(c.expr);
  }
  return out.filter((v): v is string => typeof v === 'string' && v.trim() !== '');
};

/** Renames `oldName` in every formula (and input name) of a simulation, matrix or sweep card. */
export const renameInBalancingCard = (el: Element, ren: (src: string) => string, oldName: string, newName: string): Record<string, any> | null => {
  const c = el.content || {};
  const lower = oldName.toLowerCase();
  const r = (v: unknown) => (typeof v === 'string' ? ren(v) : v);
  const rk = (k: string) => (k.toLowerCase() === lower ? newName : k);
  const mapVals = (o: Record<string, any> | undefined, keys = false) =>
    Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [keys ? rk(k) : k, r(v)]));
  let next: Record<string, any> = c;
  if (el.element_type === 'simulation') {
    next = {
      ...c,
      steps: r(c.steps),
      rows: (c.rows || []).map((row: any) => ({ ...row, start: r(row.start), expr: r(row.expr) })),
      scenarios: (c.scenarios || []).map((sc: any) => ({ ...sc, values: mapVals(sc.values, true) })),
    };
  } else if (el.element_type === 'matrix') {
    next = {
      ...c,
      rows: (c.rows || []).map((it: any) => ({ ...it, values: mapVals(it.values) })),
      cols: (c.cols || []).map((it: any) => ({ ...it, values: mapVals(it.values) })),
      measures: (c.measures || []).map((m: any) => ({ ...m, expr: r(m.expr) })),
      overrides: mapVals(c.overrides),
    };
  } else if (el.element_type === 'sweep') {
    const axis = (a: any) => (a ? { ...a, name: rk(String(a.name || '')), from: r(a.from), to: r(a.to) } : a);
    next = { ...c, x: axis(c.x), y: axis(c.y), expr: r(c.expr) };
  } else {
    return null;
  }
  return JSON.stringify(next) === JSON.stringify(c) ? null : next;
};
