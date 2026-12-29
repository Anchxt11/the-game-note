import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { Element } from '../types';
import { ipcService, resolveBoardId, hasRecentLocalWrites } from '../services/ipc';
import { SimRegistry, EMPTY_REGISTRY, renameInBalancingCard } from './registry';
import { SIM_ELEMENT_TYPES, isSimDefinition, CollectionField } from './model';
import { renameIdentifier, renameInPlaceholders } from './expr';

export interface SimApi {
  registry: SimRegistry;
  /** Update any design card's content, whichever board it lives on. */
  updateContent: (id: string, content: Record<string, any>) => void;
  /** Place a record card (one collection row) on the current board. */
  createRecordCard: (collectionId: string, rowId: string, at: { x: number; y: number }) => void;
  /**
   * After renaming a variable/curve/collection, rewrite formulas that used the old name:
   * design cards on every board, plus tables, notes and line labels on the open board.
   */
  renameReferences: (oldName: string, newName: string, selfId: string) => void;
}

const SimContext = createContext<SimApi>({
  registry: EMPTY_REGISTRY,
  updateContent: () => {},
  createRecordCard: () => {},
  renameReferences: () => {},
});

export const useSim = () => useContext(SimContext);
export const SimProvider = SimContext.Provider;

/** Keeps the previous array when every item is the same object, so memos downstream hold. */
const useStableList = (list: Element[]): Element[] => {
  const ref = useRef<Element[]>(list);
  const prev = ref.current;
  if (prev !== list && (prev.length !== list.length || prev.some((el, i) => el !== list[i]))) {
    ref.current = list;
  }
  return ref.current;
};

interface UseSimDataArgs {
  elements: Element[];
  currentBoardId: string;
  onLocalContentChange: (id: string, content: Record<string, any>) => void;
  onCreateRecordCard: (collectionId: string, rowId: string, at: { x: number; y: number }) => void;
  onRemoteWrite: () => void;
}

/**
 * Builds the project-wide registry: live design cards from the open board plus the ones
 * stored on every other board (re-read when the open board or its design cards change).
 */
