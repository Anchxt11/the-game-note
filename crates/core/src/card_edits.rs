//! Merging of cards that several people edit.
//!
//! A card's `content` and `style` are JSON. Synced as one value, two people changing different
//! things on the same card would overwrite each other. Instead every change is stored per part
//! (one text, one to-do's tick, one table cell) in `card_edits`:
//!
//! - Each device only ever writes its own rows, so syncing them never conflicts.
//! - The newest edit of a part wins on every device.
//! - Each edit records which other edits its author had in front of them. Text that lost to an
//!   edit whose author hadn't seen it is offered as another version until someone decides.
//!
//! `elements.content` and `elements.style` hold the merged result, so everything else can keep
//! reading them. That result is written without creating a sync change: every device works out
//! the same one from the rows.

use std::collections::{BTreeMap, HashMap, HashSet};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value as JsonValue};
use uuid::Uuid;

use crate::db::Database;
use crate::error::{AppError, Result};
use crate::models::{Element, ElementPositionUpdate};

const CONTENT: &str = "c";
const STYLE: &str = "s";

/// Keys whose value is something a person wrote, so losing it matters.
const TEXT_KEYS: &[&str] = &["text", "title", "custom_title", "caption", "label", "name", "description"];
/// Objects whose values are such text, whatever their key: table cells and collection rows.
const TEXT_MAPS: &[&str] = &["cells", "values"];

/// Replaced texts a device keeps for one part.
const MAX_KEPT: usize = 10;

pub fn init_card_edit_schema(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS card_edits (
            element_id TEXT NOT NULL,
            part TEXT NOT NULL,
            site TEXT NOT NULL,
            data TEXT NOT NULL DEFAULT '{}',
            PRIMARY KEY (element_id, part, site)
        );
        SELECT crsql_as_crr('card_edits');

        -- Local: cards whose merged content has to be worked out again (see `settle`).
        -- The triggers avoid INSERT OR IGNORE: the statement that fires them would override it.
        CREATE TABLE IF NOT EXISTS card_edits_dirty (element_id PRIMARY KEY);
        CREATE TRIGGER IF NOT EXISTS card_edits_added AFTER INSERT ON card_edits
            BEGIN INSERT INTO card_edits_dirty SELECT NEW.element_id WHERE NEW.element_id NOT IN (SELECT element_id FROM card_edits_dirty); END;
        CREATE TRIGGER IF NOT EXISTS card_edits_changed AFTER UPDATE ON card_edits
            BEGIN INSERT INTO card_edits_dirty SELECT NEW.element_id WHERE NEW.element_id NOT IN (SELECT element_id FROM card_edits_dirty); END;
        CREATE TRIGGER IF NOT EXISTS card_edits_element_added AFTER INSERT ON elements
            BEGIN INSERT INTO card_edits_dirty SELECT NEW.id WHERE NEW.id NOT IN (SELECT element_id FROM card_edits_dirty); END;
        CREATE TRIGGER IF NOT EXISTS card_edits_element_changed AFTER UPDATE OF content, style ON elements
            BEGIN INSERT INTO card_edits_dirty SELECT NEW.id WHERE NEW.id NOT IN (SELECT element_id FROM card_edits_dirty); END;
        "#,
    )?;
    settle(conn)
}

// ----------------------------------------------------------------------
// Stored rows

/// One device's latest edit of one part. The names are short because every edit is synced.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
struct Edit {
    #[serde(default, skip_serializing_if = "JsonValue::is_null")]
    v: JsonValue,
    /// The part was removed.
    #[serde(default, skip_serializing_if = "is_false")]
    x: bool,
    /// When, in milliseconds. Always later than every edit its author knew of, so a device with
    /// a slow clock can still change what it sees.
    t: i64,
    /// Username of the author.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    by: String,
    /// Per device, the latest edit this one builds on.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    s: BTreeMap<String, i64>,
    /// Replaced texts of this device, kept because the row itself moved on.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    k: Vec<Kept>,
    /// Per device, up to where its replaced texts were dealt with.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    d: BTreeMap<String, i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Kept {
    v: JsonValue,
    t: i64,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    by: String,
}

fn is_false(b: &bool) -> bool {
    !*b
}

