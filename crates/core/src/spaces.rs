//! Accounts and board spaces on this machine.
//!
//! A space is what the app calls "a board" on its opening screen: a Home with its nested boards
//! and wiki. Each one has its own folder with its own database, files, backups, sync settings and
//! key, so nothing in one can reach another. An account owns at most one space and can join any
//! number of other people's.
//!
//! The list lives in `spaces.json` next to the folders. Installs from before spaces existed keep
//! their data where it was, in the app data folder itself: `LEGACY_DIR` points at it, so
//! upgrading neither moves nor copies anything.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::crypto::{SyncKeys, KEY_SIZE};
use crate::error::{AppError, Result};
use crate::pairing::{decode_share_code, generate_sync_secret, ShareInvite};
use crate::sync::config::{KeyStore, SyncConfig};
use crate::sync::coordinator::{EndpointConfig, PeerConfig};
use crate::transport::mailbox::normalize_relay_url;
use crate::transport::TransportKind;

const REGISTRY_FILE: &str = "spaces.json";
const REGISTRY_BACKUP: &str = "spaces.json.bak";
const LEGACY_DIR: &str = ".";
pub const DB_FILE: &str = "milanote.db";
const MAX_NAME_CHARS: usize = 32;

/// Everything a space keeps in its folder. Used to clear a space that lives in `LEGACY_DIR`,
/// where the folder also holds things that belong to the app.
const SPACE_FILES: &[&str] = &[
    DB_FILE,
    "milanote.db-wal",
    "milanote.db-shm",
    "sync_config.json",
    "sync_secret.key",
    "files",
    "backups",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Account {
    pub id: String,
    pub username: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SpaceKind {
    Own,
    Joined,
}

/// The full copy of the space last uploaded for people who join (see `share_full_copy`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SharedCopy {
    pub relay_url: String,
    pub seq: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Space {
    pub id: String,
    pub account_id: String,
    pub kind: SpaceKind,
    pub name: String,
    /// Username of the person it belongs to, as far as known.
    #[serde(default)]
    pub owner: Option<String>,
    dir: String,
    /// False from joining until its content has arrived once. Nothing may be written before that:
    /// default content made here would be merged into the owner's board.
    pub ready: bool,
    /// Changes arrived while it was closed.
    #[serde(default)]
    pub has_news: bool,
    #[serde(default)]
    pub last_opened_at: Option<i64>,
    #[serde(default)]
    pub shared_copy: Option<SharedCopy>,
}

impl Space {
    /// Whether it is the space from before spaces existed.
    pub fn is_legacy(&self) -> bool {
        self.dir == LEGACY_DIR
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct Registry {
    #[serde(default)]
    current_account: Option<String>,
    #[serde(default)]
    accounts: Vec<Account>,
    #[serde(default)]
    spaces: Vec<Space>,
}

/// Boards from before spaces existed that no account has taken yet.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct UnclaimedBoards {
    pub relay_url: Option<String>,
}

/// What the opening screen needs to know.
#[derive(Debug, Clone, Serialize)]
pub struct SpaceOverview {
    pub account: Option<Account>,
    pub accounts: Vec<Account>,
    pub spaces: Vec<Space>,
    pub unclaimed: Option<UnclaimedBoards>,
}

pub struct SpaceStore {
    root: PathBuf,
    registry: Mutex<Registry>,
}

fn invalid(message: &str) -> AppError {
    AppError::InvalidOperation(message.to_string())
}

fn clean_name(name: &str, what: &str) -> Result<String> {
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() {
        return Err(invalid(&format!("Enter {}", what)));
    }
    if name.chars().count() > MAX_NAME_CHARS {
        return Err(invalid(&format!("Use at most {} characters", MAX_NAME_CHARS)));
    }
    Ok(name)
}

fn same_username(a: &str, b: &str) -> bool {
    a.to_lowercase() == b.to_lowercase()
}

fn read_registry(root: &Path) -> Result<Registry> {
    let path = root.join(REGISTRY_FILE);
    let backup = root.join(REGISTRY_BACKUP);
    if !path.exists() && !backup.exists() {
        return Ok(Registry::default());
    }
    // Starting empty after a failed read would hide every joined board, so that is an error.
    let read = |p: &Path| -> Result<Registry> { Ok(serde_json::from_slice(&fs::read(p)?)?) };
    read(&path).or_else(|e| {
        log::warn!("Could not read {}: {}. Using its backup.", path.display(), e);
        read(&backup)
    })
}

impl SpaceStore {
    pub fn open(root: &Path) -> Result<Self> {
        fs::create_dir_all(root)?;
        Ok(Self {
            root: root.to_path_buf(),
            registry: Mutex::new(read_registry(root)?),
        })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn dir(&self, space: &Space) -> PathBuf {
        if space.is_legacy() {
            self.root.clone()
        } else {
            self.root.join(&space.dir)
        }
    }

    /// Applies `edit` and saves. When either fails nothing changes, in memory or on disk.
    fn update<T>(&self, edit: impl FnOnce(&mut Registry) -> Result<T>) -> Result<T> {
        let mut registry = self.registry.lock().unwrap();
        let mut next = registry.clone();
        let result = edit(&mut next)?;

        let path = self.root.join(REGISTRY_FILE);
        let temp = self.root.join("spaces.json.tmp");
        fs::write(&temp, serde_json::to_string_pretty(&next)?)?;
        if path.exists() {
            fs::copy(&path, self.root.join(REGISTRY_BACKUP))?;
        }
        fs::rename(&temp, &path)?;
        *registry = next;
        Ok(result)
    }

    fn has_unclaimed(&self, registry: &Registry) -> bool {
        self.root.join(DB_FILE).exists() && !registry.spaces.iter().any(Space::is_legacy)
    }

    pub fn overview(&self) -> SpaceOverview {
        let registry = self.registry.lock().unwrap();
        let account = registry
            .accounts
            .iter()
            .find(|a| Some(&a.id) == registry.current_account.as_ref())
            .cloned();
        let spaces = match &account {
            Some(a) => registry.spaces.iter().filter(|s| s.account_id == a.id).cloned().collect(),
            None => Vec::new(),
        };
        let unclaimed = self.has_unclaimed(&registry).then(|| {
            let mailbox = SyncConfig::load_or_default(&self.root).mailbox;
            UnclaimedBoards {
                relay_url: (mailbox.enabled && !mailbox.url.is_empty()).then_some(mailbox.url),
            }
        });
        SpaceOverview { account, accounts: registry.accounts.clone(), spaces, unclaimed }
    }

    fn require_account(registry: &Registry) -> Result<Account> {
        registry
            .accounts
            .iter()
            .find(|a| Some(&a.id) == registry.current_account.as_ref())
            .cloned()
            .ok_or_else(|| invalid("Log in first"))
    }

    /// A space of the account that is logged in.
    pub fn get(&self, id: &str) -> Result<Space> {
        let registry = self.registry.lock().unwrap();
        let account = Self::require_account(&registry)?;
        registry
            .spaces
            .iter()
            .find(|s| s.id == id && s.account_id == account.id)
            .cloned()
            .ok_or_else(|| AppError::NotFound("That board is not on this device".to_string()))
    }

    /// Logs in, creating the account the first time a username is used on this device. There is no
    /// password: a username keeps people's boards apart on a shared machine but protects nothing.
    pub fn log_in(&self, username: &str) -> Result<Account> {
        let username = clean_name(username, "a username")?;
        let never_shared = {
            let config_exists = self.root.join("sync_config.json").exists();
            let config = if config_exists { SyncConfig::load_or_default(&self.root) } else { SyncConfig::default() };
            config.mailbox.url.is_empty() && config.peers.is_empty()
        };
        self.update(|registry| {
            let account = match registry.accounts.iter().find(|a| same_username(&a.username, &username)) {
                Some(a) => a.clone(),
                None => {
                    let a = Account { id: Uuid::new_v4().to_string(), username };
                    registry.accounts.push(a.clone());
                    a
                }
            };
            registry.current_account = Some(account.id.clone());
            // Boards that were never synced with anyone can only belong to this person. Otherwise
            // the opening screen asks.
            if never_shared && self.has_unclaimed(registry) && !owns_a_space(registry, &account.id) {
                registry.spaces.push(legacy_space(&account, None));
            }
            Ok(account)
        })
    }

    pub fn log_out(&self) -> Result<()> {
        self.update(|registry| {
            registry.current_account = None;
            Ok(())
        })
    }

    pub fn rename_account(&self, username: &str) -> Result<Account> {
        let username = clean_name(username, "a username")?;
        self.update(|registry| {
            let id = Self::require_account(registry)?.id;
            if registry.accounts.iter().any(|a| a.id != id && same_username(&a.username, &username)) {
                return Err(invalid("Another account on this device has that username"));
            }
            for space in registry.spaces.iter_mut().filter(|s| s.account_id == id && s.kind == SpaceKind::Own) {
                space.owner = Some(username.clone());
            }
            let account = registry.accounts.iter_mut().find(|a| a.id == id).expect("just found");
            account.username = username;
            Ok(account.clone())
        })
    }

    /// Takes the boards from before spaces existed: as the account's own space, or as one it
    /// joined when they are really `owner`'s. The data stays where it is and keeps syncing.
    pub fn claim_boards(&self, mine: bool, owner: Option<&str>) -> Result<Space> {
        let owner = owner.filter(|o| !o.trim().is_empty()).map(|o| clean_name(o, "a name")).transpose()?;
        self.update(|registry| {
            let account = Self::require_account(registry)?;
            if !self.has_unclaimed(registry) {
                return Err(invalid("The boards on this device already belong to an account"));
            }
            if mine && owns_a_space(registry, &account.id) {
                return Err(invalid("You already have your own board"));
            }
            let mut space = legacy_space(&account, None);
            if !mine {
                space.kind = SpaceKind::Joined;
                space.name = owner.as_deref().map_or_else(|| "Shared board".to_string(), default_name);
                space.owner = owner;
            }
            registry.spaces.push(space.clone());
            Ok(space)
        })
    }

    /// Corrects whose space it is, for a wrong answer to the question above.
    pub fn set_mine(&self, id: &str, mine: bool) -> Result<()> {
        self.update(|registry| {
            let account = Self::require_account(registry)?;
            if mine && registry.spaces.iter().any(|s| s.account_id == account.id && s.kind == SpaceKind::Own && s.id != id) {
                return Err(invalid("You already have your own board"));
            }
            let space = find_mut(registry, id)?;
            space.kind = if mine { SpaceKind::Own } else { SpaceKind::Joined };
            space.owner = mine.then(|| account.username.clone());
            Ok(())
        })
    }

    pub fn rename(&self, id: &str, name: &str) -> Result<()> {
        let name = clean_name(name, "a name")?;
        self.update(|registry| {
            find_mut(registry, id)?.name = name;
            Ok(())
        })
    }

    /// Settings for a new space: this device's name and Wi-Fi choices carry over from the others.
    fn new_config(&self, registry: &Registry) -> SyncConfig {
        let existing = registry.spaces.first().map(|s| SyncConfig::load_or_default(&self.dir(s)));
        let mut config = SyncConfig::default();
        if let Some(e) = existing {
            config.device_name = e.device_name;
            config.role = e.role;
            config.server = e.server;
        }
        config
    }

    fn write_folder(&self, space: &Space, secret: &[u8; KEY_SIZE], config: &SyncConfig) -> Result<()> {
        let dir = self.dir(space);
        fs::create_dir_all(&dir)?;
        KeyStore::save_secret(&dir, secret)?;
        config.save(&dir)
    }

    /// Creates the account's own space. The relay is optional and can be added later.
    pub fn create_own(&self, relay_url: Option<&str>) -> Result<Space> {
        let relay = relay_url.filter(|u| !u.trim().is_empty()).map(normalize_relay_url).transpose()?;
        self.update(|registry| {
            let account = Self::require_account(registry)?;
            if owns_a_space(registry, &account.id) {
                return Err(invalid("You already have your own board"));
            }
            let mut config = self.new_config(registry);
            if let Some(url) = relay {
                config.mailbox.enabled = true;
                config.mailbox.url = url;
            }
            let space = new_space(&account, SpaceKind::Own, default_name(&account.username), Some(account.username.clone()), true);
            self.write_folder(&space, &generate_sync_secret(), &config)?;
            registry.spaces.push(space.clone());
            Ok(space)
        })
    }

    /// Adds the space a share link points to. `mine` is for the owner adding it on another device.
    /// Joining the same one twice gives back the space that is already here.
    pub fn join(&self, code: &str, mine: bool) -> Result<Space> {
        let ShareInvite { secret, relay_url, hub_hints, hub_site_id, name, owner } = decode_share_code(code)?;
        let group = SyncKeys::derive_from_secret(&secret).mailbox_group_id();
        self.update(|registry| {
            let account = Self::require_account(registry)?;
            let existing = registry
                .spaces
                .iter()
                .find(|s| s.account_id == account.id && group_of(&self.dir(s)).as_ref() == Some(&group));
            if let Some(space) = existing {
                return Ok(space.clone());
            }
            if mine && owns_a_space(registry, &account.id) {
                return Err(invalid("You already have your own board on this device"));
            }
            if relay_url.is_none() && hub_hints.is_empty() {
                return Err(invalid("This link has no address to get the board from"));
            }

            let mut config = self.new_config(registry);
            if let Some(url) = relay_url {
                config.mailbox.enabled = true;
                config.mailbox.url = url;
            }
            let endpoints: Vec<_> = hub_hints
                .into_iter()
                .filter(|url| !url.contains("localhost") && !url.contains("127.0.0.1"))
                .map(|url| EndpointConfig {
                    kind: if url.contains("://100.") || url.contains(".ts.net") { TransportKind::Tailscale } else { TransportKind::Lan },
                    url,
                })
                .collect();
            if !endpoints.is_empty() {
                config.peers.push(PeerConfig {
                    site_id: hub_site_id.unwrap_or_else(|| "paired-hub".to_string()),
                    name: owner.as_ref().map_or_else(|| "Shared from".to_string(), |o| format!("{}'s device", o)),
                    endpoints,
                });
            }

            let kind = if mine { SpaceKind::Own } else { SpaceKind::Joined };
            let name = name
                .or_else(|| owner.as_deref().map(default_name))
                .unwrap_or_else(|| "Shared board".to_string());
            let space = new_space(&account, kind, name, owner, false);
            self.write_folder(&space, &secret, &config)?;
            registry.spaces.push(space.clone());
            Ok(space)
        })
    }

    /// Removes a joined space and its data from this device. Everyone else keeps theirs.
    pub fn remove(&self, id: &str) -> Result<()> {
        let space = self.get(id)?;
        if space.kind == SpaceKind::Own {
            return Err(invalid("Your own board can't be removed"));
        }
        // Off the list first: if deleting fails halfway, no broken board is left on it.
        self.update(|registry| {
            registry.spaces.retain(|s| s.id != id);
            Ok(())
        })?;
        let dir = self.dir(&space);
        if !space.is_legacy() {
            return Ok(fs::remove_dir_all(dir)?);
        }
        for name in SPACE_FILES {
            let path = dir.join(name);
            if path.is_dir() {
                fs::remove_dir_all(path)?;
            } else if path.exists() {
                fs::remove_file(path)?;
            }
        }
        Ok(())
    }

    pub fn mark_ready(&self, id: &str) -> Result<()> {
        self.edit_any(id, |s| s.ready = true)
    }

    pub fn mark_opened(&self, id: &str, now: i64) -> Result<()> {
        self.edit_any(id, |s| {
            s.last_opened_at = Some(now);
            s.has_news = false;
        })
    }

    pub fn mark_news(&self, id: &str) -> Result<()> {
        self.edit_any(id, |s| s.has_news = true)
    }

    pub fn set_shared_copy(&self, id: &str, copy: SharedCopy) -> Result<()> {
        self.edit_any(id, |s| s.shared_copy = Some(copy))
    }

    fn edit_any(&self, id: &str, edit: impl FnOnce(&mut Space)) -> Result<()> {
        self.update(|registry| {
            let space = registry.spaces.iter_mut().find(|s| s.id == id);
            edit(space.ok_or_else(|| AppError::NotFound("That board is not on this device".to_string()))?);
            Ok(())
        })
    }
}

fn default_name(owner: &str) -> String {
    format!("{}'s board", owner)
}

fn owns_a_space(registry: &Registry, account_id: &str) -> bool {
    registry.spaces.iter().any(|s| s.account_id == account_id && s.kind == SpaceKind::Own)
}

fn find_mut<'a>(registry: &'a mut Registry, id: &str) -> Result<&'a mut Space> {
    let account = SpaceStore::require_account(registry)?;
    registry
        .spaces
        .iter_mut()
        .find(|s| s.id == id && s.account_id == account.id)
        .ok_or_else(|| AppError::NotFound("That board is not on this device".to_string()))
}

fn new_space(account: &Account, kind: SpaceKind, name: String, owner: Option<String>, ready: bool) -> Space {
    let id = Uuid::new_v4().to_string();
    Space {
        dir: format!("spaces/{}", id),
        id,
        account_id: account.id.clone(),
        kind,
        name,
        owner,
        ready,
        has_news: false,
        last_opened_at: None,
        shared_copy: None,
    }
}

fn legacy_space(account: &Account, name: Option<String>) -> Space {
    let name = name.unwrap_or_else(|| default_name(&account.username));
    Space {
        dir: LEGACY_DIR.to_string(),
        ..new_space(account, SpaceKind::Own, name, Some(account.username.clone()), true)
    }
}

/// Identifies a space by its key, which is the same on every device that has it.
fn group_of(dir: &Path) -> Option<String> {
    let secret = KeyStore::load_secret(dir).ok()??;
    Some(SyncKeys::derive_from_secret(&secret).mailbox_group_id())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pairing::encode_share_link;
    use tempfile::tempdir;

    const RELAY: &str = "https://relay.example.workers.dev";

    fn invite(secret: u8, relay: Option<&str>) -> String {
        encode_share_link(&ShareInvite {
            secret: [secret; KEY_SIZE],
            relay_url: relay.map(str::to_string),
            hub_hints: vec!["http://192.168.1.5:8765".to_string()],
            hub_site_id: Some("0123456789abcdef0123456789abcdef".to_string()),
            name: Some("Factory game".to_string()),
            owner: Some("Sam".to_string()),
        })
        .unwrap()
    }

    /// An app data folder as earlier versions left it.
    fn old_install(relay: &str) -> tempfile::TempDir {
        let root = tempdir().unwrap();
        fs::write(root.path().join(DB_FILE), b"boards").unwrap();
        KeyStore::save_secret(root.path(), &[9; KEY_SIZE]).unwrap();
        let mut config = SyncConfig::default();
        config.mailbox.enabled = !relay.is_empty();
        config.mailbox.url = relay.to_string();
        config.save(root.path()).unwrap();
        root
    }

    #[test]
    fn usernames_bring_back_their_own_boards() {
        let root = tempdir().unwrap();
        let store = SpaceStore::open(root.path()).unwrap();
        assert!(store.create_own(None).is_err(), "needs an account");
        assert!(store.log_in("   ").is_err());

        let anchit = store.log_in(" Anchit ").unwrap();
        let own = store.create_own(None).unwrap();
        assert_eq!((own.name.as_str(), own.kind), ("Anchit's board", SpaceKind::Own));
        assert!(store.create_own(None).is_err(), "one own board per account");

        store.log_out().unwrap();
        assert!(store.overview().account.is_none() && store.overview().spaces.is_empty());
        store.log_in("Sam").unwrap();
        assert!(store.overview().spaces.is_empty());
        assert!(store.get(&own.id).is_err(), "someone else's");
        assert!(store.rename_account("ANCHIT").is_err());

        // Kept across restarts, and not case sensitive.
        let store = SpaceStore::open(root.path()).unwrap();
        assert_eq!(store.log_in("anchit").unwrap(), anchit);
        assert_eq!(store.overview().spaces, [own]);
    }

    #[test]
    fn joined_boards_have_their_own_folder_and_key() {
        let root = tempdir().unwrap();
        let store = SpaceStore::open(root.path()).unwrap();
        store.log_in("Anchit").unwrap();
        let own = store.create_own(Some("mine.example.workers.dev/")).unwrap();
        let joined = store.join(&invite(3, Some(RELAY)), false).unwrap();

        assert_eq!(joined.kind, SpaceKind::Joined);
        assert_eq!((joined.name.as_str(), joined.owner.as_deref()), ("Factory game", Some("Sam")));
        assert!(own.ready && !joined.ready, "nothing to show until the first sync");
        assert_ne!(store.dir(&own), store.dir(&joined));
        assert_eq!(KeyStore::load_secret(&store.dir(&joined)).unwrap(), Some([3; KEY_SIZE]));
        assert_ne!(KeyStore::load_secret(&store.dir(&own)).unwrap(), Some([3; KEY_SIZE]));
        assert_eq!(SyncConfig::load_or_default(&store.dir(&own)).mailbox.url, "https://mine.example.workers.dev");
        assert_eq!(SyncConfig::load_or_default(&store.dir(&joined)).mailbox.url, RELAY);

        assert_eq!(store.join(&invite(3, Some(RELAY)), false).unwrap().id, joined.id, "same board, not a copy");
        assert!(store.join(&invite(4, Some(RELAY)), true).is_err(), "already has an own board");

        assert!(store.remove(&own.id).is_err());
        let folder = store.dir(&joined);
        store.remove(&joined.id).unwrap();
        assert!(!folder.exists() && store.dir(&own).exists());
    }

    #[test]
    fn upgrading_without_sync_keeps_the_boards_as_your_own() {
        let root = old_install("");
        let store = SpaceStore::open(root.path()).unwrap();
        store.log_in("Anchit").unwrap();
        let spaces = store.overview().spaces;
        assert_eq!(spaces.len(), 1);
        assert_eq!(store.dir(&spaces[0]), root.path());
        assert!(store.overview().unclaimed.is_none());
        assert_eq!(fs::read(root.path().join(DB_FILE)).unwrap(), b"boards");

        // A second person on this machine starts empty.
        store.log_in("Sam").unwrap();
        assert!(store.overview().spaces.is_empty() && store.overview().unclaimed.is_none());
    }

    #[test]
    fn upgrading_with_sync_asks_whose_boards_they_are() {
        let root = old_install(RELAY);
        let store = SpaceStore::open(root.path()).unwrap();
        store.log_in("Sam").unwrap();
        assert!(store.overview().spaces.is_empty());
        assert_eq!(store.overview().unclaimed, Some(UnclaimedBoards { relay_url: Some(RELAY.to_string()) }));

        // A collaborator: Anchit's boards become a joined board and Sam can start their own.
        let shared = store.claim_boards(false, Some("Anchit")).unwrap();
        assert_eq!((shared.kind, shared.name.as_str(), shared.ready), (SpaceKind::Joined, "Anchit's board", true));
        assert_eq!(KeyStore::load_secret(&store.dir(&shared)).unwrap(), Some([9; KEY_SIZE]), "keeps syncing");
        assert!(store.claim_boards(true, None).is_err());
        let own = store.create_own(None).unwrap();
        assert!(store.set_mine(&shared.id, true).is_err());

        // Their data goes from the app folder without touching anything else in it.
        store.remove(&shared.id).unwrap();
        assert!(!root.path().join(DB_FILE).exists() && store.dir(&own).join("sync_secret.key").exists());
        assert!(store.overview().unclaimed.is_none());
    }

    #[test]
    fn a_wrong_answer_can_be_corrected() {
        let root = old_install(RELAY);
        let store = SpaceStore::open(root.path()).unwrap();
        store.log_in("Anchit").unwrap();
        let space = store.claim_boards(false, None).unwrap();
        store.set_mine(&space.id, true).unwrap();
        assert_eq!(store.get(&space.id).unwrap().kind, SpaceKind::Own);
    }

    #[test]
    fn a_damaged_list_is_read_from_its_backup() {
        let root = tempdir().unwrap();
        let store = SpaceStore::open(root.path()).unwrap();
        store.log_in("Anchit").unwrap();
        store.create_own(None).unwrap();
        store.log_out().unwrap();
        fs::write(root.path().join(REGISTRY_FILE), b"{").unwrap();
        assert_eq!(SpaceStore::open(root.path()).unwrap().overview().spaces.len(), 1);

        fs::write(root.path().join(REGISTRY_BACKUP), b"{").unwrap();
        assert!(SpaceStore::open(root.path()).is_err(), "never silently starts over");
    }
}