export const useSimData = ({ elements, currentBoardId, onLocalContentChange, onCreateRecordCard, onRemoteWrite }: UseSimDataArgs) => {
  const [otherBoards, setOtherBoards] = useState<Element[]>([]);
  const currentDefs = useStableList(useMemo(() => elements.filter(isSimDefinition), [elements]));
  const currentIdsKey = useMemo(() => currentDefs.map((e) => e.id).sort().join(','), [currentDefs]);

  const boardRef = useRef(currentBoardId);
  boardRef.current = currentBoardId;

  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reload = useCallback(async () => {
    const boardAtStart = boardRef.current;
    // Reading while our own write is in flight would briefly undo it; try again shortly.
    if (hasRecentLocalWrites()) {
      if (retryTimer.current) clearTimeout(retryTimer.current);
      retryTimer.current = setTimeout(() => { retryTimer.current = null; reloadRef.current(); }, 500);
      return;
    }
    try {
      const [all, resolved] = await Promise.all([
        ipcService.getElementsByTypes(SIM_ELEMENT_TYPES),
        resolveBoardId(boardAtStart),
      ]);
      if (boardRef.current !== boardAtStart) return;
      const next = all.filter((e) => e.board_id !== resolved && e.board_id !== boardAtStart);
      setOtherBoards((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    } catch (e) {
      console.error('Failed to load design data:', e);
    }
  }, []);

  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  useEffect(() => () => { if (retryTimer.current) clearTimeout(retryTimer.current); }, []);

  // Reload when switching boards, or when a design card is added/removed/moved off this board.
  useEffect(() => {
    reload();
  }, [currentBoardId, currentIdsKey, reload]);

  const registry = useMemo(() => {
    const currentIds = new Set(currentDefs.map((e) => e.id));
    return new SimRegistry([...currentDefs, ...otherBoards.filter((e) => !currentIds.has(e.id))]);
  }, [currentDefs, otherBoards]);

  const latest = useRef({ elements, otherBoards, onLocalContentChange, onCreateRecordCard, onRemoteWrite });
  latest.current = { elements, otherBoards, onLocalContentChange, onCreateRecordCard, onRemoteWrite };

  const updateContent = useCallback((id: string, content: Record<string, any>) => {
    const { elements: els, onLocalContentChange: local, onRemoteWrite: remote } = latest.current;
    if (els.some((e) => e.id === id)) {
      local(id, content);
      return;
    }
    const base = latest.current.otherBoards.find((e) => e.id === id)?.content;
    setOtherBoards((prev) => prev.map((e) => (e.id === id ? { ...e, content } : e)));
    ipcService.updateElementContent(id, content, base).then(remote).catch((err) => console.error('Failed to save design data:', err));
  }, []);

  const createRecordCard = useCallback((collectionId: string, rowId: string, at: { x: number; y: number }) => {
    latest.current.onCreateRecordCard(collectionId, rowId, at);
  }, []);

  const registryRef = useRef(registry);
  registryRef.current = registry;

  const renameReferences = useCallback((oldName: string, newName: string, selfId: string) => {
    if (!oldName.trim() || oldName === newName) return;
    const ren = (src: unknown) => (typeof src === 'string' ? renameIdentifier(src, oldName, newName) : src);
    const lower = oldName.toLowerCase();

    for (const el of registryRef.current.elements) {
      if (el.id === selfId) continue;
      const c = el.content || {};
      let next: Record<string, any> | null = null;
      if (el.element_type === 'variable') {
        const expr = ren(c.expr);
        if (expr !== c.expr) next = { ...c, expr };
      } else if (el.element_type === 'curve') {
        const params = Object.fromEntries(Object.entries(c.params || {}).map(([k, v]) => [k, ren(v)]));
        const overlay = (c.overlay || []).map((n: string) => (String(n).toLowerCase() === lower ? newName : n));
        const candidate = { ...c, params, x_min: ren(c.x_min), x_max: ren(c.x_max), overlay };
        if (JSON.stringify(candidate) !== JSON.stringify(c)) next = candidate;
      } else if (el.element_type === 'collection') {
        const fields = (c.fields || []).map((f: CollectionField) => (f.type === 'formula' ? { ...f, expr: ren(f.expr) as string } : f));
        if (JSON.stringify(fields) !== JSON.stringify(c.fields)) next = { ...c, fields };
      } else {
        next = renameInBalancingCard(el, (src) => renameIdentifier(src, oldName, newName), oldName, newName);
      }
      if (next) updateContent(el.id, next);
    }

    for (const el of latest.current.elements) {
      const c = el.content || {};
      if (el.element_type === 'table' && c.cells) {
        let changed = false;
        const cells: Record<string, any> = {};
        for (const [k, v] of Object.entries(c.cells)) {
          const nv = typeof v === 'string' && v.trim().startsWith('=') ? renameIdentifier(v, oldName, newName) : v;
          if (nv !== v) changed = true;
          cells[k] = nv;
        }
        if (changed) latest.current.onLocalContentChange(el.id, { ...c, cells });
      } else if (el.element_type === 'note' && typeof c.text === 'string' && c.text.includes('{{')) {
        const text = renameInPlaceholders(c.text, oldName, newName);
        if (text !== c.text) latest.current.onLocalContentChange(el.id, { ...c, text });
      } else if (el.element_type === 'line' && typeof c.label === 'string' && c.label.includes('{{')) {
        const label = renameInPlaceholders(c.label, oldName, newName);
        if (label !== c.label) latest.current.onLocalContentChange(el.id, { ...c, label });
      }
    }
  }, [updateContent]);

  const api = useMemo<SimApi>(
    () => ({ registry, updateContent, createRecordCard, renameReferences }),
    [registry, updateContent, createRecordCard, renameReferences],
  );
  return { api, reload };
};

/** Gives copied/duplicated design cards a free name so they don't clash with the original. */
export const withUniqueSimName = (el: Pick<Element, 'element_type' | 'content'>, registry: SimRegistry, taken: Set<string>): Record<string, any> => {
  if (!isSimDefinition(el as Element) || !el.content?.name) return el.content;
  const base = String(el.content.name).replace(/_copy(_\d+)?$/i, '') + '_copy';
  let name = base;
  for (let i = 2; registry.get(name) || taken.has(name.toLowerCase()); i++) name = `${base}_${i}`;
  taken.add(name.toLowerCase());
  return { ...el.content, name };
};