impl Edit {
    fn value(&self) -> Option<&JsonValue> {
        (!self.x).then_some(&self.v)
    }
}

/// All devices' edits of one part, by device.
type Edits = BTreeMap<String, Edit>;

fn newest(edits: &Edits) -> Option<(&String, &Edit)> {
    edits.iter().max_by_key(|(site, e)| (e.t, (*site).clone()))
}

fn load(conn: &Connection, element_id: &str) -> Result<BTreeMap<String, Edits>> {
    let mut stmt = conn.prepare_cached("SELECT part, site, data FROM card_edits WHERE element_id = ?1")?;
    let rows = stmt.query_map(params![element_id], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))
    })?;
    let mut parts: BTreeMap<String, Edits> = BTreeMap::new();
    for row in rows {
        let (part, site, data) = row?;
        // A row this version can't read must not hide the rest of the card.
        if let Ok(edit) = serde_json::from_str(&data) {
            parts.entry(part).or_default().insert(site, edit);
        }
    }
    Ok(parts)
}

fn store(conn: &Connection, element_id: &str, part: &str, site: &str, edit: &Edit) -> Result<()> {
    conn.prepare_cached(
        "INSERT INTO card_edits (element_id, part, site, data) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(element_id, part, site) DO UPDATE SET data = excluded.data",
    )?
    .execute(params![element_id, part, site, serde_json::to_string(edit)?])?;
    Ok(())
}

fn this_site(conn: &Connection) -> Result<String> {
    Ok(hex::encode(crate::sync::get_site_id(conn)?)[..12].to_string())
}

// ----------------------------------------------------------------------
// Parts of a document

/// Where a part sits. `c/items/#a1/text` is the text of the to-do with id `a1`; `c/items/#` is
/// the order of the to-dos.
#[derive(Debug, Clone, PartialEq)]
enum Step {
    Key(String),
    /// An element of a list whose elements have ids.
    Item(String),
    Order,
}

fn join(path: &str, step: &Step) -> String {
    let escape = |s: &str| s.replace('~', "~0").replace('/', "~1").replace('#', "~2");
    match step {
        Step::Key(k) => format!("{}/{}", path, escape(k)),
        Step::Item(id) => format!("{}/#{}", path, escape(id)),
        Step::Order => format!("{}/#", path),
    }
}

/// Steps below the root (`c` or `s`).
fn steps(part: &str) -> Vec<Step> {
    let unescape = |s: &str| s.replace("~2", "#").replace("~1", "/").replace("~0", "~");
    part.split('/')
        .skip(1)
        .map(|s| match s.strip_prefix('#') {
            Some("") => Step::Order,
            Some(id) => Step::Item(unescape(id)),
            None => Step::Key(unescape(s)),
        })
        .collect()
}

fn is_text(part: &str) -> bool {
    if !part.starts_with("c/") {
        return false;
    }
    let steps = steps(part);
    let key = |i: usize| match steps.get(i) {
        Some(Step::Key(k)) => k.as_str(),
        _ => "",
    };
    let last = steps.len() - 1;
    TEXT_KEYS.contains(&key(last)) || (last > 0 && TEXT_MAPS.contains(&key(last - 1)))
}

fn id_of(item: &JsonValue) -> Option<&str> {
    item.get("id")?.as_str().filter(|id| !id.is_empty())
}

/// The ids of a list, if all its elements have a different one.
fn ids(list: &[JsonValue]) -> Option<Vec<&str>> {
    let ids: Vec<&str> = list.iter().map(id_of).collect::<Option<_>>()?;
    let distinct: HashSet<&&str> = ids.iter().collect();
    (distinct.len() == ids.len()).then_some(ids)
}

fn get<'a>(mut at: &'a JsonValue, steps: &[Step]) -> Option<&'a JsonValue> {
    for step in steps {
        at = match step {
            Step::Key(k) => at.get(k)?,
            Step::Item(id) => at.as_array()?.iter().find(|i| id_of(i) == Some(id))?,
            Step::Order => return None,
        };
    }
    Some(at)
}

