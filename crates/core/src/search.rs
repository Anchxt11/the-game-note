//! Full-text search over boards, cards and wiki entries.
//!
//! The index is a local SQLite FTS5 table, never synced. It is rebuilt from the data
//! whenever the cr-sqlite database version has moved since the last build, so local
//! edits and changes that arrive by sync are both picked up on the next search.

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;
use uuid::Uuid;

use crate::db::Database;
use crate::error::Result;
use crate::wiki::strip_html;

/// Start and end of a matched term in snippets (control characters, so they can't clash
/// with user text). The UI turns them into highlights.
pub const MARK_START: char = '\u{2}';
pub const MARK_END: char = '\u{3}';

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SearchHit {
    /// 'board', 'element' or 'entry'.
    pub kind: String,
    pub id: String,
    /// Board that holds the element, or the board itself.
    pub board_id: Option<String>,
    /// For entries: the game board whose wiki holds it.
    pub game_board_id: Option<String>,
    /// Element type for elements, entry type id for entries.
    pub subtype: Option<String>,
    pub title: String,
    pub snippet: String,
    /// Lower is better (FTS5 bm25).
    pub score: f64,
}

pub(crate) fn init_search_schema(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
            kind UNINDEXED, id UNINDEXED, board_id UNINDEXED, game_board_id UNINDEXED, subtype UNINDEXED,
            title, body,
            tokenize = 'unicode61 remove_diacritics 2'
         );
         CREATE TABLE IF NOT EXISTS search_meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);",
    )?;
    Ok(())
}

fn uuid_text(v: rusqlite::types::Value) -> Option<String> {
    match v {
        rusqlite::types::Value::Blob(b) if b.len() == 16 => Uuid::from_slice(&b).ok().map(|u| u.to_string()),
        rusqlite::types::Value::Text(t) => Some(t),
        _ => None,
    }
}

/// Readable text from card content JSON: every string value except ids, colours, image
/// data and the like, with HTML stripped.
pub(crate) fn content_text(content: &str) -> String {
    fn skip_key(k: &str) -> bool {
        let k = k.to_ascii_lowercase();
        k == "id" || k.ends_with("_id") || k.contains("color") || k.contains("colour") || k == "src"
            || k.contains("image") || k.contains("icon") || k == "style" || k.contains("thumbnail")
            || k == "entry_id" || k == "favicon"
    }
    fn walk(v: &JsonValue, out: &mut Vec<String>) {
        match v {
            JsonValue::String(s) => {
                if !s.starts_with("data:") && s.len() < 200_000 {
                    let t = strip_html(s);
                    if !t.is_empty() {
                        out.push(t);
                    }
                }
            }
            JsonValue::Array(a) => a.iter().for_each(|x| walk(x, out)),
            JsonValue::Object(o) => {
                for (k, x) in o {
                    if !skip_key(k) {
                        walk(x, out);
                    }
                }
            }
            _ => {}
        }
    }
    match serde_json::from_str::<JsonValue>(content) {
        Ok(v) => {
            let mut out = Vec::new();
            walk(&v, &mut out);
            out.join(" ")
        }
        Err(_) => strip_html(content),
    }
}

/// Builds an FTS5 query: every word must match, each as a prefix.
fn fts_query(q: &str) -> Option<String> {
    let words: Vec<String> = q
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(|w| format!("\"{}\"*", w.replace('"', "")))
        .collect();
    if words.is_empty() {
        None
    } else {
        Some(words.join(" "))
    }
}

