use chrono::Utc;
use milanote_core::db::Database;
use milanote_core::models::{Board, Element, ElementPositionUpdate, ElementType, TaskListItem};
use milanote_core::seed::seed_demo_data;
use serde_json::json;
use uuid::Uuid;

#[test]
fn test_board_crud() {
    let db = Database::open_in_memory().expect("Failed to create in-memory db");

    let board = Board {
        id: Uuid::new_v4(),
        parent_board_id: None,
        title: "Test Board".to_string(),
        color_theme: Some("dark".to_string()),
        created_at: Utc::now(),
        updated_at: Utc::now(),
    };
    db.create_board(&board).expect("Create board");

    let fetched = db.get_board(&board.id).expect("Get board");
    assert_eq!(fetched.title, "Test Board");
    assert_eq!(fetched.color_theme.as_deref(), Some("dark"));

    let updated = db
        .update_board(&board.id, Some("Updated Title"), None, None)
        .expect("Update board");
    assert_eq!(updated.title, "Updated Title");

    let list = db.list_boards(None).expect("List roots");
    assert_eq!(list.len(), 1);

    db.delete_board(&board.id).expect("Delete board");
    assert!(db.get_board(&board.id).is_err());
}

#[test]
fn test_board_hierarchy_and_cascade_delete() {
    let db = Database::open_in_memory().expect("In-memory db");

    let root = Board {
        id: Uuid::new_v4(),
        parent_board_id: None,
        title: "Root".to_string(),
        color_theme: None,
        created_at: Utc::now(),
        updated_at: Utc::now(),
    };
    db.create_board(&root).unwrap();

    let child = Board {
        id: Uuid::new_v4(),
        parent_board_id: Some(root.id),
        title: "Child".to_string(),
        color_theme: None,
        created_at: Utc::now(),
        updated_at: Utc::now(),
    };
    db.create_board(&child).unwrap();

    let tree = db.get_board_tree().unwrap();
    assert_eq!(tree.len(), 1);
    assert_eq!(tree[0].children.len(), 1);
    assert_eq!(tree[0].children[0].board.title, "Child");

    // Deleting root should cascade delete child
    db.delete_board(&root.id).unwrap();
    assert!(db.get_board(&child.id).is_err());
}

#[test]
fn test_element_crud_and_batch_position() {
    let db = Database::open_in_memory().unwrap();
    let board = Board {
        id: Uuid::new_v4(),
        parent_board_id: None,
        title: "Element Board".to_string(),
        color_theme: None,
        created_at: Utc::now(),
        updated_at: Utc::now(),
    };
    db.create_board(&board).unwrap();

    let elem1 = Element {
        id: Uuid::new_v4(),
        board_id: board.id,
        element_type: ElementType::Note,
        x: 10.0,
        y: 20.0,
        width: 200.0,
        height: 150.0,
        z_index: 1,
        content: json!({"text": "Hello note"}),
        style: None,
        created_at: Utc::now(),
        updated_at: Utc::now(),
    };
    let elem2 = Element {
        id: Uuid::new_v4(),
        board_id: board.id,
        element_type: ElementType::Image,
        x: 300.0,
        y: 20.0,
        width: 300.0,
        height: 200.0,
        z_index: 2,
        content: json!({"path": "test.png"}),
        style: None,
        created_at: Utc::now(),
        updated_at: Utc::now(),
    };
    db.create_element(&elem1).unwrap();
    db.create_element(&elem2).unwrap();

    let elems = db.get_board_elements(&board.id).unwrap();
    assert_eq!(elems.len(), 2);

    let updates = vec![
        ElementPositionUpdate {
            id: elem1.id,
            x: 50.0,
            y: 50.0,
            width: 250.0,
            height: 180.0,
            z_index: 3,
        },
        ElementPositionUpdate {
            id: elem2.id,
            x: 350.0,
            y: 50.0,
            width: 300.0,
            height: 200.0,
            z_index: 4,
        },
    ];
    db.batch_update_positions(&updates).unwrap();

    let updated_elem1 = db.get_element(&elem1.id).unwrap();
    assert_eq!(updated_elem1.x, 50.0);
    assert_eq!(updated_elem1.z_index, 3);
}

