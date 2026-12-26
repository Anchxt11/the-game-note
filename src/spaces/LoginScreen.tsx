import React, { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { sessionApi, Session } from '../services/session';
import { colorOf, initialOf } from '../utils/commentAuthor';

export const LoginScreen: React.FC<{ session: Session; onDone: () => Promise<void> }> = ({ session, onDone }) => {
  const [username, setUsername] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const logIn = async (name: string) => {
    setBusy(true);
    setError(null);
    try {
      await sessionApi.logIn(name);
      await onDone();
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };

  const known = session.accounts;
  return (
    <main className="gn-spaces login">
      <div className="gn-spaces-login">
        <h1>{known.length > 0 ? 'Who’s using Game Note?' : 'Welcome to Game Note'}</h1>

        {known.length > 0 && (
          <div className="gn-spaces-accounts">
            {known.map((a) => (
              <button key={a.id} type="button" className="gn-spaces-account" disabled={busy} onClick={() => logIn(a.username)}>
                <span className="gn-spaces-avatar" style={{ background: colorOf(a.username) }}>{initialOf(a.username)}</span>
                <span className="gn-spaces-account-name">{a.username}</span>
                <ArrowRight size={16} />
              </button>
            ))}
          </div>
        )}

        <form onSubmit={(e) => { e.preventDefault(); logIn(username); }}>
          <label className="gn-sync-field-label" htmlFor="gn-username">{known.length > 0 ? 'Or use another username' : 'Choose a username'}</label>
          <div className="gn-sync-inline-form">
            <input
              id="gn-username"
              className="gn-sync-input"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              maxLength={32}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              autoFocus={known.length === 0}
            />
            <button type="submit" className="gn-sync-btn primary" disabled={busy || !username.trim()}>Continue</button>
          </div>
          <p className="gn-sync-hint">People on boards you share see this name on your comments. There’s no password.</p>
        </form>
        {error && <div className="gn-sync-notice error" role="alert">{error}</div>}
      </div>
    </main>
  );
};
