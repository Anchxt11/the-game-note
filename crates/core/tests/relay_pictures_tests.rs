//! Pictures over the relay, against a small stand-in for it that counts requests.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use milanote_core::crypto::{compute_file_id, SyncKeys};
use milanote_core::sync::pictures::PictureProblem;
use milanote_core::{Database, FileStorage, MailboxCheck, SyncCoordinator};
use serde_json::json;

#[derive(Default)]
struct Relay {
    pictures: Mutex<BTreeMap<String, Vec<u8>>>,
    log: Mutex<Vec<&'static str>>,
    /// Answers with this instead of taking an upload.
    refuse: Mutex<Option<StatusCode>>,
}

impl Relay {
    fn take_log(&self) -> Vec<&'static str> {
        std::mem::take(&mut *self.log.lock().unwrap())
    }
}

async fn list(State(r): State<Arc<Relay>>) -> Response {
    r.log.lock().unwrap().push("list");
    Json(json!({ "ids": r.pictures.lock().unwrap().keys().collect::<Vec<_>>() })).into_response()
}

async fn download(State(r): State<Arc<Relay>>, Path(id): Path<String>) -> Response {
    r.log.lock().unwrap().push("get");
    r.pictures.lock().unwrap().get(&id).cloned().map_or(StatusCode::NOT_FOUND.into_response(), IntoResponse::into_response)
}

async fn upload(State(r): State<Arc<Relay>>, Path(id): Path<String>, body: Bytes) -> Response {
    r.log.lock().unwrap().push("put");
    if let Some(status) = *r.refuse.lock().unwrap() {
        return status.into_response();
    }
    r.pictures.lock().unwrap().insert(id, body.to_vec());
    Json(json!({ "ok": true })).into_response()
}

async fn serve(app: Router) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    url
}

async fn start_relay() -> (Arc<Relay>, String) {
    let relay = Arc::new(Relay::default());
    let app = Router::new()
        .route("/mailbox/pictures", get(list))
        .route("/mailbox/pictures/{id}", get(download).put(upload))
        .with_state(relay.clone());
    (relay, serve(app).await)
}

fn keys() -> SyncKeys {
    SyncKeys::derive_from_secret(&[7u8; 32])
}

struct Device {
    db: Arc<Database>,
    storage: Arc<FileStorage>,
    sync: SyncCoordinator,
    _dir: tempfile::TempDir,
}

fn device(url: &str) -> Device {
    let dir = tempfile::tempdir().unwrap();
    let db = Arc::new(Database::open_in_memory().unwrap());
    let storage = Arc::new(FileStorage::open_dir(dir.path()).unwrap());
    let sync = SyncCoordinator::with_options(
        db.clone(), vec![], Some(Arc::new(keys())), None, Some(url.to_string()), Some(storage.clone()),
    );
    Device { db, storage, sync, _dir: dir }
}

impl Device {
    /// What syncing the card itself does.
    fn add_card(&self, file_id: &str) {
        let board = uuid::Uuid::new_v4();
        let now = chrono::Utc::now();
        let element = serde_json::from_value(json!({
            "id": uuid::Uuid::new_v4(), "board_id": board, "element_type": "image",
            "x": 0.0, "y": 0.0, "width": 100.0, "height": 100.0, "z_index": 1,
            "content": { "file_id": file_id, "url": "" }, "style": null,
            "created_at": now, "updated_at": now,
        }));
        self.db.create_board(&milanote_core::Board {
            id: board, parent_board_id: None, title: "B".into(), color_theme: None, created_at: now, updated_at: now,
        }).unwrap();
        self.db.create_element(&element.unwrap()).unwrap();
    }

    fn add_picture(&self, bytes: &[u8]) -> String {
        let id = compute_file_id(&keys().file_key, bytes);
        self.storage.store_file(&id, bytes).unwrap();
        self.add_card(&id);
        id
    }

    async fn problem(&self) -> Option<PictureProblem> {
        self.sync.get_status().await.unwrap().picture_problem
    }
}

