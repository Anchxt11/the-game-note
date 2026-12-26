//! Wiki entries: typed entries with properties, templates, folders, a local link index
//! (backlinks), local revisions and the Archive.
//!
//! Synced tables (cr-sqlite CRRs): entry_types, entry_fields, entry_templates, entries,
//! entry_values, wiki_folders, wiki_packs.
//! Local-only tables: entry_links (rebuilt from content), revisions.

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value as JsonValue;
use uuid::Uuid;

use crate::db::Database;
use crate::error::{AppError, Result};
use crate::models::{
    ArchivedItem, Backlink, Entry, EntryField, EntryTemplate, EntryType, EntryValue,
    EntryWithValues, LinkTarget, Revision, TypePackInfo, WikiFolder, WikiSchema,
};
use crate::wiki_packs::{find_pack, parse_field, PACKS};

/// Namespace for deterministic ids of pack-installed rows, so two devices that install
/// the same pack into the same game offline end up with the same rows after sync.
const PACK_NAMESPACE: Uuid = Uuid::from_u128(0x6a1d_43b2_9c0e_4f7a_8e21_5d3c_0b9f_7a11);

/// How many local revisions to keep per entry/element.
const MAX_REVISIONS_PER_OWNER: i64 = 100;

pub(crate) fn init_wiki_schema(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS entry_types (
            id TEXT NOT NULL PRIMARY KEY,
            game_board_id TEXT NOT NULL DEFAULT '',
            name TEXT NOT NULL DEFAULT '',
            icon TEXT,
            color TEXT,
            parent_type_id TEXT,
            pack TEXT,
            order_index TEXT NOT NULL DEFAULT 'a0',
            archived_at TEXT,
            created_at TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_entry_types_game ON entry_types(game_board_id);

        CREATE TABLE IF NOT EXISTS entry_fields (
            id TEXT NOT NULL PRIMARY KEY,
            type_id TEXT NOT NULL DEFAULT '',
            name TEXT NOT NULL DEFAULT '',
            kind TEXT NOT NULL DEFAULT 'text',
            options TEXT NOT NULL DEFAULT '{}',
            target_type_id TEXT,
            expr TEXT,
            unit TEXT,
            order_index TEXT NOT NULL DEFAULT 'a0',
            archived_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_entry_fields_type ON entry_fields(type_id);

        CREATE TABLE IF NOT EXISTS entry_templates (
            id TEXT NOT NULL PRIMARY KEY,
            type_id TEXT NOT NULL DEFAULT '',
            name TEXT NOT NULL DEFAULT '',
            body_html TEXT NOT NULL DEFAULT '',
            defaults TEXT NOT NULL DEFAULT '{}',
            order_index TEXT NOT NULL DEFAULT 'a0',
            archived_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_entry_templates_type ON entry_templates(type_id);

        CREATE TABLE IF NOT EXISTS entries (
            id TEXT NOT NULL PRIMARY KEY,
            game_board_id TEXT NOT NULL DEFAULT '',
            type_id TEXT,
            title TEXT NOT NULL DEFAULT '',
            code_name TEXT NOT NULL DEFAULT '',
            aliases TEXT NOT NULL DEFAULT '[]',
            body_html TEXT NOT NULL DEFAULT '',
            image_ref TEXT,
            icon TEXT,
            folder_id TEXT,
            pinned INTEGER NOT NULL DEFAULT 0,
            created_by TEXT,
            updated_by TEXT,
            archived_at TEXT,
            created_at TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_entries_game ON entries(game_board_id);
        CREATE INDEX IF NOT EXISTS idx_entries_type ON entries(type_id);

        CREATE TABLE IF NOT EXISTS entry_values (
            entry_id TEXT NOT NULL DEFAULT '',
            field_id TEXT NOT NULL DEFAULT '',
            value TEXT NOT NULL DEFAULT 'null',
            PRIMARY KEY (entry_id, field_id)
        );

        CREATE TABLE IF NOT EXISTS wiki_folders (
            id TEXT NOT NULL PRIMARY KEY,
            game_board_id TEXT NOT NULL DEFAULT '',
            parent_id TEXT,
            name TEXT NOT NULL DEFAULT '',
            icon TEXT,
            color TEXT,
            order_index TEXT NOT NULL DEFAULT 'a0',
            archived_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_wiki_folders_game ON wiki_folders(game_board_id);

        CREATE TABLE IF NOT EXISTS wiki_packs (
            id TEXT NOT NULL PRIMARY KEY,
            game_board_id TEXT NOT NULL DEFAULT '',
            pack TEXT NOT NULL DEFAULT '',
            installed_at TEXT NOT NULL DEFAULT ''
        );

        -- Local only: rebuilt from note/entry content whenever it is saved.
        CREATE TABLE IF NOT EXISTS entry_links (
            source_kind TEXT NOT NULL,
            source_id TEXT NOT NULL,
            target_entry_id TEXT NOT NULL,
            snippet TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_entry_links_target ON entry_links(target_entry_id);
        CREATE INDEX IF NOT EXISTS idx_entry_links_source ON entry_links(source_kind, source_id);

        -- Local only (for now): snapshots for version history.
        CREATE TABLE IF NOT EXISTS revisions (
            id TEXT NOT NULL PRIMARY KEY,
            owner_kind TEXT NOT NULL,
            owner_id TEXT NOT NULL,
            snapshot TEXT NOT NULL,
            device TEXT,
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_revisions_owner ON revisions(owner_kind, owner_id, created_at);
        "#,
    )?;

    conn.execute_batch(
        r#"
        SELECT crsql_as_crr('entry_types');
        SELECT crsql_as_crr('entry_fields');
        SELECT crsql_as_crr('entry_templates');
        SELECT crsql_as_crr('entries');
        SELECT crsql_as_crr('entry_values');
        SELECT crsql_as_crr('wiki_folders');
        SELECT crsql_as_crr('wiki_packs');
        "#,
    )?;
    Ok(())
}

fn now() -> String {
    Utc::now().to_rfc3339()
}

fn order_key(i: usize) -> String {
    format!("a{:04}", i)
}

fn pack_id(parts: &[&str]) -> String {
    Uuid::new_v5(&PACK_NAMESPACE, parts.join("/").as_bytes()).to_string()
}

/// Lower-case snake_case identifier from a title ("Iron Plate" → "iron_plate").
pub fn code_name_for(title: &str) -> String {
    let mut out = String::new();
    let mut last_us = true;
    for c in title.trim().chars() {
        if c.is_alphanumeric() {
            for l in c.to_lowercase() {
                out.push(l);
            }
            last_us = false;
        } else if !last_us {
            out.push('_');
            last_us = true;
        }
    }
    while out.ends_with('_') {
        out.pop();
    }
    if out.chars().next().map(|c| c.is_ascii_digit()).unwrap_or(false) {
        out.insert(0, '_');
    }
    out
}

fn json_col(s: String) -> JsonValue {
    serde_json::from_str(&s).unwrap_or(JsonValue::Null)
}

fn map_type(r: &rusqlite::Row<'_>) -> rusqlite::Result<EntryType> {
    Ok(EntryType {
        id: r.get(0)?,
        game_board_id: r.get(1)?,
        name: r.get(2)?,
        icon: r.get(3)?,
        color: r.get(4)?,
        parent_type_id: r.get(5)?,
        pack: r.get(6)?,
        order_index: r.get(7)?,
        archived_at: r.get(8)?,
        created_at: r.get(9)?,
        updated_at: r.get(10)?,
    })
}
const TYPE_COLS: &str =
    "id, game_board_id, name, icon, color, parent_type_id, pack, order_index, archived_at, created_at, updated_at";

fn map_field(r: &rusqlite::Row<'_>) -> rusqlite::Result<EntryField> {
    Ok(EntryField {
        id: r.get(0)?,
        type_id: r.get(1)?,
        name: r.get(2)?,
        kind: r.get(3)?,
        options: json_col(r.get(4)?),
        target_type_id: r.get(5)?,
        expr: r.get(6)?,
        unit: r.get(7)?,
        order_index: r.get(8)?,
        archived_at: r.get(9)?,
    })
}
const FIELD_COLS: &str = "f.id, f.type_id, f.name, f.kind, f.options, f.target_type_id, f.expr, f.unit, f.order_index, f.archived_at";

fn map_template(r: &rusqlite::Row<'_>) -> rusqlite::Result<EntryTemplate> {
    Ok(EntryTemplate {
        id: r.get(0)?,
        type_id: r.get(1)?,
        name: r.get(2)?,
        body_html: r.get(3)?,
        defaults: json_col(r.get(4)?),
        order_index: r.get(5)?,
        archived_at: r.get(6)?,
    })
}

fn map_entry(r: &rusqlite::Row<'_>) -> rusqlite::Result<Entry> {
    let aliases: String = r.get(5)?;
    Ok(Entry {
        id: r.get(0)?,
        game_board_id: r.get(1)?,
        type_id: r.get(2)?,
        title: r.get(3)?,
        code_name: r.get(4)?,
        aliases: serde_json::from_str(&aliases).unwrap_or_default(),
        body_html: r.get(6)?,
        image_ref: r.get(7)?,
        icon: r.get(8)?,
        folder_id: r.get(9)?,
        pinned: r.get::<_, i64>(10)? != 0,
        created_by: r.get(11)?,
        updated_by: r.get(12)?,
        archived_at: r.get(13)?,
        created_at: r.get(14)?,
        updated_at: r.get(15)?,
    })
}
const ENTRY_COLS: &str = "id, game_board_id, type_id, title, code_name, aliases, body_html, image_ref, icon, folder_id, pinned, created_by, updated_by, archived_at, created_at, updated_at";

fn map_folder(r: &rusqlite::Row<'_>) -> rusqlite::Result<WikiFolder> {
    Ok(WikiFolder {
        id: r.get(0)?,
        game_board_id: r.get(1)?,
        parent_id: r.get(2)?,
        name: r.get(3)?,
        icon: r.get(4)?,
        color: r.get(5)?,
        order_index: r.get(6)?,
        archived_at: r.get(7)?,
    })
}

fn collect<T>(rows: impl Iterator<Item = rusqlite::Result<T>>) -> Result<Vec<T>> {
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

impl Database {
    // ------------------------------------------------------------------
    // Game scoping

    /// The game board an item on `board_id` belongs to: the ancestor that is a direct
    /// child of a root board. A root board (Home) is its own game (the Shared wiki).
    pub fn resolve_game_board(&self, board_id: &Uuid) -> Result<Uuid> {
        let mut current = self.get_board(board_id)?;
        let mut guard = 0;
        loop {
            let Some(parent_id) = current.parent_board_id else {
                return Ok(current.id);
            };
            let parent = match self.get_board(&parent_id) {
                Ok(p) => p,
                Err(_) => return Ok(current.id),
            };
            if parent.parent_board_id.is_none() {
                return Ok(current.id);
            }
            current = parent;
            guard += 1;
            if guard > 256 {
                return Err(AppError::InvalidOperation("Board hierarchy has a cycle".into()));
            }
        }
    }

    // ------------------------------------------------------------------
    // Packs

    pub fn list_type_packs(&self) -> Vec<TypePackInfo> {
        PACKS
            .iter()
            .map(|p| TypePackInfo {
                id: p.id.to_string(),
                name: p.name.to_string(),
                description: p.description.to_string(),
                default_on: p.default_on,
                type_count: p.types.len(),
            })
            .collect()
    }

    /// Installs a built-in pack into a game's wiki. Idempotent: ids are derived from
    /// (game, pack, type, field), so re-installing (or installing on two devices)
    /// produces the same rows. Archived rows from the pack are restored.
    pub fn install_type_pack(&self, game_board_id: &str, pack: &str) -> Result<()> {
        let pack_def = find_pack(pack)
            .ok_or_else(|| AppError::NotFound(format!("Unknown type pack: {}", pack)))?;
        let ts = now();
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        let type_id = |key: &str| pack_id(&[game_board_id, "type", key]);

        // Order new types after anything already in this game.
        let base: i64 = tx.query_row(
            "SELECT count(*) FROM entry_types WHERE game_board_id = ?1 AND parent_type_id IS NULL",
            params![game_board_id],
            |r| r.get(0),
        )?;

        for (i, t) in pack_def.types.iter().enumerate() {
            let tid = type_id(t.key);
            tx.execute(
                "INSERT INTO entry_types (id, game_board_id, name, icon, color, parent_type_id, pack, order_index, archived_at, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, NULL, ?6, ?7, NULL, ?8, ?8)
                 ON CONFLICT(id) DO UPDATE SET archived_at = NULL",
                params![tid, game_board_id, t.name, t.icon, t.color, pack, order_key(base as usize + i), ts],
            )?;
            for (j, sub) in t.subtypes.iter().enumerate() {
                let sid = pack_id(&[game_board_id, "type", t.key, sub]);
                tx.execute(
                    "INSERT INTO entry_types (id, game_board_id, name, icon, color, parent_type_id, pack, order_index, archived_at, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL, ?9, ?9)
                     ON CONFLICT(id) DO UPDATE SET archived_at = NULL",
                    params![sid, game_board_id, sub, t.icon, t.color, tid, pack, order_key(j), ts],
                )?;
            }
            for (j, spec) in t.fields.iter().enumerate() {
                let f = parse_field(spec);
                let fid = pack_id(&[game_board_id, "field", t.key, &f.name]);
                let target = f.target_key.as_deref().map(type_id);
                tx.execute(
                    "INSERT INTO entry_fields (id, type_id, name, kind, options, target_type_id, expr, unit, order_index, archived_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, NULL)
                     ON CONFLICT(id) DO UPDATE SET archived_at = NULL",
                    params![fid, tid, f.name, f.kind, f.options.to_string(), target, f.expr, f.unit, order_key(j)],
                )?;
            }
            // A default template so "New <type>" always has something to start from.
            let tpl_id = pack_id(&[game_board_id, "template", t.key]);
            tx.execute(
                "INSERT INTO entry_templates (id, type_id, name, body_html, defaults, order_index, archived_at)
                 VALUES (?1, ?2, ?3, '', '{}', 'a0000', NULL)
                 ON CONFLICT(id) DO NOTHING",
                params![tpl_id, tid, format!("Blank {}", t.name)],
            )?;
        }

        tx.execute(
            "INSERT INTO wiki_packs (id, game_board_id, pack, installed_at) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(id) DO NOTHING",
            params![pack_id(&[game_board_id, "pack", pack]), game_board_id, pack, ts],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Makes sure a game's wiki exists: installs the default packs the first time.
    /// Returns the game's schema.
    pub fn ensure_game_wiki(&self, game_board_id: &str) -> Result<WikiSchema> {
        Ok(self.ensure_game_wiki_reporting(game_board_id)?.0)
    }

    /// Like `ensure_game_wiki`, and also says whether it installed anything, so callers
    /// only announce a change (and start a sync) when the database really changed.
    pub fn ensure_game_wiki_reporting(&self, game_board_id: &str) -> Result<(WikiSchema, bool)> {
        let has_any: bool = {
            let conn = self.conn.lock().unwrap();
            conn.query_row(
                "SELECT count(*) FROM wiki_packs WHERE game_board_id = ?1",
                params![game_board_id],
                |r| Ok(r.get::<_, i64>(0)? > 0),
            )?
        };
        if !has_any {
            // Simulation first, so its types lead the lists (installed order = display order).
            let mut defaults: Vec<_> = PACKS.iter().filter(|p| p.default_on).collect();
            defaults.sort_by_key(|p| if p.id == "sim" { 0 } else { 1 });
            for p in defaults {
                self.install_type_pack(game_board_id, p.id)?;
            }
        }
        Ok((self.get_wiki_schema(game_board_id)?, !has_any))
    }

    pub fn get_wiki_schema(&self, game_board_id: &str) -> Result<WikiSchema> {
        let conn = self.conn.lock().unwrap();
        let types = {
            let mut stmt = conn.prepare(&format!(
                "SELECT {} FROM entry_types WHERE game_board_id = ?1 AND archived_at IS NULL ORDER BY order_index, name",
                TYPE_COLS
            ))?;
            let rows = stmt.query_map(params![game_board_id], map_type)?;
            collect(rows)?
        };
        let fields = {
            let mut stmt = conn.prepare(&format!(
                "SELECT {} FROM entry_fields f JOIN entry_types t ON t.id = f.type_id
                 WHERE t.game_board_id = ?1 AND f.archived_at IS NULL AND t.archived_at IS NULL
                 ORDER BY f.type_id, f.order_index",
                FIELD_COLS
            ))?;
            let rows = stmt.query_map(params![game_board_id], map_field)?;
            collect(rows)?
        };
        let templates = {
            let mut stmt = conn.prepare(
                "SELECT p.id, p.type_id, p.name, p.body_html, p.defaults, p.order_index, p.archived_at
                 FROM entry_templates p JOIN entry_types t ON t.id = p.type_id
                 WHERE t.game_board_id = ?1 AND p.archived_at IS NULL AND t.archived_at IS NULL
                 ORDER BY p.type_id, p.order_index",
            )?;
            let rows = stmt.query_map(params![game_board_id], map_template)?;
            collect(rows)?
        };
        let folders = {
            let mut stmt = conn.prepare(
                "SELECT id, game_board_id, parent_id, name, icon, color, order_index, archived_at
                 FROM wiki_folders WHERE game_board_id = ?1 AND archived_at IS NULL ORDER BY order_index, name",
            )?;
            let rows = stmt.query_map(params![game_board_id], map_folder)?;
            collect(rows)?
        };
        let installed_packs = {
            let mut stmt = conn.prepare(
                "SELECT DISTINCT pack FROM wiki_packs WHERE game_board_id = ?1 ORDER BY installed_at",
            )?;
            let rows = stmt.query_map(params![game_board_id], |r| r.get::<_, String>(0))?;
            collect(rows)?
        };
        Ok(WikiSchema {
            game_board_id: game_board_id.to_string(),
            types,
            fields,
            templates,
            folders,
            installed_packs,
        })
    }

    // ------------------------------------------------------------------
    // Types, fields, templates, folders (user edits)

    pub fn upsert_entry_type(&self, t: &EntryType) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO entry_types (id, game_board_id, name, icon, color, parent_type_id, pack, order_index, archived_at, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name, icon = excluded.icon, color = excluded.color,
               parent_type_id = excluded.parent_type_id, order_index = excluded.order_index,
               archived_at = excluded.archived_at, updated_at = excluded.updated_at",
            params![t.id, t.game_board_id, t.name, t.icon, t.color, t.parent_type_id, t.pack,
                    t.order_index, t.archived_at, t.created_at, t.updated_at],
        )?;
        Ok(())
    }

    pub fn upsert_entry_field(&self, f: &EntryField) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO entry_fields (id, type_id, name, kind, options, target_type_id, expr, unit, order_index, archived_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
             ON CONFLICT(id) DO UPDATE SET type_id = excluded.type_id, name = excluded.name, kind = excluded.kind,
               options = excluded.options, target_type_id = excluded.target_type_id, expr = excluded.expr,
               unit = excluded.unit, order_index = excluded.order_index, archived_at = excluded.archived_at",
            params![f.id, f.type_id, f.name, f.kind, f.options.to_string(), f.target_type_id, f.expr,
                    f.unit, f.order_index, f.archived_at],
        )?;
        Ok(())
    }

    pub fn upsert_entry_template(&self, t: &EntryTemplate) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO entry_templates (id, type_id, name, body_html, defaults, order_index, archived_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(id) DO UPDATE SET type_id = excluded.type_id, name = excluded.name,
               body_html = excluded.body_html, defaults = excluded.defaults,
               order_index = excluded.order_index, archived_at = excluded.archived_at",
            params![t.id, t.type_id, t.name, t.body_html, t.defaults.to_string(), t.order_index, t.archived_at],
        )?;
        Ok(())
    }

    pub fn upsert_wiki_folder(&self, f: &WikiFolder) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO wiki_folders (id, game_board_id, parent_id, name, icon, color, order_index, archived_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(id) DO UPDATE SET parent_id = excluded.parent_id, name = excluded.name,
               icon = excluded.icon, color = excluded.color, order_index = excluded.order_index,
               archived_at = excluded.archived_at",
            params![f.id, f.game_board_id, f.parent_id, f.name, f.icon, f.color, f.order_index, f.archived_at],
        )?;
        Ok(())
    }

    // ------------------------------------------------------------------
    // Entries

    /// Creates or updates an entry row (not its values). An empty `code_name` is
    /// filled from the title.
    pub fn upsert_entry(&self, e: &Entry) -> Result<Entry> {
        let mut e = e.clone();
        if e.code_name.trim().is_empty() {
            e.code_name = code_name_for(&e.title);
        }
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO entries (id, game_board_id, type_id, title, code_name, aliases, body_html, image_ref, icon,
                                  folder_id, pinned, created_by, updated_by, archived_at, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)
             ON CONFLICT(id) DO UPDATE SET game_board_id = excluded.game_board_id, type_id = excluded.type_id,
               title = excluded.title, code_name = excluded.code_name, aliases = excluded.aliases,
               body_html = excluded.body_html, image_ref = excluded.image_ref, icon = excluded.icon,
               folder_id = excluded.folder_id, pinned = excluded.pinned, updated_by = excluded.updated_by,
               archived_at = excluded.archived_at, updated_at = excluded.updated_at",
            params![e.id, e.game_board_id, e.type_id, e.title, e.code_name,
                    serde_json::to_string(&e.aliases)?, e.body_html, e.image_ref, e.icon, e.folder_id,
                    e.pinned as i64, e.created_by, e.updated_by, e.archived_at, e.created_at, e.updated_at],
        )?;
        Ok(e)
    }

    /// Creates an entry from a template: copies the template body and default values.
    pub fn create_entry_from_template(&self, entry: &Entry, template_id: Option<&str>) -> Result<EntryWithValues> {
        let mut e = entry.clone();
        let mut defaults = serde_json::Map::new();
        if let Some(tid) = template_id {
            let tpl = {
                let conn = self.conn.lock().unwrap();
                conn.query_row(
                    "SELECT id, type_id, name, body_html, defaults, order_index, archived_at FROM entry_templates WHERE id = ?1",
                    params![tid],
                    map_template,
                )
                .optional()?
            };
            if let Some(tpl) = tpl {
                if e.body_html.is_empty() {
                    e.body_html = tpl.body_html.clone();
                }
                if let JsonValue::Object(m) = tpl.defaults {
                    defaults = m;
                }
            }
        }
        let e = self.upsert_entry(&e)?;
        for (field_id, value) in defaults {
            self.set_entry_value(&e.id, &field_id, &value)?;
        }
        self.get_entry(&e.id)
    }

    pub fn set_entry_value(&self, entry_id: &str, field_id: &str, value: &JsonValue) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        if value.is_null() {
            conn.execute(
                "DELETE FROM entry_values WHERE entry_id = ?1 AND field_id = ?2",
                params![entry_id, field_id],
            )?;
        } else {
            conn.execute(
                "INSERT INTO entry_values (entry_id, field_id, value) VALUES (?1, ?2, ?3)
                 ON CONFLICT(entry_id, field_id) DO UPDATE SET value = excluded.value",
                params![entry_id, field_id, value.to_string()],
            )?;
        }
        conn.execute(
            "UPDATE entries SET updated_at = ?1 WHERE id = ?2",
            params![now(), entry_id],
        )?;
        Ok(())
    }

    pub fn get_entry(&self, id: &str) -> Result<EntryWithValues> {
        let conn = self.conn.lock().unwrap();
        let entry = conn
            .query_row(&format!("SELECT {} FROM entries WHERE id = ?1", ENTRY_COLS), params![id], map_entry)
            .optional()?
            .ok_or_else(|| AppError::NotFound(format!("Entry not found: {}", id)))?;
        let mut stmt = conn.prepare("SELECT entry_id, field_id, value FROM entry_values WHERE entry_id = ?1")?;
        let rows = stmt.query_map(params![id], |r| {
            Ok(EntryValue { entry_id: r.get(0)?, field_id: r.get(1)?, value: json_col(r.get(2)?) })
        })?;
        let values = collect(rows)?;
        Ok(EntryWithValues { entry, values })
    }

    /// Entries of a game (optionally of one type, subtypes included), with their values.
    /// `include_shared` adds the entries of `shared_board_id` (Home's Shared wiki).
    pub fn list_entries(
        &self,
        game_board_id: &str,
        type_id: Option<&str>,
        shared_board_id: Option<&str>,
    ) -> Result<Vec<EntryWithValues>> {
        let conn = self.conn.lock().unwrap();
        let shared = shared_board_id.unwrap_or(game_board_id);
        let mut entries: Vec<Entry> = if let Some(tid) = type_id {
            let mut stmt = conn.prepare(&format!(
                "SELECT {} FROM entries WHERE (game_board_id = ?1 OR game_board_id = ?2) AND archived_at IS NULL
                 AND (type_id = ?3 OR type_id IN (SELECT id FROM entry_types WHERE parent_type_id = ?3))
                 ORDER BY pinned DESC, title COLLATE NOCASE",
                ENTRY_COLS
            ))?;
            let rows = stmt.query_map(params![game_board_id, shared, tid], map_entry)?;
            collect(rows)?
        } else {
            let mut stmt = conn.prepare(&format!(
                "SELECT {} FROM entries WHERE (game_board_id = ?1 OR game_board_id = ?2) AND archived_at IS NULL
                 ORDER BY pinned DESC, title COLLATE NOCASE",
                ENTRY_COLS
            ))?;
            let rows = stmt.query_map(params![game_board_id, shared], map_entry)?;
            collect(rows)?
        };

        let mut values_stmt =
            conn.prepare("SELECT entry_id, field_id, value FROM entry_values WHERE entry_id = ?1")?;
        let mut out = Vec::with_capacity(entries.len());
        for entry in entries.drain(..) {
            let rows = values_stmt.query_map(params![entry.id], |r| {
                Ok(EntryValue { entry_id: r.get(0)?, field_id: r.get(1)?, value: json_col(r.get(2)?) })
            })?;
            out.push(EntryWithValues { entry, values: collect(rows)? });
        }
        Ok(out)
    }

    // ------------------------------------------------------------------
    // Link index (local) and backlinks

    /// Replaces the links recorded for one source (a note element or an entry).
    pub fn replace_entry_links(&self, source_kind: &str, source_id: &str, links: &[LinkTarget]) -> Result<()> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        tx.execute(
            "DELETE FROM entry_links WHERE source_kind = ?1 AND source_id = ?2",
            params![source_kind, source_id],
        )?;
        for l in links {
            tx.execute(
                "INSERT INTO entry_links (source_kind, source_id, target_entry_id, snippet) VALUES (?1, ?2, ?3, ?4)",
                params![source_kind, source_id, l.target_entry_id, l.snippet],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Rebuilds the local link index from note/comment HTML on boards and entry bodies.
    /// Mentions are `<a … data-entry="<entry id>" …>text</a>`. Cheap enough to run before
    /// every backlinks query, which keeps the index right after sync with no bookkeeping.
    pub fn reindex_entry_links(&self) -> Result<()> {
        let sources: Vec<(String, String, String)> = {
            let conn = self.conn.lock().unwrap();
            let mut out = Vec::new();
            let mut stmt = conn.prepare(
                "SELECT id, content FROM elements WHERE archived_at IS NULL
                 AND element_type IN ('note', 'comment', 'task_list', 'image') AND content LIKE '%data-entry=%'",
            )?;
            let rows = stmt.query_map([], |r| Ok((r.get::<_, Uuid>(0)?, r.get::<_, String>(1)?)))?;
            for row in rows {
                let (id, content) = row?;
                out.push(("element".to_string(), id.to_string(), content));
            }
            let mut stmt = conn.prepare(
                "SELECT id, body_html FROM entries WHERE archived_at IS NULL AND body_html LIKE '%data-entry=%'",
            )?;
            let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
            for row in rows {
                let (id, body) = row?;
                out.push(("entry".to_string(), id, body));
            }
            out
        };
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        tx.execute("DELETE FROM entry_links", [])?;
        for (kind, id, html) in sources {
            // Element content is JSON; mentions sit inside its string values (note text, caption…).
            let html = if kind == "element" { mention_strings(&html) } else { html };
            for l in extract_mentions(&html) {
                tx.execute(
                    "INSERT INTO entry_links (source_kind, source_id, target_entry_id, snippet) VALUES (?1, ?2, ?3, ?4)",
                    params![kind, id, l.target_entry_id, l.snippet],
                )?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Places that mention an entry: notes on boards and other entries (body links),
    /// plus entries whose reference properties point at it.
    pub fn get_backlinks(&self, entry_id: &str) -> Result<Vec<Backlink>> {
        self.reindex_entry_links()?;
        let conn = self.conn.lock().unwrap();
        let mut out = Vec::new();

        let mut stmt = conn.prepare(
            "SELECT l.source_kind, l.source_id, l.target_entry_id, l.snippet,
                    CASE l.source_kind
                      WHEN 'entry' THEN (SELECT title FROM entries e WHERE e.id = l.source_id AND e.archived_at IS NULL)
                      ELSE (SELECT b.title FROM elements el JOIN boards b ON b.id = el.board_id
                            WHERE (el.id = l.source_id OR lower(hex(el.id)) = replace(lower(l.source_id), '-', ''))
                              AND el.archived_at IS NULL LIMIT 1)
                    END,
                    CASE l.source_kind
                      WHEN 'entry' THEN NULL
                      ELSE (SELECT el.board_id FROM elements el
                            WHERE (el.id = l.source_id OR lower(hex(el.id)) = replace(lower(l.source_id), '-', ''))
                            LIMIT 1)
                    END
             FROM entry_links l WHERE l.target_entry_id = ?1",
        )?;
        let rows = stmt.query_map(params![entry_id], |r| {
            let board: Option<rusqlite::types::Value> = r.get(5)?;
            let board_id = match board {
                Some(rusqlite::types::Value::Blob(b)) if b.len() == 16 => {
                    Uuid::from_slice(&b).ok().map(|u| u.to_string())
                }
                Some(rusqlite::types::Value::Text(t)) => Some(t),
                _ => None,
            };
            Ok(Backlink {
                source_kind: r.get(0)?,
                source_id: r.get(1)?,
                target_entry_id: r.get(2)?,
                snippet: r.get(3)?,
                context: r.get(4)?,
                board_id,
            })
        })?;
        for b in rows {
            let b = b?;
            // Skip links from archived sources (context is NULL then) and self-links.
            if b.context.is_some() && !(b.source_kind == "entry" && b.source_id == entry_id) {
                out.push(b);
            }
        }

        // Reference properties: values are JSON holding entry ids (a string, a list of
        // strings, or a list of {id, qty}). A LIKE pre-filter keeps this cheap.
        let mut stmt = conn.prepare(
            "SELECT v.entry_id, f.name, e.title FROM entry_values v
             JOIN entry_fields f ON f.id = v.field_id
             JOIN entries e ON e.id = v.entry_id
             WHERE f.kind = 'ref' AND e.archived_at IS NULL AND v.value LIKE ?1",
        )?;
        let rows = stmt.query_map(params![format!("%{}%", entry_id)], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))
        })?;
        for row in rows {
            let (source_id, field_name, title) = row?;
            out.push(Backlink {
                source_kind: "property".into(),
                source_id,
                target_entry_id: entry_id.to_string(),
                snippet: field_name,
                context: Some(title),
                board_id: None,
            });
        }
        Ok(out)
    }

    // ------------------------------------------------------------------
    // Revisions (local)

    pub fn add_revision(&self, owner_kind: &str, owner_id: &str, snapshot: &JsonValue, device: Option<&str>) -> Result<Revision> {
        let rev = Revision {
            id: Uuid::new_v4().to_string(),
            owner_kind: owner_kind.to_string(),
            owner_id: owner_id.to_string(),
            snapshot: snapshot.clone(),
            device: device.map(|d| d.to_string()),
            created_at: now(),
        };
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO revisions (id, owner_kind, owner_id, snapshot, device, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![rev.id, rev.owner_kind, rev.owner_id, rev.snapshot.to_string(), rev.device, rev.created_at],
        )?;
        conn.execute(
            "DELETE FROM revisions WHERE owner_kind = ?1 AND owner_id = ?2 AND id NOT IN (
                SELECT id FROM revisions WHERE owner_kind = ?1 AND owner_id = ?2 ORDER BY created_at DESC LIMIT ?3)",
            params![owner_kind, owner_id, MAX_REVISIONS_PER_OWNER],
        )?;
        Ok(rev)
    }

    pub fn list_revisions(&self, owner_kind: &str, owner_id: &str) -> Result<Vec<Revision>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, owner_kind, owner_id, snapshot, device, created_at FROM revisions
             WHERE owner_kind = ?1 AND owner_id = ?2 ORDER BY created_at DESC",
        )?;
        let rows = stmt.query_map(params![owner_kind, owner_id], |r| {
            Ok(Revision {
                id: r.get(0)?,
                owner_kind: r.get(1)?,
                owner_id: r.get(2)?,
                snapshot: json_col(r.get(3)?),
                device: r.get(4)?,
                created_at: r.get(5)?,
            })
        })?;
        collect(rows)
    }

    /// Restores an entry from a revision snapshot (`{"entry": Entry, "values": [EntryValue]}`).
    /// The current state is saved as a new revision first, so a restore can be undone.
    pub fn restore_entry_revision(&self, revision_id: &str) -> Result<EntryWithValues> {
        let snapshot: String = {
            let conn = self.conn.lock().unwrap();
            conn.query_row(
                "SELECT snapshot FROM revisions WHERE id = ?1 AND owner_kind = 'entry'",
                params![revision_id],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound(format!("Revision not found: {}", revision_id)))?
        };
        let snap: EntryWithValues = serde_json::from_str(&snapshot)?;
        if let Ok(current) = self.get_entry(&snap.entry.id) {
            self.add_revision("entry", &snap.entry.id, &serde_json::to_value(&current)?, None)?;
            // Clear values that did not exist in the snapshot.
            for v in &current.values {
                if !snap.values.iter().any(|s| s.field_id == v.field_id) {
                    self.set_entry_value(&v.entry_id, &v.field_id, &JsonValue::Null)?;
                }
            }
        }
        let mut entry = snap.entry.clone();
        entry.archived_at = None;
        entry.updated_at = now();
        self.upsert_entry(&entry)?;
        for v in &snap.values {
            self.set_entry_value(&v.entry_id, &v.field_id, &v.value)?;
        }
        self.get_entry(&entry.id)
    }

    // ------------------------------------------------------------------
    // Archive

    pub fn archive_element(&self, id: &Uuid) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        let ts = now();
        let n = conn.execute(
            "UPDATE elements SET archived_at = ?1 WHERE (id = ?2 OR id = ?3) AND archived_at IS NULL",
            params![ts, id, id.to_string()],
        )?;
        if n == 0 {
            let exists: bool = conn.query_row(
                "SELECT count(*) FROM elements WHERE id = ?1 OR id = ?2",
                params![id, id.to_string()],
                |r| Ok(r.get::<_, i64>(0)? > 0),
            )?;
            if !exists {
                return Err(AppError::NotFound(format!("Element not found: {}", id)));
            }
        }
        conn.execute(
            "DELETE FROM entry_links WHERE source_kind = 'element' AND source_id = ?1",
            params![id.to_string()],
        )?;
        Ok(())
    }

    pub fn restore_element(&self, id: &Uuid) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE elements SET archived_at = NULL WHERE id = ?1 OR id = ?2",
            params![id, id.to_string()],
        )?;
        // If its board is archived, bring the board back too so the element is reachable.
        conn.execute(
            "UPDATE boards SET archived_at = NULL WHERE archived_at IS NOT NULL AND id IN
               (SELECT board_id FROM elements WHERE id = ?1 OR id = ?2)",
            params![id, id.to_string()],
        )?;
        Ok(())
    }

    /// Archives a board. Its sub-boards and elements are hidden with it (they are only
    /// reachable through it); the nested-board cards that open it are archived too.
    /// Entries of a game board are archived with it.
    pub fn archive_board(&self, id: &Uuid) -> Result<()> {
        let ts = now();
        let id_str = id.to_string();
        {
            let conn = self.conn.lock().unwrap();
            let n = conn.execute(
                "UPDATE boards SET archived_at = ?1 WHERE (id = ?2 OR id = ?3) AND archived_at IS NULL",
                params![ts, id, id_str],
            )?;
            if n == 0 {
                let exists: bool = conn.query_row(
                    "SELECT count(*) FROM boards WHERE id = ?1 OR id = ?2",
                    params![id, id_str],
                    |r| Ok(r.get::<_, i64>(0)? > 0),
                )?;
                if !exists {
                    return Err(AppError::NotFound(format!("Board not found: {}", id)));
                }
            }
            conn.execute(
                "UPDATE elements SET archived_at = ?1 WHERE element_type = 'nested_board' AND archived_at IS NULL
                 AND json_extract(content, '$.target_board_id') = ?2",
                params![ts, id_str],
            )?;
            conn.execute(
                "UPDATE entries SET archived_at = ?1 WHERE game_board_id = ?2 AND archived_at IS NULL",
                params![ts, id_str],
            )?;
        }
        Ok(())
    }

    pub fn restore_board(&self, id: &Uuid) -> Result<()> {
        let id_str = id.to_string();
        let archived_at: Option<String> = {
            let conn = self.conn.lock().unwrap();
            conn.query_row(
                "SELECT archived_at FROM boards WHERE id = ?1 OR id = ?2",
                params![id, id_str],
                |r| r.get(0),
            )
            .optional()?
            .flatten()
        };
        let conn = self.conn.lock().unwrap();
        conn.execute("UPDATE boards SET archived_at = NULL WHERE id = ?1 OR id = ?2", params![id, id_str])?;
        conn.execute(
            "UPDATE elements SET archived_at = NULL WHERE element_type = 'nested_board'
             AND json_extract(content, '$.target_board_id') = ?1",
            params![id_str],
        )?;
        if let Some(ts) = archived_at {
            // Only bring back entries archived together with the board.
            conn.execute(
                "UPDATE entries SET archived_at = NULL WHERE game_board_id = ?1 AND archived_at = ?2",
                params![id_str, ts],
            )?;
        }
        Ok(())
    }

    pub fn archive_entry(&self, id: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        let ts = now();
        conn.execute("UPDATE entries SET archived_at = ?1 WHERE id = ?2", params![ts, id])?;
        // Entry cards that show it on boards go to the Archive with it.
        conn.execute(
            "UPDATE elements SET archived_at = ?1 WHERE element_type = 'entry' AND archived_at IS NULL
             AND json_extract(content, '$.entry_id') = ?2",
            params![ts, id],
        )?;
        conn.execute("DELETE FROM entry_links WHERE source_kind = 'entry' AND source_id = ?1", params![id])?;
        Ok(())
    }

    pub fn restore_entry(&self, id: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        let ts: Option<String> = conn
            .query_row("SELECT archived_at FROM entries WHERE id = ?1", params![id], |r| r.get(0))
            .optional()?
            .flatten();
        conn.execute("UPDATE entries SET archived_at = NULL WHERE id = ?1", params![id])?;
        if let Some(ts) = ts {
            conn.execute(
                "UPDATE elements SET archived_at = NULL WHERE element_type = 'entry' AND archived_at = ?1
                 AND json_extract(content, '$.entry_id') = ?2",
                params![ts, id],
            )?;
        }
        Ok(())
    }

    pub fn archive_entry_type(&self, id: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        let ts = now();
        conn.execute(
            "UPDATE entry_types SET archived_at = ?1, updated_at = ?1 WHERE id = ?2 OR parent_type_id = ?2",
            params![ts, id],
        )?;
        Ok(())
    }

    pub fn restore_entry_type(&self, id: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE entry_types SET archived_at = NULL, updated_at = ?1 WHERE id = ?2 OR parent_type_id = ?2",
            params![now(), id],
        )?;
        Ok(())
    }

    /// Everything in the Archive, newest first. Sub-items archived together with a
    /// board (nested-board cards, the board's entries) are listed under the board only.
    pub fn list_archive(&self) -> Result<Vec<ArchivedItem>> {
        let conn = self.conn.lock().unwrap();
        let mut out = Vec::new();

        let mut stmt = conn.prepare(
            "SELECT id, title, archived_at FROM boards WHERE archived_at IS NOT NULL",
        )?;
        let rows = stmt.query_map([], |r| {
            let id: Uuid = r.get(0)?;
            Ok(ArchivedItem {
                kind: "board".into(),
                id: id.to_string(),
                title: r.get(1)?,
                detail: None,
                archived_at: r.get(2)?,
            })
        })?;
        let boards = collect(rows)?;
        let board_times: Vec<String> = boards.iter().map(|b| b.archived_at.clone()).collect();
        out.extend(boards);

        let mut stmt = conn.prepare(
            "SELECT el.id, el.element_type, el.content, el.archived_at, b.title
             FROM elements el LEFT JOIN boards b ON b.id = el.board_id
             WHERE el.archived_at IS NOT NULL AND (b.archived_at IS NULL OR b.archived_at != el.archived_at)",
        )?;
        let rows = stmt.query_map([], |r| {
            let id: Uuid = r.get(0)?;
            let kind: String = r.get(1)?;
            let content: String = r.get(2)?;
            let archived_at: String = r.get(3)?;
            let board_title: Option<String> = r.get(4)?;
            Ok((id, kind, content, archived_at, board_title))
        })?;
        for row in rows {
            let (id, kind, content, archived_at, board_title) = row?;
            if kind == "nested_board" && board_times.contains(&archived_at) {
                continue;
            }
            out.push(ArchivedItem {
                kind: "element".into(),
                id: id.to_string(),
                title: element_title(&kind, &content),
                detail: board_title.map(|t| format!("{} on {}", kind.replace('_', " "), t)),
                archived_at,
            });
        }

        let mut stmt = conn.prepare(
            "SELECT e.id, e.title, e.archived_at, t.name FROM entries e
             LEFT JOIN entry_types t ON t.id = e.type_id
             WHERE e.archived_at IS NOT NULL",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(ArchivedItem {
                kind: "entry".into(),
                id: r.get(0)?,
                title: r.get(1)?,
                detail: r.get(3)?,
                archived_at: r.get(2)?,
            })
        })?;
        for item in rows {
            let item = item?;
            if !board_times.contains(&item.archived_at) {
                out.push(item);
            }
        }

        let mut stmt = conn.prepare(
            "SELECT id, name, archived_at FROM entry_types WHERE archived_at IS NOT NULL AND parent_type_id IS NULL",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(ArchivedItem {
                kind: "entry_type".into(),
                id: r.get(0)?,
                title: r.get(1)?,
                detail: Some("Entry type".into()),
                archived_at: r.get(2)?,
            })
        })?;
        out.extend(collect(rows)?);

        out.sort_by(|a, b| b.archived_at.cmp(&a.archived_at));
        Ok(out)
    }

    /// Permanently deletes one archived item.
    pub fn purge_archived(&self, kind: &str, id: &str) -> Result<()> {
        match kind {
            "board" => {
                let uid = Uuid::parse_str(id).map_err(|e| AppError::InvalidOperation(e.to_string()))?;
                // Purge entries that belong to this game board first.
                let entry_ids: Vec<String> = {
                    let conn = self.conn.lock().unwrap();
                    let mut stmt = conn.prepare("SELECT id FROM entries WHERE game_board_id = ?1")?;
                    let rows = stmt.query_map(params![id], |r| r.get(0))?;
                    collect(rows)?
                };
                for eid in entry_ids {
                    self.purge_entry(&eid)?;
                }
                {
                    let conn = self.conn.lock().unwrap();
                    conn.execute(
                        "DELETE FROM elements WHERE element_type = 'nested_board' AND archived_at IS NOT NULL
                         AND json_extract(content, '$.target_board_id') = ?1",
                        params![id],
                    )?;
                }
                self.delete_board(&uid)
            }
            "element" => {
                let uid = Uuid::parse_str(id).map_err(|e| AppError::InvalidOperation(e.to_string()))?;
                self.delete_element(&uid)
            }
            "entry" => self.purge_entry(id),
            "entry_type" => {
                let conn = self.conn.lock().unwrap();
                conn.execute(
                    "DELETE FROM entry_fields WHERE type_id IN (SELECT id FROM entry_types WHERE id = ?1 OR parent_type_id = ?1)",
                    params![id],
                )?;
                conn.execute(
                    "DELETE FROM entry_templates WHERE type_id IN (SELECT id FROM entry_types WHERE id = ?1 OR parent_type_id = ?1)",
                    params![id],
                )?;
                conn.execute(
                    "UPDATE entries SET type_id = NULL WHERE type_id IN (SELECT id FROM entry_types WHERE id = ?1 OR parent_type_id = ?1)",
                    params![id],
                )?;
                conn.execute("DELETE FROM entry_types WHERE id = ?1 OR parent_type_id = ?1", params![id])?;
                Ok(())
            }
            other => Err(AppError::InvalidOperation(format!("Unknown archive kind: {}", other))),
        }
    }

    fn purge_entry(&self, id: &str) -> Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM entry_values WHERE entry_id = ?1", params![id])?;
        conn.execute("DELETE FROM entry_links WHERE (source_kind = 'entry' AND source_id = ?1) OR target_entry_id = ?1", params![id])?;
        conn.execute("DELETE FROM revisions WHERE owner_kind = 'entry' AND owner_id = ?1", params![id])?;
        conn.execute(
            "DELETE FROM elements WHERE element_type = 'entry' AND json_extract(content, '$.entry_id') = ?1",
            params![id],
        )?;
        conn.execute("DELETE FROM entries WHERE id = ?1", params![id])?;
        Ok(())
    }

    /// Permanently deletes everything archived before `older_than` (RFC 3339).
    /// Returns how many items were removed.
    pub fn purge_archive_older_than(&self, older_than: &str) -> Result<usize> {
        let items = self.list_archive()?;
        let mut n = 0;
        for item in items.iter().filter(|i| i.archived_at.as_str() < older_than) {
            if self.purge_archived(&item.kind, &item.id).is_ok() {
                n += 1;
            }
        }
        Ok(n)
    }
}

