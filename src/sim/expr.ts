/**
 * Small, dependency-free expression language shared by variables, curves, collections
 * and table formulas.
 *
 *   12.5   50%   "text"   true
 *   base_price * (1 + tax_rate)        arithmetic: + - * / ^, unary -, % suffix = /100
 *   a > b and not c                    comparisons, and/or/not (also && || !)
 *   "Lv " & level                      & joins text
 *   IF(gold > 100, 1, 0)  MAX(A1:A4)   functions (case-insensitive)
 *   xp_curve(level)                    curves are callable by name
 *   items["Iron Ore"].cost  items.cost collections: row by name/1-based index, column as list
 *   [Sell Price]                       bracketed names may contain spaces
 */

export interface CollectionValue { kind: 'collection'; id: string }
export interface RowValue { kind: 'row'; collectionId: string; rowId: string }
export interface LinksValue { kind: 'links'; collectionId: string; items: { rowId: string; qty: number }[] }
export type Value =
  | number
  | string
  | boolean
  | null
  | Value[]
  | CollectionValue
  | RowValue
  | LinksValue;

export class ExprError extends Error {
  constructor(message: string, public code = '#ERR') {
    super(message);
  }
}

// ---------------------------------------------------------------------------
// Tokenizer

type TokType = 'num' | 'str' | 'ident' | 'cell' | 'op' | 'eof';
interface Tok { t: TokType; v: string; pos: number }

const CELL_RE = /^[A-Za-z]{1,3}[0-9]+$/;
export const looksLikeCellRef = (s: string) => CELL_RE.test(s);

const tokenize = (src: string): Tok[] => {
  const toks: Tok[] = [];
  let i = 0;
  const endsOperand = () => {
    const last = toks[toks.length - 1];
    return Boolean(last && (last.t === 'num' || last.t === 'str' || last.t === 'ident' || last.t === 'cell' || (last.t === 'op' && (last.v === ')' || last.v === ']' || last.v === '%'))));
  };
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) { i++; continue; }
    const start = i;
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src[i + 1] || ''))) {
      const m = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(src.slice(i));
      const text = m ? m[0] : ch;
      i += text.length;
      // A trailing letter means this is not a number (e.g. "2x") — report clearly.
      if (/[A-Za-z_]/.test(src[i] || '') && !/[eE]/.test(src[i])) {
        throw new ExprError(`Unexpected "${src[i]}" after number`);
      }
      toks.push({ t: 'num', v: text, pos: start });
      continue;
    }
    if (ch === '"' || ch === '\'' || ch === '“' || ch === '”') {
      const close = ch === '“' ? '”' : ch;
      let j = i + 1;
      let out = '';
      while (j < src.length && src[j] !== close && !(close === '"' && src[j] === '”')) {
        out += src[j];
        j++;
      }
      if (j >= src.length) throw new ExprError('Missing closing quote');
      toks.push({ t: 'str', v: out, pos: start });
      i = j + 1;
      continue;
    }
    if (ch === '[' && !endsOperand()) {
      const j = src.indexOf(']', i + 1);
      if (j < 0) throw new ExprError('Missing ]');
      const name = src.slice(i + 1, j).trim();
      if (!name) throw new ExprError('Empty [ ] name');
      toks.push({ t: 'ident', v: name, pos: start });
      i = j + 1;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))!;
      const word = m[0];
      i += word.length;
      // Cell range like A1:B4 becomes a single token.
      if (CELL_RE.test(word) && src[i] === ':') {
        const m2 = /^:([A-Za-z]{1,3}[0-9]+)\b/.exec(src.slice(i));
        if (m2) {
          toks.push({ t: 'cell', v: `${word}:${m2[1]}`, pos: start });
          i += m2[0].length;
          continue;
        }
      }
      toks.push({ t: CELL_RE.test(word) ? 'cell' : 'ident', v: word, pos: start });
      continue;
    }
    const two = src.slice(i, i + 2);
    if (['<=', '>=', '!=', '<>', '==', '&&', '||'].includes(two)) {
      toks.push({ t: 'op', v: two, pos: start });
      i += 2;
      continue;
    }
    if ('+-*/^(),.=<>!&%[]×÷'.includes(ch)) {
      const v = ch === '×' ? '*' : ch === '÷' ? '/' : ch;
      toks.push({ t: 'op', v, pos: start });
      i++;
      continue;
    }
    throw new ExprError(`Unexpected "${ch}"`);
  }
  toks.push({ t: 'eof', v: '', pos: src.length });
  return toks;
};

