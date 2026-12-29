import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useBackButton } from '../../utils/backButton';
import { commitFocusedField } from '../../utils/commitField';

const stop = (e: React.SyntheticEvent) => e.stopPropagation();

/**
 * A card's settings, shown in a side panel on the right like a wiki entry page (full
 * screen on phones). It is drawn outside the canvas, so it keeps its size at any zoom.
 */
export const SimPanel: React.FC<{
  elId: string;
  icon: React.ReactNode;
  badge: string;
  title: string;
  kicker: string;
  onClose: () => void;
  children: React.ReactNode;
}> = ({ elId, icon, badge, title, kicker, onClose, children }) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('.gn-sim-suggest')) return;
      commitFocusedField(document.querySelector(`[data-sim-panel-for="${elId}"]`));
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [elId, onClose]);
  useBackButton(true, onClose);

  return createPortal(
    <aside
      className="gn-entry-panel gn-sim-panel"
      data-sim-panel-for={elId}
      onClick={stop}
      onMouseDown={stop}
      onPointerDown={stop}
      onDoubleClick={stop}
      onWheel={stop}
      onKeyDown={stop}
      onContextMenu={stop}
    >
      <div className="gn-entry-panel-head">
        <span className={`gn-sim-badge ${badge}`} aria-hidden>{icon}</span>
        <div className="gn-sim-panel-titles">
          <span className="gn-sim-panel-kicker">{kicker}</span>
          <span className="gn-sim-panel-title mono">{title || 'unnamed'}</span>
        </div>
        <div className="gn-entry-panel-actions">
          <button type="button" className="gn-icon-btn" title="Close (Esc)" onClick={onClose}><X size={16} /></button>
        </div>
      </div>
      <div className="gn-entry-panel-body gn-sim-card gn-sim-panel-body">{children}</div>
    </aside>,
    document.body,
  );
};