/// The value of a part, with a list's order as the list of its ids.
fn value_at(doc: &JsonValue, steps: &[Step]) -> Option<JsonValue> {
    if let Some((Step::Order, list)) = steps.split_last() {
        let ids = ids(get(doc, list)?.as_array()?)?;
        return Some(ids.into());
    }
    get(doc, steps).cloned()
}

/// Sets or (with `None`) removes a part. Does nothing below a list element that isn't there:
/// somebody removed it.
fn set(at: &mut JsonValue, steps: &[Step], value: Option<&JsonValue>) {
    let Some((step, rest)) = steps.split_first() else { return };
    match step {
        Step::Key(key) => {
            if at.is_null() && value.is_some() {
                *at = JsonValue::Object(Map::new());
            }
            let Some(map) = at.as_object_mut() else { return };
            if rest.is_empty() {
                match value {
                    Some(v) => { map.insert(key.clone(), v.clone()); }
                    None => { map.remove(key); }
                }
                return;
            }
            if value.is_none() && !map.contains_key(key) {
                return;
            }
            let child = map.entry(key.clone()).or_insert(JsonValue::Null);
            if child.is_null() && matches!(rest[0], Step::Item(_)) {
                *child = JsonValue::Array(Vec::new());
            }
            set(child, rest, value);
        }
        Step::Item(id) => {
            let Some(list) = at.as_array_mut() else { return };
            let index = list.iter().position(|i| id_of(i) == Some(id));
            match (index, rest.is_empty(), value) {
                (Some(i), false, _) => set(&mut list[i], rest, value),
                (Some(i), true, Some(v)) => list[i] = v.clone(),
                (Some(i), true, None) => { list.remove(i); }
                (None, true, Some(v)) => list.push(v.clone()),
                (None, _, _) => {}
            }
        }
        // Lists are put in order once all their elements are there.
        Step::Order => {}
    }
}

/// Lists the parts that differ, with their new value (`None` = removed).
fn diff(path: &str, old: &JsonValue, new: &JsonValue, out: &mut Vec<(String, Option<JsonValue>)>) {
    if old == new {
        return;
    }
    let empty_map = Map::new();
    let maps = match (old, new) {
        (JsonValue::Object(o), JsonValue::Object(n)) => Some((o, n)),
        (JsonValue::Null, JsonValue::Object(n)) if !n.is_empty() => Some((&empty_map, n)),
        _ => None,
    };
    if let Some((o, n)) = maps {
        for (key, value) in n {
            diff(&join(path, &Step::Key(key.clone())), o.get(key).unwrap_or(&JsonValue::Null), value, out);
        }
        for (key, value) in o {
            if !n.contains_key(key) && !value.is_null() {
                out.push((join(path, &Step::Key(key.clone())), None));
            }
        }
        return;
    }

    let none = Vec::new();
    let lists = match (old, new) {
        (JsonValue::Array(o), JsonValue::Array(n)) => Some((o, n)),
        (JsonValue::Null, JsonValue::Array(n)) if !n.is_empty() => Some((&none, n)),
        _ => None,
    };
    if let Some((o, n)) = lists {
        if let (Some(old_ids), Some(new_ids)) = (ids(o), ids(n)) {
            for (id, item) in old_ids.iter().zip(o) {
                match new_ids.iter().position(|i| i == id) {
                    Some(i) => diff(&join(path, &Step::Item(id.to_string())), item, &n[i], out),
                    None => out.push((join(path, &Step::Item(id.to_string())), None)),
                }
            }
            for (id, item) in new_ids.iter().zip(n) {
                if !old_ids.contains(id) {
                    out.push((join(path, &Step::Item(id.to_string())), Some(item.clone())));
                }
            }
            // New elements go to the end by themselves; any other order has to be stored.
            let mut order: Vec<&str> = old_ids.iter().filter(|id| new_ids.contains(id)).copied().collect();
            order.extend(new_ids.iter().filter(|id| !old_ids.contains(id)));
            if order != new_ids {
                out.push((join(path, &Step::Order), Some(new_ids.into())));
            }
            return;
        }
    }
    out.push((path.to_string(), Some(new.clone())));
}

