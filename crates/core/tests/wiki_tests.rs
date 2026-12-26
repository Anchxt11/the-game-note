use chrono::Utc;
use milanote_core::db::Database;
use milanote_core::models::{Board, Element, ElementType, Entry};
use milanote_core::wiki::code_name_for;
use serde_json::json;
use uuid::Uuid;

fn board(db: &Database, title: &str, parent: Option<Uuid>) -> Board {
    let b = Board {
        id: Uuid::new_v4(),
        parent_board_id: parent,
        title: title.into(),
        color_theme: None,
        created_at: Utc::now(),
        updated_at: Utc::now(),
    };
    db.create_board(&b).unwrap();
    b
}

fn element(db: &Database, board_id: Uuid, kind: ElementType, content: serde_json::Value) -> Element {
    let e = Element {
        id: Uuid::new_v4(),
        board_id,
        element_type: kind,
        x: 0.0,
        y: 0.0,
        width: 100.0,
        height: 100.0,
        z_index: 0,
        content,
        style: None,
        created_at: Utc::now(),
        updated_at: Utc::now(),
    };
    db.create_element(&e).unwrap();
    e
}

fn entry(game: &str, type_id: Option<String>, title: &str) -> Entry {
    let ts = Utc::now().to_rfc3339();
    Entry {
        id: Uuid::new_v4().to_string(),
        game_board_id: game.into(),
        type_id,
        title: title.into(),
        code_name: String::new(),
        aliases: vec![],
        body_html: String::new(),
        image_ref: None,
        icon: None,
        folder_id: None,
        pinned: false,
        created_by: None,
        updated_by: None,
        archived_at: None,
        created_at: ts.clone(),
        updated_at: ts,
    }
}

/// Home → Game → Level 1 → Room
fn game_tree(db: &Database) -> (Board, Board, Board, Board) {
    let home = board(db, "Home", None);
    let game = board(db, "Factory Game", Some(home.id));
    let level = board(db, "Level 1", Some(game.id));
    let room = board(db, "Room", Some(level.id));
    (home, game, level, room)
}

#[test]
fn resolves_game_board_from_any_depth() {
    let db = Database::open_in_memory().unwrap();
    let (home, game, level, room) = game_tree(&db);
    assert_eq!(db.resolve_game_board(&home.id).unwrap(), home.id);
    assert_eq!(db.resolve_game_board(&game.id).unwrap(), game.id);
    assert_eq!(db.resolve_game_board(&level.id).unwrap(), game.id);
    assert_eq!(db.resolve_game_board(&room.id).unwrap(), game.id);
}

