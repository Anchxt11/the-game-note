import React, { useEffect, useState } from 'react';
import { AlertTriangle, Check, CheckCircle, Copy, RefreshCw, ShieldAlert, X } from 'lucide-react';
import { currentSpace, sessionApi, ShareLink } from '../services/session';
import { useBackButton } from '../utils/backButton';
import { SyncPortal, useEscapeKey } from './sync/SyncUi';

/** Link and QR code for joining the open board. */
export const ShareDialog: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const space = currentSpace();
  const isOwner = space?.kind === 'own';
  const [share, setShare] = useState<ShareLink | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [upload, setUpload] = useState<'running' | 'done' | string>('running');
  const [copied, setCopied] = useState(false);

  useEscapeKey(true, onClose);
  useBackButton(true, onClose);

  const prepare = () => {
    setUpload('running');
    sessionApi.prepareShare().then(() => setUpload('done'), (e) => setUpload(String(e)));
  };

  useEffect(() => {
    if (!isOwner) return;
    sessionApi.getShareLink().then((s) => {
      setShare(s);
      if (s.has_relay) prepare();
    }, (e) => setError(String(e)));
  }, [isOwner]);

  const copy = async () => {
    if (!share) return;
    await navigator.clipboard.writeText(share.link);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <SyncPortal>
      <div className="gn-sync-backdrop pairing" onClick={onClose}>
        <div className="gn-sync-modal narrow" role="dialog" aria-modal="true" aria-labelledby="gn-share-title" onClick={(e) => e.stopPropagation()}>
          <div className="gn-sync-drag-handle" />
          <div className="gn-sync-modal-header">
            <div>
              <h2 id="gn-share-title" className="gn-sync-modal-title">Share {space?.name || 'this board'}</h2>
              <div className="gn-sync-modal-subtitle">Everything inside it is shared: nested boards and the wiki</div>
            </div>
            <button type="button" className="gn-sync-icon-btn" onClick={onClose} aria-label="Close"><X size={18} /></button>
          </div>

          <div className="gn-sync-modal-body">
            {!isOwner && (
              <p className="gn-sync-hint">
                This board belongs to {space?.owner || 'someone else'}. Ask them for the link to invite more people.
              </p>
            )}
            {error && (
              <div className="gn-sync-notice error" role="alert"><ShieldAlert size={14} /><span>{error}</span></div>
            )}
            {isOwner && !share && !error && (
              <div className="gn-sync-loading"><RefreshCw size={22} className="spin-sync-icon" /></div>
            )}
            {share && (
              <>
                <div className="gn-sync-qr" dangerouslySetInnerHTML={{ __html: share.qr_svg }} />
                <p className="gn-sync-hint" style={{ textAlign: 'center', margin: 0 }}>
                  They choose <strong>Join a board</strong> when the app opens, then scan this or paste the link.
                </p>
                <div>
                  <label className="gn-sync-field-label">Link</label>
                  <div className="gn-sync-code-box">
                    <code>{share.link}</code>
                    <button type="button" className={`gn-sync-btn ghost small ${copied ? 'gn-sync-copied' : ''}`} onClick={copy}>
                      {copied ? <Check size={13} /> : <Copy size={13} />}
                      <span>{copied ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                </div>

                {!share.has_relay ? (
                  <div className="gn-sync-notice warn">
                    <AlertTriangle size={14} />
                    <span>This board has no cloud relay, so the link only works on your Wi-Fi while you have the board open.</span>
                  </div>
                ) : upload === 'running' ? (
                  <div className="gn-sync-notice warn" role="status">
                    <RefreshCw size={14} className="spin-sync-icon" />
                    <span>Uploading the board to your relay. Keep the app open until this is done.</span>
                  </div>
                ) : upload === 'done' ? (
                  <div className="gn-sync-notice success" role="status"><CheckCircle size={14} /><span>Ready. People can join at any time.</span></div>
                ) : (
                  <div className="gn-sync-notice error" role="alert">
                    <AlertTriangle size={14} />
                    <span>
                      The board couldn’t be uploaded to your relay, so people who join may miss older content. {upload}{' '}
                      <button type="button" className="gn-sync-link-btn" onClick={prepare}>Try again</button>
                    </span>
                  </div>
                )}

                <p className="gn-sync-hint" style={{ margin: 0 }}>
                  Anyone with this link can read and edit the board, so only send it to people you trust.
                </p>
              </>
            )}
          </div>
        </div>
      </div>
    </SyncPortal>
  );
};
