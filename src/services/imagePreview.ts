import { useEffect, useRef, useState } from 'react';
import { useImageAttachment } from './imageCache';
import { downscaleImage, type DownscaleResult } from './imageDownscale';

// Pictures on the canvas are drawn from a copy close to their size on screen. Drawing a
// 12 megapixel photo into a 340px card made the web view resample the whole photo each
// time something moved over or with it, which is what made dragging stutter.

export interface ImagePreview {
  url: string;
  /** Size of the original picture. 0 when unknown (shown from its original). */
  width: number;
  height: number;
}

/** Widths copies are made at. Wider than the last one, the original is used. */
const WIDTHS = [640, 1280, 2560];
const JOB_TIMEOUT_MS = 15000;

const ready = new Map<string, ImagePreview>();
const pending = new Map<string, Promise<ImagePreview>>();
const keyOf = (fileId: string, width: number) => `${fileId}@${width}`;

type Job = { finish: (r: DownscaleResult | null) => void; fail: (e: unknown) => void };
const jobs = new Map<number, Job>();
let nextJobId = 1;
let workers: Worker[] | null = null;
let workersBroken = false;

const breakWorkers = () => {
  workersBroken = true;
  workers?.forEach((w) => w.terminate());
  workers = null;
  jobs.forEach((job) => job.fail(new Error('Preview worker unavailable')));
  jobs.clear();
};

const getWorkers = (): Worker[] | null => {
  if (workersBroken) return null;
  if (workers) return workers;
  try {
    const count = Math.max(1, Math.min(3, Math.floor((navigator.hardwareConcurrency || 2) / 2)));
    workers = Array.from({ length: count }, () => {
      const w = new Worker(new URL('./imagePreview.worker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (e: MessageEvent<{ id: number; result?: DownscaleResult | null; error?: string }>) => {
        const job = jobs.get(e.data.id);
        jobs.delete(e.data.id);
        if (e.data.error) job?.fail(new Error(e.data.error));
        else job?.finish(e.data.result ?? null);
      };
      w.onerror = breakWorkers;
      return w;
    });
  } catch {
    workersBroken = true;
    workers = null;
  }
  return workers;
};

const downscale = async (dataUrl: string, targetWidth: number): Promise<DownscaleResult | null> => {
  const pool = getWorkers();
  if (pool) {
    const id = nextJobId++;
    try {
      return await new Promise<DownscaleResult | null>((resolve, reject) => {
        const timer = window.setTimeout(() => {
          jobs.delete(id);
          resolve(null);
        }, JOB_TIMEOUT_MS);
        jobs.set(id, {
          finish: (r) => { clearTimeout(timer); resolve(r); },
          fail: (e) => { clearTimeout(timer); reject(e); },
        });
        pool[id % pool.length].postMessage({ id, dataUrl, targetWidth });
      });
    } catch {
      // This web view can't do it in a worker; do it on the page instead.
    }
  }
  return downscaleImage(dataUrl, targetWidth);
};

const loadPreview = (fileId: string, dataUrl: string, targetWidth: number): Promise<ImagePreview> => {
  const key = keyOf(fileId, targetWidth);
  const running = pending.get(key);
  if (running) return running;
  const promise = (async () => {
    let preview: ImagePreview = { url: dataUrl, width: 0, height: 0 };
    try {
      const result = await downscale(dataUrl, targetWidth);
      if (result) {
        preview = { url: dataUrl, width: result.width, height: result.height };
        if (result.blob) {
          const url = URL.createObjectURL(result.blob);
          // Decoded before it is shown, so swapping sizes after a zoom doesn't blink.
          const img = new Image();
          img.src = url;
          await img.decode();
          preview.url = url;
        }
      }
    } catch (err) {
      console.warn(`Showing image ${fileId} at full size:`, err);
    }
    ready.set(key, preview);
    pending.delete(key);
    return preview;
  })();
  pending.set(key, promise);
  return promise;
};

/**
 * Like useImageAttachment, but returns a copy sized for `displayWidth` (in screen pixels).
 * `preparing` is true while the picture is loaded but its first copy isn't made yet.
 */
export const useImagePreview = (fileId: string | undefined, fallbackUrl: string | undefined, displayWidth: number) => {
  const { url: fullUrl, loading, error } = useImageAttachment(fileId, fallbackUrl);
  const [, refresh] = useState(0);
  const lastShown = useRef<{ fileId: string; preview: ImagePreview } | null>(null);

  const targetWidth = WIDTHS.find((w) => displayWidth <= w);
  const canShrink = Boolean(fileId && fullUrl?.startsWith('data:'));
  let preview: ImagePreview | undefined;
  if (canShrink && targetWidth) {
    preview = ready.get(keyOf(fileId!, targetWidth));
    // Until the right size is there, keep showing the one already on screen.
    if (!preview && lastShown.current?.fileId === fileId) preview = lastShown.current!.preview;
  } else if (fullUrl) {
    preview = { url: fullUrl, width: 0, height: 0 };
  }

  useEffect(() => {
    if (preview && fileId) lastShown.current = { fileId, preview };
  });

  useEffect(() => {
    if (!canShrink || !targetWidth || ready.has(keyOf(fileId!, targetWidth))) return;
    let cancelled = false;
    loadPreview(fileId!, fullUrl!, targetWidth).then(() => {
      if (!cancelled) refresh((n) => n + 1);
    });
    return () => {
      cancelled = true;
    };
  }, [canShrink, fileId, fullUrl, targetWidth]);

  return { url: preview?.url, width: preview?.width ?? 0, height: preview?.height ?? 0, loading, error, preparing: Boolean(fullUrl) && !preview };
};