#[test]
fn ensure_game_wiki_installs_default_packs_once_and_deterministically() {
    let db = Database::open_in_memory().unwrap();
    let (_, game, _, _) = game_tree(&db);
    let gid = game.id.to_string();

    let schema = db.ensure_game_wiki(&gid).unwrap();
    for p in ["core_world", "core_gameplay", "core_production", "sim"] {
        assert!(schema.installed_packs.contains(&p.to_string()), "missing pack {}", p);
    }
    assert!(!schema.installed_packs.contains(&"horror".to_string()));
    let recipe = schema.types.iter().find(|t| t.name == "Recipe").expect("Recipe type");
    let fields: Vec<_> = schema.fields.iter().filter(|f| f.type_id == recipe.id).collect();
    let inputs = fields.iter().find(|f| f.name == "Inputs").unwrap();
    assert_eq!(inputs.kind, "ref");
    assert_eq!(inputs.options["qty"], true);
    let resource = schema.types.iter().find(|t| t.name == "Resource / Material").unwrap();
    assert_eq!(inputs.target_type_id.as_deref(), Some(resource.id.as_str()));
    let cpm = fields.iter().find(|f| f.name == "Cycles per minute").unwrap();
    assert_eq!(cpm.expr.as_deref(), Some("60 / craft_time"));
    // Subtypes
    assert!(schema.types.iter().any(|t| t.name == "Alternate" && t.parent_type_id.as_deref() == Some(recipe.id.as_str())));
    // Every type gets a blank template
    assert!(schema.templates.iter().any(|t| t.type_id == recipe.id));

    // Second call doesn't duplicate anything.
    let again = db.ensure_game_wiki(&gid).unwrap();
    assert_eq!(again.types.len(), schema.types.len());
    assert_eq!(again.fields.len(), schema.fields.len());

    // Optional pack installs on top, idempotently.
    db.install_type_pack(&gid, "card_game").unwrap();
    db.install_type_pack(&gid, "card_game").unwrap();
    let with_cards = db.get_wiki_schema(&gid).unwrap();
    assert_eq!(with_cards.types.iter().filter(|t| t.name == "Card").count(), 1);

    // A second game gets its own copy with different ids.
    let other = board(&db, "Other Game", game.parent_board_id);
    let other_schema = db.ensure_game_wiki(&other.id.to_string()).unwrap();
    let other_recipe = other_schema.types.iter().find(|t| t.name == "Recipe").unwrap();
    assert_ne!(other_recipe.id, recipe.id);

    // Same game on a "second device" (fresh db) yields the same ids.
    let db2 = Database::open_in_memory().unwrap();
    let schema2 = db2.ensure_game_wiki(&gid).unwrap();
    let recipe2 = schema2.types.iter().find(|t| t.name == "Recipe").unwrap();
    assert_eq!(recipe2.id, recipe.id);
}

#[test]
fn entries_values_and_scoping() {
    let db = Database::open_in_memory().unwrap();
    let (home, game, _, _) = game_tree(&db);
    let gid = game.id.to_string();
    let schema = db.ensure_game_wiki(&gid).unwrap();
    let res_type = schema.types.iter().find(|t| t.name == "Resource / Material").unwrap();
    let tier = schema.fields.iter().find(|f| f.type_id == res_type.id && f.name == "Tier").unwrap();

    let e = db.upsert_entry(&entry(&gid, Some(res_type.id.clone()), "Iron Plate")).unwrap();
    assert_eq!(e.code_name, "iron_plate");
    db.set_entry_value(&e.id, &tier.id, &json!(1)).unwrap();
    db.set_entry_value(&e.id, &tier.id, &json!(2)).unwrap();
    let got = db.get_entry(&e.id).unwrap();
    assert_eq!(got.values.len(), 1);
    assert_eq!(got.values[0].value, json!(2));

    // Clearing a value removes the row.
    db.set_entry_value(&e.id, &tier.id, &serde_json::Value::Null).unwrap();
    assert!(db.get_entry(&e.id).unwrap().values.is_empty());

    // Shared (Home) entries show up alongside the game's when asked.
    let shared = db.upsert_entry(&entry(&home.id.to_string(), None, "Art style")).unwrap();
    let only_game = db.list_entries(&gid, None, None).unwrap();
    assert_eq!(only_game.len(), 1);
    let with_shared = db.list_entries(&gid, None, Some(&home.id.to_string())).unwrap();
    assert_eq!(with_shared.len(), 2);
    assert!(with_shared.iter().any(|x| x.entry.id == shared.id));

    // Filtering by a parent type includes its subtypes.
    let raw = schema.types.iter().find(|t| t.name == "Raw" && t.parent_type_id.as_deref() == Some(res_type.id.as_str())).unwrap();
    db.upsert_entry(&entry(&gid, Some(raw.id.clone()), "Iron Ore")).unwrap();
    assert_eq!(db.list_entries(&gid, Some(&res_type.id), None).unwrap().len(), 2);
    assert_eq!(db.list_entries(&gid, Some(&raw.id), None).unwrap().len(), 1);
}

