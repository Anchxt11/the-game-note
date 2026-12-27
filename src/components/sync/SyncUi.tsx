import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { SyncStatus } from '../../services/ipc';
import './sync.css';

/**
 * Renders sync surfaces directly under <body> so no top bar, drawer or other
 * stacking context can ever paint over them.
 */
export const SyncPortal: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  if (typeof document === 'undefined') return null;
  return createPortal(children, document.body);
};

/**
 * Calls `onEscape` when Escape is pressed while `active`. Only one sync surface should
 * be active at a time (e.g. the settings modal passes `false` while the share dialog is open).
 */
export const useEscapeKey = (active: boolean, onEscape: () => void) => {
  const handlerRef = useRef(onEscape);
  handlerRef.current = onEscape;
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Fields that use Escape themselves (e.g. cancel a rename) opt out.
      if ((e.target as HTMLElement | null)?.closest?.('[data-gn-escape-local]')) return;
      e.stopPropagation();
      e.preventDefault();
      handlerRef.current();
    };
    // Capture phase + stopPropagation so app-level shortcuts never also see this Escape.
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [active]);
};

interface SyncSwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
}

/** Accessible on/off switch in the app's teal accent. */
export const SyncSwitch: React.FC<SyncSwitchProps> = ({ checked, onChange, label, disabled }) => (
  <label className="gn-sync-switch" title={label}>
    <input
      type="checkbox"
      role="switch"
      aria-label={label}
      checked={checked}
      disabled={disabled}
      onChange={(e) => onChange(e.target.checked)}
    />
    <span className="gn-sync-switch-track" />
    <span className="gn-sync-switch-thumb" />
  </label>
);

export const formatLastSynced = (timestamp: number | null | undefined): string => {
  if (!timestamp) return 'Never';
  const elapsedSeconds = Math.floor((Date.now() - timestamp) / 1000);
  if (elapsedSeconds < 10) return 'Just now';
  if (elapsedSeconds < 60) return `${elapsedSeconds}s ago`;
  const elapsedMinutes = Math.floor(elapsedSeconds / 60);
  if (elapsedMinutes < 60) return `${elapsedMinutes}m ago`;
  const elapsedHours = Math.floor(elapsedMinutes / 60);
  if (elapsedHours < 24) return `${elapsedHours}h ago`;
  return `${Math.floor(elapsedHours / 24)}d ago`;
};

/** What to tell the user about a sync problem, or null when there is none. */
export const getSyncNotice = (status: SyncStatus | null): { tone: 'warn' | 'error'; text: string } | null => {
  if (status?.cloud_limit_reset_at) {
    const time = new Date(status.cloud_limit_reset_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return {
      tone: 'warn',
      text: `Cloudflare's free daily limit is used up. Cloud sync resumes at ${time}. Your changes are saved on this device, and Wi-Fi sync still works.`,
    };
  }
  if (status?.last_error && /schema (mismatch|information)/i.test(status.last_error)) {
    return { tone: 'warn', text: 'This board is used with different versions of Game Note. Update the app on every device to go on syncing. Your changes are saved here.' };
  }
  if (status?.last_error && /peer unreachable|error sending request/i.test(status.last_error)) {
    return { tone: 'warn', text: 'The connection is slow or dropped out. Game Note keeps trying by itself and continues where it left off.' };
  }
  return status?.last_error ? { tone: 'error', text: status.last_error } : null;
};

export type SyncTone = 'ok' | 'syncing' | 'warn' | 'error' | 'idle';

/** One place that turns backend status into the label/tone shown everywhere. */
export const getSyncSummary = (status: SyncStatus | null, isSyncing: boolean): { tone: SyncTone; label: string } => {
  if (isSyncing || status?.state === 'syncing') return { tone: 'syncing', label: 'Syncing…' };
  if (status?.cloud_limit_reset_at) return { tone: 'warn', label: 'Cloud limit reached' };
  if (status?.last_error) return { tone: 'error', label: 'Needs attention' };
  if (status?.active_transport === 'mailbox') return { tone: 'ok', label: 'Synced via cloud' };

  const pending = status?.pending_local_changes || 0;
  if (status?.peers && status.peers.length > 0) {
    const anyConnected = status.peers.some((p) => p.active_transport);
    if (anyConnected || pending === 0) {
      return pending > 0 ? { tone: 'warn', label: `${pending} to sync` } : { tone: 'ok', label: 'Up to date' };
    }
  }
  if (pending > 0) return { tone: 'warn', label: `${pending} unsynced` };
  return { tone: 'idle', label: 'Sync ready' };
};

export const transportLabel = (transport: string | null | undefined): string => {
  switch (transport) {
    case 'lan': return 'Wi-Fi';
    case 'mailbox': return 'Cloud';
    case 'local': return 'Local';
    default: return 'Offline';
  }
};