fn element_title(kind: &str, content: &str) -> String {
    let v: JsonValue = serde_json::from_str(content).unwrap_or(JsonValue::Null);
    for key in ["title", "name", "text", "url"] {
        if let Some(s) = v.get(key).and_then(|x| x.as_str()) {
            let plain = strip_html(s);
            let plain = plain.trim();
            if !plain.is_empty() {
                return plain.chars().take(80).collect();
            }
        }
    }
    kind.replace('_', " ")
}

/// Finds `data-entry="<id>"` mentions in HTML, with a plain-text snippet around each.
pub fn extract_mentions(html: &str) -> Vec<LinkTarget> {
    let mut out: Vec<LinkTarget> = Vec::new();
    let needle = "data-entry=\"";
    let mut pos = 0;
    while let Some(i) = html[pos..].find(needle) {
        let start = pos + i + needle.len();
        let Some(len) = html[start..].find('"') else { break };
        let id = html[start..start + len].to_string();
        pos = start + len;
        if id.is_empty() || out.iter().any(|l| l.target_entry_id == id) {
            continue;
        }
        // Snippet: the text of the block around the mention.
        let block_start = ["<p", "<div", "<li", "<br", "\n"]
            .iter()
            .filter_map(|t| html[..start].rfind(t))
            .max()
            .unwrap_or(0);
        let rest = &html[pos..];
        let block_end = ["</p>", "</div>", "</li>", "<br"]
            .iter()
            .filter_map(|t| rest.find(t))
            .min()
            .map(|e| pos + e)
            .unwrap_or(html.len());
        let text = strip_html(&html[block_start..block_end]);
        let snippet: String = if text.chars().count() > 160 {
            text.chars().take(157).collect::<String>() + "…"
        } else {
            text
        };
        out.push(LinkTarget { target_entry_id: id, snippet });
    }
    out
}

