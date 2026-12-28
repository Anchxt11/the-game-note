//! The board space that is open right now, and the commands behind the opening screen.
//!
//! Only the open space syncs live. The others are checked every few minutes, because every
//! request counts towards their owner's daily Cloudflare limit.

use std::collections::{HashMap, HashSet};
use std::ops::Deref;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex, RwLock as StdRwLock};
use std::time::Duration;

use milanote_core::crypto::SyncKeys;
use milanote_core::db::Database;
use milanote_core::pairing::{encode_share_link, generate_share_qr_svg, generate_sync_secret, ShareInvite};
use milanote_core::seed::seed_demo_data;
use milanote_core::spaces::{Account, SharedCopy, Space, SpaceKind, SpaceOverview, SpaceStore, DB_FILE};
use milanote_core::storage::FileStorage;
use milanote_core::sync::config::{KeyStore, SyncConfig};
use milanote_core::sync::coordinator::{MailboxCheck, SyncCoordinator};
use milanote_core::transport::discovery::LanDiscoveryHandle;
use milanote_core::transport::server::ServerHandle;
use milanote_core::{BackupManager, StreamExt, Transport};
use serde::Serialize;
use tauri::async_runtime::JoinHandle;
use tauri::ipc::{CommandArg, CommandItem, InvokeError};
use tauri::{AppHandle, Emitter, Manager, Runtime, State};
use tokio::sync::{Mutex, Notify, OwnedMutexGuard};

/// How often spaces that aren't open look for changes: about 12 requests an hour each.
const CLOSED_SPACE_CHECK: Duration = Duration::from_secs(5 * 60);
/// The frontend names its space on every call, so that a late call can't reach the next one.
const SPACE_HEADER: &str = "x-gn-space";

fn err(e: impl std::fmt::Display) -> String {
    // These messages are written for the user, so they go without the error's own prefix.
    let text = e.to_string();
    text.strip_prefix("Invalid operation: ").map(str::to_string).unwrap_or(text)
}

/// A space with its database open and its sync running.
pub struct ActiveSpace {
    pub id: String,
    /// Who is logged in while it is open.
    pub username: String,
    pub db: Arc<Database>,
    pub storage: Arc<FileStorage>,
    pub coordinator: Arc<SyncCoordinator>,
    pub server_handle: Mutex<Option<ServerHandle>>,
    pub discovery_handle: Mutex<Option<LanDiscoveryHandle>>,
    pub data_dir: PathBuf,
    pub sync_keys: Arc<SyncKeys>,
    tasks: StdMutex<Vec<JoinHandle<()>>>,
}

pub struct AppState {
    store: Arc<SpaceStore>,
    active: StdRwLock<Option<Arc<ActiveSpace>>>,
    /// Held while a space opens or closes.
    switching: Mutex<()>,
    /// Held by whoever has a space's database open, so two never sync it at the same time.
    in_use: StdMutex<HashMap<String, Arc<Mutex<()>>>>,
    /// Tells background work to let go of a space that is about to open.
    let_go: Notify,
    check_now: Notify,
    /// The app is in the background (Android), where nothing should sync.
    pub hidden: Arc<AtomicBool>,
    /// Counts app visibility changes, so a delayed pause can tell that the app came back.
    pub visibility_changes: Arc<AtomicU64>,
}

impl AppState {
    pub fn new(store: SpaceStore) -> Self {
        Self {
            store: Arc::new(store),
            active: StdRwLock::new(None),
            switching: Mutex::new(()),
            in_use: StdMutex::default(),
            let_go: Notify::new(),
            check_now: Notify::new(),
            hidden: Arc::default(),
            visibility_changes: Arc::default(),
        }
    }

    pub fn active(&self) -> Option<Arc<ActiveSpace>> {
        self.active.read().unwrap().clone()
    }

    fn usage_lock(&self, id: &str) -> Arc<Mutex<()>> {
        self.in_use.lock().unwrap().entry(id.to_string()).or_default().clone()
    }