// ---------------------------------------------------------------------------
// Parser (precedence climbing)

export type Node =
  | { k: 'num'; v: number }
  | { k: 'str'; v: string }
  | { k: 'bool'; v: boolean }
  | { k: 'name'; name: string }
  | { k: 'cell'; ref: string }
  | { k: 'range'; from: string; to: string }
  | { k: 'unary'; op: string; e: Node }
  | { k: 'bin'; op: string; l: Node; r: Node }
  | { k: 'call'; name: string; args: Node[] }
  | { k: 'member'; obj: Node; field: string }
  | { k: 'index'; obj: Node; key: Node };

class Parser {
  private p = 0;
  constructor(private toks: Tok[]) {}
  private peek() { return this.toks[this.p]; }
  private next() { return this.toks[this.p++]; }
  private isOp(v: string) { const t = this.peek(); return t.t === 'op' && t.v === v; }
  private isWord(w: string) { const t = this.peek(); return t.t === 'ident' && t.v.toLowerCase() === w; }
  private expect(v: string) {
    if (!this.isOp(v)) throw new ExprError(`Expected "${v}"`);
    this.p++;
  }

  parse(): Node {
    const n = this.or();
    if (this.peek().t !== 'eof') throw new ExprError(`Unexpected "${this.peek().v}"`);
    return n;
  }

  private or(): Node {
    let l = this.and();
    while (this.isOp('||') || this.isWord('or')) { this.p++; l = { k: 'bin', op: 'or', l, r: this.and() }; }
    return l;
  }
  private and(): Node {
    let l = this.not();
    while (this.isOp('&&') || this.isWord('and')) { this.p++; l = { k: 'bin', op: 'and', l, r: this.not() }; }
    return l;
  }
  private not(): Node {
    if (this.isOp('!') || this.isWord('not')) {
      // `not(` with parentheses is still the operator applied to a group.
      this.p++;
      return { k: 'unary', op: 'not', e: this.not() };
    }
    return this.cmp();
  }
  private cmp(): Node {
    let l = this.concat();
    for (;;) {
      const t = this.peek();
      if (t.t === 'op' && ['=', '==', '!=', '<>', '<', '<=', '>', '>='].includes(t.v)) {
        this.p++;
        const op = t.v === '==' ? '=' : t.v === '<>' ? '!=' : t.v;
        l = { k: 'bin', op, l, r: this.concat() };
      } else return l;
    }
  }
  private concat(): Node {
    let l = this.add();
    while (this.isOp('&')) { this.p++; l = { k: 'bin', op: '&', l, r: this.add() }; }
    return l;
  }
  private add(): Node {
    let l = this.mul();
    while (this.isOp('+') || this.isOp('-')) { const op = this.next().v; l = { k: 'bin', op, l, r: this.mul() }; }
    return l;
  }
  private mul(): Node {
    let l = this.unary();
    while (this.isOp('*') || this.isOp('/')) { const op = this.next().v; l = { k: 'bin', op, l, r: this.unary() }; }
    return l;
  }
  private unary(): Node {
    if (this.isOp('-')) { this.p++; return { k: 'unary', op: '-', e: this.unary() }; }
    if (this.isOp('+')) { this.p++; return this.unary(); }
    return this.pow();
  }
  private pow(): Node {
    const base = this.postfix();
    if (this.isOp('^')) { this.p++; return { k: 'bin', op: '^', l: base, r: this.unary() }; }
    return base;
  }
  private postfix(): Node {
    let n = this.primary();
    for (;;) {
      if (this.isOp('%')) { this.p++; n = { k: 'bin', op: '/', l: n, r: { k: 'num', v: 100 } }; continue; }
      if (this.isOp('.')) {
        this.p++;
        const t = this.next();
        if (t.t !== 'ident' && t.t !== 'cell') throw new ExprError('Expected a field name after "."');
        n = { k: 'member', obj: n, field: t.v };
        continue;
      }
      if (this.isOp('[')) {
        this.p++;
        const key = this.or();
        this.expect(']');
        n = { k: 'index', obj: n, key };
        continue;
      }
      return n;
    }
  }
  private primary(): Node {
    const t = this.next();
    if (t.t === 'num') return { k: 'num', v: parseFloat(t.v) };
    if (t.t === 'str') return { k: 'str', v: t.v };
    if (t.t === 'cell') {
      if (t.v.includes(':')) {
        const [from, to] = t.v.split(':');
        return { k: 'range', from: from.toUpperCase(), to: to.toUpperCase() };
      }
      if (this.isOp('(')) return this.call(t.v);
      return { k: 'cell', ref: t.v };
    }
    if (t.t === 'ident') {
      const lower = t.v.toLowerCase();
      if (lower === 'true') return { k: 'bool', v: true };
      if (lower === 'false') return { k: 'bool', v: false };
      if (this.isOp('(')) return this.call(t.v);
      return { k: 'name', name: t.v };
    }
    if (t.t === 'op' && t.v === '(') {
      const e = this.or();
      this.expect(')');
      return e;
    }
    if (t.t === 'eof') throw new ExprError('Formula is incomplete');
    throw new ExprError(`Unexpected "${t.v}"`);
  }
  private call(name: string): Node {
    this.expect('(');
    const args: Node[] = [];
    if (!this.isOp(')')) {
      args.push(this.or());
      while (this.isOp(',')) { this.p++; args.push(this.or()); }
    }
    this.expect(')');
    return { k: 'call', name, args };
  }
}

