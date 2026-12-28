//! Pictures over the cloud relay.
//!
//! Changes to cards and entries only carry a picture's id. The picture itself is encrypted, kept
//! by the relay in Cloudflare R2, and fetched once by each device. These requests count towards
//! Cloudflare's daily allowance too, so the relay is asked only when a picture is missing on
//! either side: one request for the list of what it has, then one per picture.

use std::collections::HashSet;
use std::sync::Mutex as StdMutex;

use futures_util::stream::{self, StreamExt};
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;

use crate::crypto::{compute_file_id, SyncKeys};
use crate::db::Database;
use crate::error::Result;
use crate::storage::{is_valid_file_id, FileStorage};
use crate::sync::coordinator::next_daily_reset_ms;
use crate::transport::mailbox::MailboxClient;
use crate::transport::TransportError;

/// The largest picture that is synced, the same as over Wi-Fi.
pub const MAX_PICTURE_BYTES: usize = 25 * 1024 * 1024;
const DOWNLOADS_AT_ONCE: usize = 3;

/// A card arrives before its picture does, so the first look for a missing picture is repeated
/// soon and later ones less and less often: its owner may be offline for days.
const FIRST_LOOK_AGAIN_MS: i64 = 3 * 1000;
const LAST_LOOK_AGAIN_MS: i64 = 10 * 60 * 1000;
/// Wait after a connection problem, doubled up to the maximum.
const FIRST_RETRY_MS: i64 = 4 * 1000;
const LAST_RETRY_MS: i64 = 5 * 60 * 1000;
/// Wait when only the relay's owner can change something.
const OWNER_RETRY_MS: i64 = 30 * 60 * 1000;

/// Why pictures don't travel through the relay right now.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PictureProblem {
    /// The relay is an older version, or has no picture storage.
    NoStorage,
    /// The relay's picture storage is full.
    Full,
    /// A picture on this board is over the size limit.
    TooLarge,
}

#[derive(Default)]
struct State {
    /// The relay and board the rest is about.
    relay: Option<(String, String)>,
    on_relay: HashSet<String>,
    listed: bool,
    /// Pictures neither this device nor the relay has.
    waiting: HashSet<String>,
    look_gap: i64,
    look_at: i64,
    /// Pictures that can't be sent or arrived damaged. Not tried again until the board is reopened.
    skipped: HashSet<String>,
    too_large: bool,
    failures: u32,
    retry_at: i64,
    seen_db_version: Option<i64>,
}

#[derive(Default)]
pub struct PictureSync {
    state: Mutex<State>,
    problem: StdMutex<Option<PictureProblem>>,
}

impl PictureSync {
    pub fn problem(&self) -> Option<PictureProblem> {
        *self.problem.lock().unwrap()
    }

    fn set_problem(&self, problem: Option<PictureProblem>) {
        *self.problem.lock().unwrap() = problem;
    }

    /// Ends all waiting, for when the user asks for a sync.
    pub async fn try_again_now(&self) {
        let mut st = self.state.lock().await;
        st.retry_at = 0;
        st.look_at = 0;
        st.failures = 0;
        st.seen_db_version = None;
    }

    /// Fetches the pictures this device lacks and uploads the ones the relay lacks. Makes no
    /// request when there are none. Returns how many arrived.
    pub async fn sync(&self, db: &Database, storage: &FileStorage, client: &MailboxClient, keys: &SyncKeys) -> Result<usize> {
        let mut st = self.state.lock().await;
        let relay = Some((client.base_url().to_string(), keys.mailbox_token_hex()));
        if st.relay != relay {
            *st = State { relay, ..State::default() };
            self.set_problem(None);
        }

        let now = chrono::Utc::now().timestamp_millis();
        if now < st.retry_at {
            return Ok(0);
        }
        // Looking through all cards is only worth it after a change or a wait.
        let db_version = db.get_db_version()?;
        let wait_is_over = st.retry_at > 0 || (!st.waiting.is_empty() && now >= st.look_at);
        if st.seen_db_version == Some(db_version) && !wait_is_over {
            return Ok(0);
        }
        st.retry_at = 0;

        // One upload per round, so that sending many pictures doesn't hold up arriving ones.
        let mut arrived = 0;
        let result = loop {
            match self.round(&mut st, db, storage, client, keys, &mut arrived).await {
                Ok(true) => {}
                Ok(false) => break Ok(()),
                Err(e) => break Err(e),
            }
        };
        match result {
            Ok(()) => {
                st.seen_db_version = Some(db_version);
                st.failures = 0;
            }
            Err(e) => {
                let now = chrono::Utc::now().timestamp_millis();
                st.retry_at = match e {
                    TransportError::NoPictureStorage => {
                        self.set_problem(Some(PictureProblem::NoStorage));
                        now + OWNER_RETRY_MS
                    }
                    TransportError::PictureStorageFull => {
                        self.set_problem(Some(PictureProblem::Full));
                        now + OWNER_RETRY_MS
                    }
                    TransportError::DailyLimitReached => next_daily_reset_ms(now),
                    e => {
                        log::debug!("Could not sync pictures: {}", e);
                        st.failures += 1;
                        now + (FIRST_RETRY_MS << (st.failures - 1).min(10)).min(LAST_RETRY_MS)
                    }
                };
            }
        }
        Ok(arrived)
    }

