import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Spline, AlertTriangle, Link2 } from 'lucide-react';
import type { Element } from '../../types';
import { useSim } from '../../sim/SimContext';
import { validateName, formatNumber } from '../../sim/expr';
import { CURVE_KINDS, CurveContent, CurveKind, CurvePoint, defaultCurveParams } from '../../sim/model';
import type { SimRegistry } from '../../sim/registry';
import { CommitInput, FormulaInput, stopDrag } from './simUi';

interface Props {
  el: Element;
  isEditing: boolean;
  onContentChange: (id: string, content: any) => void;
  onSetEditingElement: (id: string | null) => void;
}

const SERIES_COLORS = ['#0ea597', '#df9a65', '#8b9cf7', '#e66b8d', '#d9c45b'];
const PLOT_H = 170;
const M = { top: 10, right: 12, bottom: 24, left: 46 };
const SAMPLES = 160;

const niceStep = (span: number, count: number) => {
  const raw = span / Math.max(1, count);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const nice = norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10;
  return nice * mag;
};

const ticks = (min: number, max: number, count: number) => {
  if (!(max > min)) return [min];
  const step = niceStep(max - min, count);
  const out: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step) out.push(Number(v.toPrecision(12)));
  return out;
};

const shortNum = (n: number) => {
  const a = Math.abs(n);
  if (a >= 1e9) return `${formatNumber(n / 1e9, 1)}B`;
  if (a >= 1e6) return `${formatNumber(n / 1e6, 1)}M`;
  if (a >= 1e4) return `${formatNumber(n / 1e3, 1)}k`;
  return formatNumber(n, a < 1 ? 2 : 1);
};

interface Series { name: string; color: string; el: Element; pts: { x: number; y: number }[]; error?: string }

const sampleCurve = (registry: SimRegistry, el: Element, min: number, max: number): { pts: { x: number; y: number }[]; error?: string } => {
  const pts: { x: number; y: number }[] = [];
  try {
    for (let i = 0; i <= SAMPLES; i++) {
      const x = min + ((max - min) * i) / SAMPLES;
      const y = registry.curveY(el, x);
      if (Number.isFinite(y)) pts.push({ x, y });
    }
    return { pts };
  } catch (e) {
    return { pts: [], error: (e as Error).message };
  }
};