/// The string values of element content JSON that hold mentions, joined as blocks.
fn mention_strings(content: &str) -> String {
    fn walk(v: &JsonValue, out: &mut Vec<String>) {
        match v {
            JsonValue::String(s) if s.contains("data-entry=") => out.push(s.clone()),
            JsonValue::Array(a) => a.iter().for_each(|x| walk(x, out)),
            JsonValue::Object(o) => o.values().for_each(|x| walk(x, out)),
            _ => {}
        }
    }
    match serde_json::from_str::<JsonValue>(content) {
        Ok(v) => {
            let mut out = Vec::new();
            walk(&v, &mut out);
            out.join("\n")
        }
        Err(_) => content.replace("\\\"", "\""),
    }
}

/// Plain text of an HTML fragment: block tags become spaces, common entities are decoded.
pub(crate) fn strip_html(s: &str) -> String {
    const BLOCK: [&str; 12] = ["p", "div", "li", "br", "h1", "h2", "h3", "h4", "ul", "ol", "tr", "td"];
    let mut out = String::with_capacity(s.len());
    let mut tag: Option<String> = None;
    for c in s.chars() {
        match (&mut tag, c) {
            (None, '<') => tag = Some(String::new()),
            (Some(t), '>') => {
                let name: String = t.trim_start_matches('/').chars().take_while(|c| c.is_ascii_alphanumeric()).collect();
                if BLOCK.contains(&name.to_ascii_lowercase().as_str()) {
                    out.push(' ');
                }
                tag = None;
            }
            (Some(t), c) => t.push(c),
            (None, c) => out.push(c),
        }
    }
    let out = out
        .replace("&nbsp;", " ")
        .replace('\u{a0}', " ")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&amp;", "&");
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn code_names() {
        assert_eq!(code_name_for("Iron Plate"), "iron_plate");
        assert_eq!(code_name_for("  Reinforced  Iron-Plate! "), "reinforced_iron_plate");
        assert_eq!(code_name_for("2x Smelter"), "_2x_smelter");
    }

    #[test]
    fn extracts_mentions() {
        let html = r#"<p>Smelt <a class="gn-mention" data-entry="ore-1" contenteditable="false">iron ore</a> here.</p><p>Uses <a data-entry="sm-2">Smelter</a> and <a data-entry="ore-1">ore</a></p>"#;
        let links = extract_mentions(html);
        assert_eq!(links.len(), 2);
        assert_eq!(links[0].target_entry_id, "ore-1");
        assert_eq!(links[0].snippet, "Smelt iron ore here.");
        assert_eq!(links[1].target_entry_id, "sm-2");
        assert_eq!(links[1].snippet, "Uses Smelter and ore");
    }

    #[test]
    fn strips_html() {
        assert_eq!(strip_html("<p>Hello <b>world</b></p>"), "Hello world");
        assert_eq!(strip_html("<b>Iron</b>s &amp; <a>Ore</a>&nbsp;here<br>next"), "Irons & Ore here next");
    }

    #[test]
    fn reads_mentions_from_element_json() {
        let content = r#"{"text":"Link <a class=\"gn-mention\" data-entry=\"e1\">Ore</a>&nbsp;now","color":"x"}"#;
        let html = mention_strings(content);
        let m = extract_mentions(&html);
        assert_eq!(m.len(), 1);
        assert_eq!(m[0].target_entry_id, "e1");
        assert_eq!(m[0].snippet, "Link Ore now");
    }
}

/// File-store ids that wiki entries point at: cover images (`entries.image_ref`) and
/// image properties, both written as `"file:<file_id>"`. File sync uses this so the
/// pictures travel with the entries.
pub fn referenced_file_ids(conn: &rusqlite::Connection) -> Vec<String> {
    let mut out = Vec::new();
    let mut push = |s: &str| {
        if let Some(id) = s.strip_prefix("file:") {
            if crate::storage::is_valid_file_id(id) {
                out.push(id.to_string());
            }
        }
    };
    if let Ok(mut stmt) = conn.prepare("SELECT image_ref FROM entries WHERE image_ref LIKE 'file:%'") {
        if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
            for r in rows.flatten() {
                push(&r);
            }
        }
    }
    if let Ok(mut stmt) = conn.prepare("SELECT value FROM entry_values WHERE value LIKE '\"file:%'") {
        if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
            for r in rows.flatten() {
                if let Ok(serde_json::Value::String(v)) = serde_json::from_str::<serde_json::Value>(&r) {
                    push(&v);
                }
            }
        }
    }
    out
}
