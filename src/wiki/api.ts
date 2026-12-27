import { call } from '../services/session';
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
  resolveGameBoard: (boardId: string) => call<string>('resolve_game_board', { boardId }),

  listTypePacks: () => call<TypePackInfo[]>('list_type_packs'),
  /** Installs the default packs the first time a game's wiki is opened. */
  ensureGameWiki: (gameBoardId: string) => call<WikiSchema>('ensure_game_wiki', { gameBoardId }),
  getWikiSchema: (gameBoardId: string) => call<WikiSchema>('get_wiki_schema', { gameBoardId }),
  installTypePack: (gameBoardId: string, pack: string) => call<WikiSchema>('install_type_pack', { gameBoardId, pack }),

  upsertEntryType: (entryType: EntryType) => call<void>('upsert_entry_type', { entryType }),
  upsertEntryField: (field: EntryField) => call<void>('upsert_entry_field', { field }),
  upsertEntryTemplate: (template: EntryTemplate) => call<void>('upsert_entry_template', { template }),
  upsertWikiFolder: (folder: WikiFolder) => call<void>('upsert_wiki_folder', { folder }),

  upsertEntry: (entry: Entry) => call<Entry>('upsert_entry', { entry }),
  createEntryFromTemplate: (entry: Entry, templateId: string | null) =>
    call<EntryWithValues>('create_entry_from_template', { entry, templateId }),
  /** Pass `null` to clear the value. */
  setEntryValue: (entryId: string, fieldId: string, value: unknown) =>
    call<void>('set_entry_value', { entryId, fieldId, value }),
  getEntry: (id: string) => call<EntryWithValues>('get_entry', { id }),
  listEntries: (gameBoardId: string, opts: { typeId?: string | null; sharedBoardId?: string | null } = {}) =>
    call<EntryWithValues[]>('list_entries', {
      gameBoardId,
      typeId: opts.typeId ?? null,
      sharedBoardId: opts.sharedBoardId ?? null,
    }),

  replaceEntryLinks: (sourceKind: 'element' | 'entry', sourceId: string, links: LinkTarget[]) =>
    call<void>('replace_entry_links', { sourceKind, sourceId, links }),
  /** Full-text search over boards, cards and entries (every word as a prefix, accents ignored). */
  searchAll: (query: string, limit = 60) => call<SearchHit[]>('search_all', { query, limit }),
  getBacklinks: (entryId: string) => call<Backlink[]>('get_backlinks', { entryId }),

  addRevision: (ownerKind: 'entry' | 'element', ownerId: string, snapshot: unknown, device?: string | null) =>
    call<Revision>('add_revision', { ownerKind, ownerId, snapshot, device: device ?? null }),
  listRevisions: (ownerKind: 'entry' | 'element', ownerId: string) =>
    call<Revision[]>('list_revisions', { ownerKind, ownerId }),
  restoreEntryRevision: (revisionId: string) => call<EntryWithValues>('restore_entry_revision', { revisionId }),

  archiveEntry: (id: string) => call<void>('archive_entry', { id }),
  archiveEntryType: (id: string) => call<void>('archive_entry_type', { id }),
  listArchive: () => call<ArchivedItem[]>('list_archive'),
  restoreArchived: (kind: ArchiveKind, id: string) => call<void>('restore_archived', { kind, id }),
  purgeArchived: (kind: ArchiveKind, id: string) => call<void>('purge_archived', { kind, id }),
  purgeOldArchive: (days: number) => call<number>('purge_old_archive', { days }),
};
