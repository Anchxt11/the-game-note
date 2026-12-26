// Wiki entries: mirrors crates/core/src/models.rs (ids are strings; timestamps RFC 3339).

export type FieldKind =
  | 'text'
  | 'long_text'
  | 'number'
  | 'bool'
  | 'select'
  | 'multi_select'
  | 'date'
  | 'url'
  | 'ref'
  | 'formula'
  | 'image'
  | 'checklist';

export interface EntryType {
  id: string;
  game_board_id: string;
  name: string;
  icon: string | null;
  color: string | null;
  parent_type_id: string | null;
  /** Pack it was installed from, null for user-made types. */
  pack: string | null;
  order_index: string;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface FieldOptions {
  /** select / multi_select */
  choices?: string[];
  /** ref: several targets */
  multi?: boolean;
  /** ref: each target has a quantity (recipe inputs, build costs…) */
  qty?: boolean;
  [key: string]: unknown;
}

export interface EntryField {
  id: string;
  type_id: string;
  name: string;
  kind: FieldKind;
  options: FieldOptions;
  target_type_id: string | null;
  expr: string | null;
  unit: string | null;
  order_index: string;
  archived_at: string | null;
}

export interface EntryTemplate {
  id: string;
  type_id: string;
  name: string;
  body_html: string;
  /** Default values keyed by field id. */
  defaults: Record<string, unknown>;
  order_index: string;
  archived_at: string | null;
}

export interface Entry {
  id: string;
  game_board_id: string;
  type_id: string | null;
  title: string;
  /** Stable identifier for engine export and formulas (e.g. iron_plate). Empty = derived from the title. */
  code_name: string;
  aliases: string[];
  body_html: string;
  image_ref: string | null;
  icon: string | null;
  folder_id: string | null;
  pinned: boolean;
  created_by: string | null;
  updated_by: string | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * A property value. Shapes by kind: text/long_text/url/date/select → string,
 * number → number, bool → boolean, multi_select → string[],
 * ref → string (entry id) | string[] | { id: string; qty: number }[], checklist → { text: string; done: boolean }[].
 */
export interface EntryValue {
  entry_id: string;
  field_id: string;
  value: unknown;
}

export interface EntryWithValues {
  entry: Entry;
  values: EntryValue[];
}

export interface WikiFolder {
  id: string;
  game_board_id: string;
  parent_id: string | null;
  name: string;
  icon: string | null;
  color: string | null;
  order_index: string;
  archived_at: string | null;
}

export interface WikiSchema {
  game_board_id: string;
  types: EntryType[];
  fields: EntryField[];
  templates: EntryTemplate[];
  folders: WikiFolder[];
  installed_packs: string[];
}

export interface TypePackInfo {
  id: string;
  name: string;
  description: string;
  default_on: boolean;
  type_count: number;
}

export interface LinkTarget {
  target_entry_id: string;
  snippet: string;
}

export interface Backlink {
  /** 'element' (a note on a board), 'entry' (another entry's body) or 'property' (a reference property). */
  source_kind: 'element' | 'entry' | 'property';
  source_id: string;
  target_entry_id: string;
  /** The text around the mention, or the property name for 'property'. */
  snippet: string;
  /** Board title for 'element', the source entry's title otherwise. */
  context: string | null;
  /** Board holding the element, for 'element'. */
  board_id: string | null;
}

export interface Revision {
  id: string;
  owner_kind: 'entry' | 'element';
  owner_id: string;
  snapshot: unknown;
  device: string | null;
  created_at: string;
}

export type ArchiveKind = 'board' | 'element' | 'entry' | 'entry_type';

export interface ArchivedItem {
  kind: ArchiveKind;
  id: string;
  title: string;
  detail: string | null;
  archived_at: string;
}

/** Content of an `entry` element on a board: it just points at the entry. */
export interface EntryCardContent {
  entry_id: string;
}

/** A full-text search result (see crates/core/src/search.rs). */
export interface SearchHit {
  kind: 'board' | 'element' | 'entry';
  id: string;
  board_id: string | null;
  game_board_id: string | null;
  /** Element type for cards, entry type id for entries. */
  subtype: string | null;
  title: string;
  /** Matched words are wrapped in \u0002 … \u0003. */
  snippet: string;
  score: number;
}
