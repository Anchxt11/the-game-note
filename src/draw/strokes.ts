import type { Element } from '../types';

// Strokes for the two hand-drawn cards:
//  - `drawing`: drawn straight onto the canvas; `content.box` is the part of stroke space it shows
//  - `sketch`: a sketchpad with a fixed page; `content.page` is the page size
//
// Stroke coordinates never move once drawn. Extending a drawing changes its box, not its
// points, which keeps strokes comparable when two people edit the same drawing.

export interface Stroke {
  id: string;
  color: string;
  width: number;
  /** x0, y0, x1, y1, ... */
  pts: number[];
}

/** As saved: points in tenths of a unit, each relative to the previous one, to keep syncs small. */
interface StoredStroke { id: string; c: string; w: number; p: number[] }

export interface Box { x: number; y: number; w: number; h: number }

export const SKETCH_PAGE = { w: 1200, h: 750 };
export const SKETCH_CARD = { width: 360, height: 225 };
const PADDING = 10;

export const isStrokeCard = (type?: string) => type === 'drawing' || type === 'sketch';

export const newStrokeId = () => Math.random().toString(36).slice(2, 10);

export function encodeStrokes(strokes: Stroke[]): StoredStroke[] {
  return strokes.map((s) => {
    const p: number[] = [];
    let px = 0;
    let py = 0;
    for (let i = 0; i < s.pts.length; i += 2) {
      const x = Math.round(s.pts[i] * 10);
      const y = Math.round(s.pts[i + 1] * 10);
      p.push(x - px, y - py);
      px = x;
      py = y;
    }
    return { id: s.id, c: s.color, w: Number(s.width.toFixed(4)), p };
  });
}

export function decodeStrokes(raw: unknown): Stroke[] {
  if (!Array.isArray(raw)) return [];
  return (raw as StoredStroke[]).filter((s) => s && Array.isArray(s.p) && s.p.length >= 2).map((s) => {
    const pts = new Array<number>(s.p.length - (s.p.length % 2));
    let x = 0;
    let y = 0;
    for (let i = 0; i < pts.length; i += 2) {
      x += s.p[i];
      y += s.p[i + 1];
      pts[i] = x / 10;
      pts[i + 1] = y / 10;
    }
    return { id: s.id, color: s.c, width: s.w, pts };
  });
}

/** The area of stroke space a card shows. */
export function boxOf(el: Pick<Element, 'element_type' | 'width' | 'height' | 'content'>): Box {
  const c = el.content || {};
  if (el.element_type === 'sketch') {
    const [w, h] = Array.isArray(c.page) ? c.page : [SKETCH_PAGE.w, SKETCH_PAGE.h];
    return { x: 0, y: 0, w: w || SKETCH_PAGE.w, h: h || SKETCH_PAGE.h };
  }
  const [x, y, w, h] = Array.isArray(c.box) ? c.box : [0, 0, el.width, el.height];
  return { x, y, w: w || 1, h: h || 1 };
}

const boundsCache = new WeakMap<Stroke, Box>();
/** Bounds of the stroke's centre line (its width not included). */
export function strokeBounds(s: Stroke): Box {
  let b = boundsCache.get(s);
  if (!b) {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (let i = 0; i < s.pts.length; i += 2) {
      x0 = Math.min(x0, s.pts[i]);
      x1 = Math.max(x1, s.pts[i]);
      y0 = Math.min(y0, s.pts[i + 1]);
      y1 = Math.max(y1, s.pts[i + 1]);
    }
    b = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    boundsCache.set(s, b);
  }
  return b;
}

/** Box around all strokes, with a little breathing room. */
export function drawingBox(strokes: Stroke[]): Box {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const s of strokes) {
    const b = strokeBounds(s);
    const m = s.width / 2 + PADDING;
    x0 = Math.min(x0, b.x - m);
    y0 = Math.min(y0, b.y - m);
    x1 = Math.max(x1, b.x + b.w + m);
    y1 = Math.max(y1, b.y + b.h + m);
  }
  const x = Math.floor(x0);
  const y = Math.floor(y0);
  return { x, y, w: Math.ceil(x1) - x, h: Math.ceil(y1) - y };
}

const f = (n: number) => Number(n.toFixed(2));

const pathCache = new WeakMap<number[], string>();
/** Smooth SVG path through the points (centripetal Catmull-Rom, which never loops or overshoots). */
export function strokePath(pts: number[], cache = true): string {
  const hit = cache ? pathCache.get(pts) : undefined;
  if (hit !== undefined) return hit;
  const n = pts.length / 2;
  let d = '';
  if (n > 0) d = `M${f(pts[0])} ${f(pts[1])}`;
  if (n === 1) d += 'l0.01 0'; // a dot: round caps draw it
  if (n === 2) d += `L${f(pts[2])} ${f(pts[3])}`;
  if (n > 2) {
    for (let i = 0; i < n - 1; i++) {
      const at = (k: number) => Math.min(n - 1, Math.max(0, k)) * 2;
      const [a, b, c, e] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
      const x1 = pts[b], y1 = pts[b + 1], x2 = pts[c], y2 = pts[c + 1];
      const d1 = Math.sqrt(Math.hypot(x1 - pts[a], y1 - pts[a + 1]));
      const d2 = Math.sqrt(Math.hypot(x2 - x1, y2 - y1));
      const d3 = Math.sqrt(Math.hypot(pts[e] - x2, pts[e + 1] - y2));
      let c1x = x1, c1y = y1, c2x = x2, c2y = y2;
      if (d1 > 1e-3) {
        const q = 3 * d1 * (d1 + d2);
        const k = 2 * d1 * d1 + 3 * d1 * d2 + d2 * d2;
        c1x = (d1 * d1 * x2 - d2 * d2 * pts[a] + k * x1) / q;
        c1y = (d1 * d1 * y2 - d2 * d2 * pts[a + 1] + k * y1) / q;
      }
      if (d3 > 1e-3) {
        const q = 3 * d3 * (d3 + d2);
        const k = 2 * d3 * d3 + 3 * d3 * d2 + d2 * d2;
        c2x = (d3 * d3 * x1 - d2 * d2 * pts[e] + k * x2) / q;
        c2y = (d3 * d3 * y1 - d2 * d2 * pts[e + 1] + k * y2) / q;
      }
      d += `C${f(c1x)} ${f(c1y)} ${f(c2x)} ${f(c2y)} ${f(x2)} ${f(y2)}`;
    }
  }
  if (cache) pathCache.set(pts, d);
  return d;
}