#[test]
fn test_board_duplication() {
    let db = Database::open_in_memory().unwrap();
    let root = Board {
        id: Uuid::new_v4(),
        parent_board_id: None,
        title: "Original Board".to_string(),
        color_theme: Some("vibrant".to_string()),
        created_at: Utc::now(),
        updated_at: Utc::now(),
    };
    db.create_board(&root).unwrap();

    let task_elem = Element {
        id: Uuid::new_v4(),
        board_id: root.id,
        element_type: ElementType::TaskList,
        x: 100.0,
        y: 100.0,
        width: 250.0,
        height: 200.0,
        z_index: 1,
        content: json!({"title": "Checklist"}),
        style: None,
        created_at: Utc::now(),
        updated_at: Utc::now(),
    };
    db.create_element(&task_elem).unwrap();

    let task_item = TaskListItem {
        id: Uuid::new_v4(),
        element_id: task_elem.id,
        text: "Task 1".to_string(),
        is_checked: true,
        order_index: "a0".to_string(),
    };
    db.add_task_item(&task_item).unwrap();

    let dup_board = db.duplicate_board(&root.id, None, Some("Cloned Board")).unwrap();
    assert_ne!(dup_board.id, root.id);
    assert_eq!(dup_board.title, "Cloned Board");

    let orig_elems = db.get_board_elements(&root.id).unwrap();
    let dup_elems = db.get_board_elements(&dup_board.id).unwrap();
    assert_eq!(orig_elems.len(), dup_elems.len());
    assert_ne!(orig_elems[0].id, dup_elems[0].id);

    let dup_tasks = db.get_task_items(&dup_elems[0].id).unwrap();
    assert_eq!(dup_tasks.len(), 1);
    assert_ne!(dup_tasks[0].id, task_item.id);
    assert_eq!(dup_tasks[0].text, "Task 1");
}

#[test]
fn test_seed_and_search() {
    let db = Database::open_in_memory().unwrap();
    let seed_board = seed_demo_data(&db).expect("Seed demo data");

    let elems = db.get_board_elements(&seed_board.id).unwrap();
    assert!(elems.len() >= 6, "Expected multiple element types seeded");

    let results = db.search_boards("infinite canvas").unwrap();
    assert!(!results.is_empty(), "Should find note containing 'infinite canvas'");

    let task_results = db.search_boards("rusqlite").unwrap();
    assert!(!task_results.is_empty(), "Should find task list item containing 'rusqlite'");
}

#[test]
fn test_embedded_crsqlite_extraction_and_load() {
    let temp_dir = tempfile::tempdir().expect("Create tempdir");
    let extracted_so = milanote_core::db::extract_embedded_crsqlite_to(temp_dir.path())
        .expect("Should extract embedded crsqlite to temp dir");

    assert!(extracted_so.exists(), "Extracted library file should exist");
    assert!(extracted_so.metadata().unwrap().len() > 1_000_000, "Extracted library should be valid size");

    let conn = rusqlite::Connection::open_in_memory().expect("Open SQLite conn");
    let _guard = unsafe { rusqlite::LoadExtensionGuard::new(&conn).expect("Extension guard") };
    unsafe {
        conn.load_extension(&extracted_so, Some("sqlite3_crsqlite_init"))
            .expect("Load extracted extension into SQLite");
    }

    let site_id_hex: String = conn
        .query_row("SELECT hex(crsql_site_id())", [], |r| r.get(0))
        .expect("Query crsql_site_id");
    assert!(!site_id_hex.is_empty(), "crsqlite site_id should be accessible from extracted extension");
}

#[test]
fn test_design_data_types_round_trip_and_cross_board_query() {
    let db = Database::open_in_memory().expect("Failed to create in-memory db");
    let mk_board = |title: &str| Board {
        id: Uuid::new_v4(),
        parent_board_id: None,
        title: title.to_string(),
        color_theme: None,
        created_at: Utc::now(),
        updated_at: Utc::now(),
    };
    let a = mk_board("A");
    let b = mk_board("B");
    db.create_board(&a).unwrap();
    db.create_board(&b).unwrap();

    let mk = |board: Uuid, element_type: ElementType, content: serde_json::Value| Element {
        id: Uuid::new_v4(),
        board_id: board,
        element_type,
        x: 0.0,
        y: 0.0,
        width: 100.0,
        height: 100.0,
        z_index: 1,
        content,
        style: None,
        created_at: Utc::now(),
        updated_at: Utc::now(),
    };
    let var = mk(a.id, ElementType::Variable, json!({"name": "base_price", "expr": "100"}));
    let curve = mk(b.id, ElementType::Curve, json!({"name": "xp", "kind": "linear"}));
    let coll = mk(b.id, ElementType::Collection, json!({"name": "items", "fields": [], "rows": []}));
    let record = mk(a.id, ElementType::Record, json!({"collection_id": coll.id, "row_id": "r1"}));
    let note = mk(a.id, ElementType::Note, json!({"text": "{{base_price}}"}));
    for el in [&var, &curve, &coll, &record, &note] {
        db.create_element(el).unwrap();
    }

    // New types survive a round trip instead of falling back to Note.
    assert_eq!(db.get_element(&var.id).unwrap().element_type, ElementType::Variable);
    assert_eq!(db.get_element(&record.id).unwrap().element_type, ElementType::Record);

    let types = vec!["variable".to_string(), "curve".to_string(), "collection".to_string()];
    let found = db.get_elements_by_types(&types).unwrap();
    let mut ids: Vec<Uuid> = found.iter().map(|e| e.id).collect();
    ids.sort();
    let mut want = vec![var.id, curve.id, coll.id];
    want.sort();
    assert_eq!(ids, want, "returns design cards from every board, nothing else");

    assert!(db.get_elements_by_types(&[]).unwrap().is_empty());
}