const parseCache = new Map<string, Node | ExprError>();

/** Parses `src` (a leading "=" is ignored). Throws ExprError. Results are cached. */
export const parse = (src: string): Node => {
  const key = src;
  let cached = parseCache.get(key);
  if (!cached) {
    try {
      const body = src.trim().replace(/^=/, '').trim();
      if (!body) throw new ExprError('Empty formula');
      cached = new Parser(tokenize(body)).parse();
    } catch (e) {
      cached = e instanceof ExprError ? e : new ExprError(String(e));
    }
    if (parseCache.size > 4000) parseCache.clear();
    parseCache.set(key, cached);
  }
  if (cached instanceof ExprError) throw cached;
  return cached;
};

/** Every bare name an expression mentions (lower-cased), for "used by" lookups. */
export const collectNames = (src: string): Set<string> => {
  const out = new Set<string>();
  let node: Node;
  try { node = parse(src); } catch { return out; }
  const walk = (n: Node) => {
    switch (n.k) {
      case 'name': out.add(n.name.toLowerCase()); break;
      case 'cell': out.add(n.ref.toLowerCase()); break;
      case 'unary': walk(n.e); break;
      case 'bin': walk(n.l); walk(n.r); break;
      case 'call': out.add(n.name.toLowerCase()); n.args.forEach(walk); break;
      case 'member': walk(n.obj); break;
      case 'index': walk(n.obj); walk(n.key); break;
      default: break;
    }
  };
  walk(node);
  return out;
};

// ---------------------------------------------------------------------------
// Evaluation

