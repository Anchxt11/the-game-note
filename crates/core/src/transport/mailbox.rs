use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;
use base64::prelude::*;
use futures_util::stream::{BoxStream, StreamExt};
use serde::{Deserialize, Serialize};

use crate::crypto::{
    compute_aad, decrypt_payload, encrypt_payload, SyncKeys, XCHACHA20_NONCE_SIZE,
};
use crate::db::Database;
use crate::error::{AppError, Result};
use crate::sync::cursors::{self, CursorDirection};
use crate::sync::protocol::{
    compress_payload, decompress_payload, SyncEnvelope, WireChange, WireChangesetPayload,
    MAX_DECOMPRESSED_PAYLOAD_BYTES,
};
use crate::sync::{apply_changes_conn, get_paged_changes, CrChange, CrValue, CURRENT_SCHEMA_VERSION, PROTOCOL_VERSION};
use crate::transport::{ChangeBatch, TransportError};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MailboxBatchItem {
    pub seq: u64,
    pub device_id: String,
    pub created_at: i64,
    pub size: usize,
    pub envelope: SyncEnvelope,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct PostChangesRequest {
    device_id: String,
    envelope: SyncEnvelope,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct PostChangesResponse {
    seq: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct GetChangesResponse {
    batches: Vec<MailboxBatchItem>,
    latest_seq: u64,
    has_more: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct AckRequest {
    device_id: String,
    seq: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MailboxHealth {
    pub status: String,
    pub latest_seq: u64,
    pub devices_count: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct MailboxSyncStats {
    pub rows_pulled: usize,
    pub rows_pushed: usize,
    pub pull_seq: u64,
    pub push_db_version: i64,
}

/// Recognises Cloudflare's "free daily allowance used up" replies: Durable Objects answer with an
/// "Exceeded allowed ... free tier" message, Workers with error 1027.
fn is_daily_limit_error(status: u16, body: &str) -> bool {
    let body = body.to_ascii_lowercase();
    (body.contains("exceeded allowed") && body.contains("free tier"))
        || (matches!(status, 429 | 503) && body.contains("1027"))
}

fn to_app_error(e: TransportError) -> AppError {
    match e {
        TransportError::DailyLimitReached => AppError::CloudLimitReached,
        other => AppError::InvalidOperation(other.to_string()),
    }
}

/// What the mailbox announces to connected devices.
#[derive(Debug, Clone)]
pub enum MailboxEvent {
    /// A new batch of changes, by its seq.
    Batch(u64),
    Presence(SyncEnvelope),
}

/// One page of a mailbox pull.
struct PulledPage {
    changes: Vec<CrChange>,
    /// Highest batch seq in this page (or the requested cursor when the page is empty).
    max_seq: u64,
    /// Highest batch seq the mailbox holds. Lower than our cursor means the mailbox was reset.
    latest_seq: u64,
    has_more: bool,
}

/// Includes DNS and TLS, which take several round trips on a slow connection.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// A download is given up when nothing arrives for this long, however long it takes in total.
const DOWNLOAD_STALL_TIMEOUT: Duration = Duration::from_secs(30);
/// An upload can be a batch of a megabyte or more.
const UPLOAD_TIMEOUT: Duration = Duration::from_secs(120);
/// Enough for the largest picture at about 0.4 Mbit/s.
const PICTURE_UPLOAD_TIMEOUT: Duration = Duration::from_secs(600);

/// Zero-knowledge client communicating with the Cloudflare Worker + SQLite Durable Object mailbox.
/// Payloads are always encrypted end-to-end with XChaCha20-Poly1305 before uploading.
pub struct MailboxClient {
    base_url: String,
    device_id: String,
    mailbox_token: String,
    sync_keys: Arc<SyncKeys>,
    client: reqwest::Client,
    /// For downloads. A page can be large, so it may take as long as it needs while data arrives.
    download_client: reqwest::Client,
}

impl MailboxClient {
    pub fn new(base_url: String, device_id: String, sync_keys: Arc<SyncKeys>) -> Self {
        let mailbox_token = sync_keys.mailbox_token_hex();
        let client = reqwest::Client::builder()
            .connect_timeout(CONNECT_TIMEOUT)
            .timeout(Duration::from_millis(10000))
            .build()
            .unwrap_or_default();
        let download_client = reqwest::Client::builder()
            .connect_timeout(CONNECT_TIMEOUT)
            .read_timeout(DOWNLOAD_STALL_TIMEOUT)
            .build()
            .unwrap_or_default();

        Self {
            base_url: base_url.trim_end_matches('/').to_string(),
            device_id,
            mailbox_token,
            sync_keys,
            client,
            download_client,
        }
    }

    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    pub fn device_id(&self) -> &str {
        &self.device_id
    }

    fn map_reqwest_error(&self, e: reqwest::Error) -> TransportError {
        if e.is_connect() || e.is_timeout() {
            TransportError::Unreachable(e.to_string())
        } else {
            TransportError::Other(e.to_string())
        }
    }

    fn map_status_error(&self, status: reqwest::StatusCode, text: &str) -> TransportError {
        if is_daily_limit_error(status.as_u16(), text) {
            return TransportError::DailyLimitReached;
        }
        match status.as_u16() {
            401 => TransportError::Unauthorized(text.to_string()),
            409 => TransportError::SchemaMismatch(text.to_string()),
            413 => TransportError::PayloadTooLarge(text.to_string()),
            422 => TransportError::Corrupt(text.to_string()),
            426 => TransportError::ProtocolMismatch(text.to_string()),
            429 => TransportError::RateLimited {
                retry_after_secs: 5,
            },
            _ => TransportError::Other(format!("HTTP {}: {}", status, text)),
        }
    }

    /// Checks the health and connection of the Cloudflare Worker mailbox.
    pub async fn health(&self) -> std::result::Result<MailboxHealth, TransportError> {
        let url = format!("{}/mailbox/health", self.base_url);
        let resp = self
            .client
            .get(&url)
            .bearer_auth(&self.mailbox_token)
            .send()
            .await
            .map_err(|e| self.map_reqwest_error(e))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            return Err(self.map_status_error(status, &body));
        }

        let health: MailboxHealth = resp
            .json()
            .await
            .map_err(|e| TransportError::Corrupt(format!("Invalid health response: {}", e)))?;

        Ok(health)
    }

    /// Encrypts and pushes a batch of changes to the mailbox.
    pub async fn push(&self, batch: &ChangeBatch) -> std::result::Result<u64, TransportError> {
        let url = format!("{}/mailbox/changes", self.base_url);

        let wire_changes: Vec<WireChange> = batch
            .changes
            .iter()
            .cloned()
            .map(WireChange::from)
            .collect();

        let payload = WireChangesetPayload {
            changes: wire_changes,
            next_cursor: 0,
            has_more: false,
            server_db_version: 0,
        };

        let json_bytes = serde_json::to_vec(&payload)
            .map_err(|e| TransportError::Other(e.to_string()))?;
        let compressed = compress_payload(&json_bytes)
            .map_err(|e| TransportError::Other(e.to_string()))?;
        let aad = compute_aad(batch.protocol_version, &batch.sender_site_id, "changes", 1);
        let (ciphertext, nonce) = encrypt_payload(&self.sync_keys.enc_key, &compressed, &aad)
            .map_err(|e| TransportError::Other(e.to_string()))?;

        let envelope = SyncEnvelope {
            protocol_version: batch.protocol_version,
            schema_version: batch.schema_version,
            sender_site_id: batch.sender_site_id.clone(),
            kind: "changes".to_string(),
            key_id: 1,
            nonce: BASE64_STANDARD.encode(nonce),
            payload: BASE64_STANDARD.encode(ciphertext),
        };

        let req = PostChangesRequest {
            device_id: self.device_id.clone(),
            envelope,
        };

        let resp = self
            .client
            .post(&url)
            .bearer_auth(&self.mailbox_token)
            .timeout(UPLOAD_TIMEOUT)
            .json(&req)
            .send()
            .await
            .map_err(|e| self.map_reqwest_error(e))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            return Err(self.map_status_error(status, &body));
        }

        let post_resp: PostChangesResponse = resp
            .json()
            .await
            .map_err(|e| TransportError::Corrupt(format!("Invalid post response: {}", e)))?;

        Ok(post_resp.seq)
    }

    /// Pulls encrypted batches from the mailbox, filtering self-authored batches and decrypting foreign ones.
    pub async fn pull(
        &self,
        after_seq: u64,
        limit: u32,
    ) -> std::result::Result<(Vec<CrChange>, u64, bool), TransportError> {
        let page = self.pull_page(after_seq, limit).await?;
        Ok((page.changes, page.max_seq, page.has_more))
    }

    async fn pull_page(
        &self,
        after_seq: u64,
        limit: u32,
    ) -> std::result::Result<PulledPage, TransportError> {
        let url = format!("{}/mailbox/changes", self.base_url);
        let resp = self
            .download_client
            .get(&url)
            .bearer_auth(&self.mailbox_token)
            .query(&[("after", after_seq.to_string()), ("limit", limit.to_string())])
            .send()
            .await
            .map_err(|e| self.map_reqwest_error(e))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            return Err(self.map_status_error(status, &body));
        }

        // A download that breaks off is a connection problem, not a damaged board.
        let body = resp
            .bytes()
            .await
            .map_err(|e| TransportError::Unreachable(format!("The download broke off: {}", e)))?;
        let changes_resp: GetChangesResponse = serde_json::from_slice(&body)
            .map_err(|e| TransportError::Corrupt(format!("Invalid pull response: {}", e)))?;

        let mut all_changes = Vec::new();
        let mut max_seq = after_seq;

        for item in changes_resp.batches {
            if item.seq > max_seq {
                max_seq = item.seq;
            }

            // Skip self-authored batches
            if item.device_id == self.device_id {
                continue;
            }

            // Decrypt foreign envelope
            let env = item.envelope;
            let nonce_bytes = BASE64_STANDARD
                .decode(&env.nonce)
                .map_err(|e| TransportError::Corrupt(format!("Invalid base64 nonce: {}", e)))?;
            let ciphertext = BASE64_STANDARD
                .decode(&env.payload)
                .map_err(|e| TransportError::Corrupt(format!("Invalid base64 payload: {}", e)))?;
            let aad = compute_aad(env.protocol_version, &env.sender_site_id, &env.kind, env.key_id);
            let nonce_arr: [u8; XCHACHA20_NONCE_SIZE] = nonce_bytes
                .try_into()
                .map_err(|_| TransportError::Corrupt("Nonce must be 24 bytes".to_string()))?;

            let decrypted = match decrypt_payload(&self.sync_keys.enc_key, &ciphertext, &nonce_arr, &aad) {
                Ok(d) => d,
                Err(e) => {
                    log::warn!("Skipping foreign batch seq {} due to decryption error: {}", item.seq, e);
                    continue;
                }
            };
            let decompressed = match decompress_payload(&decrypted, MAX_DECOMPRESSED_PAYLOAD_BYTES) {
                Ok(d) => d,
                Err(e) => {
                    log::warn!("Skipping batch seq {} due to decompression error: {}", item.seq, e);
                    continue;
                }
            };
            let payload: WireChangesetPayload = match serde_json::from_slice(&decompressed) {
                Ok(p) => p,
                Err(e) => {
                    log::warn!("Skipping batch seq {} due to JSON parsing error: {}", item.seq, e);
                    continue;
                }
            };

            for wc in payload.changes {
                if let Ok(cc) = CrChange::try_from(wc) {
                    all_changes.push(cc);
                }
            }
        }

        Ok(PulledPage {
            changes: all_changes,
            max_seq,
            latest_seq: changes_resp.latest_seq,
            has_more: changes_resp.has_more,
        })
    }

    /// Acknowledges processed sequence number to allow mailbox storage compaction.
    pub async fn ack(&self, seq: u64) -> std::result::Result<(), TransportError> {
        let url = format!("{}/mailbox/ack", self.base_url);
        let req = AckRequest {
            device_id: self.device_id.clone(),
            seq,
        };

        let resp = self
            .client
            .post(&url)
            .bearer_auth(&self.mailbox_token)
            .json(&req)
            .send()
            .await
            .map_err(|e| self.map_reqwest_error(e))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            return Err(self.map_status_error(status, &body));
        }

        Ok(())
    }

    /// Has the relay pass a presence note to everybody who is connected. It isn't stored.
    /// Returns false when the relay is an older version that can't do this.
    pub async fn send_presence(&self, envelope: &SyncEnvelope) -> std::result::Result<bool, TransportError> {
        let resp = self
            .client
            .post(format!("{}/mailbox/presence", self.base_url))
            .bearer_auth(&self.mailbox_token)
            .json(&serde_json::json!({ "envelope": envelope }))
            .send()
            .await
            .map_err(|e| self.map_reqwest_error(e))?;
        let status = resp.status();
        if status == reqwest::StatusCode::NOT_FOUND {
            return Ok(false);
        }
        if !status.is_success() {
            let body = resp.text().await.unwrap_or_default();
            return Err(self.map_status_error(status, &body));
        }
        Ok(true)
    }

    /// Ids of all pictures of this board that the relay has.
    pub async fn list_pictures(&self) -> std::result::Result<HashSet<String>, TransportError> {
        #[derive(Deserialize)]
        struct Pictures {
            ids: HashSet<String>,
        }
        let resp = self
            .download_client
            .get(format!("{}/mailbox/pictures", self.base_url))
            .bearer_auth(&self.mailbox_token)
            .send()
            .await
            .map_err(|e| self.map_reqwest_error(e))?;
        // Relays from before pictures don't know the address.
        if resp.status() == reqwest::StatusCode::NOT_FOUND {
            return Err(TransportError::NoPictureStorage);
        }
        let resp = self.check_picture_response(resp).await?;
        let pictures: Pictures = resp
            .json()
            .await
            .map_err(|e| TransportError::Other(format!("Invalid list of pictures: {}", e)))?;
        Ok(pictures.ids)
    }

    /// Encrypts and uploads a picture.
    pub async fn put_picture(&self, id: &str, bytes: &[u8]) -> std::result::Result<(), TransportError> {
        let (ciphertext, nonce) = encrypt_payload(&self.sync_keys.enc_key, bytes, &picture_aad(id))
            .map_err(|e| TransportError::Other(e.to_string()))?;
        let resp = self
            .client
            .put(format!("{}/mailbox/pictures/{}", self.base_url, id))
            .bearer_auth(&self.mailbox_token)
            .timeout(PICTURE_UPLOAD_TIMEOUT)
            .body([nonce.as_slice(), &ciphertext].concat())
            .send()
            .await
            .map_err(|e| self.map_reqwest_error(e))?;
        self.check_picture_response(resp).await.map(|_| ())
    }

    /// Downloads and decrypts a picture. `Corrupt` when it isn't what was uploaded under this id.
    pub async fn get_picture(&self, id: &str) -> std::result::Result<Vec<u8>, TransportError> {
        let resp = self
            .download_client
            .get(format!("{}/mailbox/pictures/{}", self.base_url, id))
            .bearer_auth(&self.mailbox_token)
            .send()
            .await
            .map_err(|e| self.map_reqwest_error(e))?;
        let resp = self.check_picture_response(resp).await?;
        let body = resp
            .bytes()
            .await
            .map_err(|e| TransportError::Unreachable(format!("The download broke off: {}", e)))?;
        let (nonce, ciphertext) = body
            .split_first_chunk::<XCHACHA20_NONCE_SIZE>()
            .ok_or_else(|| TransportError::Corrupt("The picture is too short".to_string()))?;
        decrypt_payload(&self.sync_keys.enc_key, ciphertext, nonce, &picture_aad(id))
            .map_err(|e| TransportError::Corrupt(e.to_string()))
    }

    async fn check_picture_response(&self, resp: reqwest::Response) -> std::result::Result<reqwest::Response, TransportError> {
        let status = resp.status();
        match status.as_u16() {
            501 => Err(TransportError::NoPictureStorage),
            507 => Err(TransportError::PictureStorageFull),
            _ if status.is_success() => Ok(resp),
            _ => {
                let body = resp.text().await.unwrap_or_default();
                Err(self.map_status_error(status, &body))
            }
        }
    }

    /// Opens the live event stream (`/mailbox/events`) and yields new batches and presence notes.
    /// The stream ends when the connection drops. It never reconnects by itself, so that the caller
    /// controls how often a new (billed) request is made.
    pub async fn connect_events(
        &self,
    ) -> std::result::Result<BoxStream<'static, MailboxEvent>, TransportError> {
        let url = format!("{}/mailbox/events", self.base_url);
        // No overall timeout: the response body stays open for as long as the app runs.
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_millis(3000))
            .build()
            .unwrap_or_default();

        let request = client.get(&url).bearer_auth(&self.mailbox_token).send();
        let resp = tokio::time::timeout(Duration::from_secs(15), request)
            .await
            .map_err(|_| TransportError::Unreachable("Timed out opening live events".to_string()))?
            .map_err(|e| self.map_reqwest_error(e))?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            return Err(self.map_status_error(status, &body));
        }

        let state = (resp.bytes_stream(), Vec::<u8>::new());
        let stream = futures_util::stream::unfold(state, |(mut bytes, mut buffer)| async move {
            loop {
                while let Some(end) = buffer.windows(2).position(|w| w == b"\n\n") {
                    let block: Vec<u8> = buffer.drain(..end + 2).collect();
                    if let Some(event) = parse_event(&block) {
                        return Some((event, (bytes, buffer)));
                    }
                }
                // The mailbox pings every 15s, so 35s of silence means the connection is dead.
                match tokio::time::timeout(Duration::from_secs(35), bytes.next()).await {
                    Ok(Some(Ok(chunk))) => buffer.extend_from_slice(&chunk),
                    _ => return None,
                }
            }
        });

        Ok(Box::pin(stream))
    }
}