#[test]
fn test_stroke_cards_round_trip_and_stay_out_of_search() {
    let db = Database::open_in_memory().expect("Failed to create in-memory db");
    let board = Board {
        id: Uuid::new_v4(),
        parent_board_id: None,
        title: "Level ideas".to_string(),
        color_theme: None,
        created_at: Utc::now(),
        updated_at: Utc::now(),
    };
    db.create_board(&board).unwrap();
    let content = json!({"box": [0, 0, 40, 40], "strokes": [{"id": "zebrastroke", "c": "#f5f5f5", "w": 4, "p": [100, 100, 5, -3]}]});
    for element_type in [ElementType::Drawing, ElementType::Sketch] {
        let el = Element {
            id: Uuid::new_v4(),
            board_id: board.id,
            element_type,
            x: 0.0,
            y: 0.0,
            width: 40.0,
            height: 40.0,
            z_index: 1,
            content: content.clone(),
            style: None,
            created_at: Utc::now(),
            updated_at: Utc::now(),
        };
        db.create_element(&el).unwrap();
        let read = db.get_element(&el.id).unwrap();
        assert_eq!(read.element_type, element_type, "not turned into a note");
        assert_eq!(read.content, content);
    }
    let hits = db.search_all("zebrastroke", 10).unwrap();
    assert!(hits.is_empty(), "stroke ids and colours are not searchable text");
}

#[test]
fn test_restore_backup_into_live_database() {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open_path(dir.path().join("milanote.db")).unwrap();
    let clone = db.clone();
    let mk_board = |title: &str| Board {
        id: Uuid::new_v4(),
        parent_board_id: None,
        title: title.to_string(),
        color_theme: None,
        created_at: chrono::Utc::now(),
        updated_at: chrono::Utc::now(),
    };
    let titles = |db: &Database| -> Vec<String> {
        let mut t: Vec<_> = db.list_boards(None).unwrap().into_iter().map(|b| b.title).collect();
        t.sort();
        t
    };

    db.create_board(&mk_board("Before")).unwrap();
    let backup = milanote_core::BackupManager::create_backup(&db.conn(), &dir.path().join("backups"), "manual").unwrap();
    db.create_board(&mk_board("After")).unwrap();

    // A file that isn't a database is refused and changes nothing.
    let bad = dir.path().join("bad.db");
    std::fs::write(&bad, vec![b'x'; 4096]).unwrap();
    assert!(db.restore_from_backup(&bad).is_err());
    assert_eq!(titles(&db), ["After", "Before"]);

    let safety = db.restore_from_backup(std::path::Path::new(&backup.path)).unwrap();
    assert_eq!(titles(&clone), ["Before"]);
    // The safety copy holds the latest edits, including those that were still in the WAL.
    assert_eq!(titles(&Database::open_path(&safety).unwrap()), ["After", "Before"]);

    // The database stays writable, keeps recording changes, and survives a reopen.
    let version = db.get_db_version().unwrap();
    db.create_board(&mk_board("Later")).unwrap();
    assert!(db.get_db_version().unwrap() > version);
    drop((db, clone));
    assert_eq!(titles(&Database::open_path(dir.path().join("milanote.db")).unwrap()), ["Before", "Later"]);
}

#[test]
fn the_board_on_screen_that_leads_to_a_nested_one() {
    let db = Database::open_in_memory().unwrap();
    let ids: Vec<Uuid> = (0..4).map(|_| Uuid::new_v4()).collect();
    let [home, factory, power, elsewhere] = ids[..] else { unreachable!() };
    for id in &ids {
        db.create_board(&Board {
            id: *id,
            parent_board_id: None,
            title: "Board".to_string(),
            color_theme: None,
            created_at: Utc::now(),
            updated_at: Utc::now(),
        })
        .unwrap();
    }
    for (on, target) in [(home, factory), (factory, power)] {
        db.create_element(&Element {
            id: Uuid::new_v4(),
            board_id: on,
            element_type: ElementType::NestedBoard,
            x: 0.0,
            y: 0.0,
            width: 80.0,
            height: 80.0,
            z_index: 1,
            content: json!({ "target_board_id": target.to_string() }),
            style: None,
            created_at: Utc::now(),
            updated_at: Utc::now(),
        })
        .unwrap();
    }
    assert_eq!(db.board_leading_to(&home, &factory), Some(factory));
    assert_eq!(db.board_leading_to(&home, &power), Some(factory));
    assert_eq!(db.board_leading_to(&factory, &power), Some(power));
    assert_eq!(db.board_leading_to(&power, &home), None);
    assert_eq!(db.board_leading_to(&home, &elsewhere), None);
}
