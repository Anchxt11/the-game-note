import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Eraser, MousePointer2, Pencil, Redo2, Undo2 } from 'lucide-react';
import { Box, Stroke, hitsPoint, hitsRect, moveStroke, newStrokeId, simplify, strokePath } from './strokes';
import { useBackButton } from '../utils/backButton';
import './draw.css';

/** Where stroke space sits on screen: client = origin + point * scale. */
export interface EditorView { x: number; y: number; scale: number }

/** The surface being drawn on owns its pan and zoom; the editor follows it. */
export interface EditorViewport {
  get: () => EditorView;
  subscribe: (onChange: () => void) => () => void;
  panBy: (dx: number, dy: number) => void;
  /** Zooms by `factor`, keeping the client point in place. */
  zoomBy: (factor: number, clientX: number, clientY: number) => void;
  wheel: (e: WheelEvent) => void;
}

interface Props {
  strokes: Stroke[];
  viewport: EditorViewport;
  /** Sketchpad page. Without one, the whole screen is the drawing surface. */
  page?: { w: number; h: number };
  /** Size of one pen-width step in stroke space. */
  unit: number;
  onSave: (strokes: Stroke[]) => void;
  onClose: () => void;
}

type Tool = 'pen' | 'select' | 'eraser';

type Action =
  | { kind: 'pen'; pts: number[]; raw: { x: number; y: number } }
  | { kind: 'erase'; last: { x: number; y: number }; ids: Set<string> }
  | { kind: 'move'; hitId: string; startX: number; startY: number; moved: boolean }
  | { kind: 'marquee'; hitId: string | null; toggle: boolean; before: Set<string>; startX: number; startY: number; moved: boolean }
  | { kind: 'pan'; lastX: number; lastY: number };

const COLORS = ['#f5f5f5', '#9a9ba3', '#1b1b1e', '#ff5c5c', '#ff9f43', '#ffd93d', '#4cd07d', '#2ec4b6', '#4c9aff', '#8b7cf7', '#e66bb0', '#b98a5e'];
const MIN_WIDTH = 0.1;
const MAX_WIDTH = 100;
const SLIDER_STEPS = 300;
/** The slider is logarithmic, so hairlines get as much of its travel as thick strokes. */
const widthAt = (pos: number) => {
  const w = MIN_WIDTH * (MAX_WIDTH / MIN_WIDTH) ** (pos / SLIDER_STEPS);
  return w < 10 ? Math.round(w * 10) / 10 : Math.round(w);
};
const sliderAt = (width: number) =>
  Math.round((SLIDER_STEPS * Math.log(Math.max(MIN_WIDTH, width) / MIN_WIDTH)) / Math.log(MAX_WIDTH / MIN_WIDTH));
const PEN_KEY = 'gn_pen';
/** Pointer travel, in screen pixels, before a press counts as a drag. */
const DRAG_THRESHOLD = 4;

