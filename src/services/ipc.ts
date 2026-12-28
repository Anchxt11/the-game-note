import { Element, ElementPositionUpdate, Board, BoardTreeNode, SearchResult } from '../types';
import { call } from './session';

export const CANONICAL_ROOT_BOARD_ID = '37da11b3-458d-489d-904d-d5f83b0d1380';

let rootBoardIdCache: string | null = null;

export const resetRootBoardIdCache = () => {
  rootBoardIdCache = null;
};

const getRootBoardId = async (): Promise<string> => {
  if (rootBoardIdCache) return rootBoardIdCache;
  try {
    const boards = await call<Board[]>('list_boards', { parentId: null });
    if (boards.length > 0) {
      const canonical = boards.find((b) => b.id.toLowerCase() === CANONICAL_ROOT_BOARD_ID.toLowerCase());
      rootBoardIdCache = canonical ? canonical.id : boards[0].id;
      return rootBoardIdCache;
    }
  } catch (e) {
    console.error('Error fetching root boards:', e);
  }
  rootBoardIdCache = CANONICAL_ROOT_BOARD_ID;
  return rootBoardIdCache;
};

export const resolveBoardId = async (boardId?: string | null): Promise<string> => {
  if (!boardId || boardId === 'root-board' || boardId === '00000000-0000-0000-0000-000000000001') {
    return await getRootBoardId();
  }
  return boardId;
};

export const searchBoards = async (query: string): Promise<SearchResult[]> => {
  return await call<SearchResult[]>('search_boards', { query });
};

// ---------------------------------------------------------------------------
// Local write queue
//
// Element/board writes are serialised so rapid edits (e.g. one write per keystroke)
// can never land in the database out of order, and so the UI can tell when a local
// write is still in flight. Background sync refreshes use this to avoid replacing
// optimistic UI state with a database snapshot taken before the write landed.
// ---------------------------------------------------------------------------
let writeChain: Promise<unknown> = Promise.resolve();
let pendingWrites = 0;
let lastWriteSettledAt = 0;

const queueWrite = <T>(task: () => Promise<T>): Promise<T> => {
  pendingWrites++;
  const run = writeChain.then(task, task);
  writeChain = run.catch(() => undefined).finally(() => {
    pendingWrites--;
    lastWriteSettledAt = Date.now();
  });
  return run;
};

/** True while a local write is queued, or one settled within `graceMs`. */
export const hasRecentLocalWrites = (graceMs = 400): boolean =>
  pendingWrites > 0 || Date.now() - lastWriteSettledAt < graceMs;

export interface CardVersion {
  site: string;
  at: number;
  by: string;
  value: unknown;
}

/** One text of a card that has several versions. */
export interface CardConflict {
  element_id: string;
  part: string;
  current: CardVersion;
  others: CardVersion[];
}

