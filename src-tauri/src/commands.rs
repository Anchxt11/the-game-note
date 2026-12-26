use std::sync::atomic::Ordering;
use milanote_core::sync::config::SyncConfig;
use milanote_core::sync::coordinator::{MailboxCheck, PeerConfig, SyncStatus};
use milanote_core::sync::engine::SyncStats;
use milanote_core::transport::client::HttpClient;
use milanote_core::transport::{PeerHealth, Transport, TransportKind};
use milanote_core::{
    Board, BoardTreeNode, Element, ElementPositionUpdate, SearchResult,
};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_opener::OpenerExt;
use uuid::Uuid;

use crate::spaces::{emit_status, AppState, Db, OpenSpace};

#[tauri::command]
pub async fn list_boards(state: Db, parent_id: Option<Uuid>) -> Result<Vec<Board>, String> {
    state.list_boards(parent_id.as_ref()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_board_tree(state: Db) -> Result<Vec<BoardTreeNode>, String> {
    state.get_board_tree().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn create_board(
    state: Db,
    sync_state: OpenSpace,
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
pub async fn delete_board(state: Db, sync_state: OpenSpace, id: Uuid) -> Result<(), String> {
    // Deleting moves the board to the Archive (restore or purge from there).
    state.archive_board(&id).map_err(|e| e.to_string())?;
    sync_state.notify_db_changed();
    Ok(())
}

#[tauri::command]
pub async fn get_board_elements(state: Db, board_id: Uuid) -> Result<Vec<Element>, String> {
    state.get_board_elements(&board_id).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_elements_by_types(state: Db, types: Vec<String>) -> Result<Vec<Element>, String> {
    state.get_elements_by_types(&types).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn update_element_positions(
    state: Db,
    sync_state: OpenSpace,
    updates: Vec<ElementPositionUpdate>,
) -> Result<(), String> {
    state.batch_update_positions(&updates).map_err(|e| e.to_string())?;
    sync_state.notify_db_changed();
    Ok(())
}

#[tauri::command]
pub async fn create_element(state: Db, sync_state: OpenSpace, element: Element) -> Result<(), String> {
    state.create_element(&element).map_err(|e| e.to_string())?;
    sync_state.notify_db_changed();
    Ok(())
}

#[tauri::command]
pub async fn update_element_content(state: Db, sync_state: OpenSpace, id: Uuid, content: serde_json::Value) -> Result<(), String> {
    let elem = state.get_element(&id).map_err(|e| e.to_string())?;
    state.update_element_content(&id, &content, elem.style.as_ref()).map_err(|e| e.to_string())?;
    sync_state.notify_db_changed();
    Ok(())
}

#[tauri::command]
pub async fn update_element_style(state: Db, sync_state: OpenSpace, id: Uuid, style: Option<serde_json::Value>) -> Result<(), String> {
    state.update_element_style(&id, style.as_ref()).map_err(|e| e.to_string())?;
    sync_state.notify_db_changed();
    Ok(())
}

#[tauri::command]
pub async fn update_element_board_id(state: Db, sync_state: OpenSpace, id: Uuid, board_id: Uuid) -> Result<(), String> {
    state.update_element_board_id(&id, &board_id).map_err(|e| e.to_string())?;
    sync_state.notify_db_changed();
    Ok(())
}

#[tauri::command]
pub async fn delete_element(state: Db, sync_state: OpenSpace, id: Uuid) -> Result<(), String> {
    // Deleting moves the element to the Archive (restore or purge from there).
    state.archive_element(&id).map_err(|e| e.to_string())?;
    sync_state.notify_db_changed();
    Ok(())
}

#[tauri::command]
pub async fn sync_board_state(state: Db, sync_state: OpenSpace, board_id: Uuid, elements: Vec<Element>) -> Result<(), String> {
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
pub async fn search_boards(state: Db, query: String) -> Result<Vec<SearchResult>, String> {
    state.search_boards(&query).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn duplicate_board(
    state: Db,
    sync_state: OpenSpace,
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
pub async fn get_sync_config(sync_state: OpenSpace) -> Result<SyncConfig, String> {
    let mut config = SyncConfig::load_or_default(&sync_state.data_dir);
    config.peers = sync_state.coordinator.get_peers().await;
    Ok(config)
}

#[tauri::command]
pub async fn save_sync_config(
    #[allow(unused_variables)] app: AppHandle,
    sync_state: OpenSpace,
    config: SyncConfig,
) -> Result<(), String> {
    config
        .save(&sync_state.data_dir)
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

    sync_state.restart_network(&app, &config).await;
    Ok(())
}

pub fn get_local_ips() -> Vec<std::net::IpAddr> {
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
pub async fn list_peers(sync_state: OpenSpace) -> Result<Vec<PeerConfig>, String> {
    Ok(sync_state.coordinator.get_peers().await)
}

#[tauri::command]
pub async fn add_peer(
    sync_state: OpenSpace,
    peer: PeerConfig,
) -> Result<SyncConfig, String> {
    let mut config = SyncConfig::load_or_default(&sync_state.data_dir);
    if let Some(pos) = config.peers.iter().position(|p| p.site_id == peer.site_id) {
        config.peers[pos] = peer;
    } else {
        config.peers.push(peer);
    }
    config.save(&sync_state.data_dir).map_err(|e| e.to_string())?;
    sync_state.coordinator.update_peers(config.peers.clone()).await;
    Ok(config)
}

#[tauri::command]
pub async fn remove_peer(
    sync_state: OpenSpace,
    site_id: String,
) -> Result<SyncConfig, String> {
    let mut config = SyncConfig::load_or_default(&sync_state.data_dir);
    config.peers.retain(|p| p.site_id != site_id);
    config.save(&sync_state.data_dir).map_err(|e| e.to_string())?;
    sync_state.coordinator.update_peers(config.peers.clone()).await;
    Ok(config)
}

#[tauri::command]
pub async fn test_peer(
    sync_state: OpenSpace,
    url: String,
    kind: TransportKind,
) -> Result<PeerHealth, String> {
    let keys = sync_state.sync_keys.clone();
    let token = Some(keys.auth_token_hex());
    let client = HttpClient::new(url, kind, token, None, None, Some(keys));
    client.health().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn test_mailbox(
    sync_state: OpenSpace,
    url: String,
) -> Result<milanote_core::MailboxHealth, String> {
    let keys = sync_state.sync_keys.clone();
    let local_site_id = hex::encode(sync_state.db.get_site_id().map_err(|e| e.to_string())?);
    let client = milanote_core::MailboxClient::new(url, local_site_id, keys);
    client.health().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn trigger_sync(
    app: AppHandle,
    sync_state: OpenSpace,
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

    sync_state.save_peers().await;
    emit_status(&app, &sync_state.coordinator).await;

    // Reload the UI only when something arrived; a reload on every call would feed back into sync.
    if results.iter().any(|(_, s)| s.rows_pulled > 0) {
        let _ = app.emit("sync-applied", ());
    }

    Ok(results)
}

#[tauri::command]
pub async fn get_sync_status(sync_state: OpenSpace) -> Result<SyncStatus, String> {
    sync_state.coordinator.get_status().await.map_err(|e| e.to_string())
}

/// Called on Android when the app goes to the background or comes back. The process stays alive
/// for a while in the background, and checking the cloud relay with nobody looking would use up
/// its daily limit and the battery. So the last edits are sent, then syncing pauses.
#[tauri::command]
pub async fn set_app_visible(state: State<'_, AppState>, visible: bool) -> Result<(), String> {
    let changes = state.visibility_changes.clone();
    let change = changes.fetch_add(1, Ordering::SeqCst) + 1;
    let coordinator = state.active().map(|a| a.coordinator.clone());
    state.hidden.store(!visible, Ordering::SeqCst);
    let Some(coordinator) = coordinator else { return Ok(()) };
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
pub async fn export_sync_log(sync_state: OpenSpace) -> Result<String, String> {
    let status = sync_state.coordinator.get_status().await.map_err(|e| e.to_string())?;
    let config = SyncConfig::load_or_default(&sync_state.data_dir);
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
    state: Db,
    sync_state: OpenSpace,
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
    sync_state: OpenSpace,
    peer_id: String,
) -> Result<(), String> {
    sync_state.coordinator.forget_peer(&peer_id).await.map_err(|e| e.to_string())?;
    let mut config = SyncConfig::load_or_default(&sync_state.data_dir);
    config.peers.retain(|p| p.site_id != peer_id);
    let _ = config.save(&sync_state.data_dir);
    Ok(())
}

#[tauri::command]
pub async fn sync_clear_inactive_peers(
    sync_state: OpenSpace,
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
    sync_state: OpenSpace,
    base64_data: String,
) -> Result<StoredImageInfo, String> {
    use base64::prelude::*;
    let file_key = sync_state.sync_keys.file_key;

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
    sync_state: OpenSpace,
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
    sync_state: OpenSpace,
    label: Option<String>,
) -> Result<milanote_core::BackupInfo, String> {
    let backup_dir = sync_state.data_dir.join("backups");
    let label_str = label.unwrap_or_else(|| "manual".to_string());
    let conn = sync_state.db.conn();
    let info = milanote_core::BackupManager::create_backup(&conn, &backup_dir, &label_str)
        .map_err(|e| e.to_string())?;
    let _ = milanote_core::BackupManager::rotate_backups(&backup_dir, 7, 1);
    Ok(info)
}

#[tauri::command]
pub async fn list_backups(
    sync_state: OpenSpace,
) -> Result<Vec<milanote_core::BackupInfo>, String> {
    let backup_dir = sync_state.data_dir.join("backups");
    milanote_core::BackupManager::list_backups(&backup_dir).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn restore_backup(
    sync_state: OpenSpace,
    filename: String,
) -> Result<String, String> {
    let backup_dir = sync_state.data_dir.join("backups");
    let backup_path = backup_dir.join(&filename);

    let safety_path = sync_state
        .db
        .restore_from_backup(&backup_path)
        .map_err(|e| e.to_string())?;
    sync_state.notify_db_changed();
    Ok(safety_path.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn export_backup(
    sync_state: OpenSpace,
    target_path: String,
) -> Result<(), String> {
    let conn = sync_state.db.conn();
    milanote_core::BackupManager::export_backup_to_path(&conn, std::path::Path::new(&target_path))
        .map_err(|e| e.to_string())
}


