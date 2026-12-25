import React, { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import { RefreshCw, Settings as SettingsIcon, ChevronDown, Smartphone } from 'lucide-react';
import { listen } from '@tauri-apps/api/event';
import { syncService, SyncStatus } from '../services/ipc';
import { SyncPortal, useEscapeKey, formatLastSynced, getSyncNotice, getSyncSummary, transportLabel } from './sync/SyncUi';

interface SyncStatusIndicatorProps {
  onOpenSettings: () => void;
  compact?: boolean;
  dropdownAlign?: 'left' | 'right';
}

const POPOVER_GAP = 6;
const VIEWPORT_MARGIN = 12;

export const SyncStatusIndicator: React.FC<SyncStatusIndicatorProps> = ({
  onOpenSettings,
  compact,
  dropdownAlign = 'right',
}) => {
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [popoverPos, setPopoverPos] = useState<{ top: number; left: number; origin: 'top' | 'bottom' } | null>(null);

  const pillRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const fetchStatus = useCallback(async () => {
    try {
      setStatus(await syncService.getStatus());
    } catch (e) {
      console.error('Failed to get sync status:', e);
    }
  }, []);

  useEffect(() => {
    fetchStatus();
    const interval = setInterval(fetchStatus, 15000);

    let unlistenStatus: (() => void) | undefined;
    let disposed = false;
    listen<SyncStatus>('sync-status-changed', (event) => {
      if (event.payload) setStatus(event.payload);
      else fetchStatus();
    }).then((unsub) => {
      if (disposed) unsub();
      else unlistenStatus = unsub;
    }).catch(() => {});

    return () => {
      disposed = true;
      clearInterval(interval);
      if (unlistenStatus) unlistenStatus();
    };
  }, [fetchStatus]);

  // Refresh immediately when the dropdown opens so it never shows stale info.
  useEffect(() => {
    if (isOpen) fetchStatus();
  }, [isOpen, fetchStatus]);

  const close = useCallback(() => setIsOpen(false), []);
  useEscapeKey(isOpen, close);

  // Place the popover against the pill, flipping above it and clamping to the viewport
  // when there isn't room. Fixed positioning + portal = never clipped by a top bar.
  const positionPopover = useCallback(() => {
    const pill = pillRef.current;
    const pop = popoverRef.current;
    if (!pill || !pop) return;
    const r = pill.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const w = pop.offsetWidth;
    const h = pop.offsetHeight;

    let left = dropdownAlign === 'left' ? r.left : r.right - w;
    left = Math.max(VIEWPORT_MARGIN, Math.min(left, vw - w - VIEWPORT_MARGIN));

    const spaceBelow = vh - r.bottom - POPOVER_GAP - VIEWPORT_MARGIN;
    const spaceAbove = r.top - POPOVER_GAP - VIEWPORT_MARGIN;
    const placeAbove = h > spaceBelow && spaceAbove > spaceBelow;
    let top = placeAbove ? r.top - POPOVER_GAP - h : r.bottom + POPOVER_GAP;
    top = Math.max(VIEWPORT_MARGIN, Math.min(top, vh - h - VIEWPORT_MARGIN));

    setPopoverPos({ top, left, origin: placeAbove ? 'bottom' : 'top' });
  }, [dropdownAlign]);

  useLayoutEffect(() => {
    if (!isOpen) {
      setPopoverPos(null);
      return;
    }
    positionPopover();
    window.addEventListener('resize', positionPopover);
    window.visualViewport?.addEventListener('resize', positionPopover);
    return () => {
      window.removeEventListener('resize', positionPopover);
      window.visualViewport?.removeEventListener('resize', positionPopover);
    };
  }, [isOpen, positionPopover, status]);

  const handleManualSync = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setIsSyncing(true);
    try {
      await syncService.clearInactivePeers().catch(() => {});
      await syncService.triggerSync('force');
      await fetchStatus();
    } catch (err) {
      console.error('Manual sync failed:', err);
    } finally {
      setIsSyncing(false);
    }
  };

  const summary = getSyncSummary(status, isSyncing);
  const notice = getSyncNotice(status);
  const peers = status?.peers || [];
  const hasOfflinePeers = peers.some((p) => !p.active_transport);

  return (
    <div className="sync-status-indicator-container" style={{ position: 'relative' }}>
      <button
        ref={pillRef}
        type="button"
        className={`sync-status-pill ${compact ? '' : 'fixed-width'} ${isOpen ? 'open' : ''}`}
        onClick={() => setIsOpen((v) => !v)}
        title={`Sync: ${summary.label}`}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
      >
        {summary.tone === 'syncing'
          ? <RefreshCw size={13} className="spin-sync-icon" color="var(--gn-sync-warn)" />
          : <span className={`gn-sync-dot ${summary.tone}`} />}
        {!compact && <span>{summary.label}</span>}
        {!compact && <ChevronDown size={12} className="gn-sync-chevron" />}
      </button>

      {isOpen && (
        <SyncPortal>
          <div
            className="gn-sync-popover-backdrop"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => { e.stopPropagation(); close(); }}
          />
          <div
            ref={popoverRef}
            className="gn-sync-popover"
            role="dialog"
            aria-label="Sync status"
            style={{
              top: popoverPos?.top ?? -9999,
              left: popoverPos?.left ?? -9999,
              visibility: popoverPos ? 'visible' : 'hidden',
              transformOrigin: popoverPos?.origin === 'bottom' ? 'bottom center' : 'top center',
            }}
          >
            <div className="gn-sync-popover-header">
              <div className="gn-sync-popover-status">
                {summary.tone === 'syncing'
                  ? <RefreshCw size={13} className="spin-sync-icon" color="var(--gn-sync-warn)" />
                  : <span className={`gn-sync-dot ${summary.tone}`} />}
                <span className="gn-sync-popover-title">{summary.label}</span>
              </div>
              <span className="gn-sync-popover-time">
                {formatLastSynced(status?.last_synced_at)}
              </span>
            </div>

            {notice && (
              <div style={{ padding: '10px 14px 0' }}>
                <div className={`gn-sync-notice ${notice.tone}`}>{notice.text}</div>
              </div>
            )}

            <div className="gn-sync-popover-body">
              {peers.length > 0 ? (
                peers.map((p) => (
                  <div key={p.peer_id} className="gn-sync-popover-row">
                    <span className="gn-sync-popover-row-name">
                      <Smartphone size={14} style={{ flexShrink: 0 }} />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.name || 'Device'}</span>
                    </span>
                    <span className={`gn-sync-popover-row-state ${p.active_transport ? 'ok' : ''}`}>
                      {transportLabel(p.active_transport)}
                    </span>
                  </div>
                ))
              ) : (
                <div className="gn-sync-popover-empty">No devices paired yet.</div>
              )}
              {hasOfflinePeers && (
                <div style={{ padding: '4px 14px 2px' }}>
                  <button
                    type="button"
                    className="gn-sync-link-btn"
                    onClick={async (e) => {
                      e.stopPropagation();
                      await syncService.clearInactivePeers().catch(() => {});
                      await fetchStatus();
                    }}
                    title="Remove offline devices from this list"
                  >
                    Clear offline devices
                  </button>
                </div>
              )}
            </div>

            <div className="gn-sync-popover-footer">
              <button
                type="button"
                className="gn-sync-btn primary grow"
                onClick={handleManualSync}
                disabled={isSyncing}
              >
                <RefreshCw size={13} className={isSyncing ? 'spin-sync-icon' : ''} />
                <span>{isSyncing ? 'Syncing…' : 'Sync now'}</span>
              </button>
              <button
                type="button"
                className="gn-sync-btn secondary"
                onClick={() => {
                  setIsOpen(false);
                  onOpenSettings();
                }}
                title="Sync & device settings"
              >
                <SettingsIcon size={14} />
                <span>Settings</span>
              </button>
            </div>
          </div>
        </SyncPortal>
      )}
    </div>
  );
};