impl Database {
    /// Rebuilds the index if the data changed since the last build.
    pub fn refresh_search_index(&self) -> Result<bool> {
        let mut conn = self.conn.lock().unwrap();
        let version: i64 = conn.query_row("SELECT crsql_db_version()", [], |r| r.get(0)).unwrap_or(-1);
        let indexed: Option<i64> = conn
            .query_row("SELECT value FROM search_meta WHERE key = 'db_version'", [], |r| r.get(0))
            .ok();
        if indexed == Some(version) && version >= 0 {
            return Ok(false);
        }
        let tx = conn.transaction()?;
        tx.execute("DELETE FROM search_fts", [])?;
        {
            let mut ins = tx.prepare(
                "INSERT INTO search_fts (kind, id, board_id, game_board_id, subtype, title, body)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            )?;

            // Boards.
            let mut stmt = tx.prepare("SELECT id, title FROM boards WHERE archived_at IS NULL")?;
            let rows = stmt.query_map([], |r| Ok((r.get::<_, rusqlite::types::Value>(0)?, r.get::<_, String>(1)?)))?;
            for row in rows {
                let (id, title) = row?;
                let id = uuid_text(id).unwrap_or_default();
                ins.execute(params!["board", id, id, Option::<String>::None, Option::<String>::None, title, ""])?;
            }

            // Cards with text. Entry cards are found through their entry.
            let mut stmt = tx.prepare(
                "SELECT id, board_id, element_type, content FROM elements
                 WHERE archived_at IS NULL AND element_type NOT IN ('entry', 'line', 'nested_board', 'drawing', 'sketch')
                   AND board_id IN (SELECT id FROM boards WHERE archived_at IS NULL)",
            )?;
            let rows = stmt.query_map([], |r| {
                Ok((
                    r.get::<_, rusqlite::types::Value>(0)?,
                    r.get::<_, rusqlite::types::Value>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, Option<String>>(3)?.unwrap_or_default(),
                ))
            })?;
            let mut elements = Vec::new();
            for row in rows {
                elements.push(row?);
            }
            drop(stmt);
            let mut items = tx.prepare("SELECT text FROM task_list_items WHERE element_id = ?1")?;
            for (id, board, kind, content) in elements {
                let id_blob = id.clone();
                let id = uuid_text(id).unwrap_or_default();
                let board = uuid_text(board);
                let mut text = content_text(&content);
                if kind == "task_list" {
                    let rows = items.query_map(params![id_blob], |r| r.get::<_, Option<String>>(0))?;
                    for t in rows.flatten().flatten() {
                        text.push(' ');
                        text.push_str(&t);
                    }
                }
                if text.trim().is_empty() {
                    continue;
                }
                let title: String = text.chars().take(80).collect();
                ins.execute(params!["element", id, board, Option::<String>::None, kind, title, text])?;
            }
            drop(items);

            // Wiki entries: names in the title column, body and text properties in the body.
            let mut stmt = tx.prepare(
                "SELECT id, game_board_id, type_id, title, code_name, aliases, body_html
                 FROM entries WHERE archived_at IS NULL",
            )?;
            let rows = stmt.query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, Option<String>>(4)?.unwrap_or_default(),
                    r.get::<_, Option<String>>(5)?.unwrap_or_default(),
                    r.get::<_, Option<String>>(6)?.unwrap_or_default(),
                ))
            })?;
            let mut entries = Vec::new();
            for row in rows {
                entries.push(row?);
            }
            drop(stmt);
            let mut vals = tx.prepare(
                "SELECT v.value FROM entry_values v JOIN entry_fields f ON f.id = v.field_id
                 WHERE v.entry_id = ?1 AND f.kind IN ('text', 'long_text', 'select', 'multi_select', 'url', 'checklist')",
            )?;
            for (id, game, type_id, title, code, aliases, body) in entries {
                let aliases: Vec<String> = serde_json::from_str(&aliases).unwrap_or_default();
                let names = format!("{} {} {}", title, aliases.join(" "), code.replace('_', " "));
                let mut text = strip_html(&body);
                let rows = vals.query_map(params![id], |r| r.get::<_, Option<String>>(0))?;
                for v in rows.flatten().flatten() {
                    text.push(' ');
                    text.push_str(&content_text(&v));
                }
                ins.execute(params!["entry", id, Option::<String>::None, game, type_id, names, text])?;
            }
        }
        tx.execute(
            "INSERT INTO search_meta (key, value) VALUES ('db_version', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![version],
        )?;
        tx.commit()?;
        Ok(true)
    }

    /// Searches boards, cards and entries. Every word of the query must match, as a prefix
    /// (so "smel" finds "Smelter"); accents are ignored. Names weigh more than body text.
    pub fn search_all(&self, query: &str, limit: usize) -> Result<Vec<SearchHit>> {
        let Some(q) = fts_query(query) else { return Ok(Vec::new()) };
        self.refresh_search_index()?;
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT kind, id, board_id, game_board_id, subtype, title,
                    snippet(search_fts, 6, char(2), char(3), '…', 12),
                    snippet(search_fts, 5, char(2), char(3), '…', 12),
                    bm25(search_fts, 0, 0, 0, 0, 0, 10.0, 1.0)
             FROM search_fts WHERE search_fts MATCH ?1
             ORDER BY bm25(search_fts, 0, 0, 0, 0, 0, 10.0, 1.0) LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![q, limit as i64], |r| {
            let kind: String = r.get(0)?;
            let title: String = r.get(5)?;
            let body_snip: String = r.get(6)?;
            let title_snip: String = r.get(7)?;
            let has_body_match = body_snip.contains(MARK_START);
            Ok(SearchHit {
                // Entry titles hold the aliases too; show the real title.
                title: if kind == "entry" { title } else { title.chars().take(80).collect() },
                snippet: if has_body_match { body_snip } else if kind == "entry" { title_snip } else { body_snip },
                kind,
                id: r.get(1)?,
                board_id: r.get(2)?,
                game_board_id: r.get(3)?,
                subtype: r.get(4)?,
                score: r.get(8)?,
            })
        })?;
        let mut out = Vec::new();
        for h in rows {
            let mut h = h?;
            if h.kind == "entry" {
                // The title column is "title aliases code"; the entry title is the first part.
                if let Ok(t) = conn.query_row("SELECT title FROM entries WHERE id = ?1", params![h.id], |r| r.get::<_, String>(0)) {
                    h.title = t;
                }
            }
            out.push(h);
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_prefix_queries() {
        assert_eq!(fts_query("iron pl").as_deref(), Some("\"iron\"* \"pl\"*"));
        assert_eq!(fts_query("  -- ").as_deref(), None);
    }

    #[test]
    fn reads_card_text() {
        let t = content_text(r#"{"text":"<p>Hello <b>world</b></p>","color_tint":"red","image_src":"data:xx","items":[{"label":"One"}]}"#);
        assert!(t.contains("Hello world"));
        assert!(t.contains("One"));
        assert!(!t.contains("red"));
    }
}