/// Ties an encrypted picture to its id, so the relay can't hand out one in place of another.
fn picture_aad(id: &str) -> Vec<u8> {
    compute_aad(PROTOCOL_VERSION, id, "picture", 1)
}

/// Tidies up a typed relay address: adds a missing `https://` and drops a trailing slash.
pub fn normalize_relay_url(url: &str) -> Result<String> {
    let url = url.trim().trim_end_matches('/');
    let url = if url.contains("://") { url.to_string() } else { format!("https://{}", url) };
    match reqwest::Url::parse(&url) {
        Ok(u) if matches!(u.scheme(), "http" | "https") && u.host_str().is_some_and(|h| h.contains('.') || h == "localhost") => Ok(url),
        _ => Err(AppError::InvalidOperation("That isn't a relay address. It looks like https://gamenote-mailbox.you.workers.dev".to_string())),
    }
}

/// Checks that a Game Note relay answers at `url`, before any board uses it. Doesn't create a mailbox.
pub async fn check_relay(url: &str) -> Result<()> {
    let url = normalize_relay_url(url)?;
    let fail = |m: &str| AppError::InvalidOperation(m.to_string());
    let client = reqwest::Client::builder().timeout(Duration::from_secs(10)).build().unwrap_or_default();
    let resp = client.get(format!("{}/health", url)).send().await.map_err(|_| fail("Nothing answered at that address"))?;
    let body: serde_json::Value = resp.json().await.unwrap_or_default();
    if body.get("service").and_then(|s| s.as_str()) != Some("gamenote-mailbox") {
        return Err(fail("Something answered, but it isn't a Game Note relay"));
    }
    Ok(())
}

