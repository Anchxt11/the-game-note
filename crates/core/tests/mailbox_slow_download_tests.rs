//! Joining a large board over a slow or unsteady connection has to finish eventually.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::body::{Body, Bytes};
use axum::extract::{Query, State};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use milanote_core::crypto::SyncKeys;
use milanote_core::{Database, MailboxCheck, SyncCoordinator};
use serde_json::{json, Value};

const BATCHES: u64 = 120;

#[derive(Default)]
struct Relay {
    /// Seconds a page takes to arrive.
    page_secs: u64,
    /// Breaks off the download of this many pages after the first one.
    breaks: Mutex<u32>,
    asked_after: Mutex<Vec<u64>>,
}

#[derive(serde::Deserialize)]
struct Page {
    after: u64,
    limit: u64,
}

async fn pull(State(relay): State<Arc<Relay>>, Query(q): Query<Page>) -> Response {
    relay.asked_after.lock().unwrap().push(q.after);
    let last = (q.after + q.limit).min(BATCHES);
    // Undecryptable batches are skipped, which is all this needs.
    let batches: Vec<Value> = (q.after + 1..=last)
        .map(|seq| {
            json!({ "seq": seq, "device_id": "other", "created_at": 0, "size": 0, "envelope": {
                "protocol_version": 1, "schema_version": 1, "sender_site_id": "other", "kind": "changes",
                "key_id": 1, "nonce": "A".repeat(32), "payload": "AAAA",
            }})
        })
        .collect();
    let body = json!({ "batches": batches, "latest_seq": BATCHES, "has_more": last < BATCHES });

    let breaks = {
        let mut left = relay.breaks.lock().unwrap();
        let now = q.after > 0 && *left > 0;
        *left -= now as u32;
        now
    };
    if !breaks && relay.page_secs == 0 {
        return Json(body).into_response();
    }
    let bytes = body.to_string().into_bytes();
    let parts: Vec<Bytes> = bytes.chunks(bytes.len() / 12 + 1).map(Bytes::copy_from_slice).collect();
    let pause = Duration::from_millis(relay.page_secs * 1000 / parts.len() as u64);
    let stream = futures_util::stream::unfold(0, move |i| {
        let part = parts.get(i).cloned();
        async move {
            tokio::time::sleep(pause).await;
            if breaks && i == 3 {
                return Some((Err(std::io::Error::other("connection lost")), i + 1));
            }
            Some((Ok(part?), i + 1))
        }
    });
    Body::from_stream(stream).into_response()
}

async fn join(relay: Relay) -> (Arc<Relay>, SyncCoordinator) {
    let relay = Arc::new(relay);
    let app = Router::new().route("/mailbox/changes", get(pull)).with_state(relay.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let db = Arc::new(Database::open_in_memory().unwrap());
    let keys = Arc::new(SyncKeys::derive_from_secret(&[7u8; 32]));
    (relay, SyncCoordinator::with_mailbox(db, vec![], Some(keys), None, Some(url)))
}

#[tokio::test]
async fn a_slow_download_is_not_cut_off_while_data_arrives() {
    let (_, device) = join(Relay { page_secs: 12, ..Default::default() }).await;
    let stats = device.sync_mailbox_cycle(MailboxCheck::Force).await.unwrap();
    assert_eq!(stats.pull_seq, BATCHES);
}

#[tokio::test]
async fn a_broken_download_continues_where_it_stopped() {
    let (relay, device) = join(Relay { breaks: Mutex::new(1), ..Default::default() }).await;
    let error = device.sync_mailbox_cycle(MailboxCheck::Force).await.unwrap_err().to_string();
    assert!(error.contains("Peer unreachable"), "{error}");
    let stats = device.sync_mailbox_cycle(MailboxCheck::Force).await.unwrap();
    assert_eq!(stats.pull_seq, BATCHES);
    assert_eq!(*relay.asked_after.lock().unwrap(), [0, 50, 50, 100], "arrived pages are not fetched again");
}
