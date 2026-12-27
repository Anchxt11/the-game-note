import { FLUSH_EVENT } from '../services/session';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { resolveBoardId } from '../services/ipc';
import { wikiApi } from './api';
import type { Entry, EntryField, EntryType, EntryWithValues, WikiSchema } from './types';
import { newId } from '../sim/model';
import { buildMentionIndex, mentionIndexKey, type MentionIndex } from './mentionUtils';

const UNLINKED_KEY = 'gn_unlinked_mentions';

/** Where a new entry card should land once the user has picked a type. */
export interface PendingEntryCreate {
  x: number;
  y: number;
  boardId: string;
  targetColumnId?: string;
  isUnsorted?: boolean;
}

export interface WikiApi {
  /** Game board of the open board (a board directly under Home, or Home itself). */
  gameBoardId: string | null;
  /** Home: its wiki is the Shared wiki every game can see. */
  sharedBoardId: string | null;
  /** The open game's schema (types, fields, templates, folders, packs). */
  schema: WikiSchema | null;
  /** Entries of the open game plus Shared ones, keyed by id. Also caches entries fetched from elsewhere. */
  entries: Map<string, EntryWithValues>;
  loading: boolean;
  reload: () => Promise<void>;

  getType: (id: string | null | undefined) => EntryType | undefined;
  /** Fields of a type, its parent types' fields first. */
  fieldsForType: (typeId: string | null | undefined) => EntryField[];
  /** Top-level types and their subtypes, in display order. */
  typeTree: { type: EntryType; children: EntryType[] }[];

  /** Loads an entry that isn't in the cache (e.g. one from another game). */
  ensureEntry: (id: string) => Promise<EntryWithValues | undefined>;
  createEntry: (args: { gameBoardId: string; typeId: string | null; templateId: string | null; title: string }) => Promise<EntryWithValues>;
  /** Optimistic update of the entry row (title, aliases, body…), saved shortly after. */
  updateEntry: (id: string, patch: Partial<Entry>) => void;
  setValue: (entryId: string, fieldId: string, value: unknown) => void;
  archiveEntry: (id: string) => Promise<void>;

  openEntryId: string | null;
  openEntry: (id: string | null) => void;
  typesDialogOpen: boolean;
  setTypesDialogOpen: (open: boolean, focusTypeId?: string | null) => void;
  typesDialogFocus: string | null;
  pendingCreate: PendingEntryCreate | null;
  setPendingCreate: (p: PendingEntryCreate | null) => void;
  /** Applies a schema returned by a command (after editing types). */
  setSchema: (schema: WikiSchema) => void;
  /** Titles for mentions and the name matcher for unlinked mentions. */
  mentionIndex: MentionIndex;
  unlinkedMentions: boolean;
  setUnlinkedMentions: (on: boolean) => void;
  /** Goes to a card on a board (from the backlinks list). */
  openElement: (boardId: string, elementId: string) => void;
  /** Puts a whole entry into the cache (after restoring a version). */
  replaceEntry: (e: EntryWithValues) => void;
  /** Creates an entry in the open game (no card) and opens it. */
  createAndOpen: (typeId: string | null, title?: string, extra?: Partial<Entry>) => Promise<EntryWithValues | undefined>;

  sidebarOpen: boolean;
  setSidebarOpen: (open: boolean) => void;
  archiveOpen: boolean;
  setArchiveOpen: (open: boolean) => void;
  paletteOpen: boolean;
  setPaletteOpen: (open: boolean | ((cur: boolean) => boolean)) => void;
  /** Tells the app that restoring or deleting from the Archive changed boards or cards. */
  notifyArchiveChanged: () => void;
}