/// Applies everybody's edits to a card's content and style. The outcome doesn't depend on which
/// of them `doc` already includes.
fn merge(doc: &mut JsonValue, parts: &BTreeMap<String, Edits>) {
    let mut winners: Vec<(&String, &Edit)> =
        parts.iter().filter_map(|(part, edits)| Some((part, newest(edits)?.1))).collect();
    winners.sort_by_key(|(part, e)| (e.t, (*part).clone()));

    let mut added: HashMap<&str, HashMap<String, i64>> = HashMap::new();
    let mut orders: HashMap<&str, Vec<String>> = HashMap::new();
    for (part, edit) in &winners {
        let steps = steps(part);
        let Some(root) = doc.get_mut(&part[..1]) else { continue };
        set(root, &steps, edit.value());
        let list = part.rsplit_once('/').map(|(list, _)| list).unwrap_or_default();
        match steps.last() {
            Some(Step::Item(id)) => { added.entry(list).or_default().insert(id.clone(), edit.t); }
            Some(Step::Order) => {
                let ids = edit.v.as_array().into_iter().flatten().filter_map(|i| Some(i.as_str()?.to_string()));
                orders.insert(list, ids.collect());
            }
            _ => {}
        }
    }

    let lists: HashSet<&str> = added.keys().chain(orders.keys()).copied().collect();
    for list in lists {
        let mut at = doc.get_mut(&list[..1]);
        for step in steps(list) {
            at = at.and_then(|a| match &step {
                Step::Key(k) => a.get_mut(k),
                Step::Item(id) => a.as_array_mut()?.iter_mut().find(|i| id_of(i) == Some(id)),
                Step::Order => None,
            });
        }
        let Some(items) = at.and_then(|a| a.as_array_mut()) else { continue };
        let order = orders.get(list);
        let added = added.get(list);
        items.sort_by_key(|item| {
            let id = id_of(item).unwrap_or_default();
            let place = order.and_then(|o| o.iter().position(|i| i == id)).unwrap_or(usize::MAX);
            (place, added.and_then(|a| a.get(id)).copied().unwrap_or(0))
        });
    }
}

// ----------------------------------------------------------------------
// Merged result in `elements`

struct Row {
    content: JsonValue,
    style: Option<JsonValue>,
}

fn read_row(conn: &Connection, id: &Uuid) -> Result<Option<Row>> {
    Ok(conn
        .prepare_cached("SELECT content, style FROM elements WHERE id = ?1 OR id = ?2")?
        .query_row(params![id, id.to_string()], |r| Ok(Row { content: r.get(0)?, style: r.get(1)? }))
        .optional()?)
}

fn write_merged(conn: &Connection, id: &Uuid) -> Result<()> {
    let parts = load(conn, &id.to_string())?;
    let Some(latest) = parts.values().flat_map(|e| e.values()).map(|e| e.t).max() else { return Ok(()) };
    let Some(row) = read_row(conn, id)? else { return Ok(()) };

    let had_style = row.style.is_some();
    let before = serde_json::json!({ CONTENT: row.content, STYLE: row.style.unwrap_or_else(|| JsonValue::Object(Map::new())) });
    let mut doc = before.clone();
    merge(&mut doc, &parts);
    if doc == before {
        return Ok(());
    }
    let style = Some(&doc[STYLE]).filter(|s| had_style || s.as_object().is_some_and(|m| !m.is_empty()));
    let updated_at = chrono::DateTime::from_timestamp_millis(latest).unwrap_or_else(chrono::Utc::now);

    // Every device works this out for itself, so it must not be synced.
    conn.query_row("SELECT crsql_internal_sync_bit(1)", [], |_| Ok(()))?;
    let written = conn.execute(
        "UPDATE elements SET content = ?1, style = ?2, updated_at = ?3 WHERE id = ?4 OR id = ?5",
        params![doc[CONTENT], style, updated_at, id, id.to_string()],
    );
    conn.query_row("SELECT crsql_internal_sync_bit(0)", [], |_| Ok(()))?;
    written?;
    Ok(())
}

