//! Two or three people editing the same cards, online and offline.

use chrono::Utc;
use milanote_core::card_edits::CardConflict;
use milanote_core::db::Database;
use milanote_core::models::{Element, ElementType};
use serde_json::{json, Value};
use uuid::Uuid;

const BOARD: Uuid = Uuid::from_u128(0x37da11b3458d489d904dd5f83b0d1380);

struct Person {
    name: &'static str,
    db: Database,
}

impl Person {
    fn new(name: &'static str) -> Self {
        Person { name, db: Database::open_in_memory().unwrap() }
    }

    fn doc(&self, id: &Uuid) -> Value {
        self.db.get_element(id).unwrap().content
    }

    /// Edits what is on screen, which may be older than what is stored.
    fn edit_from(&self, id: &Uuid, on_screen: &Value, change: impl FnOnce(&mut Value)) -> Value {
        let mut new = on_screen.clone();
        change(&mut new);
        self.db.edit_element(id, Some((Some(on_screen), &new)), None, self.name).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(2));
        new
    }

    fn edit(&self, id: &Uuid, change: impl FnOnce(&mut Value)) -> Value {
        self.edit_from(id, &self.doc(id), change)
    }

    fn conflicts(&self) -> Vec<CardConflict> {
        self.db.card_conflicts(&BOARD).unwrap()
    }

    fn others(&self) -> Vec<(String, Value)> {
        self.conflicts().into_iter().flat_map(|c| c.others).map(|v| (v.by, v.value)).collect()
    }
}

/// Exchanges everything until nobody has news, in varying order.
fn sync(people: &[&Person]) {
    for _ in 0..2 {
        for a in people {
            for b in people.iter().rev() {
                b.db.apply_changes(&a.db.get_changes_since(0).unwrap()).unwrap();
            }
        }
    }
    for p in &people[1..] {
        assert_eq!(p.db.get_board_elements(&BOARD).unwrap(), people[0].db.get_board_elements(&BOARD).unwrap());
        assert_eq!(p.conflicts(), people[0].conflicts());
    }
}

fn card(kind: ElementType, content: Value) -> Element {
    let now = Utc::now();
    Element {
        id: Uuid::new_v4(), board_id: BOARD, element_type: kind, x: 0.0, y: 0.0, width: 200.0, height: 100.0,
        z_index: 1, content, style: Some(json!({ "color_tint": "charcoal" })), created_at: now, updated_at: now,
    }
}

fn shared(kind: ElementType, content: Value) -> (Person, Person, Uuid) {
    let (anchit, sam) = (Person::new("Anchit"), Person::new("Sam"));
    let el = card(kind, content);
    anchit.db.create_element(&el).unwrap();
    sync(&[&anchit, &sam]);
    (anchit, sam, el.id)
}

#[test]
fn different_changes_to_one_card_all_stay() {
    let (anchit, sam, id) = shared(ElementType::TaskList, json!({
        "title": "Plan",
        "items": [{ "id": "a", "text": "Buy art", "is_checked": false }, { "id": "b", "text": "Fix belts", "is_checked": false }],
    }));
    anchit.edit(&id, |c| c["items"][0]["is_checked"] = json!(true));
    anchit.edit(&id, |c| c["items"].as_array_mut().unwrap().push(json!({ "id": "c", "text": "From Anchit" })));
    sam.edit(&id, |c| c["items"][1]["is_checked"] = json!(true));
    sam.edit(&id, |c| c["items"].as_array_mut().unwrap().push(json!({ "id": "d", "text": "From Sam" })));
    sam.edit(&id, |c| c["title"] = json!("Sprint"));
    sync(&[&anchit, &sam]);

    let doc = anchit.doc(&id);
    assert_eq!(doc["title"], "Sprint");
    assert_eq!(doc["items"], json!([
        { "id": "a", "text": "Buy art", "is_checked": true },
        { "id": "b", "text": "Fix belts", "is_checked": true },
        { "id": "c", "text": "From Anchit" },
        { "id": "d", "text": "From Sam" },
    ]));
    assert!(anchit.conflicts().is_empty());
}