#[tokio::test]
async fn a_picture_reaches_the_others_encrypted_and_with_few_requests() {
    let (relay, url) = start_relay().await;
    let (a, b) = (device(&url), device(&url));

    // Without pictures the relay is left alone.
    for d in [&a, &b] {
        d.sync.sync_pictures().await.unwrap();
    }
    assert!(relay.take_log().is_empty());

    let id = a.add_picture(b"a drawing of a belt");
    a.sync.sync_pictures().await.unwrap();
    assert_eq!(relay.take_log(), ["list", "put"]);
    let stored = relay.pictures.lock().unwrap()[&id].clone();
    assert!(!stored.windows(4).any(|w| w == b"belt"), "the relay can't read it");

    let mut arrivals = b.storage.subscribe_stored();
    b.add_card(&id);
    assert_eq!(b.sync.sync_pictures().await.unwrap(), 1);
    assert_eq!(relay.take_log(), ["list", "get"]);
    assert_eq!(b.storage.read_file(&id).unwrap(), b"a drawing of a belt");
    assert_eq!(arrivals.try_recv().unwrap(), id, "the card is told");

    // Once everybody has it there is nothing left to ask, and later pictures need no list.
    for d in [&a, &b, &a, &b] {
        d.sync.sync_pictures().await.unwrap();
    }
    assert!(relay.take_log().is_empty());
    for n in 0..3u8 {
        a.add_picture(&[n; 10]);
    }
    a.sync.sync_pictures().await.unwrap();
    assert_eq!(relay.take_log(), ["put"; 3]);
}

#[tokio::test]
async fn a_picture_that_is_late_is_looked_for_again() {
    let (relay, url) = start_relay().await;
    let (a, b) = (device(&url), device(&url));

    // The card is there before the picture.
    let id = compute_file_id(&keys().file_key, b"late");
    b.add_card(&id);
    for _ in 0..20 {
        b.sync.sync_pictures().await.unwrap();
    }
    assert_eq!(relay.take_log(), ["list"], "no asking all the time");

    a.add_picture(b"late");
    a.sync.sync_pictures().await.unwrap();
    relay.take_log();
    tokio::time::sleep(std::time::Duration::from_millis(3100)).await;
    assert_eq!(b.sync.sync_pictures().await.unwrap(), 1);
    assert_eq!(relay.take_log(), ["list", "get"]);
}

#[tokio::test]
async fn a_swapped_or_damaged_picture_is_refused_once() {
    let (relay, url) = start_relay().await;
    let (a, b) = (device(&url), device(&url));
    let one = a.add_picture(b"one");
    let two = a.add_picture(b"two");
    a.sync.sync_pictures().await.unwrap();
    let swapped = relay.pictures.lock().unwrap()[&two].clone();
    relay.pictures.lock().unwrap().insert(one.clone(), swapped);
    relay.take_log();

    b.add_card(&one);
    b.add_card(&two);
    assert_eq!(b.sync.sync_pictures().await.unwrap(), 1);
    assert!(b.storage.has_file(&two) && !b.storage.has_file(&one));
    b.add_card(&two);
    b.sync.sync_pictures().await.unwrap();
    assert_eq!(relay.take_log(), ["list", "get", "get"]);
}

#[tokio::test]
async fn an_older_relay_is_reported_and_not_asked_again() {
    let url = serve(Router::new()).await;
    let a = device(&url);
    a.add_picture(b"stays here");
    a.sync.sync_pictures().await.unwrap();
    assert_eq!(a.problem().await, Some(PictureProblem::NoStorage));
}

#[tokio::test]
async fn a_full_relay_is_reported_until_there_is_room() {
    let (relay, url) = start_relay().await;
    let a = Arc::new(device(&url));
    *relay.refuse.lock().unwrap() = Some(StatusCode::INSUFFICIENT_STORAGE);
    a.add_picture(b"no room");
    for _ in 0..5 {
        a.sync.sync_pictures().await.unwrap();
    }
    assert_eq!(relay.take_log(), ["list", "put"]);
    assert_eq!(a.problem().await, Some(PictureProblem::Full));

    // "Sync now" doesn't wait.
    *relay.refuse.lock().unwrap() = None;
    let running = a.clone();
    tokio::spawn(async move { running.sync.run_picture_sync().await });
    a.sync.trigger_sync_with(None, MailboxCheck::Force).await.unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    assert_eq!(relay.pictures.lock().unwrap().len(), 1);
    assert_eq!(a.problem().await, None);
}