/// Brings the merged content of every card up to date whose edits or row changed.
pub fn settle(conn: &Connection) -> Result<()> {
    let dirty: Vec<rusqlite::types::Value> = {
        let mut stmt = conn.prepare_cached("SELECT element_id FROM card_edits_dirty")?;
        let rows = stmt.query_map([], |r| r.get(0))?;
        rows.collect::<std::result::Result<_, _>>()?
    };
    for raw in &dirty {
        let id = match raw {
            rusqlite::types::Value::Text(s) => Uuid::parse_str(s).ok(),
            rusqlite::types::Value::Blob(b) => Uuid::from_slice(b).ok(),
            _ => None,
        };
        if let Some(id) = id {
            write_merged(conn, &id)?;
        }
    }
    if !dirty.is_empty() {
        conn.execute("DELETE FROM card_edits_dirty", [])?;
    }
    Ok(())
}

// ----------------------------------------------------------------------
// Editing

/// Stores the difference between `base`, what the author had in front of them, and `new`.
fn edit(conn: &Connection, id: &Uuid, root: &str, base: &JsonValue, new: &JsonValue, by: &str) -> Result<()> {
    let mut changes = Vec::new();
    diff(root, base, new, &mut changes);
    if changes.is_empty() {
        return Ok(());
    }
    let element_id = id.to_string();
    let site = this_site(conn)?;
    let parts = load(conn, &element_id)?;
    let mut t = next_time(&parts);
    for (part, value) in changes {
        let none = Edits::new();
        let edits = parts.get(&part).unwrap_or(&none);
        if newest(edits).is_some_and(|(_, e)| e.value() == value.as_ref()) {
            continue;
        }
        let before = value_at(base, &steps(&part));
        let mut row = next_edit(&part, edits, &site, before.as_ref());
        row.x = value.is_none();
        row.v = value.unwrap_or_default();
        row.t = t;
        row.by = by.to_string();
        store(conn, &element_id, &part, &site, &row)?;
        t += 1;
    }
    settle(conn)
}

fn next_time(parts: &BTreeMap<String, Edits>) -> i64 {
    let latest = parts.values().flat_map(|e| e.values()).map(|e| e.t).max().unwrap_or(0);
    chrono::Utc::now().timestamp_millis().max(latest + 1)
}

/// What this device's row carries over into its next edit, made while looking at `before`.
fn next_edit(part: &str, edits: &Edits, site: &str, before: Option<&JsonValue>) -> Edit {
    let mine = edits.get(site);
    let mut next = mine.map(|m| Edit { s: m.s.clone(), k: m.k.clone(), d: m.d.clone(), ..Default::default() }).unwrap_or_default();

    // The edit that was on screen: normally the newest, but while somebody types it stays their own.
    let on_screen = newest(edits)
        .filter(|(_, e)| e.value() == before)
        .or_else(|| mine.filter(|m| m.value() == before).and_then(|_| edits.get_key_value(site)))
        .or_else(|| edits.iter().find(|(_, e)| e.value() == before));
    if let Some((from, seen)) = on_screen {
        for (s, t) in seen.s.iter().chain([(from, &seen.t)]) {
            let known = next.s.entry(s.clone()).or_insert(0);
            *known = (*known).max(*t);
        }
    }

    // This device's text lost earlier and its row is about to be reused: keep the text.
    if let Some(m) = mine.filter(|m| m.value() != before) {
        if replaced(part, edits).iter().any(|r| r.site == site && r.t == m.t) {
            next.k.push(Kept { v: m.v.clone(), t: m.t, by: m.by.clone() });
        }
    }
    let done = done(edits).get(site).copied().unwrap_or(0);
    next.k.retain(|k| k.t > done);
    let excess = next.k.len().saturating_sub(MAX_KEPT);
    next.k.drain(..excess);
    next
}

// ----------------------------------------------------------------------
// Replaced texts

struct Replaced {
    site: String,
    t: i64,
    by: String,
    v: JsonValue,
}

fn done(edits: &Edits) -> BTreeMap<String, i64> {
    let mut all = BTreeMap::new();
    for (site, t) in edits.values().flat_map(|e| &e.d) {
        let known = all.entry(site.clone()).or_insert(0);
        *known = (*known).max(*t);
    }
    all
}

