mod audio;
mod commands;
mod integrity;
mod library;
mod media;
mod network;
mod playlist_import;
mod tags;

use audio::AudioEngine;
use audio::state::AudioEngineConfig;
use commands::AppState;
use library::LibraryDb;
use media::MediaSession;
use network::media_server::playback::RemotePlaybackResolver;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let db_path = dirs::data_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("astra")
        .join("library.db");
    let db = LibraryDb::open(&db_path).expect("failed to open library database");

    // Create and initialize audio engine
    let audio_engine = AudioEngine::new(AudioEngineConfig {
        remote_playback: Some(Arc::new(RemotePlaybackResolver::new(db.clone()))),
        ..Default::default()
    });
    audio_engine
        .initialize()
        .expect("failed to initialize audio engine");

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_log::Builder::default().build())
        .manage(AppState::new(db, (*audio_engine.shared_state()).clone()))
        .manage(audio_engine)
        .setup(|app| {
            // Windows and Linux use TAstra's custom title bar instead of the
            // native window frame.
            #[cfg(any(target_os = "windows", target_os = "linux"))]
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_decorations(false);
            }

            // Start the audio event emitter
            let engine = app.state::<AudioEngine>();
            engine.start_event_emitter(app.handle().clone());

            // Now Playing must attach on the main run loop (macOS
            // MPRemoteCommandCenter), while publishing can run on Tokio.
            let session = MediaSession::new(app.handle().clone());
            let main_session = session.clone();
            app.handle()
                .run_on_main_thread(move || main_session.attach())?;
            session.start_publisher(engine.shared_state());
            app.manage(session);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            greet,
            // Library
            commands::library_add_folder,
            commands::library_remove_folder,
            commands::library_folders,
            commands::library_scan,
            commands::library_start_flac_integrity,
            commands::library_remove_missing,
            commands::library_tracks,
            commands::library_track,
            commands::library_artists,
            commands::library_counts,
            commands::library_albums,
            commands::library_album_tracks,
            commands::library_artist_tracks,
            commands::library_playlists,
            commands::library_create_playlist,
            commands::library_create_dynamic_playlist,
            commands::library_update_dynamic_playlist,
            commands::library_import_playlist,
            commands::library_delete_playlist,
            commands::library_add_track_to_playlist,
            commands::library_remove_track_from_playlist,
            commands::library_playlist_tracks,
            commands::library_record_playlist_play,
            commands::library_track_preferences,
            commands::library_favorite_tracks,
            commands::library_set_track_rating,
            commands::library_set_track_favorite,
            commands::library_record_track_play,
            commands::library_record_listened_seconds,
            commands::library_listening_stats,
            commands::library_get_listening_history_status,
            commands::library_checkpoint_listening_session,
            commands::library_listening_stats_dashboard,
            commands::library_clear_detailed_listening_history,
            commands::library_recent_tracks,
            commands::library_lyrics,
            commands::library_track_art,
            // App stats
            commands::app_stats,
            // Network
            commands::scrobble_submit,
            commands::lan_devices,
            commands::discord_set_enabled,
            commands::discord_get_status,
            commands::phone_remote_start,
            commands::phone_remote_stop,
            commands::phone_remote_status,
            commands::phone_remote_approve,
            commands::phone_remote_deny,
            commands::phone_remote_revoke,
            // Media servers
            commands::media_servers_list,
            commands::media_server_add,
            commands::media_server_update,
            commands::media_server_remove,
            commands::media_server_test,
            commands::media_server_sync,
            // Audio
            audio::engine::audio_play_track,
            audio::engine::audio_queue_next_track,
            audio::engine::audio_toggle_playback,
            audio::engine::audio_pause,
            audio::engine::audio_resume,
            audio::engine::audio_seek,
            audio::engine::audio_set_volume,
            audio::engine::audio_get_output_devices,
            audio::engine::audio_set_output_device,
            audio::engine::audio_set_playback_output_mode,
            audio::engine::audio_set_native_dsp_settings,
            audio::engine::audio_prepare_crossfade,
            audio::engine::audio_clear_crossfade,
            audio::engine::audio_get_state,
            audio::engine::audio_set_visualizer_settings,
            audio::engine::audio_get_visualizer_settings,
            audio::engine::audio_set_visualizer_enabled,
            // OS Now Playing / media keys
            media::media_update_context,
            media::media_status,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}