    /// Downloads what is available and uploads one picture. Returns whether there are more to upload.
    async fn round(
        &self,
        st: &mut State,
        db: &Database,
        storage: &FileStorage,
        client: &MailboxClient,
        keys: &SyncKeys,
        arrived: &mut usize,
    ) -> std::result::Result<bool, TransportError> {
        let now = chrono::Utc::now().timestamp_millis();
        let (here, missing): (Vec<String>, Vec<String>) =
            referenced_file_ids(db).into_iter().filter(|id| !st.skipped.contains(id)).partition(|id| storage.has_file(id));

        let unknown: HashSet<String> = missing.iter().filter(|id| !st.on_relay.contains(*id)).cloned().collect();
        let newly_missing = !unknown.is_subset(&st.waiting);
        let first_look = !st.listed && !(here.is_empty() && missing.is_empty());
        if first_look || newly_missing || (!unknown.is_empty() && now >= st.look_at) {
            st.on_relay = client.list_pictures().await?;
            st.listed = true;
            st.look_gap = if newly_missing { FIRST_LOOK_AGAIN_MS } else { (st.look_gap * 2).clamp(FIRST_LOOK_AGAIN_MS, LAST_LOOK_AGAIN_MS) };
            st.look_at = now + st.look_gap;
        }
        st.waiting = unknown.into_iter().filter(|id| !st.on_relay.contains(id)).collect();

        // Downloads come first: somebody may be looking at the gap.
        let wanted: Vec<String> = missing.into_iter().filter(|id| st.on_relay.contains(id)).collect();
        let mut downloads = stream::iter(wanted)
            .map(|id| async move {
                let result = client.get_picture(&id).await;
                (id, result)
            })
            .buffer_unordered(DOWNLOADS_AT_ONCE);
        while let Some((id, result)) = downloads.next().await {
            match result {
                Ok(bytes) if compute_file_id(&keys.file_key, &bytes) == id => {
                    storage.store_file(&id, &bytes).map_err(|e| TransportError::Other(e.to_string()))?;
                    *arrived += 1;
                }
                Ok(_) | Err(TransportError::Corrupt(_)) => {
                    log::warn!("Picture {} arrived damaged", id);
                    st.skipped.insert(id);
                }
                Err(e) => {
                    // It may be gone, so the next try asks for the list again.
                    st.on_relay.remove(&id);
                    return Err(e);
                }
            }
        }
        drop(downloads);

        let mut to_send = here.into_iter().filter(|id| !st.on_relay.contains(id));
        if let Some(id) = to_send.next() {
            match storage.read_file(&id) {
                Ok(bytes) if bytes.len() <= MAX_PICTURE_BYTES => {
                    client.put_picture(&id, &bytes).await?;
                    st.on_relay.insert(id);
                }
                Ok(_) => {
                    st.too_large = true;
                    st.skipped.insert(id);
                }
                Err(e) => {
                    log::warn!("Could not read picture {}: {}", id, e);
                    st.skipped.insert(id);
                }
            }
            return Ok(true);
        }

        self.set_problem(st.too_large.then_some(PictureProblem::TooLarge));
        Ok(false)
    }
}

/// Ids of all pictures that cards and wiki entries use.
pub fn referenced_file_ids(db: &Database) -> HashSet<String> {
    let conn = db.conn();
    let mut ids: HashSet<String> = crate::wiki::referenced_file_ids(&conn).into_iter().collect();
    if let Ok(mut stmt) = conn.prepare("SELECT content FROM elements WHERE content LIKE '%\"file_id\"%'") {
        if let Ok(rows) = stmt.query_map([], |row| row.get::<_, String>(0)) {
            for content in rows.flatten() {
                let Ok(json) = serde_json::from_str::<serde_json::Value>(&content) else { continue };
                if let Some(id) = json.get("file_id").and_then(|v| v.as_str()).filter(|id| is_valid_file_id(id)) {
                    ids.insert(id.to_string());
                }
            }
        }
    }
    ids
}