/// Device name that stands for people who haven't joined yet. The relay deletes what every
/// device has fetched; this one never fetches, so what it still "needs" is kept.
const FUTURE_JOINERS: &str = "future-joiners";
/// Keeps an uploaded batch below what a relay can store in one row (2 MB).
const COPY_BATCH_BYTES: usize = 1_000_000;

/// Uploads the whole database and makes the relay keep it, along with everything after it, so
/// somebody who joins later gets the complete board. Without this they would only get recent
/// changes, because the relay deletes older ones. Returns the seq the copy starts at.
pub async fn upload_full_copy(db: &Database, client: &MailboxClient) -> Result<u64> {
    let keeper = MailboxClient::new(client.base_url.clone(), FUTURE_JOINERS.to_string(), client.sync_keys.clone());
    // Stops deletion while the copy is on its way.
    keeper.ack(0).await.map_err(to_app_error)?;

    let local_site_id_hex = hex::encode(db.get_site_id()?);
    let mut first_seq = None;
    let mut cursor = 0;
    loop {
        // Unlike the normal upload this includes what others wrote.
        let (changes, next_cursor, has_more) = {
            let conn = db.conn();
            get_paged_changes(&conn, cursor, 2000, None)?
        };
        for batch in split_by_size(changes, COPY_BATCH_BYTES) {
            let seq = client
                .push(&ChangeBatch {
                    changes: batch,
                    sender_site_id: local_site_id_hex.clone(),
                    protocol_version: PROTOCOL_VERSION,
                    schema_version: CURRENT_SCHEMA_VERSION,
                })
                .await
                .map_err(to_app_error)?;
            first_seq.get_or_insert(seq);
            step_over_own_batch(db, seq)?;
        }
        cursor = next_cursor;
        if !has_more {
            break;
        }
    }

    let first_seq = first_seq.ok_or_else(|| AppError::InvalidOperation("There is nothing to share yet".to_string()))?;
    keeper.ack(first_seq - 1).await.map_err(to_app_error)?;
    Ok(first_seq)
}

