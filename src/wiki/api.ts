import { invoke } from '@tauri-apps/api/core';
import type {
  ArchiveKind,
  ArchivedItem,
  Backlink,
  Entry,
  EntryField,
  EntryTemplate,
  EntryType,
  EntryWithValues,
  LinkTarget,
  Revision,
  SearchHit,
  TypePackInfo,
  WikiFolder,
  WikiSchema,
} from './types';

/** Tauri commands for wiki entries (see src-tauri/src/wiki_commands.rs). */
export const wikiApi = {
  /** The game board (top-level board under Home) that a board belongs to. Home resolves to itself (the Shared wiki). */
  resolveGameBoard: (boardId: string) => invoke<string>('resolve_game_board', { boardId }),

  listTypePacks: () => invoke<TypePackInfo[]>('list_type_packs'),
  /** Installs the default packs the first time a game's wiki is opened. */
  ensureGameWiki: (gameBoardId: string) => invoke<WikiSchema>('ensure_game_wiki', { gameBoardId }),
  getWikiSchema: (gameBoardId: string) => invoke<WikiSchema>('get_wiki_schema', { gameBoardId }),
  installTypePack: (gameBoardId: string, pack: string) => invoke<WikiSchema>('install_type_pack', { gameBoardId, pack }),

  upsertEntryType: (entryType: EntryType) => invoke<void>('upsert_entry_type', { entryType }),
  upsertEntryField: (field: EntryField) => invoke<void>('upsert_entry_field', { field }),
  upsertEntryTemplate: (template: EntryTemplate) => invoke<void>('upsert_entry_template', { template }),
  upsertWikiFolder: (folder: WikiFolder) => invoke<void>('upsert_wiki_folder', { folder }),

  upsertEntry: (entry: Entry) => invoke<Entry>('upsert_entry', { entry }),
  createEntryFromTemplate: (entry: Entry, templateId: string | null) =>
    invoke<EntryWithValues>('create_entry_from_template', { entry, templateId }),
  /** Pass `null` to clear the value. */
  setEntryValue: (entryId: string, fieldId: string, value: unknown) =>
    invoke<void>('set_entry_value', { entryId, fieldId, value }),
  getEntry: (id: string) => invoke<EntryWithValues>('get_entry', { id }),
  listEntries: (gameBoardId: string, opts: { typeId?: string | null; sharedBoardId?: string | null } = {}) =>
    invoke<EntryWithValues[]>('list_entries', {
      gameBoardId,
      typeId: opts.typeId ?? null,
      sharedBoardId: opts.sharedBoardId ?? null,
    }),

  replaceEntryLinks: (sourceKind: 'element' | 'entry', sourceId: string, links: LinkTarget[]) =>
    invoke<void>('replace_entry_links', { sourceKind, sourceId, links }),
  /** Full-text search over boards, cards and entries (every word as a prefix, accents ignored). */
  searchAll: (query: string, limit = 60) => invoke<SearchHit[]>('search_all', { query, limit }),
  getBacklinks: (entryId: string) => invoke<Backlink[]>('get_backlinks', { entryId }),

  addRevision: (ownerKind: 'entry' | 'element', ownerId: string, snapshot: unknown, device?: string | null) =>
    invoke<Revision>('add_revision', { ownerKind, ownerId, snapshot, device: device ?? null }),
  listRevisions: (ownerKind: 'entry' | 'element', ownerId: string) =>
    invoke<Revision[]>('list_revisions', { ownerKind, ownerId }),
  restoreEntryRevision: (revisionId: string) => invoke<EntryWithValues>('restore_entry_revision', { revisionId }),

  archiveEntry: (id: string) => invoke<void>('archive_entry', { id }),
  archiveEntryType: (id: string) => invoke<void>('archive_entry_type', { id }),
  listArchive: () => invoke<ArchivedItem[]>('list_archive'),
  restoreArchived: (kind: ArchiveKind, id: string) => invoke<void>('restore_archived', { kind, id }),
  purgeArchived: (kind: ArchiveKind, id: string) => invoke<void>('purge_archived', { kind, id }),
  purgeOldArchive: (days: number) => invoke<number>('purge_old_archive', { days }),
};
