import React, { useState, useEffect } from 'react';
import {
  X,
  Laptop,
  Smartphone,
  Tablet,
  Plus,
  Trash2,
  RefreshCw,
  Cloud,
  CheckCircle,
  AlertTriangle,
  FileText,
  ShieldCheck,
  ChevronDown,
  Wifi,
  QrCode,
  Edit2,
  Check,
  RotateCcw,
  Copy,
  DatabaseBackup,
} from 'lucide-react';
import { syncService, ipcService, SyncConfig, PeerConfig, SyncStatus, BackupInfo } from '../services/ipc';
import { currentSpace } from '../services/session';
import { isPhoneScreen } from '../utils/platform';
import { SyncPortal, SyncSwitch, useEscapeKey, formatLastSynced, getSyncNotice } from './sync/SyncUi';

interface SyncSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSyncApplied?: () => void;
  onShare: () => void;
  isShareOpen: boolean;
}

const PICTURE_PROBLEMS: Record<NonNullable<SyncStatus['picture_problem']>, React.ReactNode> = {
  no_storage: (
    <>
      This relay can't pass on pictures yet, so they only travel over Wi-Fi. Its owner can turn this on:
      see <b>Pictures over the relay</b> in the README.
    </>
  ),
  full: "The relay's picture storage is full. New pictures only travel over Wi-Fi until its owner makes room or raises the limit.",
  too_large: 'A picture on this board is larger than 25 MB. It stays on the devices that already have it.',
};

