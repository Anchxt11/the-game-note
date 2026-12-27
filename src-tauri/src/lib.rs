mod commands;
#[cfg(target_os = "linux")]
mod linux_frame_rate;
#[cfg(target_os = "linux")]
mod linux_vblank;
mod spaces;
mod wiki_commands;

use std::time::Duration;

use milanote_core::spaces::SpaceStore;
use milanote_core::sync::coordinator::MailboxCheck;
use spaces::{emit_status, AppState};
use tauri::{Emitter, Manager};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            // Use Tauri's own path resolver so the DB and files land inside
            // the platform-appropriate app data directory (e.g. ~/.local/share/com.anchit.gameNote/
            // on Linux or the internal app sandbox on Android).
            let app_data_dir = app
                .path()
                .app_data_dir()
                .expect("Failed to resolve app data directory");

            std::fs::create_dir_all(&app_data_dir)
                .expect("Failed to create app data directory");

            std::env::set_var("CRSQLITE_DATA_DIR", &app_data_dir);

            println!("App data: {}", app_data_dir.display());
            // Boards are opened from the opening screen (see spaces.rs), not here.
            let store = SpaceStore::open(&app_data_dir).expect("Fatal: failed to read the list of boards");
            app.manage(AppState::new(store));

            let app_checks = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                app_checks.state::<AppState>().run_closed_space_checks(app_checks.clone()).await;
            });

            #[cfg(target_os = "linux")]
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.with_webview(|webview| {
                    if !linux_frame_rate::follow_screen(&webview.inner()) {
                        log::info!("This WebKitGTK version keeps its default frame rate");
                    }
                    linux_frame_rate::pace_window(&webview.inner());
                });
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                if let Some(space) = window.try_state::<AppState>().and_then(|s| s.active()) {
                    // The app ends right after this, so it waits, but not for a slow network.
                    let _ = tauri::async_runtime::block_on(async {
                        tokio::time::timeout(Duration::from_millis(700), space.coordinator.leave_presence()).await
                    });
                }
            }
            if let tauri::WindowEvent::Focused(focused) = event {
                if *focused {
                    let Some(space) = window.try_state::<AppState>().and_then(|s| s.active()) else { return };
                    let app = window.app_handle().clone();
                    tauri::async_runtime::spawn(async move {
                        space.coordinator.resume().await;
                        if let Ok(results) = space.coordinator.trigger_sync_with(None, MailboxCheck::Refresh).await {
                            space.save_peers().await;
                            emit_status(&app, &space.coordinator).await;
                            if results.iter().any(|(_, s)| s.rows_pulled > 0 || s.rows_pushed > 0) {
                                let _ = app.emit("sync-applied", ());
                            }
                        }
                    });
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            // Accounts and boards
            spaces::get_session,
            spaces::log_in,
            spaces::log_out,
            spaces::rename_account,
            spaces::claim_boards,
            spaces::create_own_space,
            spaces::join_space,
            spaces::open_space,
            spaces::close_space,
            spaces::rename_space,
            spaces::set_space_mine,
            spaces::remove_space,
            spaces::check_relay,
            spaces::get_share_link,
            spaces::prepare_share,
            spaces::copy_image_from_space,
            commands::list_boards,
            commands::get_board_tree,
            commands::create_board,
            commands::delete_board,
            commands::get_board_elements,
            commands::get_elements_by_types,
            commands::update_element_positions,
            commands::create_element,
            commands::update_element_content,
            commands::update_element_style,
            commands::update_element_board_id,
            commands::delete_element,
            commands::change_elements,
            commands::get_card_conflicts,
            commands::resolve_card_conflict,
            commands::search_boards,
            commands::duplicate_board,
            commands::open_external_url,
            // Phase 5 Sync Commands
            commands::get_sync_config,
            commands::save_sync_config,
            commands::list_peers,
            commands::add_peer,
            commands::remove_peer,
            commands::test_peer,
            commands::test_mailbox,
            commands::trigger_sync,
            commands::get_sync_status,
            commands::set_whereabouts,
            commands::get_people_here,
            commands::set_app_visible,
            commands::export_sync_log,
            commands::update_board,
            commands::sync_forget_peer,
            commands::sync_clear_inactive_peers,
            // Phase 5 Image and Backup Commands (Task 5.7 & Task 5.11)
            commands::store_image_file,
            commands::get_image_file,
            commands::create_backup,
            commands::list_backups,
            commands::restore_backup,
            commands::export_backup,
            // Wiki entries
            wiki_commands::resolve_game_board,
            wiki_commands::list_type_packs,
            wiki_commands::ensure_game_wiki,
            wiki_commands::get_wiki_schema,
            wiki_commands::install_type_pack,
            wiki_commands::upsert_entry_type,
            wiki_commands::upsert_entry_field,
            wiki_commands::upsert_entry_template,
            wiki_commands::upsert_wiki_folder,
            wiki_commands::upsert_entry,
            wiki_commands::create_entry_from_template,
            wiki_commands::set_entry_value,
            wiki_commands::get_entry,
            wiki_commands::list_entries,
            wiki_commands::replace_entry_links,
            wiki_commands::get_backlinks,
            wiki_commands::search_all,
            wiki_commands::add_revision,
            wiki_commands::list_revisions,
            wiki_commands::restore_entry_revision,
            wiki_commands::archive_entry,
            wiki_commands::archive_entry_type,
            wiki_commands::list_archive,
            wiki_commands::restore_archived,
            wiki_commands::purge_archived,
            wiki_commands::purge_old_archive,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