    /// Waits for background work on a space to stop, which it does as soon as it is asked.
    async fn take_over(&self, id: &str) -> OwnedMutexGuard<()> {
        let lock = self.usage_lock(id);
        loop {
            self.let_go.notify_waiters();
            if let Ok(guard) = tokio::time::timeout(Duration::from_millis(100), lock.clone().lock_owned()).await {
                return guard;
            }
        }
    }

    async fn open(&self, app: &AppHandle, id: &str) -> Result<(), String> {
        let _switching = self.switching.lock().await;
        if self.active().is_some_and(|a| a.id == id) {
            return Ok(());
        }
        self.close_active(app).await;

        let space = self.store.get(id).map_err(err)?;
        let _in_use = self.take_over(id).await;
        let data_dir = self.store.dir(&space);
        let opening = space.clone();
        let username = self.store.overview().account.map(|a| a.username).unwrap_or_default();
        let active = tauri::async_runtime::spawn_blocking(move || ActiveSpace::load(&opening, data_dir, username))
            .await
            .map_err(err)??;
        let active = Arc::new(active);
        active.start(app, &space, self.store.clone()).await;
        *self.active.write().unwrap() = Some(active);
        self.store.mark_opened(id, chrono::Utc::now().timestamp_millis()).map_err(err)
    }

    /// The caller holds `switching`.
    async fn close_active(&self, app: &AppHandle) {
        let Some(space) = self.active.write().unwrap().take() else { return };
        for task in space.tasks.lock().unwrap().drain(..) {
            task.abort();
        }
        if let Some(discovery) = space.discovery_handle.lock().await.take() {
            discovery.stop();
        }
        if let Some(server) = space.server_handle.lock().await.take() {
            let _ = tokio::time::timeout(Duration::from_secs(2), server.stop_and_wait()).await;
        }

        // The last edits still go out, without keeping the user waiting.
        let in_use = self.take_over(&space.id).await;
        let app = app.clone();
        let leaving = space.coordinator.clone();
        tauri::async_runtime::spawn(async move { leaving.leave_presence().await });
        tauri::async_runtime::spawn(async move {
            let _in_use = in_use;
            let state = app.state::<AppState>();
            let last_sync = async {
                let edits = space.coordinator.sync_mailbox_cycle(MailboxCheck::Force);
                let Ok(stats) = tokio::time::timeout(Duration::from_secs(20), edits).await else { return };
                if stats.is_ok_and(|s| s.rows_pulled > 0) {
                    state.report_news(&app, &space.id);
                }
                // A picture can take a while. What doesn't make it goes out when the board is next open.
                let _ = tokio::time::timeout(Duration::from_secs(120), space.coordinator.sync_pictures()).await;
            };
            tokio::select! {
                _ = state.let_go.notified() => {}
                _ = last_sync => {}
            }
        });
    }

    async fn close(&self, app: &AppHandle) {
        let _switching = self.switching.lock().await;
        self.close_active(app).await;
    }

    fn report_news(&self, app: &AppHandle, id: &str) {
        let _ = self.store.mark_news(id);
        let _ = app.emit("spaces-changed", ());
    }

    /// Sends and fetches changes of a space that isn't open. Returns whether anything is new.
    async fn sync_closed(&self, space: &Space) -> Result<bool, String> {
        let _in_use = self.usage_lock(&space.id).lock_owned().await;
        if self.active().is_some_and(|a| a.id == space.id) {
            return Ok(false);
        }
        let dir = self.store.dir(space);
        let config = SyncConfig::load_or_default(&dir);
        let Some(url) = mailbox_url(&config) else { return Ok(false) };
        let Some(secret) = KeyStore::load_secret(&dir).map_err(err)? else { return Ok(false) };
        let keys = Arc::new(SyncKeys::derive_from_secret(&secret));
        let db = tauri::async_runtime::spawn_blocking(move || Database::open_path(dir.join(DB_FILE)))
            .await
            .map_err(err)?
            .map_err(err)?;
        let coordinator = SyncCoordinator::with_mailbox(Arc::new(db), vec![], Some(keys), None, Some(url));
        tokio::select! {
            _ = self.let_go.notified() => Ok(false),
            stats = coordinator.sync_mailbox_cycle(MailboxCheck::Force) => Ok(stats.map_err(err)?.rows_pulled > 0),
        }
    }

