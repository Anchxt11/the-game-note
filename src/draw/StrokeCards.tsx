import React, { useMemo } from 'react';
import type { Element } from '../types';
import { isTouchPrimary } from '../utils/platform';
import { boxOf, decodeStrokes, strokePath } from './strokes';

/** Canvas card for a drawing or a sketch. Double-click opens the matching editor. */
export const StrokeCard: React.FC<{ el: Element; inColumn: boolean }> = ({ el, inColumn }) => {
  const strokes = useMemo(() => decodeStrokes(el.content?.strokes), [el.content?.strokes]);
  const box = boxOf(el);
  const isDrawing = el.element_type === 'drawing';
  // Strokes are easier to grab than they look: at least 16 screen pixels wide at 100% zoom.
  const grabWidth = 16 / ((el.width || box.w) / box.w);
  return (
    <div className="gn-stroke-card" style={inColumn ? { aspectRatio: `${box.w} / ${box.h}` } : undefined}>
      <svg viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`}>
        {strokes.map((s) => (
          <React.Fragment key={s.id}>
            <path d={strokePath(s.pts)} stroke={s.color} strokeWidth={s.width} />
            {isDrawing && <path className="gn-stroke-grab" d={strokePath(s.pts)} strokeWidth={Math.max(s.width, grabWidth)} />}
          </React.Fragment>
        ))}
      </svg>
      {!isDrawing && strokes.length === 0 && <div className="gn-sketch-hint">{isTouchPrimary() ? 'Double-tap' : 'Double-click'} to sketch</div>}
    </div>
  );
};