fn split_by_size(changes: Vec<CrChange>, max_bytes: usize) -> Vec<Vec<CrChange>> {
    let mut batches: Vec<Vec<CrChange>> = Vec::new();
    let mut size = 0;
    for change in changes {
        let bytes = 100 + change.pk.len() + match &change.val {
            CrValue::Text(t) => t.len(),
            CrValue::Blob(b) => b.len(),
            _ => 0,
        };
        if batches.is_empty() || size + bytes > max_bytes {
            batches.push(Vec::new());
            size = 0;
        }
        size += bytes;
        batches.last_mut().expect("just pushed").push(change);
    }
    batches
}

/// When our own batch directly follows what we already pulled there is nothing to fetch: step
/// over it instead of spending a request on downloading it again.
fn step_over_own_batch(db: &Database, seq: u64) -> Result<()> {
    let conn = db.conn();
    let pulled = cursors::get_cursor(&conn, "mailbox", CursorDirection::Pull)?;
    if seq as i64 == pulled + 1 {
        cursors::set_cursor(&conn, "mailbox", CursorDirection::Pull, seq as i64)?;
    }
    Ok(())
}

/// Reads `{"seq": N}` from an SSE event block. Comments (keepalive pings) give `None`.
fn parse_event(block: &[u8]) -> Option<MailboxEvent> {
    std::str::from_utf8(block)
        .ok()?
        .lines()
        .filter_map(|line| line.strip_prefix("data:"))
        .find_map(|data| {
            let mut event = serde_json::from_str::<serde_json::Value>(data.trim()).ok()?;
            if let Some(seq) = event.get("seq") {
                return seq.as_u64().map(MailboxEvent::Batch);
            }
            serde_json::from_value(event.get_mut("presence")?.take()).ok().map(MailboxEvent::Presence)
        })
}