    /// Checks every closed space of the account now and then, for as long as the app runs.
    pub async fn run_closed_space_checks(&self, app: AppHandle) {
        let mut wait = Duration::from_secs(5);
        loop {
            tokio::select! {
                _ = tokio::time::sleep(wait) => {}
                _ = self.check_now.notified() => {}
            }
            wait = CLOSED_SPACE_CHECK;
            if self.hidden.load(Ordering::SeqCst) {
                continue;
            }
            for space in self.store.overview().spaces {
                match self.sync_closed(&space).await {
                    Ok(true) => self.report_news(&app, &space.id),
                    Ok(false) => {}
                    Err(e) => log::debug!("Could not check {}: {}", space.name, e),
                }
            }
        }
    }
}

fn mailbox_url(config: &SyncConfig) -> Option<String> {
    (config.mailbox.enabled && !config.mailbox.url.is_empty()).then(|| config.mailbox.url.clone())
}

impl ActiveSpace {
    fn load(space: &Space, data_dir: PathBuf, username: String) -> Result<Self, String> {
        std::fs::create_dir_all(&data_dir).map_err(err)?;
        let db = Database::open_path(data_dir.join(DB_FILE)).map_err(|e| format!("The board's database could not be opened: {}", e))?;

        // Items in the Archive for more than 30 days are deleted for good.
        let archive_cutoff = (chrono::Utc::now() - chrono::Duration::days(30)).to_rfc3339();
        match db.purge_archive_older_than(&archive_cutoff) {
            Ok(n) if n > 0 => println!("Purged {} archived item(s) older than 30 days", n),
            Ok(_) => {}
            Err(e) => eprintln!("Archive purge failed: {}", e),
        }

        // Only for a new board of one's own: anywhere else the demo would be synced to others.
        let is_new = space.kind == SpaceKind::Own && space.ready;
        if is_new && db.list_boards(None).is_ok_and(|b| b.is_empty()) {
            let _ = seed_demo_data(&db);
        }

        let storage = FileStorage::open_dir(data_dir.join("files")).map_err(err)?;
        let secret = match KeyStore::load_secret(&data_dir).map_err(err)? {
            Some(secret) => secret,
            None => {
                let fresh = generate_sync_secret();
                KeyStore::save_secret(&data_dir, &fresh).map_err(err)?;
                fresh
            }
        };
        let keys = Arc::new(SyncKeys::derive_from_secret(&secret));

        backup_daily(&db, &data_dir);
        let _ = milanote_core::migrate_embedded_images(&db.conn(), &storage, &keys.file_key);

        let config = SyncConfig::load_or_default(&data_dir);
        let (db, storage) = (Arc::new(db), Arc::new(storage));
        let coordinator = Arc::new(SyncCoordinator::with_options(
            db.clone(),
            config.peers.clone(),
            Some(keys.clone()),
            Some(keys.auth_token_hex()),
            mailbox_url(&config),
            Some(storage.clone()),
        ));
        Ok(Self {
            id: space.id.clone(),
            username,
            db,
            storage,
            coordinator,
            server_handle: Mutex::default(),
            discovery_handle: Mutex::default(),
            data_dir,
            sync_keys: keys,
            tasks: StdMutex::default(),
        })
    }

    fn spawn(&self, task: impl std::future::Future<Output = ()> + Send + 'static) {
        self.tasks.lock().unwrap().push(tauri::async_runtime::spawn(task));
    }

