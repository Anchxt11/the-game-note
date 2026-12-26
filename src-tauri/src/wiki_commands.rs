//! Tauri commands for wiki entries, type packs, the link index, revisions and the Archive.

use milanote_core::models::{
    ArchivedItem, Backlink, Entry, EntryField, EntryTemplate, EntryType, EntryWithValues,
    LinkTarget, Revision, TypePackInfo, WikiFolder, WikiSchema,
};
use milanote_core::Database;
use serde_json::Value as JsonValue;
use tauri::State;
use uuid::Uuid;

use crate::sync_state::AppSyncState;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// The game board (top-level board under Home) that `board_id` belongs to.
#[tauri::command]
pub async fn resolve_game_board(state: State<'_, Database>, board_id: Uuid) -> Result<String, String> {
    state.resolve_game_board(&board_id).map(|id| id.to_string()).map_err(err)
}

#[tauri::command]
pub async fn list_type_packs(state: State<'_, Database>) -> Result<Vec<TypePackInfo>, String> {
    Ok(state.list_type_packs())
}

#[tauri::command]
pub async fn ensure_game_wiki(
    state: State<'_, Database>,
    sync_state: State<'_, AppSyncState>,
    game_board_id: String,
) -> Result<WikiSchema, String> {
    // Called on every wiki reload (including after each sync), so only announce a
    // change when default packs were actually installed; otherwise every sync would
    // trigger another sync.
    let (schema, installed) = state.ensure_game_wiki_reporting(&game_board_id).map_err(err)?;
    if installed {
        sync_state.notify_db_changed();
    }
    Ok(schema)
}

#[tauri::command]
pub async fn get_wiki_schema(state: State<'_, Database>, game_board_id: String) -> Result<WikiSchema, String> {
    state.get_wiki_schema(&game_board_id).map_err(err)
}

#[tauri::command]
pub async fn install_type_pack(
    state: State<'_, Database>,
    sync_state: State<'_, AppSyncState>,
    game_board_id: String,
    pack: String,
) -> Result<WikiSchema, String> {
    state.install_type_pack(&game_board_id, &pack).map_err(err)?;
    sync_state.notify_db_changed();
    state.get_wiki_schema(&game_board_id).map_err(err)
}

#[tauri::command]
pub async fn upsert_entry_type(state: State<'_, Database>, sync_state: State<'_, AppSyncState>, entry_type: EntryType) -> Result<(), String> {
    state.upsert_entry_type(&entry_type).map_err(err)?;
    sync_state.notify_db_changed();
    Ok(())
}

#[tauri::command]
pub async fn upsert_entry_field(state: State<'_, Database>, sync_state: State<'_, AppSyncState>, field: EntryField) -> Result<(), String> {
    state.upsert_entry_field(&field).map_err(err)?;
    sync_state.notify_db_changed();
    Ok(())
}

#[tauri::command]
pub async fn upsert_entry_template(state: State<'_, Database>, sync_state: State<'_, AppSyncState>, template: EntryTemplate) -> Result<(), String> {
    state.upsert_entry_template(&template).map_err(err)?;
    sync_state.notify_db_changed();
    Ok(())
}

#[tauri::command]
pub async fn upsert_wiki_folder(state: State<'_, Database>, sync_state: State<'_, AppSyncState>, folder: WikiFolder) -> Result<(), String> {
    state.upsert_wiki_folder(&folder).map_err(err)?;
    sync_state.notify_db_changed();
    Ok(())
}

#[tauri::command]
pub async fn upsert_entry(state: State<'_, Database>, sync_state: State<'_, AppSyncState>, entry: Entry) -> Result<Entry, String> {
    let e = state.upsert_entry(&entry).map_err(err)?;
    sync_state.notify_db_changed();
    Ok(e)
}

#[tauri::command]
pub async fn create_entry_from_template(
    state: State<'_, Database>,
    sync_state: State<'_, AppSyncState>,
    entry: Entry,
    template_id: Option<String>,
) -> Result<EntryWithValues, String> {
    let e = state.create_entry_from_template(&entry, template_id.as_deref()).map_err(err)?;
    sync_state.notify_db_changed();
    Ok(e)
}

#[tauri::command]
pub async fn set_entry_value(
    state: State<'_, Database>,
    sync_state: State<'_, AppSyncState>,
    entry_id: String,
    field_id: String,
    value: JsonValue,
) -> Result<(), String> {
    state.set_entry_value(&entry_id, &field_id, &value).map_err(err)?;
    sync_state.notify_db_changed();
    Ok(())
}