#[test]
fn first_comments_and_cells_of_two_people_both_stay() {
    let (anchit, sam, id) = shared(ElementType::Table, json!({ "rows": 2 }));
    anchit.edit(&id, |c| c["cells"] = json!({ "1": "Iron" }));
    sam.edit(&id, |c| c["cells"] = json!({ "2": "Copper" }));
    anchit.edit(&id, |c| c["messages"] = json!([{ "id": "m1", "text": "Hi" }]));
    sam.edit(&id, |c| c["messages"] = json!([{ "id": "m2", "text": "Hello" }]));
    sync(&[&anchit, &sam]);
    assert_eq!(anchit.doc(&id), json!({
        "rows": 2, "cells": { "1": "Iron", "2": "Copper" },
        "messages": [{ "id": "m1", "text": "Hi" }, { "id": "m2", "text": "Hello" }],
    }));
}

#[test]
fn the_newest_text_wins_however_often_the_other_was_saved() {
    let (anchit, sam, id) = shared(ElementType::Note, json!({ "text": "Belts" }));
    for i in 0..50 {
        sam.edit(&id, |c| c["text"] = json!(format!("Sam's offline text {}", i)));
    }
    anchit.edit(&id, |c| c["text"] = json!("Conveyor belts"));
    assert!(anchit.conflicts().is_empty());
    sync(&[&anchit, &sam]);
    assert_eq!(sam.doc(&id)["text"], "Conveyor belts");
    assert_eq!(sam.others(), [("Sam".to_string(), json!("Sam's offline text 49"))]);
    assert_eq!(sam.conflicts()[0].current.by, "Anchit");
}

#[test]
fn building_on_somebodys_text_is_no_conflict() {
    let (anchit, sam, id) = shared(ElementType::Note, json!({ "text": "One" }));
    for i in 0..3 {
        anchit.edit(&id, |c| c["text"] = json!(format!("Anchit {}", i)));
        sync(&[&anchit, &sam]);
        sam.edit(&id, |c| c["text"] = json!(format!("Sam {}", i)));
        sync(&[&anchit, &sam]);
    }
    assert_eq!(anchit.doc(&id)["text"], "Sam 2");
    assert!(anchit.conflicts().is_empty());
}

#[test]
fn typing_at_the_same_time_keeps_one_version_per_person() {
    let (anchit, sam, id) = shared(ElementType::Note, json!({ "text": "" }));
    // Both screens keep showing their own text while its owner types, even as edits arrive.
    let (mut a, mut s) = (anchit.doc(&id), sam.doc(&id));
    for i in 1..6 {
        a = anchit.edit_from(&id, &a, |c| c["text"] = json!(format!("alpha {}", i)));
        sync(&[&anchit, &sam]);
        s = sam.edit_from(&id, &s, |c| c["text"] = json!(format!("beta {}", i)));
        sync(&[&anchit, &sam]);
    }
    assert_eq!(anchit.doc(&id)["text"], "beta 5");
    assert_eq!(anchit.others(), [("Anchit".to_string(), json!("alpha 5"))]);

    // Anchit sees Sam's text and goes on from there. Their own text must not get lost.
    anchit.edit(&id, |c| c["text"] = json!("beta 5 and more"));
    sync(&[&anchit, &sam]);
    assert_eq!(sam.doc(&id)["text"], "beta 5 and more");
    assert_eq!(sam.others(), [("Anchit".to_string(), json!("alpha 5"))]);
}