    async fn start(&self, app: &AppHandle, space: &Space, store: Arc<SpaceStore>) {
        let app_cb = app.clone();
        self.coordinator
            .set_on_change_applied(move || {
                let _ = app_cb.emit("sync-applied", ());
            })
            .await;
        self.restart_network(app, &SyncConfig::load_or_default(&self.data_dir)).await;

        self.spawn(listen_to_peers(self.coordinator.clone(), app.clone()));

        let app_presence = app.clone();
        self.coordinator.presence().set_on_change(move || {
            let _ = app_presence.emit("presence-changed", ());
        });
        let coordinator = self.coordinator.clone();
        self.spawn(async move { coordinator.run_presence().await });

        // Live events from the Cloudflare Mailbox: changes are fetched when it announces them,
        // so an idle app doesn't have to keep asking.
        let (coordinator, app_mailbox) = (self.coordinator.clone(), app.clone());
        self.spawn(async move {
            let on_update = || {
                let (coordinator, app) = (coordinator.clone(), app_mailbox.clone());
                tauri::async_runtime::spawn(async move { emit_status(&app, &coordinator).await });
            };
            coordinator.run_mailbox_listener(on_update).await;
        });

        let coordinator = self.coordinator.clone();
        self.spawn(async move { coordinator.run_picture_sync().await });

        // Pictures arrive after the cards that show them, over the relay or Wi-Fi.
        let (mut stored, app_pictures) = (self.storage.subscribe_stored(), app.clone());
        self.spawn(async move {
            use tokio::sync::broadcast::error::RecvError;
            loop {
                match stored.recv().await {
                    Ok(id) => { let _ = app_pictures.emit("picture-stored", id); }
                    Err(RecvError::Lagged(_)) => {}
                    Err(RecvError::Closed) => break,
                }
            }
        });

        // Background tick (every 2 seconds) for Wi-Fi peers. It only contacts the cloud mailbox when
        // there are local changes to upload or the occasional safety check is due.
        let (coordinator, app_tick) = (self.coordinator.clone(), app.clone());
        self.spawn(async move {
            tokio::time::sleep(Duration::from_secs(1)).await;
            let mut interval = tokio::time::interval(Duration::from_secs(2));
            loop {
                interval.tick().await;
                if let Ok(results) = coordinator.trigger_sync(None).await {
                    let pulled: usize = results.iter().map(|(_, s)| s.rows_pulled).sum();
                    // Only for changes from elsewhere: reloading the board after sending our own
                    // edits made the app hitch a moment after each one.
                    if pulled > 0 {
                        let _ = app_tick.emit("sync-applied", ());
                    }
                    emit_status(&app_tick, &coordinator).await;
                }
            }
        });

        if !space.ready {
            let (coordinator, db, app, id) = (self.coordinator.clone(), self.db.clone(), app.clone(), space.id.clone());
            self.spawn(async move {
                while !first_sync(&coordinator, &db).await {
                    emit_status(&app, &coordinator).await;
                    tokio::time::sleep(Duration::from_secs(6)).await;
                }
                match store.mark_ready(&id) {
                    Ok(()) => { let _ = app.emit("space-ready", &id); }
                    Err(e) => log::error!("Could not save that a board arrived: {}", e),
                }
            });
        }
    }

    /// (Re)starts the Wi-Fi server and discovery to match the settings.
    pub async fn restart_network(&self, app: &AppHandle, config: &SyncConfig) {
        self.coordinator.set_lan_enabled(config.server.enabled);

        let mut server = self.server_handle.lock().await;
        if let Some(old) = server.take() {
            old.stop_and_wait().await;
        }
        let mut discovery = self.discovery_handle.lock().await;
        if let Some(old) = discovery.take() {
            old.stop();
        }
        if !config.server.enabled {
            return;
        }

        let app_post = app.clone();
        let server_config = milanote_core::transport::ServerConfig {
            host: std::net::IpAddr::V4(std::net::Ipv4Addr::UNSPECIFIED),
            port: config.server.port,
            auth_token: Some(self.sync_keys.auth_token_hex()),
            device_name: Some(config.device_name.clone()),
            sync_keys: Some(self.sync_keys.clone()),
            presence: Some(self.coordinator.presence()),
            on_change_applied: Some(Arc::new(move || {
                let _ = app_post.emit("sync-applied", ());
            })),
        };
        match milanote_core::transport::start_sync_server(server_config, self.db.clone(), Some(self.storage.clone())).await {
            Ok(handle) => {
                use tokio::sync::broadcast::error::RecvError;
                let mut rx = handle.event_sender().subscribe();
                let (app, coordinator) = (app.clone(), self.coordinator.clone());
                self.spawn(async move {
                    loop {
                        match rx.recv().await {
                            Ok(_) => {
                                let _ = app.emit("sync-applied", ());
                                emit_status(&app, &coordinator).await;
                            }
                            Err(RecvError::Lagged(_)) => {
                                let _ = app.emit("sync-applied", ());
                            }
                            Err(RecvError::Closed) => break,
                        }
                    }
                });
                *server = Some(handle);
            }
            Err(e) => {
                log::warn!("Failed to start the sync server: {}", e);
            }
        }

        let port = server.as_ref().map_or(config.server.port, |h| h.port());
        let (coordinator, app, data_dir) = (self.coordinator.clone(), app.clone(), self.data_dir.clone());
        *discovery = Some(milanote_core::transport::start_lan_discovery(
            hex::encode(self.db.get_site_id().unwrap_or_default()),
            config.device_name.clone(),
            port,
            true,
            move |peer| {
                let (coordinator, app, data_dir) = (coordinator.clone(), app.clone(), data_dir.clone());
                tauri::async_runtime::spawn(async move {
                    coordinator.handle_discovered_peer(peer).await;
                    save_peers(&coordinator, &data_dir).await;
                    emit_status(&app, &coordinator).await;
                });
            },
        ));
    }

