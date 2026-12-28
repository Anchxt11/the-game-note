import { useEffect, useRef } from 'react';
import { addPluginListener, type PluginListener } from '@tauri-apps/api/core';
import { commitFocusedField } from './commitField';
import { isAndroid } from './platform';

type Handler = { current: () => void };

/** Open layers, topmost last. Back closes the top one. */
const layers: Handler[] = [];
let listener: Promise<PluginListener | null> | null = null;

const sync = () => {
  if (layers.length > 0 && !listener) {
    listener = addPluginListener('app', 'back-button', () => {
      commitFocusedField();
      layers[layers.length - 1]?.current();
    })
      .catch((e) => { console.warn('Back button unavailable', e); return null; });
  } else if (layers.length === 0 && listener) {
    // With no listener Android handles Back itself, which leaves the app.
    const old = listener;
    listener = null;
    old.then((l) => l?.unregister()).catch(() => {});
  }
};

/** While `active`, Android's Back button or gesture calls `onBack` instead of leaving the app. */
export const useBackButton = (active: boolean, onBack: () => void) => {
  const handler = useRef(onBack);
  handler.current = onBack;
  useEffect(() => {
    if (!active || !isAndroid()) return;
    layers.push(handler);
    sync();
    return () => {
      layers.splice(layers.indexOf(handler), 1);
      sync();
    };
  }, [active]);
};