/// Visible text of a value, for comparing. Markup and spacing don't count.
fn plain(value: &JsonValue) -> String {
    let text = match value {
        JsonValue::String(s) => s.clone(),
        JsonValue::Null => String::new(),
        other => other.to_string(),
    };
    let mut out = String::new();
    let mut in_tag = false;
    for c in text.replace("&nbsp;", " ").chars() {
        match c {
            '<' => { in_tag = true; out.push(' '); }
            '>' if in_tag => in_tag = false,
            c if !in_tag => out.push(c),
            _ => {}
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Texts that lost to an edit whose author hadn't seen them, newest first.
fn replaced(part: &str, edits: &Edits) -> Vec<Replaced> {
    let Some((winner_site, winner)) = newest(edits) else { return Vec::new() };
    if winner.x || !is_text(part) {
        return Vec::new();
    }
    let done = done(edits);
    let current = plain(&winner.v);
    let mut found = Vec::new();
    for (site, e) in edits {
        if site != winner_site && !e.x && e.t > winner.s.get(site).copied().unwrap_or(0) {
            found.push(Replaced { site: site.clone(), t: e.t, by: e.by.clone(), v: e.v.clone() });
        }
        found.extend(e.k.iter().map(|k| Replaced { site: site.clone(), t: k.t, by: k.by.clone(), v: k.v.clone() }));
    }
    found.sort_by_key(|r| std::cmp::Reverse(r.t));
    let mut texts = HashSet::new();
    found.retain(|r| {
        let text = plain(&r.v);
        // Nothing is lost when the current text still contains it.
        r.t > done.get(&r.site).copied().unwrap_or(0) && !current.contains(&text) && texts.insert(text)
    });
    found
}

/// A text on a card that has more than one version.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CardConflict {
    pub element_id: String,
    /// Which text, e.g. `c/text` or `c/items/#a1/text`.
    pub part: String,
    pub current: CardVersion,
    /// Newest first.
    pub others: Vec<CardVersion>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CardVersion {
    pub site: String,
    pub at: i64,
    pub by: String,
    pub value: JsonValue,
}

impl Database {
    /// Saves an edit of a card's content and/or style, given as (what the author had in front of
    /// them, what they made of it). Without the former, the stored card is used.
    pub fn edit_element(
        &self,
        id: &Uuid,
        content: Option<(Option<&JsonValue>, &JsonValue)>,
        style: Option<(Option<&JsonValue>, &JsonValue)>,
        by: &str,
    ) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let row = read_row(&tx, id)?.ok_or_else(|| AppError::NotFound(format!("Element not found: {}", id)))?;
        if let Some((base, new)) = content {
            edit(&tx, id, CONTENT, base.unwrap_or(&row.content), new, by)?;
        }
        if let Some((base, new)) = style {
            let stored = row.style.unwrap_or_default();
            edit(&tx, id, STYLE, base.unwrap_or(&stored), new, by)?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Takes the cards that differ between two states of a board from `from` to `to` (undo and
    /// redo). Only the differences are written, so what others did in the meantime stays.
    pub fn change_elements(&self, board_id: &Uuid, from: &[Element], to: &[Element], by: &str) -> Result<()> {
        for old in from.iter().filter(|o| to.iter().all(|n| n.id != o.id)) {
            self.archive_element(&old.id)?;
        }
        for new in to {
            let Some(old) = from.iter().find(|o| o.id == new.id) else {
                self.bring_back(board_id, new, by)?;
                continue;
            };
            if (old.x, old.y, old.width, old.height, old.z_index) != (new.x, new.y, new.width, new.height, new.z_index) {
                self.move_to(new)?;
            }
            let style = |e: &Element| e.style.clone().unwrap_or_default();
            self.edit_element(
                &new.id,
                Some((Some(&old.content), &new.content)),
                Some((Some(&style(old)), &style(new))),
                by,
            )?;
        }
        Ok(())
    }

    fn move_to(&self, e: &Element) -> Result<()> {
        self.update_element_position(&ElementPositionUpdate {
            id: e.id, x: e.x, y: e.y, width: e.width, height: e.height, z_index: e.z_index,
        })
    }

    /// Undoes deleting a card or moving it to another board.
    fn bring_back(&self, board_id: &Uuid, e: &Element, by: &str) -> Result<()> {
        let archived: Option<bool> = {
            let conn = self.conn();
            conn.query_row(
                "SELECT archived_at IS NOT NULL FROM elements WHERE id = ?1 OR id = ?2",
                params![e.id, e.id.to_string()],
                |r| r.get(0),
            )
            .optional()?
        };
        match archived {
            None => self.create_element(e),
            Some(true) => self.restore_element(&e.id),
            Some(false) => {
                self.update_element_board_id(&e.id, board_id)?;
                self.move_to(e)?;
                self.edit_element(&e.id, None, Some((None, &e.style.clone().unwrap_or_default())), by)
            }
        }
    }

    /// Every text on a board that has more than one version.
    pub fn card_conflicts(&self, board_id: &Uuid) -> Result<Vec<CardConflict>> {
        let conn = self.conn();
        let candidates: HashSet<String> = {
            let mut stmt = conn.prepare_cached(
                "SELECT element_id FROM card_edits GROUP BY element_id, part
                 HAVING count(*) > 1 OR max(data LIKE '%\"k\":[%')",
            )?;
            let rows = stmt.query_map([], |r| r.get(0))?;
            rows.collect::<std::result::Result<_, _>>()?
        };
        let mut found = Vec::new();
        for element_id in candidates {
            let Ok(id) = Uuid::parse_str(&element_id) else { continue };
            let on_board: bool = conn
                .prepare_cached(
                    "SELECT count(*) > 0 FROM elements
                     WHERE (id = ?1 OR id = ?2) AND (board_id = ?3 OR board_id = ?4) AND archived_at IS NULL",
                )?
                .query_row(params![id, element_id, board_id, board_id.to_string()], |r| r.get(0))?;
            if !on_board {
                continue;
            }
            let Some(row) = read_row(&conn, &id)? else { continue };
            let doc = serde_json::json!({ CONTENT: row.content });
            for (part, edits) in load(&conn, &element_id)? {
                let others = replaced(&part, &edits);
                // The to-do or comment may have been deleted since.
                if others.is_empty() || get(&doc[CONTENT], &steps(&part)).is_none() {
                    continue;
                }
                let Some((site, e)) = newest(&edits) else { continue };
                found.push(CardConflict {
                    element_id: element_id.clone(),
                    current: CardVersion { site: site.clone(), at: e.t, by: e.by.clone(), value: e.v.clone() },
                    others: others.into_iter().map(|r| CardVersion { site: r.site, at: r.t, by: r.by, value: r.v }).collect(),
                    part,
                });
            }
        }
        found.sort_by(|a, b| (&a.element_id, &a.part).cmp(&(&b.element_id, &b.part)));
        Ok(found)
    }

    /// Settles one text that has several versions, for everyone. Without `restore` (a version's
    /// site and time) the current text stays and the others are dropped. With it, that version
    /// becomes the current text, and the one it replaces takes its place among the others.
    pub fn resolve_card_conflict(&self, id: &Uuid, part: &str, restore: Option<(&str, i64)>) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let element_id = id.to_string();
        let parts = load(&tx, &element_id)?;
        let Some(edits) = parts.get(part) else { return Ok(()) };
        let Some((_, winner)) = newest(edits) else { return Ok(()) };
        let mut others = replaced(part, edits);
        let site = this_site(&tx)?;

        let mut t = next_time(&parts);
        let seen: BTreeMap<String, i64> = edits.iter().map(|(s, e)| (s.clone(), e.t)).collect();
        let mut row = Edit { v: winner.v.clone(), by: winner.by.clone(), d: seen.clone(), s: seen, ..Default::default() };
        if let Some((from, at)) = restore {
            let index = others
                .iter()
                .position(|r| r.site == from && r.t == at)
                .ok_or_else(|| AppError::NotFound("That version is no longer there".to_string()))?;
            let chosen = others.remove(index);
            for r in others.into_iter().rev() {
                row.k.push(Kept { v: r.v, by: r.by, t });
                t += 1;
            }
            row.k.push(Kept { v: winner.v.clone(), by: winner.by.clone(), t });
            t += 1;
            row.v = chosen.v;
            row.by = chosen.by;
        }
        row.t = t;
        store(&tx, &element_id, part, &site, &row)?;
        settle(&tx)?;
        tx.commit()?;
        Ok(())
    }
}