    pub async fn save_peers(&self) {
        save_peers(&self.coordinator, &self.data_dir).await;
    }

    pub fn notify_db_changed(&self) {
        if let Ok(guard) = self.server_handle.try_lock() {
            if let Some(ref handle) = *guard {
                if let Ok(ver) = self.db.get_db_version() {
                    let _ = handle.event_sender().send(ver);
                }
            }
        }
        let coordinator = self.coordinator.clone();
        tauri::async_runtime::spawn(async move {
            coordinator.fast_push_pending_changes().await;
        });
    }
}

/// One backup a day. Boards are opened more often than that, and a backup on each opening would
/// push out the older ones.
fn backup_daily(db: &Database, data_dir: &std::path::Path) {
    let dir = data_dir.join("backups");
    let recent = (chrono::Utc::now() - chrono::Duration::hours(20)).to_rfc3339();
    let has_recent = BackupManager::list_backups(&dir).is_ok_and(|all| all.iter().any(|b| b.label == "daily" && b.created_at > recent));
    if !has_recent {
        let _ = BackupManager::create_backup(&db.conn(), &dir, "daily");
        let _ = BackupManager::rotate_backups(&dir, 7, 1);
    }
}

pub async fn emit_status(app: &AppHandle, coordinator: &SyncCoordinator) {
    if let Ok(status) = coordinator.get_status().await {
        let _ = app.emit("sync-status-changed", &status);
    }
}

async fn save_peers(coordinator: &SyncCoordinator, data_dir: &std::path::Path) {
    let peers = coordinator.get_peers().await;
    let mut config = SyncConfig::load_or_default(data_dir);
    if config.peers != peers {
        config.peers = peers;
        let _ = config.save(data_dir);
    }
}

/// Fetches a board that was just joined. True once all of it is here.
async fn first_sync(coordinator: &SyncCoordinator, db: &Database) -> bool {
    let has_relay = coordinator.get_mailbox_url().await.is_some();
    let from_relay = has_relay && coordinator.sync_mailbox_cycle(MailboxCheck::Force).await.is_ok();
    let from_wifi = !from_relay && {
        let _ = coordinator.trigger_sync(None).await;
        // Set once a whole sync with that device went through.
        coordinator.get_status().await.is_ok_and(|s| s.peers.iter().any(|p| p.peer_id != "mailbox" && p.active_transport.is_some()))
    };
    (from_relay || from_wifi) && db.list_boards(None).is_ok_and(|b| !b.is_empty())
}

