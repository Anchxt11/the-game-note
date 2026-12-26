use std::sync::atomic::Ordering;
use std::sync::Arc;
use milanote_core::crypto::SyncKeys;
use milanote_core::pairing::{
    decode_pairing_code, encode_pairing_code, export_recovery_code, generate_pairing_qr_svg,
    generate_sync_secret, PairingPayload, PAIRING_VERSION,
};
use milanote_core::sync::config::{KeyStore, SyncConfig};
use milanote_core::sync::coordinator::{EndpointConfig, MailboxCheck, PeerConfig, SyncStatus};
use milanote_core::sync::engine::SyncStats;
use milanote_core::transport::client::HttpClient;
use milanote_core::transport::{PeerHealth, Transport, TransportKind};
use milanote_core::{
    Board, BoardTreeNode, Database, Element, ElementPositionUpdate, SearchResult,
};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_opener::OpenerExt;
use uuid::Uuid;

use crate::sync_state::AppSyncState;

#[tauri::command]
pub async fn list_boards(state: State<'_, Database>, parent_id: Option<Uuid>) -> Result<Vec<Board>, String> {
    state.list_boards(parent_id.as_ref()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_board_tree(state: State<'_, Database>) -> Result<Vec<BoardTreeNode>, String> {
    state.get_board_tree().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn create_board(
    state: State<'_, Database>,
    sync_state: State<'_, AppSyncState>,
    title: String,
    parent_id: Option<Uuid>,
    color_theme: Option<String>,
) -> Result<Board, String> {
    let board = Board {
        id: Uuid::new_v4(),
        parent_board_id: parent_id,
        title,
        color_theme,
        created_at: chrono::Utc::now(),
        updated_at: chrono::Utc::now(),
    };
    state.create_board(&board).map_err(|e| e.to_string())?;
    sync_state.notify_db_changed();
    Ok(board)
}

#[tauri::command]
pub async fn delete_board(state: State<'_, Database>, sync_state: State<'_, AppSyncState>, id: Uuid) -> Result<(), String> {
    // Deleting moves the board to the Archive (restore or purge from there).
    state.archive_board(&id).map_err(|e| e.to_string())?;
    sync_state.notify_db_changed();
    Ok(())
}

#[tauri::command]
pub async fn get_board_elements(state: State<'_, Database>, board_id: Uuid) -> Result<Vec<Element>, String> {
    state.get_board_elements(&board_id).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_elements_by_types(state: State<'_, Database>, types: Vec<String>) -> Result<Vec<Element>, String> {
    state.get_elements_by_types(&types).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn update_element_positions(
    state: State<'_, Database>,
    sync_state: State<'_, AppSyncState>,
    updates: Vec<ElementPositionUpdate>,
) -> Result<(), String> {
    state.batch_update_positions(&updates).map_err(|e| e.to_string())?;
    sync_state.notify_db_changed();
    Ok(())
}

#[tauri::command]
pub async fn create_element(state: State<'_, Database>, sync_state: State<'_, AppSyncState>, element: Element) -> Result<(), String> {
    state.create_element(&element).map_err(|e| e.to_string())?;
    sync_state.notify_db_changed();
    Ok(())
}

#[tauri::command]
pub async fn update_element_content(state: State<'_, Database>, sync_state: State<'_, AppSyncState>, id: Uuid, content: serde_json::Value) -> Result<(), String> {
    let elem = state.get_element(&id).map_err(|e| e.to_string())?;
    state.update_element_content(&id, &content, elem.style.as_ref()).map_err(|e| e.to_string())?;
    sync_state.notify_db_changed();
    Ok(())
}

#[tauri::command]
pub async fn update_element_style(state: State<'_, Database>, sync_state: State<'_, AppSyncState>, id: Uuid, style: Option<serde_json::Value>) -> Result<(), String> {
    state.update_element_style(&id, style.as_ref()).map_err(|e| e.to_string())?;
    sync_state.notify_db_changed();
    Ok(())
}

#[tauri::command]
pub async fn update_element_board_id(state: State<'_, Database>, sync_state: State<'_, AppSyncState>, id: Uuid, board_id: Uuid) -> Result<(), String> {
    state.update_element_board_id(&id, &board_id).map_err(|e| e.to_string())?;
    sync_state.notify_db_changed();
    Ok(())
}

#[tauri::command]
pub async fn delete_element(state: State<'_, Database>, sync_state: State<'_, AppSyncState>, id: Uuid) -> Result<(), String> {
    // Deleting moves the element to the Archive (restore or purge from there).
    state.archive_element(&id).map_err(|e| e.to_string())?;
    sync_state.notify_db_changed();
    Ok(())
}

#[tauri::command]
pub async fn sync_board_state(state: State<'_, Database>, sync_state: State<'_, AppSyncState>, board_id: Uuid, elements: Vec<Element>) -> Result<(), String> {
    let existing_elements = state.get_board_elements(&board_id).map_err(|e| e.to_string())?;
    let new_ids: std::collections::HashSet<Uuid> = elements.iter().map(|e| e.id).collect();
    
    // Delete missing elements
    for old_el in &existing_elements {
        if !new_ids.contains(&old_el.id) {
            let _ = state.archive_element(&old_el.id);
        }
    }
    
    // Update or create
    for el in elements {
        if existing_elements.iter().any(|old| old.id == el.id) {
            let _ = state.update_element_position(&ElementPositionUpdate {
                id: el.id,
                x: el.x,
                y: el.y,
                width: el.width,
                height: el.height,
                z_index: el.z_index,
            });
            let _ = state.update_element_content(&el.id, &el.content, el.style.as_ref());
            let _ = state.update_element_style(&el.id, el.style.as_ref());
        } else {
            let _ = state.create_element(&el);
        }
    }
    sync_state.notify_db_changed();
    Ok(())
}

#[tauri::command]
pub async fn search_boards(state: State<'_, Database>, query: String) -> Result<Vec<SearchResult>, String> {
    state.search_boards(&query).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn duplicate_board(
    state: State<'_, Database>,
    sync_state: State<'_, AppSyncState>,
    board_id: Uuid,
    new_title: Option<String>,
) -> Result<Board, String> {
    let board = state.duplicate_board(&board_id, None, new_title.as_deref()).map_err(|e| e.to_string())?;
    sync_state.notify_db_changed();
    Ok(board)
}

#[tauri::command]
pub async fn open_external_url(app: AppHandle, url: String) -> Result<(), String> {
    println!("Opening external URL in system browser: {}", url);
    app.opener().open_url(&url, None::<&str>).map_err(|e| e.to_string())
}

// --- Sync Commands ---

#[tauri::command]
pub async fn get_sync_config(sync_state: State<'_, AppSyncState>) -> Result<SyncConfig, String> {
    let mut config = SyncConfig::load_or_default(&sync_state.app_data_dir);
    config.peers = sync_state.coordinator.get_peers().await;
    Ok(config)
}

#[tauri::command]
pub async fn save_sync_config(
    #[allow(unused_variables)] app: AppHandle,
    sync_state: State<'_, AppSyncState>,
    config: SyncConfig,
) -> Result<(), String> {
    config
        .save(&sync_state.app_data_dir)
        .map_err(|e| e.to_string())?;

    sync_state
        .coordinator
        .update_peers(config.peers.clone())
        .await;

    let m_url = if config.mailbox.enabled && !config.mailbox.url.is_empty() {
        Some(config.mailbox.url.clone())
    } else {
        None
    };
    sync_state.coordinator.set_mailbox_url(m_url).await;

    restart_sync_server_internal(&app, &sync_state, &config).await;
    Ok(())
}

pub async fn restart_sync_server_internal(
    app: &AppHandle,
    sync_state: &AppSyncState,
    config: &SyncConfig,
) {
    // 1. Update coordinator LAN state
    sync_state.coordinator.set_lan_enabled(config.server.enabled);

    // 2. Stop old server
    let mut handle_guard = sync_state.server_handle.lock().await;
    if let Some(old) = handle_guard.take() {
        old.stop_and_wait().await;
    }

    // 3. Stop old discovery handle
    let mut disc_guard = sync_state.discovery_handle.lock().await;
    if let Some(old_disc) = disc_guard.take() {
        old_disc.stop();
    }

    if config.server.enabled {
        let token = {
            let k = sync_state.sync_keys.read().await;
            k.as_ref().map(|k| k.auth_token_hex())
        };
        let keys = { sync_state.sync_keys.read().await.clone() };
        let app_handle_for_post = app.clone();
        let server_cfg = milanote_core::transport::ServerConfig {
            host: std::net::IpAddr::V4(std::net::Ipv4Addr::UNSPECIFIED),
            port: config.server.port,
            auth_token: token,
            device_name: Some(config.device_name.clone()),
            sync_keys: keys,
            on_change_applied: Some(Arc::new(move || {
                let _ = app_handle_for_post.emit("sync-applied", ());
            })),
        };
        match milanote_core::transport::start_sync_server(
            server_cfg,
            sync_state.db.clone(),
            Some(sync_state.storage.clone()),
        )
        .await
        {
            Ok(handle) => {
                let mut rx = handle.event_sender().subscribe();
                let app_handle_for_server = app.clone();
                let coordinator = sync_state.coordinator.clone();
                tauri::async_runtime::spawn(async move {
                    loop {
                        match rx.recv().await {
                            Ok(_db_ver) => {
                                let _ = app_handle_for_server.emit("sync-applied", ());
                                let _ = app_handle_for_server.emit(
                                    "sync-status-changed",
                                    &coordinator.get_status().await.ok(),
                                );
                            }
                            Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                                let _ = app_handle_for_server.emit("sync-applied", ());
                            }
                            Err(tokio::sync::broadcast::error::RecvError::Closed) => {
                                break;
                            }
                        }
                    }
                });
                *handle_guard = Some(handle);
            }
            Err(e) => {
                log::error!("Failed to start sync server: {}", e);
            }
        }

        // Restart LAN discovery broadcaster and listener
        let my_site_id = hex::encode(sync_state.db.get_site_id().unwrap_or_default());
        let my_device_name = config.device_name.clone();
        let my_port = handle_guard.as_ref().map(|h| h.port()).unwrap_or(config.server.port);
        let coord_discovery = sync_state.coordinator.clone();
        let app_discovery = app.clone();
        let app_data_dir = sync_state.app_data_dir.clone();
        let new_disc = milanote_core::transport::start_lan_discovery(
            my_site_id,
            my_device_name,
            my_port,
            true,
            move |peer| {
                let coord = coord_discovery.clone();
                let app_handle = app_discovery.clone();
                let app_data_dir = app_data_dir.clone();
                tauri::async_runtime::spawn(async move {
                    coord.handle_discovered_peer(peer).await;
                    let updated_peers = coord.get_peers().await;
                    let mut config = SyncConfig::load_or_default(&app_data_dir);
                    if config.peers != updated_peers {
                        config.peers = updated_peers;
                        let _ = config.save(&app_data_dir);
                    }
                    let _ = app_handle.emit("sync-status-changed", &coord.get_status().await.ok());
                });
            },
        );
        *disc_guard = Some(new_disc);
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct StartPairingResponse {
    pub pairing_code: String,
    pub qr_svg: String,
    pub recovery_code: String,
    pub hub_hints: Vec<String>,
}

#[tauri::command]
pub async fn start_pairing(
    sync_state: State<'_, AppSyncState>,
) -> Result<StartPairingResponse, String> {
    let secret = match KeyStore::load_secret(&sync_state.app_data_dir).map_err(|e| e.to_string())? {
        Some(s) => s,
        None => {
            let fresh = generate_sync_secret();
            KeyStore::save_secret(&sync_state.app_data_dir, &fresh)
                .map_err(|e| e.to_string())?;
            fresh
        }
    };

    let keys = Arc::new(SyncKeys::derive_from_secret(&secret));
    sync_state.set_keys(keys).await;

    let config = SyncConfig::load_or_default(&sync_state.app_data_dir);
    let server_port = {
        let lock = sync_state.server_handle.lock().await;
        lock.as_ref().map(|h| h.port()).unwrap_or(config.server.port)
    };
    let mut hub_hints = Vec::new();
    let local_ips = get_local_ips();
    for ip in local_ips {
        hub_hints.push(format!("http://{}:{}", ip, server_port));
    }

    let hub_site_id = hex::encode(sync_state.db.get_site_id().map_err(|e| e.to_string())?);

    let payload = PairingPayload {
        v: PAIRING_VERSION,
        sync_secret: hex::encode(secret),
        hub_hints: hub_hints.clone(),
        mailbox_url: if config.mailbox.enabled && !config.mailbox.url.is_empty() {
            Some(config.mailbox.url.clone())
        } else {
            None
        },
        hub_site_id: Some(hub_site_id),
    };

    let pairing_code = encode_pairing_code(&payload).map_err(|e| e.to_string())?;
    let qr_svg = generate_pairing_qr_svg(&payload).map_err(|e| e.to_string())?;
    let recovery_code = export_recovery_code(&secret);

    Ok(StartPairingResponse {
        pairing_code,
        qr_svg,
        recovery_code,
        hub_hints,
    })
}

fn get_local_ips() -> Vec<std::net::IpAddr> {
    let mut ips = Vec::new();
    for target in &["8.8.8.8:80", "1.1.1.1:80", "192.168.1.1:80", "10.0.0.1:80", "172.16.0.1:80"] {
        if let Ok(socket) = std::net::UdpSocket::bind("0.0.0.0:0") {
            if socket.connect(target).is_ok() {
                if let Ok(local) = socket.local_addr() {
                    let ip = local.ip();
                    if !ip.is_loopback() && !ips.contains(&ip) {
                        ips.push(ip);
                    }
                }
            }
        }
    }
    ips
}

#[tauri::command]
pub async fn complete_pairing(
    app: AppHandle,
    sync_state: State<'_, AppSyncState>,
    code: String,
) -> Result<SyncConfig, String> {
    let payload = decode_pairing_code(&code).map_err(|e| e.to_string())?;
    let secret_bytes = hex::decode(&payload.sync_secret).map_err(|e| e.to_string())?;
    let secret: [u8; 32] = secret_bytes
        .as_slice()
        .try_into()
        .map_err(|_| "Invalid secret length".to_string())?;

    KeyStore::save_secret(&sync_state.app_data_dir, &secret).map_err(|e| e.to_string())?;
    let keys = Arc::new(SyncKeys::derive_from_secret(&secret));
    sync_state.set_keys(keys).await;

    let mut config = SyncConfig::load_or_default(&sync_state.app_data_dir);
    if let Some(m_url) = payload.mailbox_url {
        if !m_url.is_empty() {
            config.mailbox.enabled = true;
            config.mailbox.url = m_url;
        }
    }

    // Add hub endpoints if provided (ignoring loopback/localhost)
    if !payload.hub_hints.is_empty() {
        let endpoints: Vec<EndpointConfig> = payload
            .hub_hints
            .into_iter()
            .filter(|url| !url.contains("localhost") && !url.contains("127.0.0.1"))
            .map(|url| {
                let kind = if url.contains("100.") || url.contains(".ts.net") {
                    TransportKind::Tailscale
                } else {
                    TransportKind::Lan
                };
                EndpointConfig { kind, url }
            })
            .collect();

        let site_id = payload
            .hub_site_id
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "paired-hub".to_string());

        let peer = PeerConfig {
            site_id: site_id.clone(),
            name: "Paired Hub".to_string(),
            endpoints,
        };

        if let Some(pos) = config.peers.iter().position(|p| p.name == "Paired Hub" || p.site_id == site_id) {
            config.peers[pos] = peer;
        } else {
            config.peers.push(peer);
        }
    }

    config.save(&sync_state.app_data_dir).map_err(|e| e.to_string())?;
    sync_state.coordinator.update_peers(config.peers.clone()).await;

    let m_url = if config.mailbox.enabled && !config.mailbox.url.is_empty() {
        Some(config.mailbox.url.clone())
    } else {
        None
    };
    sync_state.coordinator.set_mailbox_url(m_url).await;

    // Restart sync server with the newly paired auth token and sync keys
    restart_sync_server_internal(&app, &sync_state, &config).await;

    // Trigger initial sync in background
    let coordinator = sync_state.coordinator.clone();
    let app_handle = app.clone();
    let app_data_dir = sync_state.app_data_dir.clone();
    tauri::async_runtime::spawn(async move {
        if let Ok(results) = coordinator.trigger_sync_with(None, MailboxCheck::Force).await {
            let updated_peers = coordinator.get_peers().await;
            let mut config = SyncConfig::load_or_default(&app_data_dir);
            if config.peers != updated_peers {
                config.peers = updated_peers;
                let _ = config.save(&app_data_dir);
            }
            let _ = app_handle.emit("sync-status-changed", &coordinator.get_status().await.ok());
            let pulled_rows: usize = results.iter().map(|(_, s)| s.rows_pulled).sum();
            if pulled_rows > 0 {
                let _ = app_handle.emit("sync-applied", ());
            }
        }
    });

    Ok(config)
}

#[tauri::command]
pub async fn list_peers(sync_state: State<'_, AppSyncState>) -> Result<Vec<PeerConfig>, String> {
    Ok(sync_state.coordinator.get_peers().await)
}

#[tauri::command]
pub async fn add_peer(
    sync_state: State<'_, AppSyncState>,
    peer: PeerConfig,
) -> Result<SyncConfig, String> {
    let mut config = SyncConfig::load_or_default(&sync_state.app_data_dir);
    if let Some(pos) = config.peers.iter().position(|p| p.site_id == peer.site_id) {
        config.peers[pos] = peer;
    } else {
        config.peers.push(peer);
    }
    config.save(&sync_state.app_data_dir).map_err(|e| e.to_string())?;
    sync_state.coordinator.update_peers(config.peers.clone()).await;
    Ok(config)
}

#[tauri::command]
pub async fn remove_peer(
    sync_state: State<'_, AppSyncState>,
    site_id: String,
) -> Result<SyncConfig, String> {
    let mut config = SyncConfig::load_or_default(&sync_state.app_data_dir);
    config.peers.retain(|p| p.site_id != site_id);
    config.save(&sync_state.app_data_dir).map_err(|e| e.to_string())?;
    sync_state.coordinator.update_peers(config.peers.clone()).await;
    Ok(config)
}

#[tauri::command]
pub async fn test_peer(
    sync_state: State<'_, AppSyncState>,
    url: String,
    kind: TransportKind,
) -> Result<PeerHealth, String> {
    let token = {
        let k = sync_state.sync_keys.read().await;
        k.as_ref().map(|k| k.auth_token_hex())
    };
    let keys = { sync_state.sync_keys.read().await.clone() };
    let client = HttpClient::new(url, kind, token, None, None, keys);
    client.health().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn test_mailbox(
    sync_state: State<'_, AppSyncState>,
    url: String,
) -> Result<milanote_core::MailboxHealth, String> {
    let keys = {
        let k = sync_state.sync_keys.read().await;
        k.clone().ok_or_else(|| "No sync secret configured".to_string())?
    };
    let local_site_id = hex::encode(sync_state.db.get_site_id().map_err(|e| e.to_string())?);
    let client = milanote_core::MailboxClient::new(url, local_site_id, keys);
    client.health().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn trigger_sync(
    app: AppHandle,
    sync_state: State<'_, AppSyncState>,
    peer_id: Option<String>,
    mode: Option<String>,
) -> Result<Vec<(String, SyncStats)>, String> {
    let check = match mode.as_deref() {
        Some("force") => MailboxCheck::Force,
        Some("refresh") => MailboxCheck::Refresh,
        _ => MailboxCheck::IfDue,
    };
    let results = sync_state
        .coordinator
        .trigger_sync_with(peer_id.as_deref(), check)
        .await
        .map_err(|e| e.to_string())?;

    let updated_peers = sync_state.coordinator.get_peers().await;
    let mut config = SyncConfig::load_or_default(&sync_state.app_data_dir);
    if config.peers != updated_peers {
        config.peers = updated_peers;
        let _ = config.save(&sync_state.app_data_dir);
    }

    if let Ok(status) = sync_state.coordinator.get_status().await {
        let _ = app.emit("sync-status-changed", &status);
    }

    // Reload the UI only when something arrived; a reload on every call would feed back into sync.
    if results.iter().any(|(_, s)| s.rows_pulled > 0) {
        let _ = app.emit("sync-applied", ());
    }

    Ok(results)
}

#[tauri::command]
pub async fn get_sync_status(sync_state: State<'_, AppSyncState>) -> Result<SyncStatus, String> {
    sync_state.coordinator.get_status().await.map_err(|e| e.to_string())
}

/// Called on Android when the app goes to the background or comes back. The process stays alive
/// for a while in the background, and checking the cloud relay with nobody looking would use up
/// its daily limit and the battery. So the last edits are sent, then syncing pauses.
#[tauri::command]
pub async fn set_app_visible(sync_state: State<'_, AppSyncState>, visible: bool) -> Result<(), String> {
    let coordinator = sync_state.coordinator.clone();
    let changes = sync_state.visibility_changes.clone();
    let change = changes.fetch_add(1, Ordering::SeqCst) + 1;
    if visible {
        if coordinator.is_paused() {
            coordinator.resume().await;
        }
    } else {
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(tokio::time::Duration::from_secs(15)).await;
            if changes.load(Ordering::SeqCst) != change {
                return;
            }
            let _ = coordinator.trigger_sync(None).await;
            if changes.load(Ordering::SeqCst) == change {
                coordinator.pause().await;
            }
        });
    }
    Ok(())
}

#[tauri::command]
pub async fn export_sync_log(sync_state: State<'_, AppSyncState>) -> Result<String, String> {
    let status = sync_state.coordinator.get_status().await.map_err(|e| e.to_string())?;
    let config = SyncConfig::load_or_default(&sync_state.app_data_dir);
    let site_id = hex::encode(sync_state.db.get_site_id().map_err(|e| e.to_string())?);
    let log = serde_json::json!({
        "device_name": config.device_name,
        "site_id": site_id,
        "role": config.role,
        "status": status,
        "peers_configured": config.peers.len(),
    });
    Ok(serde_json::to_string_pretty(&log).unwrap_or_default())
}

#[tauri::command]
pub async fn update_board(
    state: State<'_, Database>,
    sync_state: State<'_, AppSyncState>,
    id: Uuid,
    title: Option<String>,
    color_theme: Option<String>,
) -> Result<Board, String> {
    let board = state.update_board(&id, title.as_deref(), color_theme.as_deref().map(Some), None)
        .map_err(|e| e.to_string())?;
    sync_state.notify_db_changed();
    Ok(board)
}

#[tauri::command]
pub async fn sync_forget_peer(
    sync_state: State<'_, AppSyncState>,
    peer_id: String,
) -> Result<(), String> {
    sync_state.coordinator.forget_peer(&peer_id).await.map_err(|e| e.to_string())?;
    let mut config = SyncConfig::load_or_default(&sync_state.app_data_dir);
    config.peers.retain(|p| p.site_id != peer_id);
    let _ = config.save(&sync_state.app_data_dir);
    Ok(())
}

#[tauri::command]
pub async fn sync_clear_inactive_peers(
    sync_state: State<'_, AppSyncState>,
) -> Result<(), String> {
    sync_state.coordinator.clear_inactive_peers().await.map_err(|e| e.to_string())
}

#[derive(Debug, Clone, Serialize, serde::Deserialize)]
pub struct StoredImageInfo {
    pub file_id: String,
    pub mime_type: String,
    pub size_bytes: usize,
}

#[tauri::command]
pub async fn store_image_file(
    sync_state: State<'_, AppSyncState>,
    base64_data: String,
) -> Result<StoredImageInfo, String> {
    use base64::prelude::*;
    let sync_keys = sync_state.sync_keys.read().await.clone();
    let file_key = match sync_keys {
        Some(ref k) => k.file_key,
        None => [0u8; 32],
    };

    let (mime_type, raw_bytes) = if let Some(comma_pos) = base64_data.find(',') {
        let header = &base64_data[..comma_pos];
        let payload = &base64_data[comma_pos + 1..];
        let mime = header
            .strip_prefix("data:")
            .and_then(|h| h.split(';').next())
            .unwrap_or("image/png")
            .to_string();
        let bytes = BASE64_STANDARD
            .decode(payload.trim())
            .map_err(|e| format!("Invalid base64 payload: {}", e))?;
        (mime, bytes)
    } else {
        let bytes = BASE64_STANDARD
            .decode(base64_data.trim())
            .map_err(|e| format!("Invalid base64 payload: {}", e))?;
        ("image/png".to_string(), bytes)
    };

    let file_id = milanote_core::compute_file_id(&file_key, &raw_bytes);
    sync_state
        .storage
        .store_file(&file_id, &raw_bytes)
        .map_err(|e| e.to_string())?;

    let size_bytes = raw_bytes.len();
    Ok(StoredImageInfo {
        file_id,
        mime_type,
        size_bytes,
    })
}

#[tauri::command]
pub async fn get_image_file(
    sync_state: State<'_, AppSyncState>,
    file_id: String,
) -> Result<String, String> {
    use base64::prelude::*;
    if !milanote_core::is_valid_file_id(&file_id) {
        return Err(format!("Invalid file ID: {}", file_id));
    }
    let bytes = sync_state
        .storage
        .read_file(&file_id)
        .map_err(|e| e.to_string())?;

    let mime = if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        "image/jpeg"
    } else if bytes.starts_with(b"GIF8") {
        "image/gif"
    } else if bytes.starts_with(b"RIFF") && bytes.len() > 12 && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else if bytes.starts_with(b"<svg") || bytes.starts_with(b"<?xml") {
        "image/svg+xml"
    } else {
        "image/png"
    };

    let b64 = BASE64_STANDARD.encode(&bytes);
    Ok(format!("data:{};base64,{}", mime, b64))
}

#[tauri::command]
pub async fn create_backup(
    sync_state: State<'_, AppSyncState>,
    label: Option<String>,
) -> Result<milanote_core::BackupInfo, String> {
    let backup_dir = sync_state.app_data_dir.join("backups");
    let label_str = label.unwrap_or_else(|| "manual".to_string());
    let conn = sync_state.db.conn();
    let info = milanote_core::BackupManager::create_backup(&conn, &backup_dir, &label_str)
        .map_err(|e| e.to_string())?;
    let _ = milanote_core::BackupManager::rotate_backups(&backup_dir, 7, 1);
    Ok(info)
}

#[tauri::command]
pub async fn list_backups(
    sync_state: State<'_, AppSyncState>,
) -> Result<Vec<milanote_core::BackupInfo>, String> {
    let backup_dir = sync_state.app_data_dir.join("backups");
    milanote_core::BackupManager::list_backups(&backup_dir).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn restore_backup(
    sync_state: State<'_, AppSyncState>,
    filename: String,
) -> Result<String, String> {
    let backup_dir = sync_state.app_data_dir.join("backups");
    let backup_path = backup_dir.join(&filename);
    let active_db_path = sync_state.app_data_dir.join("milanote.db");

    let safety_path = milanote_core::BackupManager::restore_from_backup(&backup_path, &active_db_path)
        .map_err(|e| e.to_string())?;
    sync_state.notify_db_changed();
    Ok(safety_path.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn export_backup(
    sync_state: State<'_, AppSyncState>,
    target_path: String,
) -> Result<(), String> {
    let conn = sync_state.db.conn();
    milanote_core::BackupManager::export_backup_to_path(&conn, std::path::Path::new(&target_path))
        .map_err(|e| e.to_string())
}


