//! Who is working on which card right now.
//!
//! These notes are never stored. Each device sends its own whereabouts when they change and
//! repeats them now and then, and forgets others it hasn't heard from for a while.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use base64::prelude::*;
use serde::{Deserialize, Serialize};
use tokio::sync::Notify;

use crate::crypto::{compute_aad, decrypt_payload, encrypt_payload, SyncKeys, XCHACHA20_NONCE_SIZE};
use crate::error::{AppError, Result};
use crate::sync::protocol::SyncEnvelope;
use crate::sync::{CURRENT_SCHEMA_VERSION, PROTOCOL_VERSION};

const KIND: &str = "presence";
/// Somebody who hasn't been heard from for this long is gone. Allows for one lost repeat.
const FORGET_AFTER_MS: i64 = 75 * 1000;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Whereabouts {
    pub name: String,
    pub board: Option<String>,
    /// The card being worked on, if any.
    pub card: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct Note {
    #[serde(flatten)]
    place: Whereabouts,
    /// Sender's clock (unix ms), to tell which of two notes from one device is newer.
    at: i64,
    /// The sender closed the board.
    #[serde(default)]
    gone: bool,
}

struct Seen {
    place: Whereabouts,
    at: i64,
    heard_at: i64,
    /// When a note last came through the relay, which is worth sending to only while somebody is there.
    relay_heard_at: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Route {
    Relay,
    Wifi,
}

type OnChange = Arc<dyn Fn() + Send + Sync>;

pub struct Presence {
    device: String,
    mine: Mutex<Whereabouts>,
    others: Mutex<HashMap<String, Seen>>,
    /// Goes up with every change of `mine`.
    version: AtomicU64,
    last_at: AtomicI64,
    /// Somebody on the relay may not know about this device yet.
    greet: AtomicBool,
    pub(crate) moved: Notify,
    on_change: Mutex<Option<OnChange>>,
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// A clock that was set back counts as recent, so that nobody vanishes because of it.
fn is_recent(heard_at: i64, now: i64) -> bool {
    now - heard_at < FORGET_AFTER_MS
}

impl Presence {
    pub fn new(device: String) -> Self {
        Self {
            device,
            mine: Mutex::default(),
            others: Mutex::default(),
            version: AtomicU64::new(0),
            last_at: AtomicI64::new(0),
            greet: AtomicBool::new(false),
            moved: Notify::new(),
            on_change: Mutex::default(),
        }
    }

    pub fn set_on_change(&self, cb: impl Fn() + Send + Sync + 'static) {
        *self.on_change.lock().unwrap() = Some(Arc::new(cb));
    }

    fn tell_app(&self) {
        let cb = self.on_change.lock().unwrap().clone();
        if let Some(cb) = cb {
            cb();
        }
    }

    pub fn set_mine(&self, place: Whereabouts) {
        {
            let mut mine = self.mine.lock().unwrap();
            if *mine == place {
                return;
            }
            *mine = place;
        }
        self.version.fetch_add(1, Ordering::SeqCst);
        self.moved.notify_one();
    }

    pub(crate) fn version(&self) -> u64 {
        self.version.load(Ordering::SeqCst)
    }

    pub(crate) fn greet_relay(&self) {
        self.greet.store(true, Ordering::SeqCst);
        self.moved.notify_one();
    }

    pub(crate) fn must_greet(&self) -> bool {
        self.greet.load(Ordering::SeqCst)
    }

    pub(crate) fn greeted(&self) {
        self.greet.store(false, Ordering::SeqCst);
    }

    /// Everybody else who has the board open, in a steady order.
    pub fn others(&self) -> Vec<(String, Whereabouts)> {
        let now = now_ms();
        let others = self.others.lock().unwrap();
        let mut list: Vec<_> = others
            .iter()
            .filter(|(_, s)| is_recent(s.heard_at, now))
            .map(|(device, s)| (device.clone(), s.place.clone()))
            .collect();
        list.sort_by(|a, b| (&a.1.name, &a.0).cmp(&(&b.1.name, &b.0)));
        list
    }

    pub(crate) fn anyone_on_relay(&self) -> bool {
        let now = now_ms();
        self.others.lock().unwrap().values().any(|s| s.relay_heard_at.is_some_and(|at| is_recent(at, now)))
    }

    pub(crate) fn forget_silent(&self) {
        let now = now_ms();
        let forgot = {
            let mut others = self.others.lock().unwrap();
            let before = others.len();
            others.retain(|_, s| is_recent(s.heard_at, now));
            others.len() != before
        };
        if forgot {
            self.tell_app();
        }
    }

    /// This device's whereabouts, encrypted for the others. `gone` says goodbye instead.
    pub fn seal(&self, keys: &SyncKeys, gone: bool) -> Result<SyncEnvelope> {
        // Later than any earlier note, also when two are made within a millisecond.
        let mine = self.mine.lock().unwrap();
        let at = now_ms().max(self.last_at.load(Ordering::SeqCst) + 1);
        self.last_at.store(at, Ordering::SeqCst);
        let note = Note { place: mine.clone(), at, gone };
        drop(mine);
        let json = serde_json::to_vec(&note).map_err(|e| AppError::InvalidOperation(e.to_string()))?;
        let aad = compute_aad(PROTOCOL_VERSION, &self.device, KIND, 1);
        let (ciphertext, nonce) = encrypt_payload(&keys.enc_key, &json, &aad)?;
        Ok(SyncEnvelope {
            protocol_version: PROTOCOL_VERSION,
            schema_version: CURRENT_SCHEMA_VERSION,
            sender_site_id: self.device.clone(),
            kind: KIND.to_string(),
            key_id: 1,
            nonce: BASE64_STANDARD.encode(nonce),
            payload: BASE64_STANDARD.encode(ciphertext),
        })
    }

    /// Takes in a note from another device. Notes that can't be read are ignored.
    pub fn receive(&self, keys: &SyncKeys, envelope: &SyncEnvelope, route: Route) {
        if envelope.sender_site_id == self.device || envelope.kind != KIND {
            return;
        }
        let Some(note) = open(keys, envelope) else {
            log::debug!("Ignoring an unreadable presence note");
            return;
        };
        let now = now_ms();
        let (changed, is_new_on_relay) = {
            let mut others = self.others.lock().unwrap();
            let known = others.get(&envelope.sender_site_id).filter(|s| is_recent(s.heard_at, now));
            // The same person can be heard over Wi-Fi and the relay, in any order.
            if known.is_some_and(|s| s.at > note.at) {
                return;
            }
            if note.gone {
                (others.remove(&envelope.sender_site_id).is_some(), false)
            } else {
                let changed = known.is_none_or(|s| s.place != note.place);
                let relay_before = known.and_then(|s| s.relay_heard_at);
                let is_new = route == Route::Relay && !relay_before.is_some_and(|at| is_recent(at, now));
                let relay_heard_at = if route == Route::Relay { Some(now) } else { relay_before };
                others.insert(
                    envelope.sender_site_id.clone(),
                    Seen { place: note.place, at: note.at, heard_at: now, relay_heard_at },
                );
                (changed, is_new)
            }
        };
        if is_new_on_relay {
            self.greet_relay();
        }
        if changed {
            self.tell_app();
        }
    }
}

fn open(keys: &SyncKeys, env: &SyncEnvelope) -> Option<Note> {
    let nonce: [u8; XCHACHA20_NONCE_SIZE] = BASE64_STANDARD.decode(&env.nonce).ok()?.try_into().ok()?;
    let ciphertext = BASE64_STANDARD.decode(&env.payload).ok()?;
    let aad = compute_aad(env.protocol_version, &env.sender_site_id, KIND, env.key_id);
    serde_json::from_slice(&decrypt_payload(&keys.enc_key, &ciphertext, &nonce, &aad).ok()?).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(card: &str) -> Whereabouts {
        Whereabouts { name: "Sam".into(), board: Some("home".into()), card: Some(card.into()) }
    }

    fn card_of_sam(p: &Presence) -> Option<String> {
        p.others().first().and_then(|(_, w)| w.card.clone())
    }

    #[test]
    fn the_newest_note_counts_and_silence_ends_it() {
        let keys = SyncKeys::derive_from_secret(&[1; 32]);
        let (sam, me) = (Presence::new("sam".into()), Presence::new("me".into()));
        sam.set_mine(at("belts"));
        let first = sam.seal(&keys, false).unwrap();
        assert!(!first.payload.contains("belts"));
        sam.set_mine(at("trains"));
        let second = sam.seal(&keys, false).unwrap();

        // Over two routes notes can arrive in any order.
        me.receive(&keys, &second, Route::Wifi);
        me.receive(&keys, &first, Route::Relay);
        assert_eq!(card_of_sam(&me).as_deref(), Some("trains"));

        me.others.lock().unwrap().get_mut("sam").unwrap().heard_at -= FORGET_AFTER_MS;
        assert!(me.others().is_empty());
        me.forget_silent();
        assert!(me.others.lock().unwrap().is_empty());

        me.receive(&keys, &sam.seal(&keys, false).unwrap(), Route::Relay);
        assert_eq!(me.others().len(), 1);
        me.receive(&keys, &sam.seal(&keys, true).unwrap(), Route::Relay);
        assert!(me.others().is_empty());
    }

    #[test]
    fn notes_from_outside_the_board_and_own_notes_are_ignored() {
        let keys = SyncKeys::derive_from_secret(&[1; 32]);
        let (sam, me) = (Presence::new("sam".into()), Presence::new("me".into()));
        sam.set_mine(at("belts"));
        me.receive(&keys, &sam.seal(&SyncKeys::derive_from_secret(&[2; 32]), false).unwrap(), Route::Relay);
        // Somebody else's note under Sam's name.
        let mut forged = Presence::new("eve".into()).seal(&keys, false).unwrap();
        forged.sender_site_id = "sam".into();
        me.receive(&keys, &forged, Route::Relay);
        me.receive(&keys, &me.seal(&keys, false).unwrap(), Route::Relay);
        assert!(me.others().is_empty());
    }
}
