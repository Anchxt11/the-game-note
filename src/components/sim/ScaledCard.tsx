import React, { useLayoutEffect, useRef, useState } from 'react';

/**
 * Lays its contents out at `layoutWidth` and scales them evenly to the space the card
 * gives it, so resizing the card scales the table or charts like a picture instead of
 * stretching them.
 */
export const ScaledCard: React.FC<{ layoutWidth: number; children: React.ReactNode }> = ({ layoutWidth, children }) => {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [avail, setAvail] = useState(layoutWidth);
  const [innerH, setInnerH] = useState(0);
  useLayoutEffect(() => {
    const o = outer.current;
    const i = inner.current;
    if (!o || !i) return;
    const measure = () => {
      setAvail(o.clientWidth || layoutWidth);
      setInnerH(i.offsetHeight);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(o);
    ro.observe(i);
    return () => ro.disconnect();
  }, [layoutWidth]);
  const k = Math.max(0.2, avail / layoutWidth);
  return (
    <div ref={outer} className="gn-scaled-card" style={{ height: innerH ? innerH * k : undefined }}>
      <div
        ref={inner}
        className="gn-scaled-card-inner"
        style={{ width: layoutWidth, transform: k === 1 ? undefined : `scale(${k})`, transformOrigin: '0 0' }}
      >
        {children}
      </div>
    </div>
  );
};