#[test]
fn restoring_swaps_the_versions_and_keeping_settles_it_for_everyone() {
    let (anchit, sam, id) = shared(ElementType::Note, json!({ "text": "" }));
    let riya = Person::new("Riya");
    sync(&[&anchit, &sam, &riya]);
    anchit.edit(&id, |c| c["text"] = json!("from Anchit"));
    sam.edit(&id, |c| c["text"] = json!("from Sam"));
    riya.edit(&id, |c| c["text"] = json!("from Riya"));
    sync(&[&anchit, &sam, &riya]);
    assert_eq!(anchit.others().len(), 2);

    let c = sam.conflicts().remove(0);
    let mine = c.others.iter().find(|v| v.by == "Sam").unwrap();
    sam.db.resolve_card_conflict(&id, &c.part, Some((&mine.site, mine.at))).unwrap();
    sync(&[&anchit, &sam, &riya]);
    assert_eq!(anchit.doc(&id)["text"], "from Sam");
    let mut others = anchit.others();
    others.sort_by(|a, b| a.0.cmp(&b.0));
    assert_eq!(others, [("Anchit".to_string(), json!("from Anchit")), ("Riya".to_string(), json!("from Riya"))]);

    riya.db.resolve_card_conflict(&id, &c.part, None).unwrap();
    sync(&[&anchit, &sam, &riya]);
    assert!(anchit.conflicts().is_empty());
    assert_eq!(anchit.doc(&id)["text"], "from Sam");
    sam.edit(&id, |c| c["text"] = json!("done"));
    sync(&[&anchit, &sam, &riya]);
    assert!(anchit.conflicts().is_empty());
}

#[test]
fn only_lost_words_count_as_a_version() {
    let (anchit, sam, id) = shared(ElementType::Note, json!({ "text": "Belts", "due_date": "1 Jan" }));
    anchit.edit(&id, |c| { c["text"] = json!("<div>Belts are fast</div>"); c["due_date"] = json!("2 Jan"); });
    sam.edit(&id, |c| { c["text"] = json!("<b>Belts</b> are fast, very fast"); c["due_date"] = json!("3 Jan"); });
    sync(&[&anchit, &sam]);
    assert_eq!(anchit.doc(&id)["due_date"], "3 Jan");
    assert!(anchit.conflicts().is_empty());
}

#[test]
fn deleting_and_reordering_to_dos() {
    let items = json!([{ "id": "a", "text": "A" }, { "id": "b", "text": "B" }, { "id": "c", "text": "C" }]);
    let (anchit, sam, id) = shared(ElementType::TaskList, json!({ "items": items }));
    anchit.edit(&id, |c| c["items"].as_array_mut().unwrap().swap(0, 2));
    sam.edit(&id, |c| { c["items"].as_array_mut().unwrap().remove(1); });
    sam.edit(&id, |c| c["items"].as_array_mut().unwrap().push(json!({ "id": "d", "text": "D" })));
    sync(&[&anchit, &sam]);
    let ids = |p: &Person| p.doc(&id)["items"].as_array().unwrap().iter().map(|i| i["id"].as_str().unwrap().to_string()).collect::<String>();
    assert_eq!(ids(&anchit), "cad");
    // Bringing one back into the middle.
    anchit.edit(&id, |c| c["items"].as_array_mut().unwrap().insert(1, json!({ "id": "b", "text": "B" })));
    sync(&[&anchit, &sam]);
    assert_eq!(ids(&sam), "cbad");
}

#[test]
fn undo_leaves_other_peoples_changes_alone() {
    let (anchit, sam, id) = shared(ElementType::Note, json!({ "text": "Old", "title": "T" }));
    let before = anchit.db.get_board_elements(&BOARD).unwrap();
    anchit.edit(&id, |c| c["text"] = json!("New"));
    let after = anchit.db.get_board_elements(&BOARD).unwrap();
    let added = card(ElementType::Note, json!({ "text": "Sam's card" }));
    sam.db.create_element(&added).unwrap();
    sam.edit(&id, |c| c["title"] = json!("Sam's title"));
    sync(&[&anchit, &sam]);

    anchit.db.change_elements(&BOARD, &after, &before, "Anchit").unwrap();
    sync(&[&anchit, &sam]);
    assert_eq!(sam.doc(&id), json!({ "text": "Old", "title": "Sam's title" }));
    assert_eq!(sam.db.get_board_elements(&BOARD).unwrap().len(), 2);

    // Deleting and undoing that keeps what Sam wrote in the meantime.
    let now = anchit.db.get_board_elements(&BOARD).unwrap();
    let without: Vec<Element> = now.iter().filter(|e| e.id != id).cloned().collect();
    anchit.db.change_elements(&BOARD, &now, &without, "Anchit").unwrap();
    assert_eq!(anchit.db.get_board_elements(&BOARD).unwrap().len(), 1);
    sam.edit(&id, |c| c["text"] = json!("Sam's text"));
    sync(&[&anchit, &sam]);
    anchit.db.change_elements(&BOARD, &without, &now, "Anchit").unwrap();
    sync(&[&anchit, &sam]);
    assert_eq!(sam.doc(&id)["text"], "Sam's text");
}

