import { useState, useEffect } from 'react';
import { ipcService } from './ipc';

// In-memory data URL cache for content-addressed files
const cache = new Map<string, string>();
const pendingFetches = new Map<string, Promise<string>>();
// Pictures a card asked for before they had arrived from another device
const notHereYet = new Set<string>();
const listeners = new Set<(fileId: string, url: string) => void>();

export const imageCache = {
  get: (fileId: string): string | undefined => {
    return cache.get(fileId);
  },

  set: (fileId: string, dataUrl: string): void => {
    cache.set(fileId, dataUrl);
    listeners.forEach((cb) => cb(fileId, dataUrl));
  },

  has: (fileId: string): boolean => {
    return cache.has(fileId);
  },

  load: async (fileId: string): Promise<string> => {
    if (cache.has(fileId)) {
      return cache.get(fileId)!;
    }
    if (pendingFetches.has(fileId)) {
      return pendingFetches.get(fileId)!;
    }

    const promise = (async () => {
      try {
        const dataUrl = await ipcService.getImageFile(fileId);
        cache.set(fileId, dataUrl);
        listeners.forEach((cb) => cb(fileId, dataUrl));
        notHereYet.delete(fileId);
        return dataUrl;
      } catch (err) {
        notHereYet.add(fileId);
        throw err;
      } finally {
        pendingFetches.delete(fileId);
      }
    })();

    pendingFetches.set(fileId, promise);
    return promise;
  },

  /** Shows a picture that just arrived, if a card is waiting for it. */
  arrived: async (fileId: string): Promise<void> => {
    await pendingFetches.get(fileId)?.catch(() => undefined);
    if (notHereYet.has(fileId)) await imageCache.load(fileId);
  },

  subscribe: (callback: (fileId: string, url: string) => void): (() => void) => {
    listeners.add(callback);
    return () => {
      listeners.delete(callback);
    };
  },
};

/**
 * React hook that returns { url, loading, error } for a content-addressed image
 * attachment, falling back to a direct URL if provided.
 */
export const useImageAttachment = (fileId?: string, fallbackUrl?: string) => {
  const [, refresh] = useState(0);
  const [failedId, setFailedId] = useState<string | undefined>();

  // Looked up on every render, never kept in state: when a card's picture is replaced, state
  // would still hold the old picture for one render, and callers would file it under the new id.
  const cached = fileId ? imageCache.get(fileId) : undefined;

  useEffect(() => {
    if (!fileId || cached) return;
    if (imageCache.has(fileId)) {
      // Arrived between this render and its effect.
      refresh((n) => n + 1);
      return;
    }

    let cancelled = false;
    setFailedId(undefined);

    const unsubscribe = imageCache.subscribe((updatedId) => {
      if (updatedId === fileId && !cancelled) refresh((n) => n + 1);
    });

    imageCache.load(fileId).catch((err) => {
      if (!cancelled) {
        console.warn(`Could not load image attachment ${fileId}:`, err);
        setFailedId(fileId);
      }
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [fileId]); // eslint-disable-line react-hooks/exhaustive-deps

  const error = Boolean(fileId && !cached && failedId === fileId);
  return { url: cached || fallbackUrl, loading: Boolean(fileId && !cached && !error), error };
};