export const ipcService = {
  listBoards: async (parentId?: string | null): Promise<Board[]> => {
    return await call<Board[]>('list_boards', { parentId: parentId || null });
  },

  getBoardTree: async (): Promise<BoardTreeNode[]> => {
    return await call<BoardTreeNode[]>('get_board_tree');
  },

  getElementsForBoard: async (boardId: string): Promise<Element[]> => {
    const resolvedId = await resolveBoardId(boardId);
    return await call<Element[]>('get_board_elements', { boardId: resolvedId });
  },

  /** Elements of the given types from every board (design data is project-wide). */
  getElementsByTypes: async (types: readonly string[]): Promise<Element[]> => {
    return await call<Element[]>('get_elements_by_types', { types: [...types] });
  },

  /** Undo and redo. `from` and `to` hold only the cards that differ. */
  changeElements: async (boardId: string, from: Element[], to: Element[]): Promise<void> => {
    const resolvedId = await resolveBoardId(boardId);
    await queueWrite(() => call('change_elements', { boardId: resolvedId, from, to }));
  },

  /** Shows the others which card this person is on; null when they aren't working on anything. */
  setWhereabouts: async (boardId: string | null, cardId: string | null): Promise<void> => {
    await call('set_whereabouts', { boardId: boardId && await resolveBoardId(boardId), cardId });
  },

  /** The other people who are working on this board, or on a board inside it. */
  getPeopleHere: async (boardId: string): Promise<PersonHere[]> => {
    return await call<PersonHere[]>('get_people_here', { boardId: await resolveBoardId(boardId) });
  },

  /** Texts on this board that people edited at the same time. */
  getCardConflicts: async (boardId: string): Promise<CardConflict[]> => {
    const resolvedId = await resolveBoardId(boardId);
    return await call<CardConflict[]>('get_card_conflicts', { boardId: resolvedId });
  },

  /** Puts `restore` on the card, or without it keeps what is there and drops the other versions. */
  resolveCardConflict: async (id: string, part: string, restore: CardVersion | null): Promise<void> => {
    await queueWrite(() => call('resolve_card_conflict', { id, part, restore: restore && { site: restore.site, at: restore.at } }));
  },

  // Creates a new element. If elementData already has an id (e.g. paste), it is preserved.
  createElement: async (elementData: Partial<Element> & Omit<Element, 'id' | 'created_at' | 'updated_at'>): Promise<Element> => {
    const now = new Date().toISOString();
    const newElement: Element = {
      ...elementData,
      id: (elementData as any).id || crypto.randomUUID(),
      created_at: (elementData as any).created_at || now,
      updated_at: now,
    } as Element;
    newElement.board_id = await resolveBoardId(newElement.board_id);
    await queueWrite(() => call('create_element', { element: newElement }));
    return newElement;
  },

  batchUpdateElementPositions: async (updates: ElementPositionUpdate[]): Promise<void> => {
    if (updates.length === 0) return;
    await queueWrite(() => call('update_element_positions', { updates }));
  },

  /**
   * `base` is what was on screen before the edit. Only what differs from it is saved, and it tells
   * whether somebody else's change was already visible.
   */
  updateElementContent: async (id: string, content: Record<string, any>, base?: Record<string, any>): Promise<void> => {
    await queueWrite(() => call('update_element_content', { id, content, base }));
  },

  updateElementStyle: async (id: string, style: Record<string, any>, base?: Record<string, any> | null): Promise<void> => {
    await queueWrite(() => call('update_element_style', { id, style, base: base === null ? {} : base }));
  },

  updateElementBoardId: async (id: string, board_id: string): Promise<void> => {
    const resolvedId = await resolveBoardId(board_id);
    await queueWrite(() => call('update_element_board_id', { id, boardId: resolvedId }));
  },

  deleteElement: async (id: string): Promise<void> => {
    await queueWrite(() => call('delete_element', { id }));
  },

  createBoard: async (title: string, parentId?: string | null, colorTheme?: string | null): Promise<Board> => {
    const resolvedParentId = parentId ? await resolveBoardId(parentId) : null;
    return await call<Board>('create_board', {
      title,
      parentId: resolvedParentId,
      colorTheme: colorTheme || null,
    });
  },

  updateBoard: async (boardId: string, title?: string, colorTheme?: string): Promise<Board> => {
    const resolvedId = await resolveBoardId(boardId);
    return await queueWrite(() => call<Board>('update_board', { id: resolvedId, title, colorTheme }));
  },

  deleteBoard: async (id: string): Promise<void> => {
    const resolvedId = await resolveBoardId(id);
    await call('delete_board', { id: resolvedId });
  },

  searchElements: async (_query: string) => {
    return Promise.resolve([]);
  },

  search: async (query: string) => {
    return await searchBoards(query);
  },

  storeImageFile: async (base64Data: string): Promise<StoredImageInfo> => {
    return await call<StoredImageInfo>('store_image_file', { base64Data });
  },

  getImageFile: async (fileId: string): Promise<string> => {
    return await call<string>('get_image_file', { fileId });
  },

  createBackup: async (label?: string): Promise<BackupInfo> => {
    return await call<BackupInfo>('create_backup', { label: label || null });
  },

  listBackups: async (): Promise<BackupInfo[]> => {
    return await call<BackupInfo[]>('list_backups');
  },

  restoreBackup: async (filename: string): Promise<string> => {
    return await call<string>('restore_backup', { filename });
  },

  exportBackup: async (targetPath: string): Promise<void> => {
    await call('export_backup', { targetPath });
  },
};