#[tauri::command]
pub async fn get_entry(state: State<'_, Database>, id: String) -> Result<EntryWithValues, String> {
    state.get_entry(&id).map_err(err)
}

#[tauri::command]
pub async fn list_entries(
    state: State<'_, Database>,
    game_board_id: String,
    type_id: Option<String>,
    shared_board_id: Option<String>,
) -> Result<Vec<EntryWithValues>, String> {
    state
        .list_entries(&game_board_id, type_id.as_deref(), shared_board_id.as_deref())
        .map_err(err)
}

#[tauri::command]
pub async fn replace_entry_links(
    state: State<'_, Database>,
    source_kind: String,
    source_id: String,
    links: Vec<LinkTarget>,
) -> Result<(), String> {
    state.replace_entry_links(&source_kind, &source_id, &links).map_err(err)
}

#[tauri::command]
pub async fn search_all(state: State<'_, Database>, query: String, limit: Option<usize>) -> Result<Vec<milanote_core::search::SearchHit>, String> {
    state.search_all(&query, limit.unwrap_or(60)).map_err(err)
}

#[tauri::command]
pub async fn get_backlinks(state: State<'_, Database>, entry_id: String) -> Result<Vec<Backlink>, String> {
    state.get_backlinks(&entry_id).map_err(err)
}

#[tauri::command]
pub async fn add_revision(
    state: State<'_, Database>,
    owner_kind: String,
    owner_id: String,
    snapshot: JsonValue,
    device: Option<String>,
) -> Result<Revision, String> {
    state.add_revision(&owner_kind, &owner_id, &snapshot, device.as_deref()).map_err(err)
}

#[tauri::command]
pub async fn list_revisions(state: State<'_, Database>, owner_kind: String, owner_id: String) -> Result<Vec<Revision>, String> {
    state.list_revisions(&owner_kind, &owner_id).map_err(err)
}

#[tauri::command]
pub async fn restore_entry_revision(
    state: State<'_, Database>,
    sync_state: State<'_, AppSyncState>,
    revision_id: String,
) -> Result<EntryWithValues, String> {
    let e = state.restore_entry_revision(&revision_id).map_err(err)?;
    sync_state.notify_db_changed();
    Ok(e)
}

#[tauri::command]
pub async fn archive_entry(state: State<'_, Database>, sync_state: State<'_, AppSyncState>, id: String) -> Result<(), String> {
    state.archive_entry(&id).map_err(err)?;
    sync_state.notify_db_changed();
    Ok(())
}

#[tauri::command]
pub async fn archive_entry_type(state: State<'_, Database>, sync_state: State<'_, AppSyncState>, id: String) -> Result<(), String> {
    state.archive_entry_type(&id).map_err(err)?;
    sync_state.notify_db_changed();
    Ok(())
}

#[tauri::command]
pub async fn list_archive(state: State<'_, Database>) -> Result<Vec<ArchivedItem>, String> {
    state.list_archive().map_err(err)
}

/// Restores any archived item; `kind` is "board", "element", "entry" or "entry_type".
#[tauri::command]
pub async fn restore_archived(
    state: State<'_, Database>,
    sync_state: State<'_, AppSyncState>,
    kind: String,
    id: String,
) -> Result<(), String> {
    match kind.as_str() {
        "board" => state.restore_board(&Uuid::parse_str(&id).map_err(err)?),
        "element" => state.restore_element(&Uuid::parse_str(&id).map_err(err)?),
        "entry" => state.restore_entry(&id),
        "entry_type" => state.restore_entry_type(&id),
        other => return Err(format!("Unknown archive kind: {}", other)),
    }
    .map_err(err)?;
    sync_state.notify_db_changed();
    Ok(())
}

/// Permanently deletes one archived item.
#[tauri::command]
pub async fn purge_archived(
    state: State<'_, Database>,
    sync_state: State<'_, AppSyncState>,
    kind: String,
    id: String,
) -> Result<(), String> {
    state.purge_archived(&kind, &id).map_err(err)?;
    sync_state.notify_db_changed();
    Ok(())
}

/// Permanently deletes everything archived more than `days` days ago.
#[tauri::command]
pub async fn purge_old_archive(
    state: State<'_, Database>,
    sync_state: State<'_, AppSyncState>,
    days: i64,
) -> Result<usize, String> {
    let cutoff = (chrono::Utc::now() - chrono::Duration::days(days)).to_rfc3339();
    let n = state.purge_archive_older_than(&cutoff).map_err(err)?;
    if n > 0 {
        sync_state.notify_db_changed();
    }
    Ok(n)
}