#[test]
fn somebody_who_joins_later_gets_the_merged_card_in_any_order() {
    let (anchit, sam, id) = shared(ElementType::Note, json!({ "text": "x", "messages": [] }));
    anchit.edit(&id, |c| c["messages"] = json!([{ "id": "1", "text": "one" }, { "id": "2", "text": "two" }]));
    sam.edit(&id, |c| c["text"] = json!("y"));
    sync(&[&anchit, &sam]);
    anchit.edit(&id, |c| { c["messages"].as_array_mut().unwrap().remove(0); });
    let mut changes = anchit.db.get_changes_since(0).unwrap();
    changes.reverse();
    let late = Person::new("Late");
    for page in changes.chunks(3) {
        late.db.apply_changes(page).unwrap();
    }
    assert_eq!(late.doc(&id), json!({ "text": "y", "messages": [{ "id": "2", "text": "two" }] }));
    assert_eq!(late.db.get_element(&id).unwrap().style, anchit.db.get_element(&id).unwrap().style);
}

#[test]
fn receiving_edits_creates_nothing_to_send() {
    let (anchit, sam, id) = shared(ElementType::Note, json!({ "text": "x" }));
    let own = |p: &Person| {
        let site = p.db.get_site_id().unwrap();
        p.db.get_changes_since(0).unwrap().into_iter().filter(|c| c.site_id == site).count()
    };
    let before = own(&sam);
    anchit.edit(&id, |c| c["text"] = json!("a long text"));
    sync(&[&anchit, &sam]);
    assert_eq!(sam.doc(&id)["text"], "a long text");
    assert_eq!(own(&sam), before);
}

#[test]
fn random_edits_always_end_up_the_same_everywhere() {
    let mut seed = 7u64;
    let mut roll = move |n: usize| {
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (seed >> 33) as usize % n
    };
    for round in 0..15 {
        let people = [Person::new("Anchit"), Person::new("Sam"), Person::new("Riya")];
        let el = card(ElementType::Note, json!({ "text": "start", "items": [{ "id": "a", "text": "A" }, { "id": "b", "text": "B" }] }));
        people[0].db.create_element(&el).unwrap();
        sync(&[&people[0], &people[1], &people[2]]);
        for step in 0..40 {
            let p = &people[roll(3)];
            let (action, at) = (roll(8), roll(4));
            let word = json!(format!("{}-{}-{}", p.name, round, step));
            p.edit(&el.id, |c| {
                let items = c["items"].as_array_mut().unwrap();
                match action {
                    0 | 1 => c["text"] = word,
                    2 => items.insert(at.min(items.len()), json!({ "id": word, "text": "new" })),
                    3 if !items.is_empty() => { items.remove(at % items.len()); }
                    4 if !items.is_empty() => { let i = at % items.len(); items[i]["text"] = word; }
                    5 => items.reverse(),
                    6 => c["cells"] = json!({ at.to_string(): word }),
                    _ => { c.as_object_mut().unwrap().remove("cells"); }
                }
            });
            // Somebody hears from somebody, not everybody from everybody.
            if roll(3) == 0 {
                let changes = p.db.get_changes_since(0).unwrap();
                people[roll(3)].db.apply_changes(&changes).unwrap();
            }
            if roll(12) == 0 {
                if let Some(c) = p.conflicts().first() {
                    let v = &c.others[0];
                    p.db.resolve_card_conflict(&el.id, &c.part, (at > 1).then_some((v.site.as_str(), v.at))).unwrap();
                }
            }
        }
        sync(&[&people[2], &people[0], &people[1]]);
        sync(&[&people[0], &people[1], &people[2]]);
    }
}
