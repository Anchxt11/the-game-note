//! Every mailbox request counts towards Cloudflare's free daily allowance. These tests run the
//! real sync code against an in-process fake mailbox and count what it receives.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::sse::{Event, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::StreamExt;
use milanote_core::crypto::SyncKeys;
use milanote_core::models::Board;
use milanote_core::{Database, MailboxCheck, SyncCoordinator};
use serde_json::{json, Value};
use tokio::sync::broadcast;

struct Fake {
    batches: Mutex<Vec<Value>>,
    log: Mutex<Vec<&'static str>>,
    limit_reached: AtomicBool,
    events: broadcast::Sender<usize>,
}

impl Fake {
    /// Records the request, and answers like Cloudflare does once the allowance is used up.
    fn request(&self, name: &'static str) -> Result<(), Response> {
        self.log.lock().unwrap().push(name);
        if self.limit_reached.load(Ordering::SeqCst) {
            let body = json!({ "error": "Exceeded allowed volume of requests in Durable Objects free tier" });
            return Err((StatusCode::INTERNAL_SERVER_ERROR, Json(body)).into_response());
        }
        Ok(())
    }

    fn take_log(&self) -> Vec<&'static str> {
        std::mem::take(&mut *self.log.lock().unwrap())
    }
}

#[derive(serde::Deserialize)]
struct After {
    after: usize,
}

async fn pull(State(f): State<Arc<Fake>>, Query(q): Query<After>) -> Response {
    if let Err(r) = f.request("pull") {
        return r;
    }
    let all = f.batches.lock().unwrap();
    let batches: Vec<_> = all.iter().skip(q.after).cloned().collect();
    Json(json!({ "batches": batches, "latest_seq": all.len(), "has_more": false })).into_response()
}

async fn push(State(f): State<Arc<Fake>>, Json(body): Json<Value>) -> Response {
    if let Err(r) = f.request("push") {
        return r;
    }
    let mut all = f.batches.lock().unwrap();
    let seq = all.len() + 1;
    all.push(json!({
        "seq": seq, "device_id": body["device_id"], "created_at": 0, "size": 0, "envelope": body["envelope"],
    }));
    let _ = f.events.send(seq);
    Json(json!({ "seq": seq })).into_response()
}

async fn ack(State(f): State<Arc<Fake>>) -> Response {
    f.request("ack").err().unwrap_or_else(|| Json(json!({ "ok": true })).into_response())
}

async fn events(State(f): State<Arc<Fake>>) -> Response {
    if let Err(r) = f.request("events") {
        return r;
    }
    let rx = f.events.subscribe();
    let stream = futures_util::stream::unfold(rx, |mut rx| async move {
        let seq = rx.recv().await.ok()?;
        Some((Ok::<_, std::convert::Infallible>(Event::default().data(json!({ "seq": seq }).to_string())), rx))
    });
    Sse::new(stream.boxed()).into_response()
}