export interface Env {
  /** Resolve a bare name. Return `undefined` if unknown. */
  name(name: string): Value | undefined;
  /** Call a user-defined function (e.g. a curve). Return `undefined` if unknown. */
  callUser?(name: string, args: Value[]): Value | undefined;
  /** Table context: a single cell like "B3". */
  cell?(ref: string): Value;
  /** Table context: a range like A1:C4, as a flat list. */
  range?(from: string, to: string): Value[];
  member?(obj: Value, field: string): Value;
  index?(obj: Value, key: Value): Value;
  lookup?(collection: Value, key: Value, field: string): Value;
  linkSum?(links: Value, field: string): Value;
  rowCount?(collection: Value): number;
}

const isObj = (v: Value): v is CollectionValue | RowValue | LinksValue =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export const toNumber = (v: Value): number => {
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v === null || v === '') return 0;
  if (typeof v === 'string') {
    const s = v.trim().replace(/,/g, '');
    const pct = s.endsWith('%');
    const n = Number(pct ? s.slice(0, -1) : s);
    if (s !== '' && !Number.isNaN(n)) return pct ? n / 100 : n;
    throw new ExprError(`"${v}" is not a number`, '#VALUE');
  }
  if (Array.isArray(v)) {
    if (v.length === 1) return toNumber(v[0]);
    throw new ExprError('Expected one value but got a list — wrap it in SUM(), MAX()…', '#VALUE');
  }
  throw new ExprError('Expected a number', '#VALUE');
};

const toBool = (v: Value): boolean => {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  if (typeof v === 'string') return v.trim() !== '' && v.trim().toLowerCase() !== 'false' && v.trim() !== '0';
  if (v === null) return false;
  if (Array.isArray(v)) return v.length > 0;
  return true;
};