function segDist2(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax;
  const dy = by - ay;
  const len = dx * dx + dy * dy;
  const t = len === 0 ? 0 : Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / len));
  const ex = px - (ax + t * dx);
  const ey = py - (ay + t * dy);
  return ex * ex + ey * ey;
}

/** Drops points that don't change the shape by more than `tolerance` (Douglas-Peucker). */
export function simplify(pts: number[], tolerance: number): number[] {
  const n = pts.length / 2;
  if (n < 3) return pts;
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack: Array<[number, number]> = [[0, n - 1]];
  while (stack.length > 0) {
    const [a, b] = stack.pop()!;
    let worst = tolerance * tolerance;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const d = segDist2(pts[i * 2], pts[i * 2 + 1], pts[a * 2], pts[a * 2 + 1], pts[b * 2], pts[b * 2 + 1]);
      if (d > worst) { worst = d; at = i; }
    }
    if (at > 0) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[i * 2], pts[i * 2 + 1]);
  return out;
}

export function moveStroke(s: Stroke, dx: number, dy: number): Stroke {
  return { ...s, pts: s.pts.map((v, i) => v + (i % 2 === 0 ? dx : dy)) };
}

/** Whether a stroke passes within `reach` of the point. */
export function hitsPoint(s: Stroke, x: number, y: number, reach: number): boolean {
  const r = s.width / 2 + reach;
  const b = strokeBounds(s);
  if (x < b.x - r || x > b.x + b.w + r || y < b.y - r || y > b.y + b.h + r) return false;
  const { pts } = s;
  if (pts.length === 2) return Math.hypot(x - pts[0], y - pts[1]) <= r;
  for (let i = 0; i + 3 < pts.length; i += 2) {
    if (segDist2(x, y, pts[i], pts[i + 1], pts[i + 2], pts[i + 3]) <= r * r) return true;
  }
  return false;
}

/** Whether any part of the stroke, its thickness included, is inside or crosses the rectangle. */
export function hitsRect(s: Stroke, area: Box): boolean {
  // Growing the rectangle by half the thickness lets the test below work on the centre line.
  const m = s.width / 2;
  const rect = { x: area.x - m, y: area.y - m, w: area.w + s.width, h: area.h + s.width };
  const b = strokeBounds(s);
  const rx = rect.x + rect.w;
  const ry = rect.y + rect.h;
  if (b.x > rx || b.x + b.w < rect.x || b.y > ry || b.y + b.h < rect.y) return false;
  const { pts } = s;
  if (pts.length === 2) return true; // a dot: its bounds are the point itself
  for (let i = 0; i + 3 < pts.length; i += 2) {
    // Liang-Barsky clipping: does the segment have a part inside the rectangle?
    const x = pts[i], y = pts[i + 1];
    const dx = pts[i + 2] - x, dy = pts[i + 3] - y;
    let t0 = 0, t1 = 1;
    let inside = true;
    for (const [p, q] of [[-dx, x - rect.x], [dx, rx - x], [-dy, y - rect.y], [dy, ry - y]]) {
      if (p === 0) { if (q < 0) { inside = false; break; } continue; }
      const t = q / p;
      if (p < 0) t0 = Math.max(t0, t); else t1 = Math.min(t1, t);
      if (t0 > t1) { inside = false; break; }
    }
    if (inside) return true;
  }
  return false;
}

/**
 * Applies the edits made between `base` and `mine` on top of `theirs`, so saving keeps strokes
 * a collaborator added to the same drawing while it was open here. Untouched strokes in `mine`
 * are the very objects from `base`.
 */
export function mergeStrokes(base: Stroke[], mine: Stroke[], theirs: Stroke[]): Stroke[] {
  const baseById = new Map(base.map((s) => [s.id, s]));
  const mineById = new Map(mine.map((s) => [s.id, s]));
  const theirIds = new Set(theirs.map((s) => s.id));
  const out: Stroke[] = [];
  for (const t of theirs) {
    const b = baseById.get(t.id);
    if (!b) { out.push(t); continue; }
    const m = mineById.get(t.id);
    if (m) out.push(m === b ? t : m);
  }
  for (const m of mine) {
    if (theirIds.has(m.id)) continue;
    // Not in theirs: new here, or deleted there. A stroke changed here survives their delete.
    if (baseById.get(m.id) !== m) out.push(m);
  }
  return out;
}