async fn start_fake() -> (Arc<Fake>, String) {
    let fake = Arc::new(Fake {
        batches: Mutex::default(),
        log: Mutex::default(),
        limit_reached: AtomicBool::new(false),
        events: broadcast::channel(64).0,
    });
    let app = Router::new()
        .route("/mailbox/changes", get(pull).post(push))
        .route("/mailbox/ack", post(ack))
        .route("/mailbox/events", get(events))
        .with_state(fake.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (fake, url)
}

fn device(url: &str) -> (Arc<Database>, Arc<SyncCoordinator>) {
    let db = Arc::new(Database::open_in_memory().unwrap());
    let keys = Arc::new(SyncKeys::derive_from_secret(&[7u8; 32]));
    let coordinator = SyncCoordinator::with_mailbox(db.clone(), vec![], Some(keys), None, Some(url.to_string()));
    (db, Arc::new(coordinator))
}

fn add_board(db: &Database, title: &str) {
    let now = chrono::Utc::now();
    db.create_board(&Board {
        id: uuid::Uuid::new_v4(),
        parent_board_id: None,
        title: title.to_string(),
        color_theme: None,
        created_at: now,
        updated_at: now,
    })
    .unwrap();
}

fn titles(db: &Database) -> Vec<String> {
    db.list_boards(None).unwrap().into_iter().map(|b| b.title).collect()
}

#[tokio::test]
async fn idle_background_ticks_make_one_request() {
    let (fake, url) = start_fake().await;
    let (_db, device) = device(&url);

    for _ in 0..100 {
        device.trigger_sync(None).await.unwrap();
    }
    assert_eq!(fake.take_log(), ["pull"]);

    // Focusing the app right after a check doesn't repeat it; "Sync now" always does.
    device.trigger_sync_with(None, MailboxCheck::Refresh).await.unwrap();
    assert!(fake.take_log().is_empty());
    device.trigger_sync_with(None, MailboxCheck::Force).await.unwrap();
    assert_eq!(fake.take_log(), ["pull"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn an_edit_reaches_the_other_device_through_live_events() {
    let (fake, url) = start_fake().await;
    let (db_a, a) = device(&url);
    let (db_b, b) = device(&url);
    for c in [a.clone(), b.clone()] {
        tokio::spawn(async move { c.run_mailbox_listener(|| {}).await });
    }
    tokio::time::sleep(Duration::from_millis(500)).await;
    fake.take_log();

    add_board(&db_a, "From A");
    a.fast_push_pending_changes().await;
    tokio::time::sleep(Duration::from_millis(500)).await;

    assert!(titles(&db_b).contains(&"From A".to_string()));
    // One upload by A and one download by B: A doesn't fetch its own batch back.
    let log = fake.take_log();
    assert_eq!(log.iter().filter(|r| **r == "push").count(), 1, "{log:?}");
    assert_eq!(log.iter().filter(|r| **r == "pull").count(), 1, "{log:?}");

    // Edits right after an upload go out together once the 2-second gap is over, by themselves.
    for title in ["Second", "Third", "Fourth"] {
        add_board(&db_a, title);
        let a = a.clone();
        tokio::spawn(async move { a.fast_push_pending_changes().await });
    }
    tokio::time::sleep(Duration::from_millis(2300)).await;
    assert!(titles(&db_b).contains(&"Fourth".to_string()));
    let log = fake.take_log();
    assert_eq!(log.iter().filter(|r| **r == "push").count(), 1, "{log:?}");
}

#[tokio::test]
async fn daily_limit_stops_requests_and_keeps_changes() {
    let (fake, url) = start_fake().await;
    let (db, device) = device(&url);
    fake.limit_reached.store(true, Ordering::SeqCst);
    add_board(&db, "Made while over the limit");

    for _ in 0..50 {
        device.trigger_sync(None).await.unwrap();
        device.fast_push_pending_changes().await;
    }
    assert_eq!(fake.take_log().len(), 1);
    let reset = device.get_status().await.unwrap().cloud_limit_reset_at.expect("limit is reported");
    assert_eq!(reset % 86_400_000, 0, "resumes at 00:00 UTC");

    // Once the allowance is back, "Sync now" uploads what was made in the meantime.
    fake.limit_reached.store(false, Ordering::SeqCst);
    device.trigger_sync_with(None, MailboxCheck::Force).await.unwrap();
    assert_eq!(fake.batches.lock().unwrap().len(), 1);
    let status = device.get_status().await.unwrap();
    assert!(status.cloud_limit_reset_at.is_none() && status.last_error.is_none());
}

#[tokio::test]
async fn a_reset_mailbox_is_refilled() {
    let (fake, url) = start_fake().await;
    let (db, device) = device(&url);
    add_board(&db, "Kept");
    device.trigger_sync_with(None, MailboxCheck::Force).await.unwrap();

    fake.batches.lock().unwrap().clear();
    device.trigger_sync_with(None, MailboxCheck::Force).await.unwrap();
    assert_eq!(fake.batches.lock().unwrap().len(), 1, "local changes are uploaded again");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_paused_app_makes_no_requests_and_catches_up_on_resume() {
    let (fake, url) = start_fake().await;
    let (db_a, a) = device(&url);
    let (db_b, b) = device(&url);
    let listening = b.clone();
    tokio::spawn(async move { listening.run_mailbox_listener(|| {}).await });
    tokio::time::sleep(Duration::from_millis(500)).await;

    // In the background on Android: the live stream closes too, so nothing is fetched.
    b.pause().await;
    tokio::time::sleep(Duration::from_millis(2500)).await;
    fake.take_log();
    add_board(&db_a, "Made while B was away");
    a.trigger_sync_with(None, MailboxCheck::Force).await.unwrap();
    fake.take_log();
    b.trigger_sync_with(None, MailboxCheck::Force).await.unwrap();
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(fake.take_log().is_empty());
    assert!(!titles(&db_b).contains(&"Made while B was away".to_string()));

    b.resume().await;
    b.trigger_sync_with(None, MailboxCheck::Force).await.unwrap();
    assert!(titles(&db_b).contains(&"Made while B was away".to_string()));
}
