import { invoke } from '@tauri-apps/api/core';

/** Tauri commands for accounts and board spaces (see src-tauri/src/spaces.rs). */

export interface Account {
  id: string;
  username: string;
}

/** What the app calls "a board" on its opening screen: a Home with its nested boards and wiki. */
export interface Space {
  id: string;
  account_id: string;
  kind: 'own' | 'joined';
  name: string;
  /** Username of the person it belongs to, as far as known. */
  owner: string | null;
  dir: string;
  /** False until the content of a joined board has arrived for the first time. */
  ready: boolean;
  /** Changes arrived while it was closed. */
  has_news: boolean;
  last_opened_at: number | null;
}

export interface Session {
  account: Account | null;
  accounts: Account[];
  spaces: Space[];
  /** Boards from before accounts existed that nobody has taken yet. */
  unclaimed: { relay_url: string | null } | null;
  /** Id of the open space. */
  active: string | null;
}

export interface ShareLink {
  link: string;
  qr_svg: string;
  has_relay: boolean;
}

let account: Account | null = null;
let space: Space | null = null;

/** Set before the board's UI mounts and constant until the page reloads (see `leaveBoard`). */
export const setCurrentSpace = (nextAccount: Account, nextSpace: Space) => {
  account = nextAccount;
  space = nextSpace;
};
export const currentAccount = () => account;
export const currentSpace = () => space;

let callsInFlight = 0;

/** Calls a command on the open board. It fails, rather than reach another board, if that one is closed by then. */
export const call = async <T>(command: string, args?: Record<string, unknown>): Promise<T> => {
  callsInFlight++;
  try {
    return await invoke<T>(command, args, space ? { headers: { 'x-gn-space': space.id } } : undefined);
  } finally {
    callsInFlight--;
  }
};

/** Asks editors to save now what they would otherwise save after a pause. */
export const FLUSH_EVENT = 'gn-flush-edits';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Saves pending edits, closes the board and goes back to the opening screen. */
export const leaveBoard = async (logOut = false) => {
  (document.activeElement as HTMLElement | null)?.blur?.();
  window.dispatchEvent(new Event(FLUSH_EVENT));
  await wait(100);
  for (let i = 0; i < 60 && callsInFlight > 0; i++) await wait(50);
  await invoke(logOut ? 'log_out' : 'close_space');
  // A fresh page, so nothing cached from this board can show up in the next one.
  window.location.reload();
};

/**
 * localStorage for things that belong to one board space, such as where you were. Every space has
 * the same Home id, so without this they would overwrite each other. The space from before
 * accounts existed keeps its old keys.
 */
const scoped = (key: string) => (!space || space.dir === '.' ? key : `gn_space_${space.id}:${key}`);
export const spaceStorage = {
  getItem: (key: string) => localStorage.getItem(scoped(key)),
  setItem: (key: string, value: string) => localStorage.setItem(scoped(key), value),
};

export const forgetSpaceStorage = (id: string) => {
  Object.keys(localStorage).filter((k) => k.startsWith(`gn_space_${id}:`)).forEach((k) => localStorage.removeItem(k));
};

export const sessionApi = {
  get: () => invoke<Session>('get_session'),
  logIn: (username: string) => invoke<Account>('log_in', { username }),
  logOut: () => invoke<void>('log_out'),
  renameAccount: (username: string) => invoke<Account>('rename_account', { username }),
  claimBoards: (mine: boolean, owner: string | null) => invoke<Space>('claim_boards', { mine, owner }),
  createOwn: (relayUrl: string | null) => invoke<Space>('create_own_space', { relayUrl }),
  join: (code: string, mine: boolean) => invoke<Space>('join_space', { code, mine }),
  open: (id: string) => invoke<void>('open_space', { id }),
  close: () => invoke<void>('close_space'),
  rename: (id: string, name: string) => invoke<void>('rename_space', { id, name }),
  setMine: (id: string, mine: boolean) => invoke<void>('set_space_mine', { id, mine }),
  remove: (id: string) => invoke<void>('remove_space', { id }),
  checkRelay: (url: string) => invoke<void>('check_relay', { url }),
  getShareLink: () => call<ShareLink>('get_share_link'),
  /** Uploads a full copy for people who join later. Can take a while on a big board. */
  prepareShare: () => call<void>('prepare_share'),
  copyImageFrom: (spaceId: string, fileId: string) => call<string>('copy_image_from_space', { spaceId, fileId }),
};
