import React, { useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { syncService, SyncStatus } from '../services/ipc';
import { imageCache } from '../services/imageCache';

const reason = (status: SyncStatus | null): string => {
  if (status?.cloud_limit_reset_at) return "Cloudflare's free daily limit is used up. Pictures continue when it resets.";
  const usesRelay = status?.peers.some((p) => p.peer_id === 'mailbox');
  if (status && !usesRelay) return 'This board has no cloud relay, so pictures only arrive over Wi-Fi.';
  if (status?.picture_problem === 'no_storage') return "The cloud relay can't store pictures yet. Its owner has to turn that on and redeploy it.";
  return 'Nobody has sent it yet. Someone who can see it has to open this board in Game Note 0.7.0 or newer.';
};

/** Shown on a card whose picture isn't on this device. Says why, and asks for it again. */
export const MissingPicture: React.FC<{ fileId: string }> = ({ fileId }) => {
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    syncService.getStatus().then(setStatus).catch(() => {});
    const unlisten = listen<SyncStatus>('sync-status-changed', (e) => setStatus(e.payload));
    return () => { unlisten.then((stop) => stop()); };
  }, []);

  const retry = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setBusy(true);
    try {
      // Makes the app ask the relay for missing pictures right away. They show up when they arrive.
      await syncService.triggerSync('force');
      await imageCache.load(fileId);
    } catch {
      // Still not here.
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="image-card-error-placeholder"
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: '160px',
        background: 'rgba(239, 68, 68, 0.04)',
        border: '1px dashed rgba(239, 68, 68, 0.25)',
        borderRadius: 0,
        padding: '20px 16px',
        color: '#f87171',
        gap: '8px',
      }}
    >
      <AlertTriangle size={22} />
      <span style={{ fontSize: '12px', fontWeight: 600 }}>This picture hasn't arrived yet</span>
      <span style={{ fontSize: '11px', color: '#94a3b8', textAlign: 'center' }}>{reason(status)}</span>
      <button
        onClick={retry}
        disabled={busy}
        onPointerDown={(e) => e.stopPropagation()}
        onTouchStart={(e) => e.stopPropagation()}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '6px',
          background: 'rgba(255, 255, 255, 0.08)',
          border: '1px solid rgba(255, 255, 255, 0.2)',
          borderRadius: 6,
          padding: '6px 14px',
          minHeight: '36px',
          color: '#cbd5e1',
          fontSize: '12px',
          fontWeight: 500,
          cursor: 'pointer',
          touchAction: 'manipulation',
          userSelect: 'none',
        }}
      >
        <RefreshCw size={12} className={busy ? 'spin' : ''} />
        Retry Sync
      </button>
    </div>
  );
};
