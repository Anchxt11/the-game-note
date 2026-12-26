import React, { useEffect, useState } from 'react';
import { Check, Link2, LogOut, MoreHorizontal, Pencil, Plus, RefreshCw, Trash2, UserRound } from 'lucide-react';
import { forgetSpaceStorage, sessionApi, Session, Space } from '../services/session';
import { colorOf, initialOf } from '../utils/commentAuthor';
import { formatLastSynced } from '../components/sync/SyncUi';
import { JoinDialog } from './JoinDialog';

interface BoardsScreenProps {
  session: Session;
  /** Fetches the session again after a change. */
  refresh: () => Promise<void>;
  onOpen: (space: Space) => Promise<void>;
}

const Avatar: React.FC<{ name: string | null }> = ({ name }) => (
  <span className="gn-spaces-avatar" style={{ background: name ? colorOf(name) : '#5b5e68' }}>{name ? initialOf(name) : '?'}</span>
);

/** Name field that saves on Enter and cancels on Escape. */
const RenameForm: React.FC<{ value: string; label: string; onSave: (value: string) => void; onCancel: () => void }> = ({ value, label, onSave, onCancel }) => {
  const [text, setText] = useState(value);
  return (
    <form className="gn-sync-inline-form" style={{ flex: 1 }} onSubmit={(e) => { e.preventDefault(); onSave(text); }}>
      <input
        className="gn-sync-input"
        value={text}
        maxLength={32}
        aria-label={label}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Escape') onCancel(); }}
        autoFocus
      />
      <button type="submit" className="gn-sync-btn primary small" disabled={!text.trim()}><Check size={14} /><span>Save</span></button>
    </form>
  );
};