const loadPen = (): { color: string; width: number } => {
  try {
    const p = JSON.parse(localStorage.getItem(PEN_KEY) || 'null');
    if (p && /^#[0-9a-f]{6}$/i.test(p.color) && p.width >= MIN_WIDTH && p.width <= MAX_WIDTH) return { color: p.color, width: p.width };
  } catch { /* fall through to the default pen */ }
  return { color: COLORS[0], width: 4 };
};

const StrokeShape = React.memo<{ stroke: Stroke; outline: number; dimmed: boolean }>(({ stroke, outline, dimmed }) => (
  <g opacity={dimmed ? 0.35 : undefined}>
    {outline > 0 && <path className="gn-stroke-outline" d={strokePath(stroke.pts)} strokeWidth={stroke.width + outline} />}
    <path d={strokePath(stroke.pts)} stroke={stroke.color} strokeWidth={stroke.width} />
  </g>
));

/** Full-screen stroke editor: pen, stroke select and stroke eraser, with its own undo history. */
export const StrokeEditor: React.FC<Props> = ({ strokes: initial, viewport, page, unit, onSave, onClose }) => {
  const [history, setHistory] = useState<{ steps: Stroke[][]; at: number }>({ steps: [initial], at: 0 });
  const strokes = history.steps[history.at];
  const dirty = strokes !== history.steps[0];

  const [tool, setToolState] = useState<Tool>('pen');
  const [pen, setPen] = useState(loadPen);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [erasing, setErasing] = useState<Set<string>>(new Set());
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [moveBy, setMoveBy] = useState<{ x: number; y: number } | null>(null);
  const [marquee, setMarquee] = useState<Box | null>(null);
  const [popover, setPopover] = useState<'color' | 'width' | null>(null);
  const [panning, setPanning] = useState(false);
  const [scale, setScale] = useState(() => viewport.get().scale);

  const rootRef = useRef<HTMLDivElement>(null);
  const planeRef = useRef<SVGGElement>(null);
  const liveRef = useRef<SVGPathElement>(null);
  const actionRef = useRef<{ id: number; act: Action } | null>(null);
  const touchesRef = useRef(new Map<number, { x: number; y: number }>());
  const penSeenRef = useRef(false);
  const spaceRef = useRef(false);
  const rafRef = useRef<number | null>(null);

  /** Commits sharing a `group` in a row become one undo step (dragging through a color picker). */
  const groupRef = useRef<string | null>(null);
  const commit = useCallback((next: Stroke[], group: string | null = null) => {
    const replace = group !== null && groupRef.current === group;
    groupRef.current = group;
    setHistory((h) => {
      const steps = [...h.steps.slice(0, h.at + (replace ? 0 : 1)), next];
      return { steps, at: steps.length - 1 };
    });
  }, []);
  const step = (by: number) => {
    if (actionRef.current) return;
    groupRef.current = null;
    setHistory((h) => ({ ...h, at: Math.min(h.steps.length - 1, Math.max(0, h.at + by)) }));
    setSelected(new Set());
    setHoverId(null);
  };

  const setTool = (t: Tool) => {
    setToolState(t);
    setPopover(null);
    setHoverId(null);
    if (t !== 'select') setSelected(new Set());
  };

  // Follow the surface's pan and zoom without re-rendering every stroke.
  useLayoutEffect(() => {
    const place = () => {
      const v = viewport.get();
      planeRef.current?.setAttribute('transform', `translate(${v.x} ${v.y}) scale(${v.scale})`);
      setScale(v.scale);
    };
    place();
    return viewport.subscribe(place);
  }, [viewport]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    (document.activeElement as HTMLElement | null)?.blur?.();
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (!actionRef.current) viewport.wheel(e);
    };
    root.addEventListener('wheel', onWheel, { passive: false });
    return () => root.removeEventListener('wheel', onWheel);
  }, [viewport]);

  useEffect(() => () => { if (rafRef.current !== null) cancelAnimationFrame(rafRef.current); }, []);

  const toLocal = (clientX: number, clientY: number) => {
    const v = viewport.get();
    return { x: (clientX - v.x) / v.scale, y: (clientY - v.y) / v.scale };
  };

  const strokeAt = (x: number, y: number, reachPx: number) => {
    const reach = reachPx / viewport.get().scale;
    for (let i = strokes.length - 1; i >= 0; i--) if (hitsPoint(strokes[i], x, y, reach)) return strokes[i];
    return null;
  };

  const drawLive = () => {
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      const a = actionRef.current?.act;
      liveRef.current?.setAttribute('d', a?.kind === 'pen' ? strokePath(a.pts, false) : '');
    });
  };

  const eraseTo = (act: Extract<Action, { kind: 'erase' }>, x: number, y: number, reachPx: number) => {
    const v = viewport.get();
    const reach = reachPx / v.scale;
    // Check along the way too, so a fast swipe doesn't jump over strokes.
    const steps = Math.max(1, Math.ceil((Math.hypot(x - act.last.x, y - act.last.y) * v.scale) / 4));
    let changed = false;
    for (let i = 1; i <= steps; i++) {
      const px = act.last.x + ((x - act.last.x) * i) / steps;
      const py = act.last.y + ((y - act.last.y) * i) / steps;
      for (const s of strokes) {
        if (!act.ids.has(s.id) && hitsPoint(s, px, py, reach)) { act.ids.add(s.id); changed = true; }
      }
    }
    act.last = { x, y };
    if (changed) setErasing(new Set(act.ids));
  };

  /** Ends the current action without keeping it. */
  const cancelAction = () => {
    const act = actionRef.current?.act;
    if (!act) return;
    actionRef.current = null;
    if (act.kind === 'marquee') setSelected(act.before);
    drawLive();
    setErasing(new Set());
    setMoveBy(null);
    setMarquee(null);
    setPanning(false);
  };

  const onPointerDown = (e: React.PointerEvent) => {
    setPopover(null);
    const isTouch = e.pointerType === 'touch';
    if (e.pointerType === 'pen') penSeenRef.current = true;
    if (isTouch) {
      touchesRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      // A second finger means pan and zoom, not a second stroke.
      if (touchesRef.current.size === 2) cancelAction();
      if (touchesRef.current.size >= 2) return;
    }
    if (actionRef.current || e.button === 2) return;
    e.currentTarget.setPointerCapture(e.pointerId);

    const p = toLocal(e.clientX, e.clientY);
    const reach = isTouch ? 14 : 6;
    let act: Action;
    // Once a stylus is in use, a finger (or a palm) only pans.
    if (e.button === 1 || spaceRef.current || (isTouch && penSeenRef.current)) {
      e.preventDefault();
      act = { kind: 'pan', lastX: e.clientX, lastY: e.clientY };
      setPanning(true);
    } else if (tool === 'eraser' || e.button === 5) {
      act = { kind: 'erase', last: p, ids: new Set() };
      setHoverId(null);
      eraseTo(act, p.x, p.y, reach);
    } else if (tool === 'pen') {
      act = { kind: 'pen', pts: [p.x, p.y], raw: p };
    } else {
      const hit = strokeAt(p.x, p.y, reach);
      const toggle = e.ctrlKey || e.metaKey;
      setHoverId(null);
      if (hit && !toggle) {
        if (!selected.has(hit.id)) setSelected(new Set([hit.id]));
        act = { kind: 'move', hitId: hit.id, startX: p.x, startY: p.y, moved: false };
      } else {
        const before = toggle ? selected : new Set<string>();
        if (!toggle) setSelected(before);
        act = { kind: 'marquee', hitId: hit?.id ?? null, toggle, before, startX: p.x, startY: p.y, moved: false };
      }
    }
    actionRef.current = { id: e.pointerId, act };
    drawLive();
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const touches = touchesRef.current;
    if (touches.has(e.pointerId)) {
      if (touches.size === 2) {
        const [a, b] = [...touches.values()];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        const [c, d] = [...touches.values()];
        const nextMid = { x: (c.x + d.x) / 2, y: (c.y + d.y) / 2 };
        viewport.panBy(nextMid.x - mid.x, nextMid.y - mid.y);
        if (dist > 0) viewport.zoomBy(Math.hypot(c.x - d.x, c.y - d.y) / dist, nextMid.x, nextMid.y);
        return;
      }
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }

    const p = toLocal(e.clientX, e.clientY);
    const v = viewport.get();
    const cur = actionRef.current;
    if (!cur) {
      if (tool !== 'pen' && e.pointerType !== 'touch') setHoverId(strokeAt(p.x, p.y, 6)?.id ?? null);
      return;
    }
    if (cur.id !== e.pointerId) return;
    const { act } = cur;
    if (act.kind === 'pen') {
      const batch = e.nativeEvent.getCoalescedEvents?.() ?? [];
      for (const ev of batch.length > 0 ? batch : [e.nativeEvent]) {
        const q = toLocal(ev.clientX, ev.clientY);
        const n = act.pts.length;
        // Trail slightly behind the pointer to take the jitter out of the hand.
        const x = act.pts[n - 2] + (q.x - act.pts[n - 2]) * 0.6;
        const y = act.pts[n - 1] + (q.y - act.pts[n - 1]) * 0.6;
        act.raw = q;
        if (Math.hypot(x - act.pts[n - 2], y - act.pts[n - 1]) * v.scale >= 1) act.pts.push(x, y);
      }
      drawLive();
    } else if (act.kind === 'erase') {
      eraseTo(act, p.x, p.y, e.pointerType === 'touch' ? 14 : 6);
    } else if (act.kind === 'pan') {
      viewport.panBy(e.clientX - act.lastX, e.clientY - act.lastY);
      act.lastX = e.clientX;
      act.lastY = e.clientY;
    } else {
      if (!act.moved && Math.hypot(p.x - act.startX, p.y - act.startY) * v.scale < DRAG_THRESHOLD) return;
      act.moved = true;
      if (act.kind === 'move') {
        setMoveBy({ x: p.x - act.startX, y: p.y - act.startY });
      } else {
        const rect = { x: Math.min(p.x, act.startX), y: Math.min(p.y, act.startY), w: Math.abs(p.x - act.startX), h: Math.abs(p.y - act.startY) };
        setMarquee(rect);
        // Like Ctrl+drag on the canvas: strokes in the box flip, the rest keep their state.
        const next = new Set(act.before);
        for (const s of strokes) if (hitsRect(s, rect)) { if (act.before.has(s.id)) next.delete(s.id); else next.add(s.id); }
        setSelected(next);
      }
    }
  };

  const onPointerUp = (e: React.PointerEvent) => {
    touchesRef.current.delete(e.pointerId);
    const cur = actionRef.current;
    if (!cur || cur.id !== e.pointerId) return;
    actionRef.current = null;
    const { act } = cur;
    if (act.kind === 'pen') {
      const n = act.pts.length;
      if (act.raw.x !== act.pts[n - 2] || act.raw.y !== act.pts[n - 1]) act.pts.push(act.raw.x, act.raw.y);
      const stroke: Stroke = {
        id: newStrokeId(),
        color: pen.color,
        width: pen.width * unit,
        pts: simplify(act.pts, 0.35 / viewport.get().scale),
      };
      if (!page || hitsRect(stroke, { x: 0, y: 0, w: page.w, h: page.h })) commit([...strokes, stroke]);
      drawLive();
    } else if (act.kind === 'erase') {
      if (act.ids.size > 0) commit(strokes.filter((s) => !act.ids.has(s.id)));
      setErasing(new Set());
    } else if (act.kind === 'pan') {
      setPanning(false);
    } else if (act.kind === 'move') {
      if (act.moved) {
        const p = toLocal(e.clientX, e.clientY);
        const dx = p.x - act.startX;
        const dy = p.y - act.startY;
        commit(strokes.map((s) => (selected.has(s.id) ? moveStroke(s, dx, dy) : s)));
      } else {
        setSelected(new Set([act.hitId]));
      }
      setMoveBy(null);
    } else {
      setMarquee(null);
      if (!act.moved && act.toggle && act.hitId) {
        const next = new Set(act.before);
        if (!next.delete(act.hitId)) next.add(act.hitId);
        setSelected(next);
      }
    }
  };

  const removeSelected = () => {
    if (selected.size === 0) return;
    commit(strokes.filter((s) => !selected.has(s.id)));
    setSelected(new Set());
  };

  const restyle = (patch: { color?: string; width?: number }, group?: string) => {
    const nextPen = { ...pen, ...patch };
    setPen(nextPen);
    try { localStorage.setItem(PEN_KEY, JSON.stringify(nextPen)); } catch { /* the choice just isn't remembered */ }
    if (selected.size > 0) {
      commit(strokes.map((s) => (selected.has(s.id)
        ? { ...s, color: patch.color ?? s.color, width: patch.width ? patch.width * unit : s.width }
        : s)), group);
    }
  };

  // Back never drops unsaved strokes; the Discard button does.
  useBackButton(true, () => {
    if (popover) setPopover(null);
    else if (selected.size > 0) setSelected(new Set());
    else if (!dirty) onClose();
  });

  const save = () => { if (dirty && !actionRef.current) onSave(strokes); };

  // While the editor is open every key belongs to it: the board's own shortcuts would delete
  // or undo cards behind the overlay.
  const onKeyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  onKeyRef.current = (e) => {
    e.stopImmediatePropagation();
    const key = e.key.toLowerCase();
    if (e.type === 'keyup') {
      if (key === ' ') { spaceRef.current = false; if (!actionRef.current) setPanning(false); }
      return;
    }
    const ctrl = e.ctrlKey || e.metaKey;
    const handled = () => {
      if (key === ' ') { spaceRef.current = true; setPanning(true); return true; }
      if (key === 'escape') {
        if (actionRef.current) cancelAction();
        else if (popover) setPopover(null);
        else if (selected.size > 0) setSelected(new Set());
        else if (!dirty) onClose(); // unsaved strokes are only dropped by the Discard button
        return true;
      }
      if (ctrl && key === 'z') { step(e.shiftKey ? 1 : -1); return true; }
      if (ctrl && key === 'y') { step(1); return true; }
      if (ctrl && (key === 's' || key === 'enter')) { save(); return true; }
      if (ctrl && key === 'a') { setTool('select'); setSelected(new Set(strokes.map((s) => s.id))); return true; }
      if (ctrl || e.altKey) return false;
      if (key === 'delete' || key === 'backspace') { if (!actionRef.current) removeSelected(); return true; }
      if (key === 'p') { setTool('pen'); return true; }
      if (key === 'v') { setTool('select'); return true; }
      if (key === 'e') { setTool('eraser'); return true; }
      return false;
    };
    if (handled()) e.preventDefault();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => onKeyRef.current(e);
    const onBlur = () => { spaceRef.current = false; };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKey, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onKey, true);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  const canRestyle = tool === 'pen' || selected.size > 0;
  const picked = strokes.find((s) => selected.has(s.id));
  const color = picked ? picked.color : pen.color;
  const width = picked ? picked.width / unit : pen.width;
  const widthLabel = String(Number(width.toFixed(1)));
  const [slider, setSlider] = useState({ pos: 0, width: 0 });
  // Neighbouring positions can round to one width, so the thumb keeps its own place until the width changes elsewhere.
  const sliderPos = Math.abs(slider.width - width) < 0.01 ? slider.pos : sliderAt(width);
  const slideWidth = (pos: number) => {
    const w = widthAt(pos);
    setSlider({ pos, width: w });
    if (Math.abs(w - width) >= 0.01) restyle({ width: w }, `width:${[...selected].join()}`);
  };
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();

  const shape = (s: Stroke) => (
    <StrokeShape
      key={s.id}
      stroke={s}
      outline={selected.has(s.id) ? 4 / scale : (hoverId === s.id && tool === 'select' ? 2 / scale : 0)}
      dimmed={erasing.has(s.id) || (hoverId === s.id && tool === 'eraser')}
    />
  );
  const moveTransform = moveBy ? `translate(${moveBy.x} ${moveBy.y})` : undefined;

  return createPortal(
    <div
      ref={rootRef}
      className={`gn-stroke-editor ${page ? 'is-sketchpad' : ''}`}
      role="dialog"
      aria-label={page ? 'Sketchpad' : 'Draw on the canvas'}
      onPointerDown={stop}
      onMouseDown={stop}
      onClick={stop}
      onDoubleClick={stop}
      onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}
    >
      <svg
        className={`gn-stroke-surface tool-${tool} ${panning ? 'is-panning' : ''} ${hoverId ? 'is-over-stroke' : ''}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={() => setHoverId(null)}
      >
        {page && <defs><clipPath id="gn-sketch-page"><rect width={page.w} height={page.h} /></clipPath></defs>}
        <g ref={planeRef}>
          {page && <rect className="gn-sketch-page" width={page.w} height={page.h} />}
          <g clipPath={page ? 'url(#gn-sketch-page)' : undefined}>
            {strokes.map((s) => (moveTransform && selected.has(s.id) ? <g key={s.id} transform={moveTransform}>{shape(s)}</g> : shape(s)))}
            <path ref={liveRef} stroke={pen.color} strokeWidth={pen.width * unit} />
          </g>
          {marquee && <rect className="gn-stroke-marquee" x={marquee.x} y={marquee.y} width={marquee.w} height={marquee.h} />}
        </g>
      </svg>

      <div className="gn-stroke-toolbar">
        {popover === 'color' && (
          <div className="gn-stroke-popover gn-stroke-colors">
            {COLORS.map((c) => (
              <button key={c} className={c === color ? 'active' : ''} style={{ background: c }} title={c} onClick={() => { restyle({ color: c }); setPopover(null); }} />
            ))}
            <label className="gn-stroke-custom" title="Custom color">
              Custom
              <input type="color" value={color} onChange={(e) => restyle({ color: e.target.value }, `custom:${[...selected].join()}`)} />
            </label>
          </div>
        )}
        {popover === 'width' && (
          <div className="gn-stroke-popover gn-stroke-widths">
            <div className="gn-stroke-width-preview">
              <span style={{ width: width * unit * scale, height: width * unit * scale, background: color }} />
            </div>
            <input
              type="range"
              min={0}
              max={SLIDER_STEPS}
              value={sliderPos}
              aria-label="Thickness"
              aria-valuetext={`${widthLabel} px`}
              onChange={(e) => slideWidth(Number(e.target.value))}
              onPointerUp={() => { groupRef.current = null; }}
            />
            <output>{widthLabel} px</output>
          </div>
        )}
        <button className={tool === 'pen' ? 'active' : ''} title="Pen (P)" onClick={() => setTool('pen')}><Pencil size={19} /></button>
        <button className={tool === 'select' ? 'active' : ''} title="Select strokes (V). Ctrl+drag adds more" onClick={() => setTool('select')}><MousePointer2 size={19} /></button>
        <button className={tool === 'eraser' ? 'active' : ''} title="Erase strokes (E)" onClick={() => setTool('eraser')}><Eraser size={19} /></button>
        <i />
        <button title="Color" disabled={!canRestyle} onClick={() => setPopover(popover === 'color' ? null : 'color')}>
          <span className="gn-stroke-swatch" style={{ background: color }} />
        </button>
        <button title="Thickness" disabled={!canRestyle} onClick={() => setPopover(popover === 'width' ? null : 'width')}>
          <svg width="20" height="20" viewBox="0 0 20 20" className="gn-stroke-squiggle"><path d="M2 11C6 8 12 2 13 4S3 13 5 14s9-6 10-4-4 5-2 6 3-1 5-1" /></svg>
        </button>
        <i />
        <button title="Undo (Ctrl+Z)" disabled={history.at === 0} onClick={() => step(-1)}><Undo2 size={19} /></button>
        <button title="Redo (Ctrl+Shift+Z)" disabled={history.at === history.steps.length - 1} onClick={() => step(1)}><Redo2 size={19} /></button>
        <button className="gn-stroke-text-btn" onClick={onClose}>{dirty ? 'Discard' : 'Cancel'}</button>
        <button className="gn-stroke-text-btn primary" disabled={!dirty} title="Save (Ctrl+S)" onClick={save}>Save</button>
      </div>
    </div>,
    document.body,
  );
};

/** Sketchpad: a page fitted to the screen, with its own pan and zoom. */
export const Sketchpad: React.FC<Omit<Props, 'viewport' | 'page'> & { page: { w: number; h: number } }> = ({ page, ...rest }) => {
  const [viewport] = useState<EditorViewport>(() => {
    let view: EditorView;
    let touched = false;
    let fitScale = 1;
    const listeners = new Set<() => void>();
    const fit = () => {
      const W = window.innerWidth;
      const H = window.innerHeight;
      fitScale = Math.max(0.1, Math.min((W - 48) / page.w, (H - 130) / page.h));
      view = { scale: fitScale, x: (W - page.w * fitScale) / 2, y: Math.max(16, (H - 90 - page.h * fitScale) / 2) };
    };
    fit();
    const move = (x: number, y: number, scale: number) => {
      // Always leave a piece of the page on screen to come back to.
      const keep = 120;
      touched = true;
      view = {
        scale,
        x: Math.min(window.innerWidth - keep, Math.max(keep - page.w * scale, x)),
        y: Math.min(window.innerHeight - keep, Math.max(keep - page.h * scale, y)),
      };
      listeners.forEach((l) => l());
    };
    const onResize = () => {
      if (touched) return;
      fit();
      listeners.forEach((l) => l());
    };
    const zoomBy = (factor: number, cx: number, cy: number) => {
      const scale = Math.min(fitScale * 8, Math.max(fitScale * 0.5, view.scale * factor));
      const k = scale / view.scale;
      move(cx - (cx - view.x) * k, cy - (cy - view.y) * k, scale);
    };
    const panBy = (dx: number, dy: number) => move(view.x + dx, view.y + dy, view.scale);
    return {
      get: () => view,
      subscribe: (l) => {
        if (listeners.size === 0) window.addEventListener('resize', onResize);
        listeners.add(l);
        return () => {
          listeners.delete(l);
          if (listeners.size === 0) window.removeEventListener('resize', onResize);
        };
      },
      panBy,
      zoomBy,
      wheel: (e) => {
        const unitPx = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? window.innerHeight : 1;
        const dx = e.deltaX * unitPx;
        const dy = e.deltaY * unitPx;
        if (e.ctrlKey || e.metaKey) zoomBy(Math.exp(-Math.max(-200, Math.min(200, dy)) * 0.002), e.clientX, e.clientY);
        else if (e.shiftKey && dx === 0) panBy(-dy, 0);
        else panBy(-dx, -dy);
      },
    };
  });
  return <StrokeEditor {...rest} page={page} viewport={viewport} />;
};
