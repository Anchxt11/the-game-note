import React, { useState, useEffect, useRef } from 'react';
import { QrCode, Key, Copy, Check, X, ShieldAlert, ArrowRight, Camera, CameraOff, Upload, RefreshCw } from 'lucide-react';
import { syncService, StartPairingResponse } from '../services/ipc';
import { SyncPortal, useEscapeKey } from './sync/SyncUi';

interface PairingDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onPairingComplete?: () => void;
}

export const PairingDialog: React.FC<PairingDialogProps> = ({
  isOpen,
  onClose,
  onPairingComplete,
}) => {
  const [activeTab, setActiveTab] = useState<'show' | 'enter'>('show');
  const [pairingData, setPairingData] = useState<StartPairingResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [inputCode, setInputCode] = useState('');
  const [pairingInProgress, setPairingInProgress] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedRecovery, setCopiedRecovery] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const scanIntervalRef = useRef<any>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEscapeKey(isOpen, onClose);

  const stopScanning = () => {
    if (scanIntervalRef.current) {
      clearInterval(scanIntervalRef.current);
      scanIntervalRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    setIsScanning(false);
  };

  useEffect(() => {
    if (isOpen && activeTab === 'show') {
      loadPairingData();
    }
    if (!isOpen) {
      setInputCode('');
      setError(null);
      setCameraError(null);
      stopScanning();
    }
    return () => {
      stopScanning();
    };
  }, [isOpen, activeTab]);

  const loadPairingData = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await syncService.startPairing();
      setPairingData(data);
    } catch (err: any) {
      setError(err?.toString() || 'Failed to start pairing');
    } finally {
      setLoading(false);
    }
  };

  const handleCopyCode = () => {
    if (!pairingData) return;
    navigator.clipboard.writeText(pairingData.pairing_code);
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 2000);
  };

  const handleCopyRecovery = () => {
    if (!pairingData) return;
    navigator.clipboard.writeText(pairingData.recovery_code);
    setCopiedRecovery(true);
    setTimeout(() => setCopiedRecovery(false), 2000);
  };

  const handleCompleteWithCode = async (code: string) => {
    if (!code.trim()) return;
    setPairingInProgress(true);
    setError(null);
    try {
      await syncService.completePairing(code.trim());
      if (onPairingComplete) onPairingComplete();
      onClose();
    } catch (err: any) {
      setError(err?.toString() || 'That pairing code was not accepted');
    } finally {
      setPairingInProgress(false);
    }
  };

  const handleCompletePairing = async () => {
    await handleCompleteWithCode(inputCode);
  };

  const startScanning = async () => {
    setCameraError(null);
    setIsScanning(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }

      if ('BarcodeDetector' in window) {
        const barcodeDetector = new (window as any).BarcodeDetector({ formats: ['qr_code'] });
        scanIntervalRef.current = setInterval(async () => {
          if (videoRef.current && videoRef.current.readyState >= 2) {
            try {
              const barcodes = await barcodeDetector.detect(videoRef.current);
              if (barcodes.length > 0 && barcodes[0].rawValue) {
                const code = barcodes[0].rawValue;
                setInputCode(code);
                stopScanning();
                await handleCompleteWithCode(code);
              }
            } catch (_) {}
          }
        }, 200);
      } else {
        setCameraError('In-app QR scanning isn’t supported here. Scan the code with your camera app or Google Lens, then paste it below.');
      }
    } catch (err: any) {
      console.error('Camera error:', err);
      setCameraError(err?.message || 'Camera permission denied or camera unavailable.');
      stopScanning();
    }
  };

  const handleFileScan = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if ('BarcodeDetector' in window) {
      try {
        const img = new Image();
        img.src = URL.createObjectURL(file);
        await img.decode();
        const barcodeDetector = new (window as any).BarcodeDetector({ formats: ['qr_code'] });
        const barcodes = await barcodeDetector.detect(img);
        URL.revokeObjectURL(img.src);
        if (barcodes.length > 0 && barcodes[0].rawValue) {
          const code = barcodes[0].rawValue;
          setInputCode(code);
          await handleCompleteWithCode(code);
        } else {
          setError('No QR code found in that image.');
        }
      } catch (err: any) {
        setError('Couldn’t read that image: ' + (err?.message || err));
      }
    } else {
      setError('QR scanning from images isn’t supported here. Paste the code instead.');
    }
  };

  if (!isOpen) return null;

  return (
    <SyncPortal>
      <div className="gn-sync-backdrop pairing" onClick={onClose}>
        <div
          className="gn-sync-modal narrow"
          role="dialog"
          aria-modal="true"
          aria-labelledby="gn-pairing-title"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="gn-sync-drag-handle" />

          <div className="gn-sync-modal-header">
            <div>
              <h2 id="gn-pairing-title" className="gn-sync-modal-title">Pair a device</h2>
              <div className="gn-sync-modal-subtitle">Devices with the same code share all boards</div>
            </div>
            <button type="button" className="gn-sync-icon-btn" onClick={onClose} aria-label="Close">
              <X size={18} />
            </button>
          </div>

          <div className="gn-sync-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'show'}
              className={`gn-sync-tab ${activeTab === 'show' ? 'active' : ''}`}
              onClick={() => { setError(null); setActiveTab('show'); }}
            >
              <QrCode size={14} />
              <span>Show code</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'enter'}
              className={`gn-sync-tab ${activeTab === 'enter' ? 'active' : ''}`}
              onClick={() => { setError(null); setActiveTab('enter'); }}
            >
              <Key size={14} />
              <span>Enter code</span>
            </button>
          </div>

          <div className="gn-sync-modal-body">
            {error && (
              <div className="gn-sync-notice error" role="alert">
                <ShieldAlert size={14} />
                <span>{error}</span>
              </div>
            )}

            {activeTab === 'show' ? (
              loading ? (
                <div className="gn-sync-loading">
                  <RefreshCw size={22} className="spin-sync-icon" />
                  <div>Generating a secure pairing code…</div>
                </div>
              ) : pairingData ? (
                <>
                  <div className="gn-sync-qr" dangerouslySetInnerHTML={{ __html: pairingData.qr_svg }} />
                  <p className="gn-sync-hint" style={{ textAlign: 'center', margin: 0 }}>
                    Open Game-Note on your other device, go to <strong>Sync &amp; Devices → Pair device → Enter code</strong>, and scan this.
                  </p>

                  <div>
                    <label className="gn-sync-field-label">Pairing code</label>
                    <div className="gn-sync-code-box">
                      <code>{pairingData.pairing_code}</code>
                      <button
                        type="button"
                        className={`gn-sync-btn ghost small ${copiedCode ? 'gn-sync-copied' : ''}`}
                        onClick={handleCopyCode}
                      >
                        {copiedCode ? <Check size={13} /> : <Copy size={13} />}
                        <span>{copiedCode ? 'Copied' : 'Copy'}</span>
                      </button>
                    </div>
                  </div>

                  <div>
                    <label className="gn-sync-field-label">Recovery code</label>
                    <div className="gn-sync-code-box">
                      <code className="spaced">{pairingData.recovery_code}</code>
                      <button
                        type="button"
                        className={`gn-sync-btn ghost small ${copiedRecovery ? 'gn-sync-copied' : ''}`}
                        onClick={handleCopyRecovery}
                      >
                        {copiedRecovery ? <Check size={13} /> : <Copy size={13} />}
                        <span>{copiedRecovery ? 'Copied' : 'Copy'}</span>
                      </button>
                    </div>
                  </div>

                  <div className="gn-sync-notice warn">
                    <ShieldAlert size={14} />
                    <span>Keep these codes private. Anyone with them can sync your boards.</span>
                  </div>
                </>
              ) : null
            ) : (
              <>
                {isScanning ? (
                  <>
                    <div className="gn-sync-camera">
                      <video ref={videoRef} playsInline autoPlay muted />
                      <div className="gn-sync-camera-frame" />
                      <div className="gn-sync-camera-label">Point at the QR code</div>
                    </div>
                    <button type="button" className="gn-sync-btn secondary block" onClick={stopScanning}>
                      <CameraOff size={15} />
                      <span>Stop camera</span>
                    </button>
                  </>
                ) : (
                  <>
                    <button type="button" className="gn-sync-btn primary block" onClick={startScanning}>
                      <Camera size={16} />
                      <span>Scan QR with camera</span>
                    </button>
                    {cameraError && (
                      <div className="gn-sync-notice warn">
                        <ShieldAlert size={14} />
                        <span>{cameraError}</span>
                      </div>
                    )}
                    <div className="gn-sync-divider">or paste the code</div>
                  </>
                )}

                <textarea
                  className="gn-sync-textarea"
                  value={inputCode}
                  onChange={(e) => setInputCode(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) handleCompletePairing();
                  }}
                  placeholder="Paste a pairing or recovery code"
                  rows={3}
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                  aria-label="Pairing code"
                />

                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    type="file"
                    ref={fileInputRef}
                    accept="image/*"
                    onChange={handleFileScan}
                    style={{ display: 'none' }}
                  />
                  <button
                    type="button"
                    className="gn-sync-btn secondary"
                    onClick={() => fileInputRef.current?.click()}
                    title="Read a QR code from a photo or screenshot"
                  >
                    <Upload size={14} />
                    <span>From image</span>
                  </button>
                  <button
                    type="button"
                    className="gn-sync-btn primary grow"
                    onClick={handleCompletePairing}
                    disabled={pairingInProgress || !inputCode.trim()}
                  >
                    {pairingInProgress ? <RefreshCw size={14} className="spin-sync-icon" /> : null}
                    <span>{pairingInProgress ? 'Pairing…' : 'Pair device'}</span>
                    {!pairingInProgress && <ArrowRight size={15} />}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </SyncPortal>
  );
};