const toText = (v: Value): string => {
  if (v === null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return formatNumber(v);
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (Array.isArray(v)) return v.map(toText).join(', ');
  return '';
};

/** Flattens lists (ranges, columns) into numbers, skipping blanks and text like spreadsheets do. */
const numbersOf = (vals: Value[]): number[] => {
  const out: number[] = [];
  const visit = (v: Value, direct: boolean) => {
    if (Array.isArray(v)) { v.forEach((x) => visit(x, false)); return; }
    if (typeof v === 'number') { out.push(v); return; }
    if (typeof v === 'boolean') { if (direct) out.push(v ? 1 : 0); return; }
    if (typeof v === 'string') {
      const s = v.trim().replace(/,/g, '');
      if (s !== '' && !Number.isNaN(Number(s))) out.push(Number(s));
      else if (direct && s !== '') throw new ExprError(`"${v}" is not a number`, '#VALUE');
    }
  };
  vals.forEach((v) => visit(v, true));
  return out;
};

const finite = (n: number): number => {
  if (Number.isNaN(n)) throw new ExprError('Result is not a number', '#NUM');
  if (!Number.isFinite(n)) throw new ExprError('Result is infinite', '#NUM');
  // Like spreadsheets, keep 15 significant digits so 100 * 1.15 is exactly 115.
  return n === 0 ? 0 : parseFloat(n.toPrecision(15));
};

const compare = (op: string, a: Value, b: Value): boolean => {
  let x: number | string;
  let y: number | string;
  const an = typeof a === 'number' || typeof a === 'boolean' || a === null;
  const bn = typeof b === 'number' || typeof b === 'boolean' || b === null;
  if (an && bn) { x = toNumber(a); y = toNumber(b); }
  else {
    // Numeric text compares as a number when the other side is numeric.
    try { x = toNumber(a); y = toNumber(b); } catch { x = toText(a).toLowerCase(); y = toText(b).toLowerCase(); }
  }
  switch (op) {
    case '=': return x === y;
    case '!=': return x !== y;
    case '<': return x < y;
    case '<=': return x <= y;
    case '>': return x > y;
    case '>=': return x >= y;
    default: return false;
  }
};

type Builtin = (args: Value[], env: Env) => Value;
const argCount = (name: string, args: Value[], min: number, max = min) => {
  if (args.length < min || args.length > max) {
    const want = min === max ? `${min}` : max === Infinity ? `at least ${min}` : `${min}–${max}`;
    throw new ExprError(`${name}() takes ${want} argument${min === 1 && max === 1 ? '' : 's'}`);
  }
};

const BUILTINS: Record<string, Builtin> = {
  SUM: (a) => numbersOf(a).reduce((s, n) => s + n, 0),
  AVERAGE: (a) => { const n = numbersOf(a); if (!n.length) throw new ExprError('AVERAGE() of nothing', '#DIV/0'); return n.reduce((s, x) => s + x, 0) / n.length; },
  MIN: (a) => { const n = numbersOf(a); return n.length ? Math.min(...n) : 0; },
  MAX: (a) => { const n = numbersOf(a); return n.length ? Math.max(...n) : 0; },
  COUNT: (a, env) => {
    if (a.length === 1 && isObj(a[0]) && (a[0] as CollectionValue).kind === 'collection' && env.rowCount) return env.rowCount(a[0]);
    return numbersOf(a).length;
  },
  ROUND: (a) => { argCount('ROUND', a, 1, 2); const d = a.length > 1 ? toNumber(a[1]) : 0; const f = Math.pow(10, d); return Math.round(toNumber(a[0]) * f) / f; },
  FLOOR: (a) => { argCount('FLOOR', a, 1, 2); const s = a.length > 1 ? toNumber(a[1]) : 1; return Math.floor(toNumber(a[0]) / s) * s; },
  CEIL: (a) => { argCount('CEIL', a, 1, 2); const s = a.length > 1 ? toNumber(a[1]) : 1; return Math.ceil(toNumber(a[0]) / s) * s; },
  ABS: (a) => { argCount('ABS', a, 1); return Math.abs(toNumber(a[0])); },
  SQRT: (a) => { argCount('SQRT', a, 1); return finite(Math.sqrt(toNumber(a[0]))); },
  POW: (a) => { argCount('POW', a, 2); return finite(Math.pow(toNumber(a[0]), toNumber(a[1]))); },
  EXP: (a) => { argCount('EXP', a, 1); return finite(Math.exp(toNumber(a[0]))); },
  LN: (a) => { argCount('LN', a, 1); return finite(Math.log(toNumber(a[0]))); },
  LOG: (a) => { argCount('LOG', a, 1, 2); const b = a.length > 1 ? toNumber(a[1]) : 10; return finite(Math.log(toNumber(a[0])) / Math.log(b)); },
  MOD: (a) => { argCount('MOD', a, 2); const d = toNumber(a[1]); if (d === 0) throw new ExprError('MOD() by zero', '#DIV/0'); const n = toNumber(a[0]); return ((n % d) + d) % d; },
  CLAMP: (a) => { argCount('CLAMP', a, 3); return Math.min(Math.max(toNumber(a[0]), toNumber(a[1])), toNumber(a[2])); },
  LERP: (a) => { argCount('LERP', a, 3); const x = toNumber(a[0]); return x + (toNumber(a[1]) - x) * toNumber(a[2]); },
  PI: (a) => { argCount('PI', a, 0); return Math.PI; },
  AND: (a) => a.every(toBool),
  OR: (a) => a.some(toBool),
  NOT: (a) => { argCount('NOT', a, 1); return !toBool(a[0]); },
  TEXT: (a) => { argCount('TEXT', a, 1); return toText(a[0]); },
  LOOKUP: (a, env) => {
    argCount('LOOKUP', a, 3);
    if (!env.lookup) throw new ExprError('LOOKUP() needs a collection');
    return env.lookup(a[0], a[1], toText(a[2]));
  },
  LINKSUM: (a, env) => {
    argCount('LINKSUM', a, 2);
    if (!env.linkSum) throw new ExprError('LINKSUM() needs a link field');
    return env.linkSum(a[0], toText(a[1]));
  },
};
BUILTINS.AVG = BUILTINS.AVERAGE;
BUILTINS.CEILING = BUILTINS.CEIL;
BUILTINS.POWER = BUILTINS.POW;

export const BUILTIN_NAMES = Object.keys(BUILTINS);
export const RESERVED_NAMES = new Set([...BUILTIN_NAMES.map((n) => n.toLowerCase()), 'true', 'false', 'and', 'or', 'not', 'if', 'curve', 'pi', 'e']);

export const evaluateNode = (n: Node, env: Env): Value => {
  switch (n.k) {
    case 'num': return n.v;
    case 'str': return n.v;
    case 'bool': return n.v;
    case 'name': {
      const v = env.name(n.name);
      if (v !== undefined) return v;
      const lower = n.name.toLowerCase();
      if (lower === 'pi') return Math.PI;
      if (lower === 'e') return Math.E;
      throw new ExprError(`Unknown name "${n.name}"`, '#NAME?');
    }
    case 'cell': {
      // Outside a table a cell-looking word may still be a field or variable name.
      const asName = env.name(n.ref);
      if (asName !== undefined) return asName;
      if (env.cell) return env.cell(n.ref.toUpperCase());
      throw new ExprError(`Unknown name "${n.ref}"`, '#NAME?');
    }
    case 'range': {
      if (!env.range) throw new ExprError('Cell ranges only work inside a table', '#REF!');
      return env.range(n.from, n.to);
    }
    case 'unary': {
      const v = evaluateNode(n.e, env);
      if (n.op === '-') return -toNumber(v);
      return !toBool(v);
    }
    case 'bin': {
      if (n.op === 'and') return toBool(evaluateNode(n.l, env)) && toBool(evaluateNode(n.r, env));
      if (n.op === 'or') return toBool(evaluateNode(n.l, env)) || toBool(evaluateNode(n.r, env));
      const l = evaluateNode(n.l, env);
      const r = evaluateNode(n.r, env);
      switch (n.op) {
        case '&': return toText(l) + toText(r);
        case '+': return finite(toNumber(l) + toNumber(r));
        case '-': return finite(toNumber(l) - toNumber(r));
        case '*': return finite(toNumber(l) * toNumber(r));
        case '/': {
          const d = toNumber(r);
          if (d === 0) throw new ExprError('Division by zero', '#DIV/0');
          return finite(toNumber(l) / d);
        }
        case '^': return finite(Math.pow(toNumber(l), toNumber(r)));
        default: return compare(n.op, l, r);
      }
    }
    case 'call': {
      const upper = n.name.toUpperCase();
      if (upper === 'IF') {
        if (n.args.length < 2 || n.args.length > 3) throw new ExprError('IF() takes 2–3 arguments');
        return toBool(evaluateNode(n.args[0], env))
          ? evaluateNode(n.args[1], env)
          : (n.args[2] ? evaluateNode(n.args[2], env) : false);
      }
      const args = n.args.map((a) => evaluateNode(a, env));
      if (upper === 'CURVE') {
        if (args.length !== 2) throw new ExprError('CURVE() takes a curve name and an x value');
        const res = env.callUser?.(toText(args[0]), [args[1]]);
        if (res === undefined) throw new ExprError(`No curve named "${toText(args[0])}"`, '#NAME?');
        return res;
      }
      const user = env.callUser?.(n.name, args);
      if (user !== undefined) return user;
      const fn = BUILTINS[upper];
      if (!fn) throw new ExprError(`Unknown function "${n.name}"`, '#NAME?');
      return fn(args, env);
    }
    case 'member': {
      const obj = evaluateNode(n.obj, env);
      if (!env.member) throw new ExprError(`Can't read ".${n.field}" here`);
      return env.member(obj, n.field);
    }
    case 'index': {
      const obj = evaluateNode(n.obj, env);
      const key = evaluateNode(n.key, env);
      if (Array.isArray(obj)) {
        const i = Math.round(toNumber(key));
        if (i < 1 || i > obj.length) throw new ExprError(`Item ${i} is out of range`, '#REF!');
        return obj[i - 1];
      }
      if (!env.index) throw new ExprError('Can\'t use [ ] here');
      return env.index(obj, key);
    }
  }
};

export type EvalResult = { ok: true; value: Value } | { ok: false; error: string; code: string };

export const evaluate = (src: string, env: Env): EvalResult => {
  try {
    return { ok: true, value: evaluateNode(parse(src), env) };
  } catch (e) {
    if (e instanceof ExprError) return { ok: false, error: e.message, code: e.code };
    if (e instanceof RangeError) return { ok: false, error: 'Formula is too deeply nested', code: '#ERR' };
    return { ok: false, error: String((e as any)?.message || e), code: '#ERR' };
  }
};

// ---------------------------------------------------------------------------
// Formatting

export const formatNumber = (n: number, maxDecimals = 4): string => {
  if (!Number.isFinite(n)) return String(n);
  const abs = Math.abs(n);
  if (abs !== 0 && (abs >= 1e15 || abs < 1e-6)) return n.toExponential(3).replace(/\.?0+e/, 'e');
  const decimals = abs >= 1000 ? Math.min(2, maxDecimals) : maxDecimals;
  return n.toLocaleString('en-US', { maximumFractionDigits: decimals });
};

export const formatValue = (v: Value, describe?: (v: Value) => string | undefined): string => {
  const custom = describe?.(v);
  if (custom !== undefined) return custom;
  if (v === null) return '';
  if (typeof v === 'number') return formatNumber(v);
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v.map((x) => formatValue(x, describe)).join(', ');
  return '';
};

/** Variable/curve/collection names: identifiers that can't be confused with cells or functions. */
export const validateName = (name: string): string | null => {
  const n = name.trim();
  if (!n) return 'Give it a name';
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(n)) return 'Use letters, numbers and _ only, starting with a letter';
  if (looksLikeCellRef(n)) return `"${n}" looks like a table cell — try another name`;
  if (RESERVED_NAMES.has(n.toLowerCase())) return `"${n}" is a built-in word`;
  return null;
};