export interface StoredImageInfo {
  file_id: string;
  mime_type: string;
  size_bytes: number;
}

export interface BackupInfo {
  filename: string;
  path: string;
  created_at: number;
  size_bytes: number;
  label: string;
}

export interface EndpointConfig {
  kind: 'lan' | 'mailbox' | 'local';
  url: string;
}

export interface PeerConfig {
  site_id: string;
  name: string;
  endpoints: EndpointConfig[];
}

export interface ServerSettings {
  enabled: boolean;
  port: number;
}

export interface MailboxSettings {
  enabled: boolean;
  url: string;
  push_scope: string;
}

export interface LimitSettings {
  max_file_mib: number;
  page_rows: number;
}

export interface SyncConfig {
  device_name: string;
  role: string;
  server: ServerSettings;
  peers: PeerConfig[];
  mailbox: MailboxSettings;
  limits: LimitSettings;
}

export interface PeerSyncStatus {
  peer_id: string;
  name: string;
  last_synced_at: number | null;
  last_error: string | null;
  active_transport: 'lan' | 'mailbox' | 'local' | null;
  consecutive_failures: number;
  pull_cursor: number;
  push_cursor: number;
}

/** Somebody else who has this board open. */
export interface PersonHere {
  name: string;
  /** The card they are on, when they are on the same board. */
  card: string | null;
  /** The board nested directly in this one that they are somewhere inside of. */
  inside_board: string | null;
}

export interface SyncStatus {
  state: 'idle' | 'syncing' | 'paused' | 'error';
  active_transport: 'lan' | 'mailbox' | 'local' | null;
  last_synced_at: number | null;
  pending_local_changes: number;
  last_error: string | null;
  peers: PeerSyncStatus[];
  /** Unix ms; set while cloud sync waits for Cloudflare's free daily limit to reset. */
  cloud_limit_reset_at: number | null;
  /** The relay is an older version that can't show who is working on which card. */
  relay_outdated: boolean;
  /** Why pictures don't travel through the relay. Null when they do. */
  picture_problem: 'no_storage' | 'full' | 'too_large' | null;
}

export interface PeerHealth {
  status: string;
  site_id: string;
  device_name?: string;
  protocol_version: number;
  schema_version: number;
  db_version: number;
}

export const syncService = {
  getConfig: async (): Promise<SyncConfig> => {
    return await call<SyncConfig>('get_sync_config');
  },
  saveConfig: async (config: SyncConfig): Promise<void> => {
    await call('save_sync_config', { config });
  },
  listPeers: async (): Promise<PeerConfig[]> => {
    return await call<PeerConfig[]>('list_peers');
  },
  addPeer: async (peer: PeerConfig): Promise<SyncConfig> => {
    return await call<SyncConfig>('add_peer', { peer });
  },
  removePeer: async (siteId: string): Promise<SyncConfig> => {
    return await call<SyncConfig>('remove_peer', { siteId });
  },
  testPeer: async (url: string, kind: string): Promise<PeerHealth> => {
    return await call<PeerHealth>('test_peer', { url, kind });
  },
  testMailbox: async (url: string): Promise<{ status: string; latest_seq: number; devices_count: number }> => {
    return await call('test_mailbox', { url });
  },
  /**
   * Uploads local changes and syncs Wi-Fi peers. The cloud relay has a daily request limit, so it is
   * only checked for remote changes when due; 'refresh' (app focused) checks right away
   * and 'force' (the user asked) always checks.
   */
  triggerSync: async (mode: 'auto' | 'refresh' | 'force' = 'auto'): Promise<any> => {
    return await call('trigger_sync', { peerId: null, mode });
  },
  /** Android only: syncing pauses shortly after the app goes to the background. */
  setAppVisible: async (visible: boolean): Promise<void> => {
    await call('set_app_visible', { visible });
  },
  getStatus: async (): Promise<SyncStatus> => {
    return await call<SyncStatus>('get_sync_status');
  },
  exportLog: async (): Promise<string> => {
    return await call<string>('export_sync_log');
  },
  forgetPeer: async (peerId: string): Promise<void> => {
    await call('sync_forget_peer', { peerId });
  },
  clearInactivePeers: async (): Promise<void> => {
    await call('sync_clear_inactive_peers');
  },
};

