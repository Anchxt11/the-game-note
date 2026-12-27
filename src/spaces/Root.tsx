import React, { useCallback, useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { RefreshCw } from 'lucide-react';
import App from '../App';
import { sessionApi, Session, setCurrentSpace, Space } from '../services/session';
import { syncService, SyncStatus } from '../services/ipc';
import { getSyncNotice } from '../components/sync/SyncUi';
import { isAndroid } from '../utils/platform';
import { BoardsScreen } from './BoardsScreen';
import { LoginScreen } from './LoginScreen';
import './spaces.css';

/** Shown until a board that was just joined has arrived. Nothing may be written to it before that. */
const WaitingScreen: React.FC<{ space: Space; onBack: () => void }> = ({ space, onBack }) => {
  const [status, setStatus] = useState<SyncStatus | null>(null);
  useEffect(() => {
    const unlisten = listen<SyncStatus | null>('sync-status-changed', (e) => setStatus(e.payload));
    return () => { unlisten.then((off) => off()); };
  }, []);
  const notice = getSyncNotice(status);
  return (
    <main className="gn-spaces login">
      <div className="gn-spaces-login" role="status">
        <RefreshCw size={26} className="spin-sync-icon" />
        <h1>Getting {space.name}</h1>
        <p className="gn-sync-hint">The first download can take a minute. It opens by itself when it’s here.</p>
        {notice && <div className={`gn-sync-notice ${notice.tone}`}>{notice.text}</div>}
        <button type="button" className="gn-sync-btn secondary" onClick={onBack}>Back to boards</button>
      </div>
    </main>
  );
};

/** Decides what the window shows: logging in, choosing a board, or the open board. */
export const Root: React.FC = () => {
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => setSession(await sessionApi.get()), []);

  useEffect(() => {
    refresh().catch((e) => setError(String(e)));
    const listeners = [
      listen('spaces-changed', () => { refresh().catch(() => {}); }),
      listen('space-ready', () => { refresh().catch(() => {}); }),
    ];
    return () => { listeners.forEach((l) => l.then((off) => off())); };
  }, [refresh]);

  const active = session?.spaces.find((s) => s.id === session.active) ?? null;
  const showsBoard = Boolean(active?.ready);

  // The open board does this itself; on the other screens boards are still checked for changes.
  useEffect(() => {
    if (showsBoard || !isAndroid()) return;
    const onVisibility = () => { syncService.setAppVisible(document.visibilityState === 'visible').catch(() => {}); };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [showsBoard]);

  if (error) {
    return <main className="gn-spaces login"><div className="gn-sync-notice error" role="alert">Your boards couldn’t be loaded. {error}</div></main>;
  }
  if (!session) return null;
  if (!session.account) return <LoginScreen session={session} onDone={refresh} />;
  if (!active) {
    return (
      <BoardsScreen
        session={session}
        refresh={refresh}
        onOpen={async (space) => { await sessionApi.open(space.id); await refresh(); }}
      />
    );
  }
  if (!active.ready) {
    return <WaitingScreen space={active} onBack={async () => { await sessionApi.close(); await refresh(); }} />;
  }
  setCurrentSpace(session.account, active);
  return <App key={active.id} />;
};