/// Executes a complete, bidirectional sync cycle against the Cloudflare mailbox.
///
/// Every request counts towards Cloudflare's daily allowance: an idle cycle costs exactly one.
/// Acks only let the mailbox drop old batches, so they are left to the caller (`MailboxClient::ack`).
pub async fn sync_with_mailbox(
    db: &Database,
    client: &MailboxClient,
    batch_limit: u32,
) -> Result<MailboxSyncStats> {
    let mut stats = pull_from_mailbox(db, client, batch_limit).await?;
    let pushed = push_to_mailbox(db, client, batch_limit).await?;
    stats.rows_pushed = pushed.rows_pushed;
    stats.push_db_version = pushed.push_db_version;
    stats.pull_seq = pushed.pull_seq;
    Ok(stats)
}

/// Fetches and applies everything newer than the pull cursor. Costs one request per page.
pub async fn pull_from_mailbox(
    db: &Database,
    client: &MailboxClient,
    batch_limit: u32,
) -> Result<MailboxSyncStats> {
    let limit = if batch_limit == 0 { 100 } else { batch_limit };
    let local_site_id_hex = hex::encode(db.get_site_id()?);
    let mut stats = MailboxSyncStats::default();

    let mut pull_seq = {
        let conn = db.conn();
        cursors::upsert_peer(&conn, "mailbox", Some("Cloud Mailbox"))?;
        cursors::get_cursor(&conn, "mailbox", CursorDirection::Pull)? as u64
    };

    loop {
        let page = client.pull_page(pull_seq, limit).await.map_err(to_app_error)?;

        if page.latest_seq < pull_seq {
            log::warn!("Mailbox latest_seq ({}) is lower than local cursor ({}). Resetting cursors to re-sync.", page.latest_seq, pull_seq);
            let conn = db.conn();
            cursors::set_cursor(&conn, "mailbox", CursorDirection::Pull, 0)?;
            cursors::set_cursor(&conn, "mailbox", CursorDirection::Push, 0)?;
            pull_seq = 0;
            if page.latest_seq == 0 {
                break;
            }
            continue;
        }

        let PulledPage { changes, max_seq: latest_seq, has_more, .. } = page;

        if !changes.is_empty() {
            let mut conn = db.conn();
            let tx = conn.transaction()?;
            apply_changes_conn(&tx, &changes)?;
            cursors::set_cursor(&tx, "mailbox", CursorDirection::Pull, latest_seq as i64)?;

            // Register peer presence for any changes received
            let mut seen_sites = std::collections::HashSet::new();
            for c in &changes {
                let peer_site = hex::encode(&c.site_id);
                if peer_site != local_site_id_hex && seen_sites.insert(peer_site.clone()) {
                    let _ = cursors::upsert_peer(&tx, &peer_site, None);
                }
            }

            tx.commit()?;

            stats.rows_pulled += changes.len();
        } else if latest_seq > pull_seq {
            let conn = db.conn();
            cursors::set_cursor(&conn, "mailbox", CursorDirection::Pull, latest_seq as i64)?;
        }

        pull_seq = latest_seq;
        if !has_more {
            break;
        }
    }
    stats.pull_seq = pull_seq;

    Ok(stats)
}

