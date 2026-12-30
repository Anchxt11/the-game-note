import React, { useEffect, useRef, useState } from 'react';
import { Plus } from 'lucide-react';

/**
 * A button that opens a short, scrollable list to pick from, with a filter box. Used
 * instead of a native <select>, whose pop-up list runs off the screen on Linux.
 */
export const PickList: React.FC<{
  label: string;
  options: { name: string; hint?: string }[];
  onPick: (name: string) => void;
}> = ({ label, options, onPick }) => {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    box.current?.scrollIntoView({ block: 'nearest' });
    const onDown = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [open]);
  const shown = options.filter((o) => o.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div className="gn-pick" ref={box}>
      <button type="button" className="gn-sim-btn secondary small gn-pick-btn" onClick={() => { setOpen(!open); setQ(''); }} aria-expanded={open}>
        <Plus size={13} /> {label.replace(/^\+\s*/, '')}
      </button>
      {open && (
        <div className="gn-pick-menu" role="listbox">
          {options.length > 6 && (
            <input
              className="gn-sim-input compact"
              autoFocus
              value={q}
              placeholder="Filter…"
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); }
                if (e.key === 'Enter' && shown[0]) { onPick(shown[0].name); setOpen(false); }
              }}
            />
          )}
          <div className="gn-pick-items">
            {shown.length === 0 && <div className="gn-sim-hint" style={{ margin: 4 }}>Nothing left to add.</div>}
            {shown.map((o) => (
              <button key={o.name} type="button" className="gn-pick-item" role="option" onClick={() => { onPick(o.name); setOpen(false); }}>
                <span className="mono">{o.name}</span>
                {o.hint && <span className="gn-pick-hint">{o.hint}</span>}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