/// Real-time push from Wi-Fi peers: connects to each and syncs the moment it reports a change.
async fn listen_to_peers(coordinator: Arc<SyncCoordinator>, app: AppHandle) {
    let listening = Arc::new(Mutex::new(HashSet::<String>::new()));
    // Dropped with this task, which ends the listeners when the board closes.
    let mut listeners = tokio::task::JoinSet::new();
    loop {
        while listeners.try_join_next().is_some() {}
        let peers = if coordinator.is_lan_enabled() { coordinator.get_peers().await } else { Vec::new() };
        for peer in peers {
            if listening.lock().await.contains(&peer.site_id) {
                continue;
            }
            let Some(client) = coordinator.get_working_client_for_peer(&peer).await else { continue };
            let Some(mut stream) = client.subscribe() else { continue };
            listening.lock().await.insert(peer.site_id.clone());

            let (coordinator, app, listening) = (coordinator.clone(), app.clone(), listening.clone());
            listeners.spawn(async move {
                log::info!("Started real-time SSE listener for peer {} ({})", peer.name, peer.site_id);
                while let Some(event) = stream.next().await {
                    let milanote_core::transport::SyncEvent::ChangesAvailable { db_version } = event;
                    log::info!("SSE notification from peer {}: new db_version {}", peer.site_id, db_version);
                    let _ = coordinator.trigger_sync(None).await;
                    let _ = app.emit("sync-applied", ());
                    emit_status(&app, &coordinator).await;
                }
                log::warn!("SSE stream ended for peer {} ({})", peer.name, peer.site_id);
                listening.lock().await.remove(&peer.site_id);
            });
        }
        tokio::time::sleep(Duration::from_millis(1000)).await;
    }
}

/// The open space, as a command argument. The command fails when none is open, or when the call
/// was made for another one.
pub struct OpenSpace(Arc<ActiveSpace>);

impl Deref for OpenSpace {
    type Target = ActiveSpace;
    fn deref(&self) -> &ActiveSpace {
        &self.0
    }
}

/// The database of the open space, as a command argument.
pub struct Db(Arc<Database>);

impl Deref for Db {
    type Target = Database;
    fn deref(&self) -> &Database {
        &self.0
    }
}

impl<'de, R: Runtime> CommandArg<'de, R> for OpenSpace {
    fn from_command(command: CommandItem<'de, R>) -> Result<Self, InvokeError> {
        let active = command.message.webview_ref().state::<AppState>().active();
        let active = active.ok_or_else(|| InvokeError::from("No board is open"))?;
        match command.message.headers().get(SPACE_HEADER) {
            Some(id) if id.as_bytes() != active.id.as_bytes() => Err(InvokeError::from("That board is no longer open")),
            _ => Ok(Self(active)),
        }
    }
}

impl<'de, R: Runtime> CommandArg<'de, R> for Db {
    fn from_command(command: CommandItem<'de, R>) -> Result<Self, InvokeError> {
        OpenSpace::from_command(command).map(|space| Self(space.0.db.clone()))
    }
}

// --- Commands ---

#[derive(Serialize)]
pub struct Session {
    #[serde(flatten)]
    overview: SpaceOverview,
    /// Id of the open space.
    active: Option<String>,
}

#[tauri::command]
pub async fn get_session(state: State<'_, AppState>) -> Result<Session, String> {
    Ok(Session { overview: state.store.overview(), active: state.active().map(|a| a.id.clone()) })
}

#[tauri::command]
pub async fn log_in(app: AppHandle, state: State<'_, AppState>, username: String) -> Result<Account, String> {
    state.close(&app).await;
    let account = state.store.log_in(&username).map_err(err)?;
    state.check_now.notify_one();
    Ok(account)
}

#[tauri::command]
pub async fn log_out(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    state.close(&app).await;
    state.store.log_out().map_err(err)
}

#[tauri::command]
pub async fn rename_account(state: State<'_, AppState>, username: String) -> Result<Account, String> {
    state.store.rename_account(&username).map_err(err)
}

#[tauri::command]
pub async fn claim_boards(state: State<'_, AppState>, mine: bool, owner: Option<String>) -> Result<Space, String> {
    state.store.claim_boards(mine, owner.as_deref()).map_err(err)
}

#[tauri::command]
pub async fn create_own_space(state: State<'_, AppState>, relay_url: Option<String>) -> Result<Space, String> {
    state.store.create_own(relay_url.as_deref()).map_err(err)
}

#[tauri::command]
pub async fn join_space(state: State<'_, AppState>, code: String, mine: bool) -> Result<Space, String> {
    state.store.join(&code, mine).map_err(err)
}

#[tauri::command]
pub async fn open_space(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.open(&app, &id).await
}