const noop = () => {};
const WikiContext = createContext<WikiApi>({
  gameBoardId: null,
  sharedBoardId: null,
  schema: null,
  entries: new Map(),
  loading: false,
  reload: async () => {},
  getType: () => undefined,
  fieldsForType: () => [],
  typeTree: [],
  ensureEntry: async () => undefined,
  createEntry: async () => { throw new Error('Wiki not ready'); },
  updateEntry: noop,
  setValue: noop,
  archiveEntry: async () => {},
  openEntryId: null,
  openEntry: noop,
  typesDialogOpen: false,
  setTypesDialogOpen: noop,
  typesDialogFocus: null,
  pendingCreate: null,
  setPendingCreate: noop,
  setSchema: noop,
  mentionIndex: { titles: new Map(), matcher: null },
  unlinkedMentions: false,
  setUnlinkedMentions: noop,
  openElement: noop,
  replaceEntry: noop,
  createAndOpen: async () => undefined,
  sidebarOpen: false,
  setSidebarOpen: noop,
  archiveOpen: false,
  setArchiveOpen: noop,
  paletteOpen: false,
  setPaletteOpen: noop,
  notifyArchiveChanged: noop,
});

export const useWiki = () => useContext(WikiContext);

const ENTRY_SAVE_DELAY = 400;

/**
 * Keeps the wiki of the open board's game loaded: its schema (installing the default
 * packs the first time), its entries and the Shared (Home) entries.
 */
export const WikiProvider = WikiContext.Provider;