export const SyncSettingsModal: React.FC<SyncSettingsModalProps> = ({ isOpen, onClose, onSyncApplied, onShare, isShareOpen }) => {
  const [config, setConfig] = useState<SyncConfig | null>(null);
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

  // Database Backups
  const [backups, setBackups] = useState<BackupInfo[]>([]);
  const [loadingBackups, setLoadingBackups] = useState(false);
  const [creatingBackup, setCreatingBackup] = useState(false);
  const [restoringFilename, setRestoringFilename] = useState<string | null>(null);
  // Two-step in-app confirmation for restores (replaces the native window.confirm dialog).
  const [confirmRestoreFilename, setConfirmRestoreFilename] = useState<string | null>(null);
  const confirmRestoreTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const [backupNotice, setBackupNotice] = useState<{ type: 'success' | 'error' | 'warn'; message: string } | null>(null);

  // Device name edit
  const [isEditingName, setIsEditingName] = useState(false);
  const [deviceNameInput, setDeviceNameInput] = useState('');

  // Mailbox test
  const [testingMailbox, setTestingMailbox] = useState(false);
  const [mailboxStatus, setMailboxStatus] = useState<{
    tested: boolean;
    success: boolean;
    message: string;
  } | null>(null);

  // Advanced peer form
  const [newPeerName, setNewPeerName] = useState('');
  const [newPeerSiteId, setNewPeerSiteId] = useState('');
  const [newPeerUrl, setNewPeerUrl] = useState('');
  const [newPeerKind] = useState<'lan'>('lan');

  // Diagnostics
  const [syncLog, setSyncLog] = useState<string | null>(null);
  const [copiedLog, setCopiedLog] = useState(false);

  // Responsive mobile/Android detection
  const [isMobile, setIsMobile] = useState(() => window.innerWidth <= 640 || isPhoneScreen());

  useEffect(() => {
    const handleResize = () => setIsMobile(window.innerWidth <= 640 || isPhoneScreen());
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  useEffect(() => {
    if (isOpen) {
      loadData();
    }
  }, [isOpen]);

  useEffect(() => () => {
    if (confirmRestoreTimerRef.current) clearTimeout(confirmRestoreTimerRef.current);
  }, []);

  // Escape closes the modal (the share dialog handles its own Escape while open).
  useEscapeKey(isOpen && !isShareOpen, onClose);

  const loadData = async () => {
    setLoading(true);
    try {
      await syncService.clearInactivePeers().catch(() => {});
      const [c, s] = await Promise.all([syncService.getConfig(), syncService.getStatus()]);

      setConfig(c);
      setStatus(s);
      setDeviceNameInput(c?.device_name || 'My Device');

      // Auto-check mailbox connectivity silently in background
      if (c?.mailbox?.enabled && c?.mailbox?.url) {
        checkMailboxConnection(c.mailbox.url);
      }

      await loadBackups();
    } catch (e) {
      console.error('Failed to load sync data:', e);
    } finally {
      setLoading(false);
    }
  };

  const loadBackups = async () => {
    try {
      setLoadingBackups(true);
      const list = await ipcService.listBackups();
      setBackups(list);
    } catch (e) {
      console.warn('Failed to list backups:', e);
    } finally {
      setLoadingBackups(false);
    }
  };

  const handleCreateBackup = async () => {
    try {
      setCreatingBackup(true);
      setBackupNotice(null);
      const b = await ipcService.createBackup('manual');
      await loadBackups();
      setBackupNotice({ type: 'success', message: `Backup created: ${b.filename}` });
      setTimeout(() => setBackupNotice(null), 4000);
    } catch (e: any) {
      setBackupNotice({ type: 'error', message: `Backup failed: ${e?.message || e}` });
    } finally {
      setCreatingBackup(false);
    }
  };

  const handleRestoreBackup = async (filename: string) => {
    if (confirmRestoreFilename !== filename) {
      setConfirmRestoreFilename(filename);
      setBackupNotice({
        type: 'warn',
        message: `Restoring "${filename}" replaces your current data with this snapshot. A safety backup is saved first. Press "Confirm" to continue.`,
      });
      if (confirmRestoreTimerRef.current) clearTimeout(confirmRestoreTimerRef.current);
      confirmRestoreTimerRef.current = setTimeout(() => {
        setConfirmRestoreFilename(null);
        setBackupNotice(null);
      }, 6000);
      return;
    }
    if (confirmRestoreTimerRef.current) clearTimeout(confirmRestoreTimerRef.current);
    setConfirmRestoreFilename(null);

    try {
      setRestoringFilename(filename);
      setBackupNotice(null);
      await ipcService.restoreBackup(filename);
      setBackupNotice({ type: 'success', message: 'Restored. A safety backup of your previous data was kept.' });
      await loadBackups();
      onSyncApplied?.();
      setTimeout(() => setBackupNotice(null), 5000);
    } catch (e: any) {
      setBackupNotice({ type: 'error', message: `Restore failed: ${e?.message || e}` });
    } finally {
      setRestoringFilename(null);
    }
  };

  const checkMailboxConnection = async (url: string) => {
    try {
      const res = await syncService.testMailbox(url);
      setMailboxStatus({
        tested: true,
        success: true,
        message: `Connected (seq #${res.latest_seq})`,
      });
    } catch (e: any) {
      setMailboxStatus({
        tested: true,
        success: false,
        message: e?.toString() || 'Relay unreachable',
      });
    }
  };

  const handleManualSync = async () => {
    setIsSyncing(true);
    try {
      await syncService.triggerSync('force');
      onSyncApplied?.();
      const s = await syncService.getStatus();
      setStatus(s);
      if (config?.mailbox.url) {
        await checkMailboxConnection(config.mailbox.url);
      }
    } catch (e) {
      console.error('Manual sync failed:', e);
    } finally {
      setIsSyncing(false);
    }
  };

  const handleSaveConfig = async (updated: SyncConfig) => {
    try {
      await syncService.saveConfig(updated);
      setConfig(updated);
      const s = await syncService.getStatus();
      setStatus(s);
    } catch (e) {
      console.error('Failed to save config:', e);
    }
  };

  const handleSaveDeviceName = () => {
    if (!config || !deviceNameInput.trim()) return;
    const updated = { ...config, device_name: deviceNameInput.trim() };
    handleSaveConfig(updated);
    setIsEditingName(false);
  };

  const handleTestMailboxManual = async () => {
    if (!config || !config.mailbox.url) return;
    setTestingMailbox(true);
    try {
      const res = await syncService.testMailbox(config.mailbox.url);
      setMailboxStatus({
        tested: true,
        success: true,
        message: `Connected · seq #${res.latest_seq} · ${res.devices_count} devices registered`,
      });
    } catch (e: any) {
      setMailboxStatus({
        tested: true,
        success: false,
        message: e?.toString() || 'Connection failed',
      });
    } finally {
      setTestingMailbox(false);
    }
  };

  const handleAddPeerManual = () => {
    if (!config || !newPeerName.trim() || !newPeerUrl.trim()) return;
    const newPeer: PeerConfig = {
      site_id: newPeerSiteId.trim() || `peer-${Date.now()}`,
      name: newPeerName.trim(),
      endpoints: [{ kind: newPeerKind, url: newPeerUrl.trim() }],
    };
    const updated = {
      ...config,
      peers: [...config.peers, newPeer],
    };
    handleSaveConfig(updated);
    setNewPeerName('');
    setNewPeerSiteId('');
    setNewPeerUrl('');
  };

  if (!isOpen) return null;

  // Filter actual remote peers (exclude mailbox synthetic peer & deduplicate by peer_id)
  const seenPeerIds = new Set<string>();
  const remotePeers = (status?.peers || []).filter((p) => {
    if (p.peer_id === 'mailbox' || seenPeerIds.has(p.peer_id)) {
      return false;
    }
    seenPeerIds.add(p.peer_id);
    return true;
  });
  const isCloudRelayConnected = mailboxStatus?.success || status?.active_transport === 'mailbox';
  const pending = status?.pending_local_changes || 0;

  const notice = getSyncNotice(status);
  const heroTone = isSyncing ? 'syncing' : status?.last_error ? 'error' : isCloudRelayConnected || remotePeers.some((p) => p.active_transport) ? 'ok' : '';
  const heroTitle = isSyncing
    ? 'Syncing changes…'
    : status?.cloud_limit_reset_at
    ? 'Cloud limit reached'
    : status?.last_error
    ? 'Sync needs attention'
    : isCloudRelayConnected
    ? 'Cloud relay connected'
    : remotePeers.some((p) => p.active_transport)
    ? 'Connected over Wi-Fi'
    : 'Ready to sync';

  const space = currentSpace();
  const isOwner = space?.kind === 'own';
  const ThisDeviceIcon = config?.role === 'hub' ? Laptop : isMobile ? Smartphone : Tablet;

  return (
    <SyncPortal>
      <div className="gn-sync-backdrop" onClick={onClose}>
        <div
          className="gn-sync-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="gn-sync-settings-title"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="gn-sync-drag-handle" />

          <div className="gn-sync-modal-header">
            <div>
              <h2 id="gn-sync-settings-title" className="gn-sync-modal-title">Sync &amp; Devices</h2>
              <div className="gn-sync-modal-subtitle">These settings are for {space?.name || 'this board'}</div>
            </div>
            <button type="button" className="gn-sync-icon-btn" onClick={onClose} aria-label="Close">
              <X size={18} />
            </button>
          </div>

          <div className="gn-sync-modal-body">
            {loading || !config ? (
              <div className="gn-sync-loading">
                <RefreshCw size={22} className="spin-sync-icon" />
                <div>Loading sync status…</div>
              </div>
            ) : (
              <>
                {/* 1. Live status */}
                <div className="gn-sync-hero">
                  <div className="gn-sync-hero-main">
                    <div className={`gn-sync-hero-icon ${heroTone}`}>
                      {isSyncing ? (
                        <RefreshCw size={18} className="spin-sync-icon" />
                      ) : status?.last_error ? (
                        <AlertTriangle size={18} />
                      ) : heroTone === 'ok' ? (
                        <CheckCircle size={19} />
                      ) : (
                        <Cloud size={19} />
                      )}
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <div className="gn-sync-hero-title">{heroTitle}</div>
                      <div className="gn-sync-hero-meta">
                        Last synced {formatLastSynced(status?.last_synced_at).toLowerCase()}
                        {pending > 0 && <span className="pending"> · {pending} pending</span>}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="gn-sync-btn primary"
                    onClick={handleManualSync}
                    disabled={isSyncing}
                  >
                    <RefreshCw size={13} className={isSyncing ? 'spin-sync-icon' : ''} />
                    <span>{isSyncing ? 'Syncing…' : 'Sync now'}</span>
                  </button>
                </div>

                {notice && (
                  <div className={`gn-sync-notice ${notice.tone}`}>
                    <AlertTriangle size={14} />
                    <span>{notice.text}</span>
                  </div>
                )}

                {/* 2. Devices */}
                <div className="gn-sync-group-label">People and devices</div>
                <div className="gn-sync-section">
                  <div className="gn-sync-section-head">
                    <div className="gn-sync-section-label">
                      <div className="gn-sync-section-icon accent"><QrCode size={15} /></div>
                      <div>
                        <div className="gn-sync-section-title">{space?.name || 'This board'}</div>
                        <div className="gn-sync-section-desc">
                          {isOwner ? 'Invite people, or open it on your other devices' : `Shared by ${space?.owner || 'someone else'}, who can invite more people`}
                        </div>
                      </div>
                    </div>
                    {isOwner && (
                      <button type="button" className="gn-sync-btn primary small" onClick={onShare}>
                        <Plus size={14} />
                        <span>Share</span>
                      </button>
                    )}
                  </div>

                  <div className="gn-sync-section-content">
                    <div className="gn-sync-list">
                      {/* This device */}
                      <div className="gn-sync-row">
                        <div className="gn-sync-row-main">
                          <ThisDeviceIcon size={18} className="gn-sync-row-icon" />
                          {isEditingName ? (
                            <div className="gn-sync-inline-form" style={{ flex: 1 }}>
                              <input
                                type="text"
                                className="gn-sync-input"
                                value={deviceNameInput}
                                onChange={(e) => setDeviceNameInput(e.target.value)}
                                onBlur={() => {
                                  if (deviceNameInput.trim() && deviceNameInput.trim() !== config.device_name) {
                                    handleSaveDeviceName();
                                  } else {
                                    setIsEditingName(false);
                                    setDeviceNameInput(config.device_name);
                                  }
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') handleSaveDeviceName();
                                  if (e.key === 'Escape') {
                                    e.stopPropagation();
                                    setIsEditingName(false);
                                    setDeviceNameInput(config.device_name);
                                  }
                                }}
                                autoFocus
                                aria-label="Device name"
                                data-gn-escape-local=""
                              />
                              <button type="button" className="gn-sync-btn primary small" onClick={handleSaveDeviceName}>
                                <Check size={14} />
                                <span>Save</span>
                              </button>
                            </div>
                          ) : (
                            <div style={{ minWidth: 0 }}>
                              <div className="gn-sync-row-title">
                                <span>{config.device_name}</span>
                                <span className="gn-sync-row-tag">This device</span>
                              </div>
                              <div className="gn-sync-row-meta">
                                {config.role === 'hub' ? 'Sync host' : 'Client'}
                              </div>
                            </div>
                          )}
                        </div>
                        {!isEditingName && (
                          <button
                            type="button"
                            className="gn-sync-icon-btn"
                            onClick={() => setIsEditingName(true)}
                            title="Rename this device"
                            aria-label="Rename this device"
                          >
                            <Edit2 size={14} />
                          </button>
                        )}
                      </div>

                      {/* Paired devices */}
                      {remotePeers.length === 0 ? (
                        <div className="gn-sync-empty">
                          No other devices yet.
                        </div>
                      ) : (
                        remotePeers.map((peer) => {
                          const isActive = Boolean(peer.active_transport);
                          const viaCloud = !isActive && isCloudRelayConnected;
                          return (
                            <div key={peer.peer_id} className="gn-sync-row">
                              <div className="gn-sync-row-main">
                                <Smartphone size={18} className="gn-sync-row-icon" />
                                <div style={{ minWidth: 0 }}>
                                  <div className="gn-sync-row-title">
                                    <span>
                                      {peer.name && peer.name !== 'My Device'
                                        ? peer.name
                                        : config?.role === 'hub'
                                        ? 'Mobile device'
                                        : 'Desktop host'}
                                    </span>
                                  </div>
                                  <div className={`gn-sync-row-meta ${isActive || viaCloud ? 'ok' : ''}`}>
                                    <span className={`gn-sync-dot ${isActive || viaCloud ? 'ok' : 'idle'}`} />
                                    {isActive
                                      ? `Connected · ${peer.active_transport === 'lan' ? 'Wi-Fi' : peer.active_transport}`
                                      : viaCloud
                                      ? `Via cloud · ${formatLastSynced(peer.last_synced_at).toLowerCase()}`
                                      : `Last seen ${formatLastSynced(peer.last_synced_at).toLowerCase()}`}
                                  </div>
                                </div>
                              </div>
                              <button
                                type="button"
                                className="gn-sync-icon-btn danger"
                                onClick={async () => {
                                  await syncService.forgetPeer(peer.peer_id);
                                  await loadData();
                                }}
                                title="Forget this device"
                                aria-label="Forget this device"
                              >
                                <Trash2 size={14} />
                              </button>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                </div>

                {/* 3. Connections */}
                <div className="gn-sync-group-label">Connections</div>
                <div className="gn-sync-section">
                  <div className="gn-sync-section-head">
                    <div className="gn-sync-section-label">
                      <div className="gn-sync-section-icon"><Wifi size={15} /></div>
                      <div>
                        <div className="gn-sync-section-title">Local Wi-Fi sync</div>
                        <div className="gn-sync-section-desc">Direct, fast transfer when devices share a network</div>
                      </div>
                    </div>
                    <SyncSwitch
                      label="Local Wi-Fi sync"
                      checked={config.server.enabled}
                      onChange={(checked) => handleSaveConfig({ ...config, server: { ...config.server, enabled: checked } })}
                    />
                  </div>
                </div>

                <div className="gn-sync-section">
                  <div className="gn-sync-section-head">
                    <div className="gn-sync-section-label">
                      <div className="gn-sync-section-icon"><Cloud size={15} /></div>
                      <div>
                        <div className="gn-sync-section-title">Cloud relay</div>
                        <div className="gn-sync-section-desc">Sync over mobile data or different networks</div>
                      </div>
                    </div>
                    <SyncSwitch
                      label="Cloud relay"
                      checked={config.mailbox.enabled}
                      onChange={(checked) => handleSaveConfig({ ...config, mailbox: { ...config.mailbox, enabled: checked } })}
                    />
                  </div>

                  <div className="gn-sync-section-content">
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                        <label className="gn-sync-field-label" htmlFor="gn-sync-relay-url">Relay URL</label>
                        {config.mailbox.url && (
                          <button
                            type="button"
                            className="gn-sync-link-btn"
                            onClick={() => handleSaveConfig({ ...config, mailbox: { ...config.mailbox, url: '', enabled: false } })}
                          >
                            Clear
                          </button>
                        )}
                      </div>
                      <input
                        id="gn-sync-relay-url"
                        type="text"
                        className="gn-sync-input mono"
                        placeholder="https://gamenote-mailbox.<you>.workers.dev"
                        value={config.mailbox.url}
                        spellCheck={false}
                        autoCapitalize="off"
                        autoCorrect="off"
                        onChange={(e) => setConfig({ ...config, mailbox: { ...config.mailbox, url: e.target.value } })}
                        onBlur={() => config && handleSaveConfig(config)}
                      />
                      <div className="gn-sync-hint" style={{ marginTop: 6 }}>
                        Deploy your own free relay with <code>cd mailbox &amp;&amp; npx wrangler deploy</code>
                      </div>
                    </div>

                    <div className="gn-sync-statusline">
                      <span className="gn-sync-statusline-text">
                        <span className={`gn-sync-dot ${!config.mailbox.enabled ? 'idle' : isCloudRelayConnected ? 'ok' : mailboxStatus?.tested ? 'error' : 'idle'}`} />
                        {!config.mailbox.enabled
                          ? 'Off'
                          : mailboxStatus?.message || (config.mailbox.url ? 'Not tested yet' : 'Add a relay URL to connect')}
                      </span>
                      <span className="gn-sync-chip accent">
                        <ShieldCheck size={12} />
                        End-to-end encrypted
                      </span>
                    </div>

                    {config.mailbox.enabled && status?.relay_outdated && (
                      <div className="gn-sync-hint">
                        This relay needs an update before it can show who is working on which card. Everything else works.
                        Its owner can update it with <code>cd mailbox &amp;&amp; npx wrangler deploy</code>.
                      </div>
                    )}

                    {config.mailbox.enabled && status?.picture_problem && (
                      <div className="gn-sync-hint">{PICTURE_PROBLEMS[status.picture_problem]}</div>
                    )}

                    {config.mailbox.enabled && config.mailbox.url && (
                      <div>
                        <button
                          type="button"
                          className="gn-sync-btn secondary small"
                          onClick={handleTestMailboxManual}
                          disabled={testingMailbox}
                        >
                          <RefreshCw size={12} className={testingMailbox ? 'spin-sync-icon' : ''} />
                          <span>{testingMailbox ? 'Testing…' : 'Test connection'}</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {/* 4. Backups */}
                <div className="gn-sync-group-label">Backups</div>
                <div className="gn-sync-section">
                  <div className="gn-sync-section-head">
                    <div className="gn-sync-section-label">
                      <div className="gn-sync-section-icon"><DatabaseBackup size={15} /></div>
                      <div>
                        <div className="gn-sync-section-title">Local backups</div>
                        <div className="gn-sync-section-desc">Point-in-time snapshots stored on this device</div>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="gn-sync-btn secondary small"
                      onClick={handleCreateBackup}
                      disabled={creatingBackup}
                    >
                      {creatingBackup ? <RefreshCw size={13} className="spin-sync-icon" /> : <Plus size={14} />}
                      <span>{creatingBackup ? 'Backing up…' : 'Back up now'}</span>
                    </button>
                  </div>

                  <div className="gn-sync-section-content">
                    {backupNotice && (
                      <div className={`gn-sync-notice ${backupNotice.type}`} role="status">
                        {backupNotice.type === 'success' ? <CheckCircle size={14} /> : <AlertTriangle size={14} />}
                        <span>{backupNotice.message}</span>
                      </div>
                    )}

                    <div className="gn-sync-list">
                      {loadingBackups ? (
                        <div className="gn-sync-empty">Loading backups…</div>
                      ) : backups.length === 0 ? (
                        <div className="gn-sync-empty">No backups yet. Use <strong>Back up now</strong> to take one.</div>
                      ) : (
                        backups.slice(0, 6).map((b) => {
                          const isConfirming = confirmRestoreFilename === b.filename;
                          const isRestoring = restoringFilename === b.filename;
                          return (
                            <div key={b.filename} className="gn-sync-row">
                              <div style={{ minWidth: 0, flex: 1 }}>
                                <div className="gn-sync-row-title">
                                  <span>{new Date(b.created_at * 1000).toLocaleString()}</span>
                                </div>
                                <div className="gn-sync-row-meta">
                                  <span style={{ textTransform: 'capitalize' }}>{b.label}</span>
                                  <span>·</span>
                                  <span>{Math.max(1, Math.round(b.size_bytes / 1024))} KB</span>
                                </div>
                              </div>
                              <button
                                type="button"
                                className={`gn-sync-btn danger small ${isConfirming ? 'confirming' : ''}`}
                                onClick={() => handleRestoreBackup(b.filename)}
                                disabled={isRestoring}
                                title={b.filename}
                              >
                                <RotateCcw size={12} className={isRestoring ? 'spin-sync-icon' : ''} />
                                <span>{isRestoring ? 'Restoring…' : isConfirming ? 'Confirm' : 'Restore'}</span>
                              </button>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                </div>

                {/* 5. Advanced */}
                <div className={`gn-sync-disclosure ${showAdvanced ? 'open' : ''}`}>
                  <button
                    type="button"
                    className="gn-sync-disclosure-toggle"
                    onClick={() => setShowAdvanced(!showAdvanced)}
                    aria-expanded={showAdvanced}
                  >
                    <span>Advanced network settings</span>
                    <ChevronDown size={16} />
                  </button>

                  {showAdvanced && (
                    <div className="gn-sync-disclosure-content">
                      <div className="gn-sync-grid-2">
                        <div>
                          <label className="gn-sync-field-label" htmlFor="gn-sync-role">Device role</label>
                          <select
                            id="gn-sync-role"
                            className="gn-sync-select"
                            value={config.role}
                            onChange={(e) => handleSaveConfig({ ...config, role: e.target.value })}
                          >
                            <option value="hub">Hub (server + client)</option>
                            <option value="client">Client only</option>
                          </select>
                        </div>
                        <div>
                          <label className="gn-sync-field-label" htmlFor="gn-sync-port">Local server port</label>
                          <input
                            id="gn-sync-port"
                            type="number"
                            className="gn-sync-input mono"
                            value={config.server.port}
                            onChange={(e) => handleSaveConfig({
                              ...config,
                              server: { ...config.server, port: parseInt(e.target.value) || 8765 },
                            })}
                          />
                        </div>
                      </div>

                      <div>
                        <label className="gn-sync-field-label">Add a device manually (LAN address)</label>
                        <div className="gn-sync-inline-form">
                          <input
                            type="text"
                            className="gn-sync-input"
                            placeholder="Name, e.g. Work PC"
                            value={newPeerName}
                            onChange={(e) => setNewPeerName(e.target.value)}
                          />
                          <input
                            type="text"
                            className="gn-sync-input mono wide"
                            placeholder="http://192.168.1.20:8765"
                            value={newPeerUrl}
                            spellCheck={false}
                            autoCapitalize="off"
                            autoCorrect="off"
                            onChange={(e) => setNewPeerUrl(e.target.value)}
                            onKeyDown={(e) => e.key === 'Enter' && handleAddPeerManual()}
                          />
                          <button
                            type="button"
                            className="gn-sync-btn primary"
                            onClick={handleAddPeerManual}
                            disabled={!newPeerName.trim() || !newPeerUrl.trim()}
                          >
                            Add
                          </button>
                        </div>
                      </div>

                      <div className="gn-sync-statusline">
                        <button
                          type="button"
                          className="gn-sync-btn secondary small"
                          onClick={async () => setSyncLog(await syncService.exportLog())}
                        >
                          <FileText size={13} />
                          <span>View diagnostics</span>
                        </button>
                        <button
                          type="button"
                          className="gn-sync-link-btn"
                          onClick={async () => {
                            await syncService.clearInactivePeers();
                            await loadData();
                          }}
                        >
                          Clear inactive devices
                        </button>
                      </div>

                      {syncLog && (
                        <div>
                          <div className="gn-sync-statusline" style={{ marginBottom: 6 }}>
                            <span className="gn-sync-field-label" style={{ margin: 0 }}>Diagnostic log</span>
                            <button
                              type="button"
                              className={`gn-sync-btn ghost small ${copiedLog ? 'gn-sync-copied' : ''}`}
                              onClick={() => {
                                navigator.clipboard.writeText(syncLog);
                                setCopiedLog(true);
                                setTimeout(() => setCopiedLog(false), 2000);
                              }}
                            >
                              {copiedLog ? <Check size={13} /> : <Copy size={13} />}
                              <span>{copiedLog ? 'Copied' : 'Copy'}</span>
                            </button>
                          </div>
                          <pre className="gn-sync-log">{syncLog}</pre>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </SyncPortal>
  );
};
