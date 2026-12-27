import React, { useState } from 'react';
import { Check, Copy, RotateCcw, ShieldAlert, X } from 'lucide-react';
import { CardConflict, CardVersion, ipcService } from '../services/ipc';
import { colorOf, initialOf } from '../utils/commentAuthor';
import { useBackButton } from '../utils/backButton';
import { formatLastSynced, SyncPortal, useEscapeKey } from './sync/SyncUi';
import { CommentAvatar } from './CommentAvatar';

/** Opens the versions of a card. */
export const VersionsBadge: React.FC<{ count: number; onOpen: () => void }> = ({ count, onOpen }) => {
  const keepFromCard = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <button
      type="button"
      className="gn-versions-badge"
      title="Two people edited this at the same time"
      onPointerDown={keepFromCard}
      onMouseDown={keepFromCard}
      onTouchStart={keepFromCard}
      onDoubleClick={keepFromCard}
      onClick={(e) => { e.stopPropagation(); onOpen(); }}
    >
      {count} versions
    </button>
  );
};

/** What a person reads, without the markup notes are stored with. */
const plainText = (value: unknown): string => {
  if (typeof value !== 'string') return value === undefined || value === null ? '' : String(value);
  if (!value.includes('<') && !value.includes('&')) return value;
  const html = value.replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|blockquote|pre)>/gi, '\n');
  return (new DOMParser().parseFromString(html, 'text/html').body.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
};

const partName = (part: string): string => {
  if (part.includes('/messages/') || part.includes('/inline_comments/')) return 'Comment';
  if (part.includes('/items/')) return 'To-do';
  const cell = part.match(/^c\/cells\/(\d+)$/);
  if (cell) return 'Table cell';
  const key = part.split('/').pop() || '';
  if (part.startsWith('c/rows/')) return 'Table row';
  return key === 'text' ? 'Text' : key === 'custom_title' ? 'Title' : key.charAt(0).toUpperCase() + key.slice(1);
};

const Version: React.FC<{ version: CardVersion; current?: boolean; children?: React.ReactNode }> = ({ version, current, children }) => {
  const [copied, setCopied] = useState(false);
  const text = plainText(version.value);
  const copy = async () => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div className={`gn-version ${current ? 'current' : ''}`}>
      <div className="gn-version-head">
        {version.by && <CommentAvatar small author={{ author: initialOf(version.by), author_name: version.by, author_color: colorOf(version.by) }} />}
        <span className="gn-version-by">{version.by || 'Unknown'}</span>
        <span className="gn-version-at">{formatLastSynced(version.at)}</span>
        {current && <span className="gn-version-shown">Shown on the card</span>}
      </div>
      <div className="gn-version-text">{text || <em>Empty</em>}</div>
      <div className="gn-version-actions">
        {children}
        <button type="button" className="gn-sync-btn ghost small" onClick={() => copy().catch(() => {})}>
          {copied ? <Check size={13} /> : <Copy size={13} />}<span>{copied ? 'Copied' : 'Copy text'}</span>
        </button>
      </div>
    </div>
  );
};

interface VersionsDialogProps {
  conflicts: CardConflict[];
  onClose: () => void;
  /** Reloads the board after something was decided. */
  onResolved: () => Promise<void>;
}

/** Lets people choose between texts that were written at the same time. */
export const VersionsDialog: React.FC<VersionsDialogProps> = ({ conflicts, onClose, onResolved }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEscapeKey(true, onClose);
  useBackButton(true, onClose);

  const resolve = async (conflict: CardConflict, restore: CardVersion | null) => {
    setBusy(true);
    setError(null);
    try {
      await ipcService.resolveCardConflict(conflict.element_id, conflict.part, restore);
      await onResolved();
    } catch (e) {
      setError(String(e));
    }
    setBusy(false);
  };

  return (
    <SyncPortal>
      <div className="gn-sync-backdrop" onClick={onClose}>
        <div className="gn-sync-modal narrow" role="dialog" aria-modal="true" aria-labelledby="gn-versions-title" onClick={(e) => e.stopPropagation()}>
          <div className="gn-sync-drag-handle" />
          <div className="gn-sync-modal-header">
            <div>
              <h2 id="gn-versions-title" className="gn-sync-modal-title">Edited at the same time</h2>
              <div className="gn-sync-modal-subtitle">Nothing is lost: everyone on the board can see and restore these.</div>
            </div>
            <button type="button" className="gn-sync-icon-btn" onClick={onClose} aria-label="Close"><X size={18} /></button>
          </div>
          <div className="gn-sync-modal-body">
            {error && <div className="gn-sync-notice error" role="alert"><ShieldAlert size={14} /><span>{error}</span></div>}
            {conflicts.map((conflict) => (
              <section key={conflict.part} className="gn-versions">
                {(conflicts.length > 1 || partName(conflict.part) !== 'Text') && <h3>{partName(conflict.part)}</h3>}
                <Version version={conflict.current} current>
                  <button type="button" className="gn-sync-btn primary small" disabled={busy} onClick={() => resolve(conflict, null)}>
                    <Check size={13} /><span>Keep only this</span>
                  </button>
                </Version>
                {conflict.others.map((v) => (
                  <Version key={`${v.site}-${v.at}`} version={v}>
                    <button type="button" className="gn-sync-btn secondary small" disabled={busy} onClick={() => resolve(conflict, v)}>
                      <RotateCcw size={13} /><span>Restore</span>
                    </button>
                  </Version>
                ))}
              </section>
            ))}
          </div>
        </div>
      </div>
    </SyncPortal>
  );
};