export const CurveCard: React.FC<Props> = ({ el, isEditing, onContentChange, onSetEditingElement }) => {
  const { registry, renameReferences } = useSim();
  const c = el.content as CurveContent;
  const kind: CurveKind = c.kind || 'linear';
  const save = (patch: Partial<CurveContent>) => onContentChange(el.id, { ...el.content, ...patch });
  const nameProblem = registry.nameProblems.get(el.id) || validateName(c.name || '');
  const usedBy = useMemo(() => (nameProblem ? [] : registry.usedBy(c.name)), [registry, c.name, nameProblem]);

  // Live copy of points while dragging so the chart follows the pointer.
  const [dragPoints, setDragPoints] = useState<CurvePoint[] | null>(null);
  const points = dragPoints || c.points || [];
  const renderEl = useMemo(
    () => (dragPoints ? { ...el, content: { ...el.content, points: dragPoints } } : el),
    [el, dragPoints],
  );

  const domain = registry.curveDomain(el);
  const paramState = registry.curveParams(el);

  const series: Series[] = useMemo(() => {
    const main = sampleCurve(registry, renderEl, domain.min, domain.max);
    const out: Series[] = [{ name: c.name, color: SERIES_COLORS[0], el: renderEl, ...main }];
    (c.overlay || []).forEach((name, i) => {
      const entry = registry.get(name);
      if (!entry || entry.kind !== 'curve' || entry.el.id === el.id) return;
      out.push({ name: String(entry.el.content.name), color: SERIES_COLORS[(i + 1) % SERIES_COLORS.length], el: entry.el, ...sampleCurve(registry, entry.el, domain.min, domain.max) });
    });
    return out;
  }, [registry, renderEl, domain.min, domain.max, c.overlay, c.name, el.id]);

  const plotW = Math.max(200, (el.width || 380) - 28);
  const innerW = plotW - M.left - M.right;
  const innerH = PLOT_H - M.top - M.bottom;

  const yRange = useMemo(() => {
    let lo = Infinity;
    let hi = -Infinity;
    series.forEach((s) => s.pts.forEach((p) => { if (p.y < lo) lo = p.y; if (p.y > hi) hi = p.y; }));
    if (kind === 'points') points.forEach((p) => { if (p.y < lo) lo = p.y; if (p.y > hi) hi = p.y; });
    if (!Number.isFinite(lo)) return { min: 0, max: 1 };
    if (lo >= 0 && !(hi > 0 && (hi - lo) < hi * 0.2)) lo = 0;
    if (hi === lo) hi = lo + 1;
    const pad = (hi - lo) * 0.06;
    return { min: lo === 0 ? 0 : lo - pad, max: hi + pad };
  }, [series, kind, points]);

  const sx = (x: number) => M.left + ((x - domain.min) / (domain.max - domain.min)) * innerW;
  const sy = (y: number) => M.top + innerH - ((y - yRange.min) / (yRange.max - yRange.min)) * innerH;
  const ix = (px: number) => domain.min + ((px - M.left) / innerW) * (domain.max - domain.min);
  const iy = (py: number) => yRange.min + ((M.top + innerH - py) / innerH) * (yRange.max - yRange.min);

  const svgRef = useRef<SVGSVGElement>(null);
  const toLocal = (clientX: number, clientY: number) => {
    const r = svgRef.current!.getBoundingClientRect();
    return { x: ((clientX - r.left) / r.width) * plotW, y: ((clientY - r.top) / r.height) * PLOT_H };
  };

  const [hoverX, setHoverX] = useState<number | null>(null);
  const snap = (x: number) => {
    const clamped = Math.min(domain.max, Math.max(domain.min, x));
    return c.integer_x ? Math.round(clamped) : Number(clamped.toPrecision(4));
  };

  // ---- point editing (custom curves) ----
  const dragIndex = useRef<number | null>(null);
  const editPoints = isEditing && kind === 'points';
  const commitPoints = (next: CurvePoint[]) => save({ points: [...next].sort((a, b) => a.x - b.x) });
  const roundPt = (v: number, span: number) => {
    const dec = Math.max(0, 2 - Math.floor(Math.log10(Math.max(span, 1e-9))));
    return Number(v.toFixed(Math.min(4, dec)));
  };
  const placePoint = (clientX: number, clientY: number): CurvePoint => {
    const p = toLocal(clientX, clientY);
    let x = Math.min(domain.max, Math.max(domain.min, ix(p.x)));
    if (c.integer_x) x = Math.round(x);
    return { x: roundPt(x, domain.max - domain.min), y: roundPt(iy(p.y), yRange.max - yRange.min) };
  };

  useEffect(() => { if (!isEditing) setDragPoints(null); }, [isEditing]);

  const pathFor = (s: Series) => {
    if (s.pts.length === 0) return '';
    const stepped = s.el.content.kind === 'points' && s.el.content.interpolation === 'step';
    let d = `M${sx(s.pts[0].x).toFixed(1)},${sy(s.pts[0].y).toFixed(1)}`;
    for (let i = 1; i < s.pts.length; i++) {
      const p = s.pts[i];
      if (stepped) d += `H${sx(p.x).toFixed(1)}`;
      d += `L${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`;
    }
    return d;
  };

  const readout = hoverX !== null ? series.map((s) => {
    try { return { s, y: registry.curveY(s.el, hoverX) }; } catch { return { s, y: NaN }; }
  }) : null;

  const changeKind = (next: CurveKind) => {
    const patch: Partial<CurveContent> = { kind: next, params: { ...defaultCurveParams(next), ...pickKnown(c.params, next) } };
    if (next === 'points' && (!c.points || c.points.length < 2)) {
      // Start custom points from the shape currently on screen.
      const pts: CurvePoint[] = [];
      for (let i = 0; i <= 4; i++) {
        const x = domain.min + ((domain.max - domain.min) * i) / 4;
        let y = 0;
        try { y = registry.curveY(el, x); } catch { /* keep 0 */ }
        pts.push({ x: roundPt(x, domain.max - domain.min), y: roundPt(y, Math.abs(y) || 1) });
      }
      patch.points = pts;
    }
    save(patch);
  };

  const commitName = (raw: string) => {
    const next = raw.trim();
    if (next === c.name) return;
    const oldName = c.name;
    const oldWasMine = Boolean(oldName) && registry.get(oldName)?.el.id === el.id;
    save({ name: next });
    if (oldWasMine && !validateName(next) && registry.isNameFree(next, el.id)) renameReferences(oldName, next, el.id);
  };

  const otherCurves = registry.list('curve').filter((x) => x.id !== el.id);
  const mainError = series[0]?.error || domain.error;
  const xTicks = ticks(domain.min, domain.max, Math.max(2, Math.floor(innerW / 70)));
  const yTicks = ticks(yRange.min, yRange.max, 4);

  return (
    <div className={`gn-sim-card gn-curve-card ${isEditing ? 'editing' : ''}`}>
      <div className="gn-sim-head">
        <span className="gn-sim-badge curve" aria-hidden><Spline size={13} /></span>
        <span className={`gn-sim-name mono ${nameProblem ? 'bad' : ''}`} title={nameProblem || `Use as ${c.name}(x) in any formula`}>
          {c.name || 'unnamed'}
        </span>
        {nameProblem && <AlertTriangle size={13} className="gn-sim-warn-icon" aria-label={nameProblem} />}
        <span className="gn-sim-head-meta">{CURVE_KINDS[kind].label}</span>
      </div>

      <div className="gn-curve-plot">
        <svg
          ref={svgRef}
          width="100%"
          viewBox={`0 0 ${plotW} ${PLOT_H}`}
          className={editPoints ? 'editable' : ''}
          onPointerMove={(e) => {
            const p = toLocal(e.clientX, e.clientY);
            if (dragIndex.current !== null && editPoints) {
              const next = [...points];
              next[dragIndex.current] = placePoint(e.clientX, e.clientY);
              setDragPoints(next);
              setHoverX(next[dragIndex.current].x);
              return;
            }
            if (p.x >= M.left && p.x <= plotW - M.right) setHoverX(snap(ix(p.x)));
            else setHoverX(null);
          }}
          onPointerLeave={() => { if (dragIndex.current === null) setHoverX(null); }}
          onPointerUp={() => {
            if (dragIndex.current !== null) {
              dragIndex.current = null;
              if (dragPoints) commitPoints(dragPoints);
              setDragPoints(null);
            }
          }}
          onDoubleClick={(e) => {
            if (!editPoints) return;
            e.stopPropagation();
            commitPoints([...points, placePoint(e.clientX, e.clientY)]);
          }}
          {...(editPoints ? { onPointerDown: (e: React.PointerEvent) => e.stopPropagation(), onMouseDown: (e: React.MouseEvent) => e.stopPropagation() } : {})}
        >
          {yTicks.map((t) => (
            <g key={`y${t}`}>
              <line x1={M.left} x2={plotW - M.right} y1={sy(t)} y2={sy(t)} className="gn-curve-grid" />
              <text x={M.left - 6} y={sy(t) + 3.5} className="gn-curve-tick" textAnchor="end">{shortNum(t)}</text>
            </g>
          ))}
          {xTicks.map((t) => (
            <text key={`x${t}`} x={sx(t)} y={PLOT_H - 7} className="gn-curve-tick" textAnchor="middle">{shortNum(t)}</text>
          ))}
          <line x1={M.left} x2={M.left} y1={M.top} y2={M.top + innerH} className="gn-curve-axis" />
          <line x1={M.left} x2={plotW - M.right} y1={M.top + innerH} y2={M.top + innerH} className="gn-curve-axis" />

          {[...series].reverse().map((s, i) => (
            <path
              key={`${s.name}-${i}`}
              d={pathFor(s)}
              fill="none"
              stroke={s.color}
              strokeWidth={s === series[0] ? 2.25 : 1.75}
              strokeDasharray={s === series[0] ? undefined : '5 4'}
              strokeLinejoin="round"
            />
          ))}

          {kind === 'points' && points.map((p, i) => (
            <circle
              key={i}
              cx={sx(p.x)}
              cy={sy(p.y)}
              r={editPoints ? 5.5 : 3}
              className={`gn-curve-point ${editPoints ? 'editable' : ''}`}
              onPointerDown={editPoints ? (e) => {
                e.stopPropagation();
                (e.currentTarget.ownerSVGElement as SVGSVGElement).setPointerCapture(e.pointerId);
                dragIndex.current = i;
                setDragPoints([...points]);
              } : undefined}
              onContextMenu={editPoints ? (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (points.length > 2) commitPoints(points.filter((_, j) => j !== i));
              } : undefined}
            >
              <title>{`(${formatNumber(p.x)}, ${formatNumber(p.y)})${editPoints ? ' — drag to move, right-click to remove' : ''}`}</title>
            </circle>
          ))}

          {hoverX !== null && readout && (
            <g pointerEvents="none">
              <line x1={sx(hoverX)} x2={sx(hoverX)} y1={M.top} y2={M.top + innerH} className="gn-curve-cursor" />
              {readout.map(({ s, y }, i) => Number.isFinite(y) && (
                <circle key={i} cx={sx(hoverX)} cy={sy(y)} r={3.5} fill={s.color} stroke="#232428" strokeWidth={1.5} />
              ))}
            </g>
          )}
        </svg>
        {mainError && <div className="gn-curve-plot-error"><AlertTriangle size={13} /> {mainError}</div>}
      </div>

      <div className="gn-curve-readout">
        {hoverX !== null && readout ? (
          <>
            <span className="gn-curve-readout-x">{c.x_label || 'x'} {formatNumber(hoverX)}</span>
            {readout.map(({ s, y }, i) => (
              <span key={i} className="gn-curve-readout-y" style={{ color: s.color }}>
                {series.length > 1 ? `${s.name} ` : `${c.y_label || 'y'} `}<strong>{Number.isFinite(y) ? formatNumber(y, 2) : '—'}</strong>
              </span>
            ))}
          </>
        ) : (
          <>
            <span className="gn-curve-axis-labels">{c.y_label || 'y'} by {c.x_label || 'x'}, {formatNumber(domain.min)}–{formatNumber(domain.max)}</span>
            {series.length > 1 && (
              <span className="gn-curve-legend">
                {series.slice(1).map((s) => (
                  <span key={s.name}><i style={{ background: s.color }} />{s.name}</span>
                ))}
              </span>
            )}
          </>
        )}
      </div>

      {editPoints && <div className="gn-sim-hint" style={{ padding: '0 2px 6px' }}>Drag points to shape the curve. Double-click the chart to add one; right-click a point to remove it.</div>}

      {isEditing && (
        <div className="gn-sim-form" {...stopDrag}>
          <div className="gn-sim-grid2">
            <div>
              <label className="gn-sim-label">Name</label>
              <CommitInput value={c.name || ''} onCommit={commitName} invalid={Boolean(nameProblem)} className="mono" ariaLabel="Curve name" />
            </div>
            <div>
              <label className="gn-sim-label">Shape</label>
              <select className="gn-sim-select" value={kind} onChange={(e) => changeKind(e.target.value as CurveKind)} aria-label="Curve shape">
                {(Object.keys(CURVE_KINDS) as CurveKind[]).map((k) => <option key={k} value={k}>{CURVE_KINDS[k].label}</option>)}
              </select>
            </div>
          </div>
          {nameProblem && <div className="gn-sim-field-error">{nameProblem}</div>}
          <div className="gn-sim-hint mono">y = {CURVE_KINDS[kind].formula}</div>

          {CURVE_KINDS[kind].params.length > 0 && (
            <div className="gn-sim-grid2">
              {CURVE_KINDS[kind].params.map((p) => (
                <div key={p.key} title={p.hint}>
                  <label className="gn-sim-label">{p.label} <span className="gn-sim-label-hint">{p.hint}</span></label>
                  <FormulaInput
                    value={String(c.params?.[p.key] ?? p.default)}
                    onCommit={(v) => save({ params: { ...(c.params || {}), [p.key]: v } })}
                    ariaLabel={p.label}
                  />
                </div>
              ))}
            </div>
          )}
          {paramState.error && <div className="gn-sim-field-error">{paramState.error}</div>}

          {kind === 'points' && (
            <div className="gn-sim-inline">
              <label className="gn-sim-label" style={{ margin: 0 }}>Between points</label>
              <div className="gn-sim-seg">
                <button type="button" className={c.interpolation !== 'step' ? 'active' : ''} onClick={() => save({ interpolation: 'linear' })}>Smooth line</button>
                <button type="button" className={c.interpolation === 'step' ? 'active' : ''} onClick={() => save({ interpolation: 'step' })}>Steps</button>
              </div>
            </div>
          )}

          <div className="gn-sim-grid2">
            <div>
              <label className="gn-sim-label">x from</label>
              <FormulaInput value={c.x_min ?? '0'} onCommit={(v) => save({ x_min: v })} ariaLabel="x from" />
            </div>
            <div>
              <label className="gn-sim-label">x to</label>
              <FormulaInput value={c.x_max ?? '10'} onCommit={(v) => save({ x_max: v })} ariaLabel="x to" />
            </div>
            <div>
              <label className="gn-sim-label">x label</label>
              <CommitInput value={c.x_label || ''} onCommit={(v) => save({ x_label: v })} placeholder="Level" ariaLabel="x label" />
            </div>
            <div>
              <label className="gn-sim-label">y label</label>
              <CommitInput value={c.y_label || ''} onCommit={(v) => save({ y_label: v })} placeholder="Cost" ariaLabel="y label" />
            </div>
          </div>

          <label className="gn-sim-check">
            <input type="checkbox" checked={Boolean(c.integer_x)} onChange={(e) => save({ integer_x: e.target.checked })} />
            <span>x is a whole number (levels, days, waves…)</span>
          </label>

          {otherCurves.length > 0 && (
            <>
              <label className="gn-sim-label">Compare with</label>
              <div className="gn-sim-chips">
                {otherCurves.map((o) => {
                  const on = (c.overlay || []).some((n) => n.toLowerCase() === String(o.content.name).toLowerCase());
                  return (
                    <button
                      key={o.id}
                      type="button"
                      className={`gn-sim-chip ${on ? 'active' : ''}`}
                      onClick={() => {
                        const name = String(o.content.name);
                        const cur = c.overlay || [];
                        save({ overlay: on ? cur.filter((n) => n.toLowerCase() !== name.toLowerCase()) : [...cur, name] });
                      }}
                    >
                      {String(o.content.name)}
                    </button>
                  );
                })}
              </div>
            </>
          )}

          <div className="gn-sim-form-footer">
            <span className="gn-sim-hint">Use it as <span className="mono">{c.name || 'name'}(x)</span> in any formula.</span>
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

/** Keep parameter values that mean the same thing in the new shape (e.g. "start"). */
const pickKnown = (params: Record<string, string> | undefined, kind: CurveKind) => {
  const keys = new Set(CURVE_KINDS[kind].params.map((p) => p.key));
  return Object.fromEntries(Object.entries(params || {}).filter(([k]) => keys.has(k)));
};