/// Uploads this device's own changes made since the push cursor. Sends nothing when there are none.
pub async fn push_to_mailbox(
    db: &Database,
    client: &MailboxClient,
    batch_limit: u32,
) -> Result<MailboxSyncStats> {
    let limit = if batch_limit == 0 { 100 } else { batch_limit };
    let local_site_id = db.get_site_id()?;
    let local_site_id_hex = hex::encode(&local_site_id);
    let mut stats = MailboxSyncStats::default();

    let mut push_db_version = {
        let conn = db.conn();
        cursors::get_cursor(&conn, "mailbox", CursorDirection::Push)?
    };

    loop {
        let (changes, next_cursor, has_more) = {
            let conn = db.conn();
            get_paged_changes(&conn, push_db_version, limit, None)?
        };

        if changes.is_empty() {
            let current_db_version = db.get_db_version()?;
            if push_db_version < current_db_version {
                let conn = db.conn();
                cursors::set_cursor(&conn, "mailbox", CursorDirection::Push, current_db_version)?;
                push_db_version = current_db_version;
            }
            break;
        }

        // Only push own changes to cloud mailbox (prevent echoing pulled foreign changes)
        let own_changes: Vec<CrChange> = changes
            .into_iter()
            .filter(|c| c.site_id == local_site_id)
            .collect();

        if !own_changes.is_empty() {
            let batch_len = own_changes.len();
            let batch = ChangeBatch {
                changes: own_changes,
                sender_site_id: local_site_id_hex.clone(),
                protocol_version: PROTOCOL_VERSION,
                schema_version: CURRENT_SCHEMA_VERSION,
            };

            let seq = client
                .push(&batch)
                .await
                .map_err(to_app_error)?;

            stats.rows_pushed += batch_len;

            step_over_own_batch(db, seq)?;
        }

        {
            let conn = db.conn();
            cursors::set_cursor(&conn, "mailbox", CursorDirection::Push, next_cursor)?;
        }
        push_db_version = next_cursor;

        if !has_more {
            break;
        }
    }
    stats.push_db_version = push_db_version;
    stats.pull_seq = {
        let conn = db.conn();
        cursors::get_cursor(&conn, "mailbox", CursorDirection::Pull)? as u64
    };

    Ok(stats)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognises_the_free_daily_limit() {
        let durable_object = r#"{"error":"Exceeded allowed volume of requests in Durable Objects free tier"}"#;
        assert!(is_daily_limit_error(500, durable_object));
        assert!(is_daily_limit_error(429, "error code: 1027"));
        assert!(!is_daily_limit_error(500, "Internal Server Error"));
        assert!(!is_daily_limit_error(429, "slow down"));
    }

    #[test]
    fn relay_addresses_are_tidied_up() {
        for typed in ["r.example.dev", " https://r.example.dev/ ", "https://r.example.dev"] {
            assert_eq!(normalize_relay_url(typed).unwrap(), "https://r.example.dev");
        }
        assert_eq!(normalize_relay_url("http://127.0.0.1:8787").unwrap(), "http://127.0.0.1:8787");
        for bad in ["", "hello", "ftp://r.example.dev", "gamenote://join"] {
            assert!(normalize_relay_url(bad).is_err(), "{}", bad);
        }
    }

    #[test]
    fn reads_seq_from_live_events_only() {
        assert!(matches!(parse_event(b"data: {\"seq\": 42}\n\n"), Some(MailboxEvent::Batch(42))));
        assert!(parse_event(b": ping\n\n").is_none());
    }

    #[tokio::test]
    async fn test_mailbox_live_roundtrip() {
        let secret = [88u8; 32];
        let keys = Arc::new(SyncKeys::derive_from_secret(&secret));
        let worker_url = "https://gamenote-mailbox.anchit-note.workers.dev".to_string();

        let client_a = MailboxClient::new(worker_url.clone(), "device_a_site_id".to_string(), keys.clone());
        let client_b = MailboxClient::new(worker_url, "device_b_site_id".to_string(), keys.clone());

        // 1. Health check
        let health = client_a.health().await.expect("health check must succeed");
        assert_eq!(health.status, "ok");

        // 2. Client A pushes changes
        let test_changes = vec![CrChange {
            table: "cards".to_string(),
            pk: b"card-cf-123".to_vec(),
            cid: "title".to_string(),
            val: CrValue::Text("Synced through Cloudflare Durable Object!".to_string()),
            col_version: 1,
            db_version: 1,
            site_id: vec![1u8; 16],
            cl: 1,
            seq: 0,
        }];

        let batch = ChangeBatch {
            changes: test_changes.clone(),
            sender_site_id: "device_a_site_id".to_string(),
            protocol_version: PROTOCOL_VERSION,
            schema_version: CURRENT_SCHEMA_VERSION,
        };

        let seq = client_a.push(&batch).await.expect("push must succeed");
        assert!(seq > 0);

        // 3. Client A pulls (should skip self-authored batch)
        let (changes_a, max_seq_a, _) = client_a.pull(seq - 1, 10).await.expect("pull must succeed");
        assert!(changes_a.is_empty(), "Client A must filter out its own batch");
        assert_eq!(max_seq_a, seq);

        // 4. Client B pulls (should receive and decrypt Client A's batch)
        let (changes_b, max_seq_b, _) = client_b.pull(seq - 1, 10).await.expect("pull must succeed");
        assert_eq!(changes_b.len(), 1, "Client B must receive the decrypted change");
        assert_eq!(changes_b[0].table, "cards");
        assert_eq!(changes_b[0].cid, "title");
        assert_eq!(changes_b[0].val, CrValue::Text("Synced through Cloudflare Durable Object!".to_string()));
        assert_eq!(max_seq_b, seq);

        // 5. Client B acks
        client_b.ack(seq).await.expect("ack must succeed");
    }
}
