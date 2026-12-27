import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, Camera, CameraOff, RefreshCw, ShieldAlert, Upload, X } from 'lucide-react';
import { sessionApi, Space } from '../services/session';
import { useBackButton } from '../utils/backButton';
import { SyncPortal, useEscapeKey } from '../components/sync/SyncUi';

interface JoinDialogProps {
  /** Whether the account can still add its own board from another device. */
  canBeMine: boolean;
  startAsMine: boolean;
  onClose: () => void;
  onJoined: (space: Space) => void;
}

/** Joins a board from a link, a QR code in front of the camera, or a picture of one. */
export const JoinDialog: React.FC<JoinDialogProps> = ({ canBeMine, startAsMine, onClose, onJoined }) => {
  const [code, setCode] = useState('');
  const [mine, setMine] = useState(startAsMine);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEscapeKey(true, onClose);
  useBackButton(true, onClose);

  const stopScanning = () => {
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setScanning(false);
  };
  useEffect(() => stopScanning, []);

  const join = async (value: string) => {
    if (!value.trim()) return;
    setBusy(true);
    setError(null);
    try {
      onJoined(await sessionApi.join(value, mine));
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };

  const startScanning = async () => {
    setError(null);
    if (!('BarcodeDetector' in window)) {
      setError('Scanning isn’t supported here. Paste the link instead.');
      return;
    }
    setScanning(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      streamRef.current = stream;
      const video = videoRef.current;
      if (!video) { stopScanning(); return; }
      video.srcObject = stream;
      await video.play();
      const detector = new (window as any).BarcodeDetector({ formats: ['qr_code'] });
      timerRef.current = setInterval(async () => {
        if (video.readyState < 2) return;
        const found = await detector.detect(video).catch(() => []);
        const value = found[0]?.rawValue;
        if (!value || !timerRef.current) return;
        stopScanning();
        setCode(value);
        join(value);
      }, 200);
    } catch (e: any) {
      setError(e?.message || 'The camera isn’t available.');
      stopScanning();
    }
  };

  const scanImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!('BarcodeDetector' in window)) {
      setError('Reading a QR code from a picture isn’t supported here. Paste the link instead.');
      return;
    }
    const img = new Image();
    img.src = URL.createObjectURL(file);
    try {
      await img.decode();
      const found = await new (window as any).BarcodeDetector({ formats: ['qr_code'] }).detect(img);
      const value = found[0]?.rawValue;
      if (!value) { setError('No QR code found in that picture.'); return; }
      setCode(value);
      join(value);
    } catch (err: any) {
      setError('That picture couldn’t be read: ' + (err?.message || err));
    } finally {
      URL.revokeObjectURL(img.src);
    }
  };

  return (
    <SyncPortal>
      <div className="gn-sync-backdrop" onClick={onClose}>
        <div className="gn-sync-modal narrow" role="dialog" aria-modal="true" aria-labelledby="gn-join-title" onClick={(e) => e.stopPropagation()}>
          <div className="gn-sync-drag-handle" />
          <div className="gn-sync-modal-header">
            <div>
              <h2 id="gn-join-title" className="gn-sync-modal-title">{mine ? 'Add your board' : 'Join a board'}</h2>
              <div className="gn-sync-modal-subtitle">
                {mine ? 'Open it on your other device and choose Share' : 'Ask its owner for the link or QR code'}
              </div>
            </div>
            <button type="button" className="gn-sync-icon-btn" onClick={onClose} aria-label="Close"><X size={18} /></button>
          </div>

          <div className="gn-sync-modal-body">
            {error && <div className="gn-sync-notice error" role="alert"><ShieldAlert size={14} /><span>{error}</span></div>}

            {scanning && (
              <div className="gn-sync-camera">
                <video ref={videoRef} playsInline autoPlay muted />
                <div className="gn-sync-camera-frame" />
                <div className="gn-sync-camera-label">Point at the QR code</div>
              </div>
            )}

            <textarea
              className="gn-sync-textarea"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); join(code); }
              }}
              placeholder="Paste the link"
              rows={3}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              autoFocus
              aria-label="Board link"
            />

            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="gn-sync-btn secondary grow" onClick={scanning ? stopScanning : startScanning}>
                {scanning ? <CameraOff size={14} /> : <Camera size={14} />}
                <span>{scanning ? 'Stop camera' : 'Scan QR code'}</span>
              </button>
              <input type="file" ref={fileInputRef} accept="image/*" onChange={scanImage} style={{ display: 'none' }} />
              <button type="button" className="gn-sync-btn secondary grow" onClick={() => fileInputRef.current?.click()}>
                <Upload size={14} />
                <span>QR from picture</span>
              </button>
            </div>

            {canBeMine && (
              <label className="gn-spaces-check">
                <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />
                <span>This is my own board, from another device of mine</span>
              </label>
            )}

            <button type="button" className="gn-sync-btn primary block" onClick={() => join(code)} disabled={busy || !code.trim()}>
              {busy && <RefreshCw size={14} className="spin-sync-icon" />}
              <span>{mine ? 'Add my board' : 'Join board'}</span>
              {!busy && <ArrowRight size={15} />}
            </button>
          </div>
        </div>
      </div>
    </SyncPortal>
  );
};
