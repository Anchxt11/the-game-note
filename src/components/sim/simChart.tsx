import React, { useMemo, useRef, useState } from 'react';
import { formatNumber } from '../../sim/expr';

export const RUN_COLORS = ['#0ea597', '#df9a65', '#8b9cf7', '#e66b8d', '#d9c45b', '#5cb8e6', '#b48cf0', '#9bd17a'];

export const shortNum = (n: number) => {
  const a = Math.abs(n);
  if (a >= 1e9) return `${formatNumber(n / 1e9, 1)}B`;
  if (a >= 1e6) return `${formatNumber(n / 1e6, 1)}M`;
  if (a >= 1e4) return `${formatNumber(n / 1e3, 1)}k`;
  return formatNumber(n, a < 1 ? 2 : 1);
};

const niceStep = (span: number, count: number) => {
  const raw = span / Math.max(1, count);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  return (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag;
};

const ticks = (min: number, max: number, count: number) => {
  if (!(max > min)) return [min];
  const step = niceStep(max - min, count);
  const out: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step) out.push(Number(v.toPrecision(12)));
  return out;
};

export interface ChartLine { label: string; color: string; values: number[] }

const M = { top: 8, right: 10, bottom: 20, left: 44 };

/**
 * A small line chart over steps 1…n with a hover read-out. Several lines (one per run)
 * share the axes.
 */
export const StepChart: React.FC<{
  title: string;
  unit?: string;
  lines: ChartLine[];
  width: number;
  height?: number;
  xLabel?: string;
  hoverStep: number | null;
  onHoverStep: (step: number | null) => void;
}> = ({ title, unit, lines, width, height = 120, xLabel = 'Step', hoverStep, onHoverStep }) => {
  const svgRef = useRef<SVGSVGElement>(null);
  const n = Math.max(1, ...lines.map((l) => l.values.length));
  const innerW = Math.max(40, width - M.left - M.right);
  const innerH = height - M.top - M.bottom;

  const yRange = useMemo(() => {
    let lo = Infinity;
    let hi = -Infinity;
    lines.forEach((l) => l.values.forEach((v) => { if (Number.isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; } }));
    if (!Number.isFinite(lo)) return { min: 0, max: 1 };
    if (lo > 0 && hi > 0 && lo < hi * 0.6) lo = 0;
    if (hi === lo) { hi = lo + (Math.abs(lo) || 1) * 0.5; lo = lo - (Math.abs(lo) || 1) * 0.5; }
    const pad = (hi - lo) * 0.06;
    return { min: lo === 0 ? 0 : lo - pad, max: hi + pad };
  }, [lines]);

  const sx = (i: number) => M.left + (n <= 1 ? innerW / 2 : (i / (n - 1)) * innerW);
  const sy = (v: number) => M.top + innerH - ((v - yRange.min) / (yRange.max - yRange.min)) * innerH;

  const path = (values: number[]) => {
    let d = '';
    values.forEach((v, i) => {
      if (!Number.isFinite(v)) return;
      d += `${d ? 'L' : 'M'}${sx(i).toFixed(1)},${sy(v).toFixed(1)}`;
    });
    return d;
  };

  const xTicks = ticks(1, n, Math.max(2, Math.floor(innerW / 60))).filter((t) => Number.isInteger(t) && t >= 1 && t <= n);
  const yTicks = ticks(yRange.min, yRange.max, 3);
  const hi = hoverStep !== null && hoverStep >= 1 && hoverStep <= n ? hoverStep : null;

  const stepAt = (clientX: number): number | null => {
    const r = svgRef.current!.getBoundingClientRect();
    const px = ((clientX - r.left) / r.width) * width;
    if (px < M.left - 4 || px > width - M.right + 4) return null;
    const i = n <= 1 ? 0 : Math.round(((px - M.left) / innerW) * (n - 1));
    return Math.min(n, Math.max(1, i + 1));
  };

  return (
    <div className="gn-run-chart">
      <div className="gn-run-chart-head">
        <span className="gn-run-chart-title mono">{title}</span>
        {unit && <span className="gn-run-chart-unit">{unit}</span>}
        <span className="gn-run-chart-read">
          {lines.map((l, i) => {
            const v = hi !== null ? l.values[hi - 1] : l.values[l.values.length - 1];
            return (
              <span key={i} style={{ color: l.color }} title={l.label}>
                <strong>{Number.isFinite(v) ? formatNumber(v, 2) : '—'}</strong>
              </span>
            );
          })}
        </span>
      </div>
      <svg
        ref={svgRef}
        width="100%"
        viewBox={`0 0 ${width} ${height}`}
        // A finger moves the card, so on touch a tap reads a step and the read-out stays.
        onPointerMove={(e) => { if (e.pointerType !== 'touch') onHoverStep(stepAt(e.clientX)); }}
        onPointerLeave={(e) => { if (e.pointerType !== 'touch') onHoverStep(null); }}
        onClick={(e) => {
          if ((e.nativeEvent as PointerEvent).pointerType !== 'touch') return;
          const step = stepAt(e.clientX);
          onHoverStep(step === hoverStep ? null : step);
        }}
      >
        {yTicks.map((t) => (
          <g key={`y${t}`}>
            <line x1={M.left} x2={width - M.right} y1={sy(t)} y2={sy(t)} className="gn-curve-grid" />
            <text x={M.left - 6} y={sy(t) + 3.5} className="gn-curve-tick" textAnchor="end">{shortNum(t)}</text>
          </g>
        ))}
        {yRange.min < 0 && yRange.max > 0 && <line x1={M.left} x2={width - M.right} y1={sy(0)} y2={sy(0)} className="gn-run-zero" />}
        {xTicks.map((t) => (
          <text key={`x${t}`} x={sx(t - 1)} y={height - 5} className="gn-curve-tick" textAnchor="middle">{t}</text>
        ))}
        <line x1={M.left} x2={M.left} y1={M.top} y2={M.top + innerH} className="gn-curve-axis" />
        <line x1={M.left} x2={width - M.right} y1={M.top + innerH} y2={M.top + innerH} className="gn-curve-axis" />
        {[...lines].reverse().map((l, i) => (
          <path key={i} d={path(l.values)} fill="none" stroke={l.color} strokeWidth={i === lines.length - 1 ? 2.2 : 1.8} strokeLinejoin="round" />
        ))}
        {hi !== null && (
          <g pointerEvents="none">
            <line x1={sx(hi - 1)} x2={sx(hi - 1)} y1={M.top} y2={M.top + innerH} className="gn-curve-cursor" />
            {lines.map((l, i) => Number.isFinite(l.values[hi - 1]) && (
              <circle key={i} cx={sx(hi - 1)} cy={sy(l.values[hi - 1])} r={3.2} fill={l.color} stroke="#232428" strokeWidth={1.5} />
            ))}
            <text x={Math.min(width - M.right - 2, Math.max(M.left + 2, sx(hi - 1)))} y={M.top + 9} className="gn-run-hover-x" textAnchor="middle">
              {xLabel} {hi}
            </text>
          </g>
        )}
      </svg>
    </div>
  );
};