#[tauri::command]
pub async fn close_space(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    state.close(&app).await;
    Ok(())
}

#[tauri::command]
pub async fn rename_space(state: State<'_, AppState>, id: String, name: String) -> Result<(), String> {
    state.store.rename(&id, &name).map_err(err)
}

#[tauri::command]
pub async fn set_space_mine(state: State<'_, AppState>, id: String, mine: bool) -> Result<(), String> {
    state.store.set_mine(&id, mine).map_err(err)
}

#[tauri::command]
pub async fn remove_space(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), String> {
    let _switching = state.switching.lock().await;
    if state.active().is_some_and(|a| a.id == id) {
        state.close_active(&app).await;
    }
    let _in_use = state.take_over(&id).await;
    state.store.remove(&id).map_err(err)
}

#[tauri::command]
pub async fn check_relay(url: String) -> Result<(), String> {
    milanote_core::transport::mailbox::check_relay(&url).await.map_err(err)
}

#[derive(Serialize)]
pub struct ShareLink {
    link: String,
    qr_svg: String,
    /// Without a relay the link only works on the same network, while this board is open.
    has_relay: bool,
}

#[tauri::command]
pub async fn get_share_link(state: State<'_, AppState>, active: OpenSpace) -> Result<ShareLink, String> {
    let space = state.store.get(&active.id).map_err(err)?;
    if space.kind != SpaceKind::Own {
        return Err("Only the owner can share this board".to_string());
    }
    let config = SyncConfig::load_or_default(&active.data_dir);
    let relay_url = mailbox_url(&config);
    let port = active.server_handle.lock().await.as_ref().map(|h| h.port());
    let hub_hints: Vec<_> = port
        .map(|port| crate::commands::get_local_ips().into_iter().map(|ip| format!("http://{}:{}", ip, port)).collect())
        .unwrap_or_default();
    if relay_url.is_none() && hub_hints.is_empty() {
        return Err("Add a cloud relay or turn on local Wi-Fi sync first, so others can reach this board.".to_string());
    }

    let has_relay = relay_url.is_some();
    let secret = KeyStore::load_secret(&active.data_dir).map_err(err)?.ok_or("This board has no key")?;
    let link = encode_share_link(&ShareInvite {
        secret,
        relay_url,
        hub_hints,
        hub_site_id: Some(hex::encode(active.db.get_site_id().map_err(err)?)),
        name: Some(space.name),
        owner: space.owner,
    })
    .map_err(err)?;
    Ok(ShareLink { qr_svg: generate_share_qr_svg(&link).map_err(err)?, link, has_relay })
}

/// Puts a full copy of the board on its relay, so the share link works for people who join later.
#[tauri::command]
pub async fn prepare_share(state: State<'_, AppState>, active: OpenSpace) -> Result<(), String> {
    let Some(relay_url) = active.coordinator.get_mailbox_url().await else { return Ok(()) };
    let previous = state.store.get(&active.id).map_err(err)?.shared_copy.filter(|c| c.relay_url == relay_url).map(|c| c.seq);
    match active.coordinator.share_full_copy(previous).await.map_err(err)? {
        Some(seq) if Some(seq) != previous => {
            state.store.set_shared_copy(&active.id, SharedCopy { relay_url, seq }).map_err(err)
        }
        _ => Ok(()),
    }
}

/// Copies an image into the open space from another one, for cards pasted between boards.
/// Returns its id here: ids depend on the board's key.
#[tauri::command]
pub async fn copy_image_from_space(state: State<'_, AppState>, active: OpenSpace, space_id: String, file_id: String) -> Result<String, String> {
    if !milanote_core::is_valid_file_id(&file_id) {
        return Err(format!("Invalid file ID: {}", file_id));
    }
    let source = state.store.get(&space_id).map_err(err)?;
    let bytes = FileStorage::open_dir(state.store.dir(&source).join("files")).and_then(|s| s.read_file(&file_id)).map_err(err)?;
    let new_id = milanote_core::compute_file_id(&active.sync_keys.file_key, &bytes);
    active.storage.store_file(&new_id, &bytes).map_err(err)?;
    Ok(new_id)
}