#[test]
fn template_defaults_are_applied() {
    let db = Database::open_in_memory().unwrap();
    let (_, game, _, _) = game_tree(&db);
    let gid = game.id.to_string();
    let schema = db.ensure_game_wiki(&gid).unwrap();
    let ch = schema.types.iter().find(|t| t.name == "Character").unwrap();
    let status = schema.fields.iter().find(|f| f.type_id == ch.id && f.name == "Status").unwrap();
    let mut tpl = schema.templates.iter().find(|t| t.type_id == ch.id).unwrap().clone();
    tpl.body_html = "<h2>Appearance</h2>".into();
    tpl.defaults = json!({ status.id.clone(): "Alive" });
    db.upsert_entry_template(&tpl).unwrap();

    let created = db
        .create_entry_from_template(&entry(&gid, Some(ch.id.clone()), "Aria"), Some(&tpl.id))
        .unwrap();
    assert_eq!(created.entry.body_html, "<h2>Appearance</h2>");
    assert_eq!(created.values[0].value, json!("Alive"));
}

#[test]
fn backlinks_from_notes_entries_and_properties() {
    let db = Database::open_in_memory().unwrap();
    let (_, game, level, _) = game_tree(&db);
    let gid = game.id.to_string();
    let schema = db.ensure_game_wiki(&gid).unwrap();
    let recipe_t = schema.types.iter().find(|t| t.name == "Recipe").unwrap();
    let inputs = schema.fields.iter().find(|f| f.type_id == recipe_t.id && f.name == "Inputs").unwrap();

    let ore = db.upsert_entry(&entry(&gid, None, "Iron Ore")).unwrap();
    let recipe = db.upsert_entry(&entry(&gid, Some(recipe_t.id.clone()), "Iron Ingot")).unwrap();
    db.set_entry_value(&recipe.id, &inputs.id, &json!([{ "id": ore.id, "qty": 1 }])).unwrap();

    let note = element(
        &db,
        level.id,
        ElementType::Note,
        json!({ "text": format!(r#"<p><a class="gn-mention" data-entry="{}">Ore</a> goes here</p>"#, ore.id) }),
    );
    let mut recipe_with_body = recipe.clone();
    recipe_with_body.body_html = format!(r#"<p>smelt the <a data-entry="{}">ore</a></p>"#, ore.id);
    db.upsert_entry(&recipe_with_body).unwrap();
    let links = db.get_backlinks(&ore.id).unwrap();
    assert_eq!(links.len(), 3, "{:?}", links);
    let from_note = links.iter().find(|l| l.source_kind == "element").unwrap();
    assert_eq!(from_note.context.as_deref(), Some("Level 1"));
    assert_eq!(from_note.board_id.as_deref(), Some(level.id.to_string().as_str()));
    assert_eq!(from_note.snippet, "Ore goes here");
    let from_entry = links.iter().find(|l| l.source_kind == "entry").unwrap();
    assert_eq!(from_entry.context.as_deref(), Some("Iron Ingot"));
    let from_prop = links.iter().find(|l| l.source_kind == "property").unwrap();
    assert_eq!(from_prop.snippet, "Inputs");

    // Removing the mention from the note drops its backlink.
    db.update_element_content(&note.id, &json!({ "text": "<p>no mention</p>" }), None).unwrap();
    assert_eq!(db.get_backlinks(&ore.id).unwrap().len(), 2);

    // Archived sources drop out.
    db.archive_entry(&recipe.id).unwrap();
    assert!(db.get_backlinks(&ore.id).unwrap().is_empty());
}

#[test]
fn archiving_elements_hides_and_restores_them() {
    let db = Database::open_in_memory().unwrap();
    let (_, game, _, _) = game_tree(&db);
    let note = element(&db, game.id, ElementType::Note, json!({ "text": "<p>Hello</p>" }));

    db.archive_element(&note.id).unwrap();
    assert!(db.get_board_elements(&game.id).unwrap().is_empty());
    let archive = db.list_archive().unwrap();
    assert_eq!(archive.len(), 1);
    assert_eq!(archive[0].kind, "element");
    assert_eq!(archive[0].title, "Hello");

    db.restore_element(&note.id).unwrap();
    assert_eq!(db.get_board_elements(&game.id).unwrap().len(), 1);

    // Re-creating an archived element (undo after delete) un-archives it.
    db.archive_element(&note.id).unwrap();
    db.create_element(&note).unwrap();
    assert_eq!(db.get_board_elements(&game.id).unwrap().len(), 1);

    // Purge removes it for good.
    db.archive_element(&note.id).unwrap();
    db.purge_archived("element", &note.id.to_string()).unwrap();
    assert!(db.get_element(&note.id).is_err());
    assert!(db.list_archive().unwrap().is_empty());
}

#[test]
fn archiving_a_game_board_archives_its_wiki_and_card() {
    let db = Database::open_in_memory().unwrap();
    let (home, game, _, _) = game_tree(&db);
    let gid = game.id.to_string();
    let card = element(&db, home.id, ElementType::NestedBoard, json!({ "title": "Factory Game", "target_board_id": gid }));
    let e = db.upsert_entry(&entry(&gid, None, "Smelter")).unwrap();

    db.archive_board(&game.id).unwrap();
    assert!(db.list_boards(Some(&home.id)).unwrap().is_empty());
    assert!(db.get_board_elements(&home.id).unwrap().is_empty());
    assert!(db.list_entries(&gid, None, None).unwrap().is_empty());
    // Listed once, as the board.
    let archive = db.list_archive().unwrap();
    assert_eq!(archive.len(), 1, "{:?}", archive);
    assert_eq!(archive[0].kind, "board");
    // Search ignores archived boards.
    assert!(db.search_boards("Factory").unwrap().is_empty());

    db.restore_board(&game.id).unwrap();
    assert_eq!(db.list_boards(Some(&home.id)).unwrap().len(), 1);
    assert_eq!(db.get_board_elements(&home.id).unwrap()[0].id, card.id);
    assert_eq!(db.list_entries(&gid, None, None).unwrap()[0].entry.id, e.id);

    // Purge removes board, card and entries.
    db.archive_board(&game.id).unwrap();
    db.purge_archived("board", &gid).unwrap();
    assert!(db.get_board(&game.id).is_err());
    assert!(db.get_element(&card.id).is_err());
    assert!(db.get_entry(&e.id).is_err());
}

#[test]
fn archiving_an_entry_archives_its_cards() {
    let db = Database::open_in_memory().unwrap();
    let (_, game, level, _) = game_tree(&db);
    let gid = game.id.to_string();
    let e = db.upsert_entry(&entry(&gid, None, "Conveyor")).unwrap();
    element(&db, level.id, ElementType::Entry, json!({ "entry_id": e.id }));

    db.archive_entry(&e.id).unwrap();
    assert!(db.get_board_elements(&level.id).unwrap().is_empty());
    db.restore_entry(&e.id).unwrap();
    assert_eq!(db.get_board_elements(&level.id).unwrap().len(), 1);
}

#[test]
fn archived_items_purge_by_age() {
    let db = Database::open_in_memory().unwrap();
    let (_, game, _, _) = game_tree(&db);
    let gid = game.id.to_string();
    let e = db.upsert_entry(&entry(&gid, None, "Old idea")).unwrap();
    db.archive_entry(&e.id).unwrap();
    assert_eq!(db.purge_archive_older_than("2000-01-01T00:00:00Z").unwrap(), 0);
    assert_eq!(db.purge_archive_older_than("2999-01-01T00:00:00Z").unwrap(), 1);
    assert!(db.get_entry(&e.id).is_err());
}

#[test]
fn entry_types_archive_and_restore() {
    let db = Database::open_in_memory().unwrap();
    let (_, game, _, _) = game_tree(&db);
    let gid = game.id.to_string();
    let schema = db.ensure_game_wiki(&gid).unwrap();
    let item = schema.types.iter().find(|t| t.name == "Item").unwrap().clone();
    db.archive_entry_type(&item.id).unwrap();
    let after = db.get_wiki_schema(&gid).unwrap();
    assert!(!after.types.iter().any(|t| t.id == item.id || t.parent_type_id.as_deref() == Some(item.id.as_str())));
    assert!(db.list_archive().unwrap().iter().any(|a| a.kind == "entry_type" && a.id == item.id));
    db.restore_entry_type(&item.id).unwrap();
    assert!(db.get_wiki_schema(&gid).unwrap().types.iter().any(|t| t.id == item.id));
}

#[test]
fn revisions_keep_history_and_restore() {
    let db = Database::open_in_memory().unwrap();
    let (_, game, _, _) = game_tree(&db);
    let gid = game.id.to_string();
    let mut e = db.upsert_entry(&entry(&gid, None, "Smelter")).unwrap();
    db.set_entry_value(&e.id, "f1", &json!(4)).unwrap();
    let v1 = db.get_entry(&e.id).unwrap();
    let rev = db.add_revision("entry", &e.id, &serde_json::to_value(&v1).unwrap(), Some("laptop")).unwrap();

    e.title = "Smelter Mk2".into();
    e.body_html = "<p>faster</p>".into();
    db.upsert_entry(&e).unwrap();
    db.set_entry_value(&e.id, "f1", &json!(8)).unwrap();
    db.set_entry_value(&e.id, "f2", &json!("new")).unwrap();

    let restored = db.restore_entry_revision(&rev.id).unwrap();
    assert_eq!(restored.entry.title, "Smelter");
    assert_eq!(restored.values.len(), 1);
    assert_eq!(restored.values[0].value, json!(4));
    // The state before the restore was saved, so the restore can be undone.
    let revs = db.list_revisions("entry", &e.id).unwrap();
    assert_eq!(revs.len(), 2);
    assert_eq!(revs[0].snapshot["entry"]["title"], "Smelter Mk2");
}

#[test]
fn code_name_helper() {
    assert_eq!(code_name_for("Reinforced Iron Plate"), "reinforced_iron_plate");
}

fn sync_all(db1: &Database, db2: &Database, v1: i64, v2: i64) -> (i64, i64) {
    let c1 = db1.get_changes_since(v1).unwrap();
    let c2 = db2.get_changes_since(v2).unwrap();
    // Every change must pass the wire allow-list.
    for c in c1.iter().chain(c2.iter()) {
        milanote_core::sync::protocol::validate_crr_table_and_column(&c.table, &c.cid)
            .unwrap_or_else(|e| panic!("{}.{} not allowed: {:?}", c.table, c.cid, e));
    }
    db2.apply_changes(&c1).unwrap();
    db1.apply_changes(&c2).unwrap();
    (db1.get_db_version().unwrap(), db2.get_db_version().unwrap())
}

#[test]
fn wiki_syncs_and_merges_per_property() {
    let db1 = Database::open_in_memory().unwrap();
    let db2 = Database::open_in_memory().unwrap();
    let (_, game, level, _) = game_tree(&db1);
    let gid = game.id.to_string();
    let (v1, v2) = sync_all(&db1, &db2, 0, 0);

    // Both devices install the default packs offline: no duplicates after sync.
    db1.ensure_game_wiki(&gid).unwrap();
    db2.ensure_game_wiki(&gid).unwrap();
    let (v1, v2) = sync_all(&db1, &db2, v1, v2);
    let s1 = db1.get_wiki_schema(&gid).unwrap();
    let s2 = db2.get_wiki_schema(&gid).unwrap();
    assert_eq!(s1.types.len(), s2.types.len());
    assert_eq!(s1.types.iter().filter(|t| t.name == "Recipe").count(), 1);

    let e = db1.upsert_entry(&entry(&gid, None, "Smelter")).unwrap();
    let (v1, v2) = sync_all(&db1, &db2, v1, v2);

    // Each device edits a different property of the same entry: both edits survive.
    db1.set_entry_value(&e.id, "power", &json!(4)).unwrap();
    db2.set_entry_value(&e.id, "speed", &json!(2)).unwrap();
    let (v1, v2) = sync_all(&db1, &db2, v1, v2);
    for db in [&db1, &db2] {
        let got = db.get_entry(&e.id).unwrap();
        assert_eq!(got.values.len(), 2, "{:?}", got.values);
    }

    // Archiving syncs too.
    let note = element(&db1, level.id, ElementType::Note, json!({ "text": "x" }));
    let (v1, v2) = sync_all(&db1, &db2, v1, v2);
    assert_eq!(db2.get_board_elements(&level.id).unwrap().len(), 1);
    db1.archive_element(&note.id).unwrap();
    sync_all(&db1, &db2, v1, v2);
    assert!(db2.get_board_elements(&level.id).unwrap().is_empty());
}

#[test]
fn full_text_search_finds_boards_cards_and_entries() {
    let db = Database::open_in_memory().unwrap();
    let (_, game, level, _) = game_tree(&db);
    let note = element(&db, level.id, ElementType::Note, json!({ "text": "<p>The Smélter needs <b>coal</b> to run</p>" }));
    let mut e = entry(&game.id.to_string(), None, "Iron Plate");
    e.aliases = vec!["Plates".into()];
    e.body_html = "<p>Made in the foundry from ingots</p>".into();
    db.upsert_entry(&e).unwrap();

    // Accents are ignored and words match as prefixes.
    let hits = db.search_all("smelt", 20).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].kind, "element");
    assert_eq!(hits[0].id, note.id.to_string());
    assert_eq!(hits[0].board_id.as_deref(), Some(level.id.to_string().as_str()));
    assert!(hits[0].snippet.contains('\u{2}'));

    // Entry names (title and aliases) and bodies are indexed; the real title comes back.
    let hits = db.search_all("plates", 20).unwrap();
    assert_eq!(hits[0].kind, "entry");
    assert_eq!(hits[0].title, "Iron Plate");
    assert!(db.search_all("foundry ingot", 20).unwrap().iter().any(|h| h.id == e.id));

    // Boards by title.
    assert!(db.search_all("factory", 20).unwrap().iter().any(|h| h.kind == "board" && h.id == game.id.to_string()));

    // Changes are picked up on the next search; archived things drop out.
    db.update_element_content(&note.id, &json!({ "text": "Now it burns wood" }), None).unwrap();
    assert!(db.search_all("coal", 20).unwrap().is_empty());
    assert_eq!(db.search_all("wood", 20).unwrap().len(), 1);
    db.archive_entry(&e.id).unwrap();
    assert!(db.search_all("plates", 20).unwrap().is_empty());
    assert!(db.search_all("", 20).unwrap().is_empty());
}

#[test]
fn entry_images_are_found_for_file_sync() {
    let db = Database::open_in_memory().unwrap();
    let (_, game, _, _) = game_tree(&db);
    let gid = game.id.to_string();
    let a = "a".repeat(64);
    let b = "b".repeat(64);

    let mut e = entry(&gid, None, "Iron Plate");
    e.image_ref = Some(format!("file:{}", a));
    let e = db.upsert_entry(&e).unwrap();
    db.set_entry_value(&e.id, "icon_field", &json!(format!("file:{}", b))).unwrap();

    // Web addresses and broken ids are not files.
    let mut web = entry(&gid, None, "Copper");
    web.image_ref = Some("https://example.com/x.png".into());
    db.upsert_entry(&web).unwrap();
    let mut bad = entry(&gid, None, "Bad");
    bad.image_ref = Some("file:../../etc/passwd".into());
    db.upsert_entry(&bad).unwrap();

    let mut ids = milanote_core::wiki::referenced_file_ids(&db.conn());
    ids.sort();
    assert_eq!(ids, vec![a, b]);
}