/** Turns any label ("Sell Price") into an identifier-ish slug ("sell_price"). */
export const slugify = (label: string): string =>
  label.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

export const isCollectionValue = (v: Value): v is CollectionValue => isObj(v) && (v as any).kind === 'collection';
export const isRowValue = (v: Value): v is RowValue => isObj(v) && (v as any).kind === 'row';
export const isLinksValue = (v: Value): v is LinksValue => isObj(v) && (v as any).kind === 'links';
export { toText as valueToText, toBool as valueToBool };

/**
 * Rewrites references to `oldName` as `newName` inside a formula, leaving strings, field
 * accesses (`.name`) and everything else untouched. Returns the input if it can't be parsed.
 */
export const renameIdentifier = (src: string, oldName: string, newName: string): string => {
  if (!src || !oldName || oldName === newName) return src;
  const lead = /^\s*=?/.exec(src)![0];
  const body = src.slice(lead.length);
  let toks: Tok[];
  try { toks = tokenize(body); } catch { return src; }
  const target = oldName.toLowerCase();
  let out = '';
  let last = 0;
  toks.forEach((t, i) => {
    if ((t.t !== 'ident' && t.t !== 'cell') || t.v.toLowerCase() !== target) return;
    const prev = toks[i - 1];
    if (prev && prev.t === 'op' && prev.v === '.') return;
    const bracketed = body[t.pos] === '[';
    const len = bracketed ? body.indexOf(']', t.pos) - t.pos + 1 : t.v.length;
    const replacement = bracketed || /\s/.test(newName) ? `[${newName}]` : newName;
    out += body.slice(last, t.pos) + replacement;
    last = t.pos + len;
  });
  if (last === 0) return src;
  return lead + out + body.slice(last);
};

/** Same as renameIdentifier, for every `{{ … }}` placeholder in a piece of text/HTML. */
export const renameInPlaceholders = (text: string, oldName: string, newName: string): string =>
  text.replace(/\{\{([^{}]+)\}\}/g, (whole, inner) => {
    const next = renameIdentifier(inner, oldName, newName);
    return next === inner ? whole : `{{${next}}}`;
  });
