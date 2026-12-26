import React, { useEffect, useRef, useState } from 'react';
import { ImagePlus, Link2, Trash2, Upload, Check, X } from 'lucide-react';
import { ipcService } from '../services/ipc';
import { imageCache, useImageAttachment } from '../services/imageCache';

/**
 * Entry images are stored as a short reference string:
 *   "file:<file_id>"  an image picked from the computer, kept in the app's file store
 *                     (content-addressed, synced like images on boards)
 *   "https://…"       a picture on the web, loaded straight from that address
 */
const FILE_PREFIX = 'file:';

export const parseImageRef = (ref: string | null | undefined): { fileId?: string; url?: string } => {
  if (!ref) return {};
  if (ref.startsWith(FILE_PREFIX)) return { fileId: ref.slice(FILE_PREFIX.length) };
  return { url: ref };
};

/** The address to show for an image reference, loading stored files on demand. */
export const useImageRef = (ref: string | null | undefined): { src?: string; loading: boolean; error: boolean } => {
  const { fileId, url } = parseImageRef(ref);
  const { url: src, loading, error } = useImageAttachment(fileId, url);
  return { src, loading, error };
};

const readAsDataUrl = (file: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });

/** Saves a picked file in the app's file store and returns its reference. */
export const storeImageBlob = async (file: Blob): Promise<string> => {
  const dataUrl = await readAsDataUrl(file);
  const stored = await ipcService.storeImageFile(dataUrl);
  imageCache.set(stored.file_id, dataUrl);
  return FILE_PREFIX + stored.file_id;
};

const normalizeUrl = (raw: string): string | null => {
  const s = raw.trim();
  if (!s) return null;
  if (/^data:image\//i.test(s)) return s;
  if (/^https?:\/\//i.test(s)) return s;
  if (/^[\w.-]+\.[a-z]{2,}(\/|$)/i.test(s)) return `https://${s}`;
  return null;
};

interface Props {
  value: string | null | undefined;
  onChange: (ref: string | null) => void;
  /** "cover" is the big picture at the top of an entry; "field" is an image property. */
  variant?: 'cover' | 'field';
}

/** Pick an image from the computer or from a web address, with a preview. */
export const ImagePicker: React.FC<Props> = ({ value, onChange, variant = 'field' }) => {
  const fileInput = useRef<HTMLInputElement>(null);
  const [urlMode, setUrlMode] = useState(false);
  const [urlText, setUrlText] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const { src, loading, error } = useImageRef(value);
  const [imgFailed, setImgFailed] = useState(false);
  useEffect(() => setImgFailed(false), [value]);

  const takeFile = async (file: File | undefined | null) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) { setProblem('That file is not an image.'); return; }
    setBusy(true);
    setProblem(null);
    try {
      onChange(await storeImageBlob(file));
      setUrlMode(false);
    } catch (e) {
      console.error('Storing image failed', e);
      setProblem('Could not save that image.');
    } finally {
      setBusy(false);
    }
  };

  const commitUrl = async () => {
    const url = normalizeUrl(urlText);
    if (!url) { setProblem('Paste a full image address, starting with https://'); return; }
    setProblem(null);
    if (url.startsWith('data:')) {
      // Pasted image data goes in the file store, not in the entry itself.
      try {
        const stored = await ipcService.storeImageFile(url);
        imageCache.set(stored.file_id, url);
        onChange(FILE_PREFIX + stored.file_id);
      } catch { setProblem('Could not save that image.'); return; }
    } else {
      onChange(url);
    }
    setUrlMode(false);
    setUrlText('');
  };

  const onPaste = (e: React.ClipboardEvent) => {
    const file = Array.from(e.clipboardData.files).find((f) => f.type.startsWith('image/'));
    if (file) { e.preventDefault(); takeFile(file); }
  };

  const dropProps = {
    onDragOver: (e: React.DragEvent) => {
      if (Array.from(e.dataTransfer.types).includes('Files')) { e.preventDefault(); e.stopPropagation(); setDragOver(true); }
    },
    onDragLeave: () => setDragOver(false),
    onDrop: (e: React.DragEvent) => {
      const file = Array.from(e.dataTransfer.files).find((f) => f.type.startsWith('image/'));
      setDragOver(false);
      if (file) { e.preventDefault(); e.stopPropagation(); takeFile(file); }
    },
  };

  const hiddenInput = (
    <input
      ref={fileInput}
      type="file"
      accept="image/*"
      style={{ display: 'none' }}
      onChange={(e) => { takeFile(e.target.files?.[0]); e.target.value = ''; }}
    />
  );

  const urlRow = urlMode && (
    <div className="gn-img-url-row">
      <input
        autoFocus
        className="gn-prop-input"
        placeholder="https://… image address"
        value={urlText}
        onChange={(e) => setUrlText(e.target.value)}
        onPaste={onPaste}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); commitUrl(); }
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setUrlMode(false); }
        }}
      />
      <button className="gn-icon-btn" title="Use this address" onClick={commitUrl}><Check size={14} /></button>
      <button className="gn-icon-btn" title="Cancel" onClick={() => setUrlMode(false)}><X size={14} /></button>
    </div>
  );

  const actions = (
    <>
      <button className="gn-img-btn" disabled={busy} onClick={() => fileInput.current?.click()}>
        <Upload size={13} /> {busy ? 'Saving…' : value ? 'Replace' : 'Upload'}
      </button>
      <button className="gn-img-btn" onClick={() => { setUrlMode((v) => !v); setUrlText(value && !value.startsWith(FILE_PREFIX) ? value : ''); }}>
        <Link2 size={13} /> From URL
      </button>
      {value && (
        <button className="gn-img-btn danger" title="Remove image" onClick={() => onChange(null)}>
          <Trash2 size={13} />{variant === 'cover' ? ' Remove' : ''}
        </button>
      )}
    </>
  );

  if (!value) {
    return (
      <div className={`gn-img-picker empty ${variant} ${dragOver ? 'drag' : ''}`} {...dropProps} onPaste={onPaste} tabIndex={-1}>
        {hiddenInput}
        {variant === 'cover' ? (
          <div className="gn-img-empty-row">
            <ImagePlus size={14} className="gn-img-empty-icon" />
            <span className="gn-img-empty-label">{dragOver ? 'Drop to add the image' : 'Add an image'}</span>
            <span className="gn-img-actions">{actions}</span>
          </div>
        ) : (
          <div className="gn-img-actions">{actions}</div>
        )}
        {urlRow}
        {problem && <div className="gn-img-problem">{problem}</div>}
      </div>
    );
  }

  return (
    <div className={`gn-img-picker filled ${variant} ${dragOver ? 'drag' : ''}`} {...dropProps} onPaste={onPaste} tabIndex={-1}>
      {hiddenInput}
      <div className="gn-img-frame">
        {src && !error && !imgFailed
          ? <img src={src} alt="" draggable={false} onError={() => setImgFailed(true)} />
          : <div className="gn-img-placeholder">{loading ? 'Loading image…' : 'The image could not be loaded.'}</div>}
        <div className="gn-img-overlay">{actions}</div>
      </div>
      {urlRow}
      {problem && <div className="gn-img-problem">{problem}</div>}
    </div>
  );
};