export const BoardsScreen: React.FC<BoardsScreenProps> = ({ session, refresh, onOpen }) => {
  const account = session.account!;
  const own = session.spaces.find((s) => s.kind === 'own');
  const joined = session.spaces.filter((s) => s.kind === 'joined');

  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [joining, setJoining] = useState<{ mine: boolean } | null>(null);
  const [creating, setCreating] = useState(false);
  const [relayUrl, setRelayUrl] = useState('');
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [someoneElses, setSomeoneElses] = useState(false);
  const [ownerName, setOwnerName] = useState('');

  useEffect(() => {
    if (!menuFor) return;
    const close = () => setMenuFor(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [menuFor]);

  const run = async (name: string, task: () => Promise<unknown>) => {
    setBusy(name);
    setError(null);
    try {
      await task();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  };
  const change = (task: () => Promise<unknown>) => run('change', async () => { await task(); await refresh(); });

  const createOwn = () => run('create', async () => {
    if (relayUrl.trim()) await sessionApi.checkRelay(relayUrl);
    const space = await sessionApi.createOwn(relayUrl.trim() || null);
    await refresh();
    await onOpen(space);
  });

  const row = (space: Space) => {
    if (renaming === space.id) {
      return (
        <div key={space.id} className="gn-spaces-row">
          <Avatar name={space.owner} />
          <RenameForm
            value={space.name}
            label="Board name"
            onSave={(name) => { setRenaming(null); change(() => sessionApi.rename(space.id, name)); }}
            onCancel={() => setRenaming(null)}
          />
        </div>
      );
    }
    if (removing === space.id) {
      return (
        <div key={space.id} className="gn-spaces-row confirm">
          <p>
            Remove <strong>{space.name}</strong> from this device? Everyone else keeps it. Edits you made offline that
            haven’t synced yet are lost.
          </p>
          <div className="gn-spaces-actions">
            <button type="button" className="gn-sync-btn secondary small" onClick={() => setRemoving(null)}>Keep it</button>
            <button
              type="button"
              className="gn-sync-btn danger small"
              onClick={() => { setRemoving(null); change(async () => { await sessionApi.remove(space.id); forgetSpaceStorage(space.id); }); }}
            >
              Remove board
            </button>
          </div>
        </div>
      );
    }
    const about = [
      space.kind === 'own' ? 'Yours' : space.owner ? `Shared by ${space.owner}` : 'Shared with you',
      !space.ready ? 'not downloaded yet' : space.last_opened_at ? `opened ${formatLastSynced(space.last_opened_at).toLowerCase()}` : null,
    ].filter(Boolean).join(', ');
    return (
      <div key={space.id} className="gn-spaces-row">
        <button type="button" className="gn-spaces-open" disabled={Boolean(busy)} onClick={() => run(space.id, () => onOpen(space))}>
          <Avatar name={space.owner} />
          <span className="gn-spaces-text">
            <span className="gn-spaces-name">{space.name}</span>
            <span className="gn-spaces-about">{about}</span>
          </span>
          {busy === space.id ? <RefreshCw size={16} className="spin-sync-icon" /> : space.has_news && <span className="gn-spaces-news">New changes</span>}
        </button>
        <div className="gn-spaces-menu-anchor">
          <button
            type="button"
            className="gn-sync-icon-btn"
            aria-label={`Options for ${space.name}`}
            aria-expanded={menuFor === space.id}
            onClick={(e) => { e.stopPropagation(); setMenuFor(menuFor === space.id ? null : space.id); }}
          >
            <MoreHorizontal size={18} />
          </button>
          {menuFor === space.id && (
            <div className="gn-spaces-menu" role="menu">
              <button type="button" role="menuitem" onClick={() => setRenaming(space.id)}><Pencil size={14} />Rename</button>
              {space.kind === 'own' && (
                <button type="button" role="menuitem" onClick={() => change(() => sessionApi.setMine(space.id, false))}><UserRound size={14} />This is someone else’s</button>
              )}
              {space.kind === 'joined' && !own && (
                <button type="button" role="menuitem" onClick={() => change(() => sessionApi.setMine(space.id, true))}><UserRound size={14} />This is my own board</button>
              )}
              {space.kind === 'joined' && (
                <button type="button" role="menuitem" className="danger" onClick={() => setRemoving(space.id)}><Trash2 size={14} />Remove from this device</button>
              )}
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <main className="gn-spaces">
      <header className="gn-spaces-header">
        {renaming === 'account' ? (
          <RenameForm
            value={account.username}
            label="Username"
            onSave={(name) => { setRenaming(null); change(() => sessionApi.renameAccount(name)); }}
            onCancel={() => setRenaming(null)}
          />
        ) : (
          <button type="button" className="gn-spaces-me" title="Change your username" onClick={() => setRenaming('account')}>
            <Avatar name={account.username} />
            <span>{account.username}</span>
            <Pencil size={13} />
          </button>
        )}
        <button type="button" className="gn-sync-btn ghost small" onClick={() => change(() => sessionApi.logOut())}>
          <LogOut size={14} /><span>Log out</span>
        </button>
      </header>

      <div className="gn-spaces-body">
        <h1>Choose a board</h1>
        {error && <div className="gn-sync-notice error" role="alert">{error}</div>}

        {session.unclaimed && (
          <section className="gn-spaces-panel" aria-labelledby="gn-claim-title">
            <h2 id="gn-claim-title">Whose boards are on this device?</h2>
            <p>
              This app now keeps your own board separate from boards you’ve joined. The boards already here were synced
              with other devices, so choose whose they are. Nothing is moved or deleted, and they keep syncing.
            </p>
            {someoneElses ? (
              <form className="gn-spaces-form" onSubmit={(e) => { e.preventDefault(); change(() => sessionApi.claimBoards(false, ownerName.trim() || null)); }}>
                <label className="gn-sync-field-label" htmlFor="gn-owner">Whose are they?</label>
                <input id="gn-owner" className="gn-sync-input" value={ownerName} maxLength={32} placeholder="Their name (optional)" onChange={(e) => setOwnerName(e.target.value)} autoFocus />
                <div className="gn-spaces-actions">
                  <button type="button" className="gn-sync-btn secondary" onClick={() => setSomeoneElses(false)}>Back</button>
                  <button type="submit" className="gn-sync-btn primary">Keep as a joined board</button>
                </div>
              </form>
            ) : (
              <div className="gn-spaces-actions">
                <button type="button" className="gn-sync-btn secondary" disabled={Boolean(busy)} onClick={() => setSomeoneElses(true)}>Someone else’s</button>
                {!own && <button type="button" className="gn-sync-btn primary" disabled={Boolean(busy)} onClick={() => change(() => sessionApi.claimBoards(true, null))}>They’re mine</button>}
              </div>
            )}
          </section>
        )}

        <section aria-labelledby="gn-own-title">
          <h2 id="gn-own-title">Your board</h2>
          {own ? row(own) : creating ? (
            <form className="gn-spaces-panel gn-spaces-form" onSubmit={(e) => { e.preventDefault(); createOwn(); }}>
              <label className="gn-sync-field-label" htmlFor="gn-new-relay">Cloudflare relay (optional)</label>
              <input
                id="gn-new-relay"
                className="gn-sync-input mono"
                placeholder="https://gamenote-mailbox.you.workers.dev"
                value={relayUrl}
                onChange={(e) => setRelayUrl(e.target.value)}
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                autoFocus
              />
              <p className="gn-sync-hint">
                A relay lets people join from anywhere. Without one, the board stays on your devices and syncs over Wi-Fi.
                You can add it later in the board’s settings.
              </p>
              <div className="gn-spaces-actions">
                <button type="button" className="gn-sync-btn secondary" onClick={() => setCreating(false)}>Back</button>
                <button type="submit" className="gn-sync-btn primary" disabled={Boolean(busy)}>
                  {busy === 'create' && <RefreshCw size={14} className="spin-sync-icon" />}
                  <span>{relayUrl.trim() ? 'Create board' : 'Create without a relay'}</span>
                </button>
              </div>
            </form>
          ) : (
            <div className="gn-spaces-row">
              <button type="button" className="gn-spaces-open" onClick={() => setCreating(true)}>
                <span className="gn-spaces-avatar empty"><Plus size={18} /></span>
                <span className="gn-spaces-text">
                  <span className="gn-spaces-name">Create your board</span>
                  <span className="gn-spaces-about">Private until you share it</span>
                </span>
              </button>
              <button type="button" className="gn-sync-link-btn gn-spaces-side" onClick={() => setJoining({ mine: true })}>It’s on my other device</button>
            </div>
          )}
        </section>

        <section aria-labelledby="gn-joined-title">
          <h2 id="gn-joined-title">Collaborated boards</h2>
          {joined.map(row)}
          <div className="gn-spaces-row">
            <button type="button" className="gn-spaces-open" onClick={() => setJoining({ mine: false })}>
              <span className="gn-spaces-avatar empty"><Link2 size={17} /></span>
              <span className="gn-spaces-text">
                <span className="gn-spaces-name">Join a board</span>
                <span className="gn-spaces-about">With a link or QR code from its owner</span>
              </span>
            </button>
          </div>
        </section>
      </div>

      {joining && (
        <JoinDialog
          canBeMine={!own}
          startAsMine={joining.mine}
          onClose={() => setJoining(null)}
          onJoined={(space) => {
            setJoining(null);
            run(space.id, async () => { await refresh(); await onOpen(space); });
          }}
        />
      )}
    </main>
  );
};