export const useWikiData = (currentBoardId: string, opts: { onEntryArchived?: (entryId: string) => void; onOpenElement?: (boardId: string, elementId: string) => void; onArchiveChanged?: () => void } = {}): WikiApi => {
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const [gameBoardId, setGameBoardId] = useState<string | null>(null);
  const [sharedBoardId, setSharedBoardId] = useState<string | null>(null);
  const [schema, setSchema] = useState<WikiSchema | null>(null);
  const [sharedSchema, setSharedSchema] = useState<WikiSchema | null>(null);
  const [entries, setEntries] = useState<Map<string, EntryWithValues>>(new Map());
  const [loading, setLoading] = useState(false);
  const [openEntryId, setOpenEntryId] = useState<string | null>(null);
  const [typesDialogOpen, setTypesDialogOpenState] = useState(false);
  const [typesDialogFocus, setTypesDialogFocus] = useState<string | null>(null);
  const [pendingCreate, setPendingCreate] = useState<PendingEntryCreate | null>(null);

  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const saveTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const gameRef = useRef<string | null>(null);

  // Resolve the game for the open board.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const boardId = await resolveBoardId(currentBoardId);
        const root = await resolveBoardId(null);
        const game = await wikiApi.resolveGameBoard(boardId);
        if (cancelled) return;
        setSharedBoardId(root);
        setGameBoardId(game);
      } catch (e) {
        console.warn('Wiki: could not resolve game board', e);
      }
    })();
    return () => { cancelled = true; };
  }, [currentBoardId]);

  const reload = useCallback(async () => {
    const game = gameRef.current;
    if (!game) return;
    setLoading(true);
    try {
      const [s, list] = await Promise.all([
        wikiApi.ensureGameWiki(game),
        wikiApi.listEntries(game, { sharedBoardId }),
      ]);
      if (gameRef.current !== game) return;
      setSchema(s);
      if (sharedBoardId && sharedBoardId !== game) {
        wikiApi.ensureGameWiki(sharedBoardId).then(setSharedSchema).catch(console.warn);
      } else {
        setSharedSchema(null);
      }
      setEntries((prev) => {
        const next = new Map<string, EntryWithValues>();
        for (const e of list) {
          // Keep optimistic local state while a save for it is still pending.
          next.set(e.entry.id, saveTimers.current.has(e.entry.id) ? prev.get(e.entry.id) ?? e : e);
        }
        // Keep cached entries from other games that cards on this board show.
        prev.forEach((v, k) => {
          if (!next.has(k) && v.entry.game_board_id !== game && v.entry.game_board_id !== sharedBoardId) next.set(k, v);
        });
        return next;
      });
    } catch (e) {
      console.warn('Wiki: reload failed', e);
    } finally {
      setLoading(false);
    }
  }, [sharedBoardId]);

  useEffect(() => {
    gameRef.current = gameBoardId;
    if (gameBoardId) reload();
  }, [gameBoardId, reload]);

  const allTypes = useMemo(() => {
    const m = new Map<string, EntryType>();
    sharedSchema?.types.forEach((t) => m.set(t.id, t));
    schema?.types.forEach((t) => m.set(t.id, t));
    return m;
  }, [schema, sharedSchema]);

  const allFields = useMemo(() => [...(sharedSchema?.fields ?? []), ...(schema?.fields ?? [])], [schema, sharedSchema]);

  const getType = useCallback((id: string | null | undefined) => (id ? allTypes.get(id) : undefined), [allTypes]);

  const fieldsForType = useCallback((typeId: string | null | undefined) => {
    const chain: string[] = [];
    let cur = typeId ? allTypes.get(typeId) : undefined;
    let guard = 0;
    while (cur && guard++ < 16) {
      chain.unshift(cur.id);
      cur = cur.parent_type_id ? allTypes.get(cur.parent_type_id) : undefined;
    }
    return chain.flatMap((tid) =>
      allFields.filter((f) => f.type_id === tid).sort((a, b) => a.order_index.localeCompare(b.order_index)),
    );
  }, [allTypes, allFields]);

  const typeTree = useMemo(() => {
    const types = schema?.types ?? [];
    const top = types.filter((t) => !t.parent_type_id);
    return top.map((type) => ({ type, children: types.filter((c) => c.parent_type_id === type.id) }));
  }, [schema]);

  const ensureEntry = useCallback(async (id: string) => {
    const hit = entriesRef.current.get(id);
    if (hit) return hit;
    try {
      const e = await wikiApi.getEntry(id);
      setEntries((prev) => new Map(prev).set(id, e));
      return e;
    } catch {
      return undefined;
    }
  }, []);

  const createEntry = useCallback(async ({ gameBoardId: game, typeId, templateId, title }: { gameBoardId: string; typeId: string | null; templateId: string | null; title: string }) => {
    const ts = new Date().toISOString();
    const entry: Entry = {
      id: newId(),
      game_board_id: game,
      type_id: typeId,
      title,
      code_name: '',
      aliases: [],
      body_html: '',
      image_ref: null,
      icon: null,
      folder_id: null,
      pinned: false,
      created_by: null,
      updated_by: null,
      archived_at: null,
      created_at: ts,
      updated_at: ts,
    };
    const created = await wikiApi.createEntryFromTemplate(entry, templateId);
    setEntries((prev) => new Map(prev).set(created.entry.id, created));
    return created;
  }, []);

  const flushEntry = useCallback((id: string) => {
    saveTimers.current.delete(id);
    const cur = entriesRef.current.get(id);
    if (!cur) return;
    wikiApi.upsertEntry(cur.entry)
      .then((saved) => {
        // The backend fills code_name from the title when it is empty.
        if (saved.code_name !== cur.entry.code_name && !saveTimers.current.has(id)) {
          setEntries((prev) => {
            const now = prev.get(id);
            return now ? new Map(prev).set(id, { ...now, entry: { ...now.entry, code_name: saved.code_name } }) : prev;
          });
        }
      })
      .catch((e) => console.error('Wiki: saving entry failed', e));
  }, []);

  const updateEntry = useCallback((id: string, patch: Partial<Entry>) => {
    setEntries((prev) => {
      const cur = prev.get(id);
      if (!cur) return prev;
      const next = new Map(prev);
      next.set(id, { ...cur, entry: { ...cur.entry, ...patch, updated_at: new Date().toISOString() } });
      entriesRef.current = next;
      return next;
    });
    const t = saveTimers.current.get(id);
    if (t) clearTimeout(t);
    saveTimers.current.set(id, setTimeout(() => flushEntry(id), ENTRY_SAVE_DELAY));
  }, [flushEntry]);

  const setValue = useCallback((entryId: string, fieldId: string, value: unknown) => {
    const isEmpty = value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0);
    setEntries((prev) => {
      const cur = prev.get(entryId);
      if (!cur) return prev;
      const values = cur.values.filter((v) => v.field_id !== fieldId);
      if (!isEmpty) values.push({ entry_id: entryId, field_id: fieldId, value });
      const next = new Map(prev).set(entryId, { ...cur, values });
      entriesRef.current = next;
      return next;
    });
    wikiApi.setEntryValue(entryId, fieldId, isEmpty ? null : value).catch((e) => console.error('Wiki: saving value failed', e));
  }, []);

  const archiveEntry = useCallback(async (id: string) => {
    const t = saveTimers.current.get(id);
    if (t) { clearTimeout(t); flushEntry(id); }
    await wikiApi.archiveEntry(id);
    setEntries((prev) => { const n = new Map(prev); n.delete(id); return n; });
    optsRef.current.onEntryArchived?.(id);
    setOpenEntryId((cur) => (cur === id ? null : cur));
  }, [flushEntry]);

  // Save pending edits when the window or the board closes, or when Android puts the app in the background
  // (it may be ended there without any further event).
  useEffect(() => {
    const flushAll = () => { saveTimers.current.forEach((t, id) => { clearTimeout(t); flushEntry(id); }); };
    const onVisibility = () => { if (document.visibilityState === 'hidden') flushAll(); };
    window.addEventListener('beforeunload', flushAll);
    window.addEventListener(FLUSH_EVENT, flushAll);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('beforeunload', flushAll);
      window.removeEventListener(FLUSH_EVENT, flushAll);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [flushEntry]);

  const [unlinkedMentions, setUnlinkedState] = useState(() => {
    try { return localStorage.getItem(UNLINKED_KEY) !== '0'; } catch { return true; }
  });
  const setUnlinkedMentions = useCallback((on: boolean) => {
    setUnlinkedState(on);
    try { localStorage.setItem(UNLINKED_KEY, on ? '1' : '0'); } catch { /* ignore */ }
  }, []);
  // Rebuilt only when a title or alias changes, not on every body edit.
  const indexKey = useMemo(() => mentionIndexKey(entries.values()), [entries]);
  const mentionIndex = useMemo(
    () => buildMentionIndex(entriesRef.current.values(), unlinkedMentions),
    [indexKey, unlinkedMentions], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const openElement = useCallback((boardId: string, elementId: string) => {
    setOpenEntryId(null);
    optsRef.current.onOpenElement?.(boardId, elementId);
  }, []);

  const replaceEntry = useCallback((e: EntryWithValues) => {
    const t = saveTimers.current.get(e.entry.id);
    if (t) { clearTimeout(t); saveTimers.current.delete(e.entry.id); }
    setEntries((prev) => {
      const next = new Map(prev).set(e.entry.id, e);
      entriesRef.current = next;
      return next;
    });
  }, []);

  const createAndOpen = useCallback(async (typeId: string | null, title?: string, extra?: Partial<Entry>) => {
    const game = gameRef.current;
    if (!game) return undefined;
    const typeName = typeId ? allTypes.get(typeId)?.name : undefined;
    const created = await createEntry({ gameBoardId: game, typeId, templateId: null, title: title?.trim() || (typeName ? `New ${typeName}` : 'New entry') });
    if (extra && Object.keys(extra).length) updateEntry(created.entry.id, extra);
    setOpenEntryId(created.entry.id);
    return created;
  }, [allTypes, createEntry, updateEntry]);

  const [sidebarOpen, setSidebarOpenState] = useState(() => {
    try { return localStorage.getItem('gn_wiki_sidebar') === '1'; } catch { return false; }
  });
  const setSidebarOpen = useCallback((open: boolean) => {
    setSidebarOpenState(open);
    try { localStorage.setItem('gn_wiki_sidebar', open ? '1' : '0'); } catch { /* ignore */ }
  }, []);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const notifyArchiveChanged = useCallback(() => {
    reload();
    optsRef.current.onArchiveChanged?.();
  }, [reload]);

  const setTypesDialogOpen = useCallback((open: boolean, focusTypeId: string | null = null) => {
    setTypesDialogFocus(focusTypeId);
    setTypesDialogOpenState(open);
  }, []);

  const value: WikiApi = {
    gameBoardId,
    sharedBoardId,
    schema,
    entries,
    loading,
    reload,
    getType,
    fieldsForType,
    typeTree,
    ensureEntry,
    createEntry,
    updateEntry,
    setValue,
    archiveEntry,
    openEntryId,
    openEntry: setOpenEntryId,
    typesDialogOpen,
    setTypesDialogOpen,
    typesDialogFocus,
    pendingCreate,
    setPendingCreate,
    setSchema,
    mentionIndex,
    unlinkedMentions,
    setUnlinkedMentions,
    openElement,
    replaceEntry,
    createAndOpen,
    sidebarOpen,
    setSidebarOpen,
    archiveOpen,
    setArchiveOpen,
    paletteOpen,
    setPaletteOpen,
    notifyArchiveChanged,
  };

  return value;
};
