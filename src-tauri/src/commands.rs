use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::thread;

use serde::Serialize;
use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, get_current_pid};
use tauri::{AppHandle, Emitter, State};

use crate::audio::state::SharedAudioState;
use crate::integrity::{FlacIntegrityTarget, scan_flac_files};
use crate::library::{
    LibraryDb, ListeningCheckpointResult, ListeningHistoryStatus, ListeningSessionCheckpoint,
    ListeningStats, ListeningStatsDashboard, MediaServerInfo, Playlist, PlaylistImportResult,
    RankedTrack, ScanProgress, Track, TrackPreference,
};
use crate::network::media_server::{
    MediaServerInput, MediaServerSyncProgress, MediaServerSyncResult, MediaServerUpdateInput,
};
use crate::tags::{read_lrc_sidecar, read_tags};

#[derive(serde::Serialize)]
pub struct AppStats {
    pub memory_mb: u64,
    pub cpu_percent: f32,
}

static SYS: OnceLock<Mutex<System>> = OnceLock::new();

fn sys() -> &'static Mutex<System> {
    SYS.get_or_init(|| Mutex::new(System::new()))
}

pub struct AppState {
    pub db: LibraryDb,
    pub discord: crate::network::discord::DiscordRpcService,
    pub phone_remote: crate::network::remote::PhoneRemoteService,
}

impl AppState {
    pub fn new(db: LibraryDb, shared_state: SharedAudioState) -> Self {
        let phone_remote = crate::network::remote::PhoneRemoteService::new(shared_state.clone(), db.clone());
        Self {
            db,
            discord: crate::network::discord::DiscordRpcService::new(shared_state),
            phone_remote,
        }
    }
}

// ---------------------------------------------------------------------------
// Library
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn library_add_folder(state: State<'_, AppState>, path: String) -> Result<(), String> {
    state
        .db
        .add_folder(Path::new(&path))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn library_remove_folder(state: State<'_, AppState>, path: String) -> Result<(), String> {
    state
        .db
        .remove_folder(Path::new(&path))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn library_folders(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    state.db.folders().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn library_scan(state: State<'_, AppState>, app: AppHandle) -> Result<ScanProgress, String> {
    state.db.scan(app).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn library_remove_missing(state: State<'_, AppState>) -> Result<usize, String> {
    state.db.remove_missing().map_err(|e| e.to_string())
}

static FLAC_INTEGRITY_RUNNING: AtomicBool = AtomicBool::new(false);

struct FlacIntegrityRunGuard;

impl Drop for FlacIntegrityRunGuard {
    fn drop(&mut self) {
        FLAC_INTEGRITY_RUNNING.store(false, Ordering::SeqCst);
    }
}

/// Start a read-only FLAC integrity check in the background. Progress and the
/// final report are delivered through library:flac-integrity-* events.
#[tauri::command]
pub fn library_start_flac_integrity(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    if FLAC_INTEGRITY_RUNNING.swap(true, Ordering::SeqCst) {
        return Err("A FLAC integrity check is already running.".to_string());
    }

    let tracks = match state.db.flac_tracks() {
        Ok(tracks) => tracks,
        Err(error) => {
            FLAC_INTEGRITY_RUNNING.store(false, Ordering::SeqCst);
            return Err(error.to_string());
        }
    };
    let targets = tracks
        .into_iter()
        .map(|track| FlacIntegrityTarget {
            path: track.path,
            title: track.title,
        })
        .collect();

    thread::Builder::new()
        .name("flac-integrity".to_string())
        .spawn(move || {
            let _guard = FlacIntegrityRunGuard;
            let report = scan_flac_files(targets, |progress| {
                let _ = app.emit("library:flac-integrity-progress", progress);
            });
            let _ = app.emit("library:flac-integrity-complete", report);
        })
        .map(|_| ())
        .map_err(|error| {
            FLAC_INTEGRITY_RUNNING.store(false, Ordering::SeqCst);
            format!("Could not start FLAC integrity check: {error}")
        })
}

#[tauri::command]
pub fn library_tracks(
    state: State<'_, AppState>,
    offset: i64,
    limit: i64,
    query: Option<String>,
    artist: Option<String>,
    album: Option<String>,
) -> Result<Vec<Track>, String> {
    state
        .db
        .tracks(
            offset,
            limit,
            query.as_deref(),
            artist.as_deref(),
            album.as_deref(),
        )
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn library_track(state: State<'_, AppState>, path: String) -> Result<Option<Track>, String> {
    state.db.track(&path).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn library_artists(state: State<'_, AppState>) -> Result<Vec<crate::library::Artist>, String> {
    state.db.artists().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn library_counts(state: State<'_, AppState>) -> Result<crate::library::LibraryCounts, String> {
    state.db.counts().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn library_albums(
    state: State<'_, AppState>,
    artist: Option<String>,
    limit: Option<i64>,
    exclude_singles: Option<bool>,
    random: Option<bool>,
) -> Result<Vec<crate::library::Album>, String> {
    state
        .db
        .albums(
            artist.as_deref(),
            exclude_singles.unwrap_or(false),
            limit,
            random.unwrap_or(false),
        )
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn library_album_tracks(
    state: State<'_, AppState>,
    album: String,
    artist: Option<String>,
) -> Result<Vec<Track>, String> {
    state
        .db
        .album_tracks(&album, artist.as_deref())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn library_artist_tracks(
    state: State<'_, AppState>,
    artist: String,
) -> Result<Vec<Track>, String> {
    state.db.artist_tracks(&artist).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn library_playlists(state: State<'_, AppState>) -> Result<Vec<Playlist>, String> {
    state.db.playlists().map_err(|error| error.to_string())
}

#[tauri::command]
pub fn library_create_playlist(state: State<'_, AppState>, name: String) -> Result<i64, String> {
    state
        .db
        .create_playlist(&name)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn library_create_dynamic_playlist(
    state: State<'_, AppState>,
    name: String,
    rules_json: String,
) -> Result<i64, String> {
    state
        .db
        .create_dynamic_playlist(&name, &rules_json)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn library_update_dynamic_playlist(
    state: State<'_, AppState>,
    playlist_id: i64,
    name: String,
    rules_json: String,
) -> Result<(), String> {
    state
        .db
        .update_dynamic_playlist(playlist_id, &name, &rules_json)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn library_import_playlist(
    state: State<'_, AppState>,
    path: String,
) -> Result<PlaylistImportResult, String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let file = Path::new(&path);
        let entries = crate::playlist_import::parse_file(file)?;
        db.import_playlist(&crate::playlist_import::playlist_name(file), &entries)
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn library_delete_playlist(state: State<'_, AppState>, playlist_id: i64) -> Result<(), String> {
    state
        .db
        .delete_playlist(playlist_id)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn library_add_track_to_playlist(
    state: State<'_, AppState>,
    playlist_id: i64,
    track_id: i64,
) -> Result<(), String> {
    state
        .db
        .add_track_to_playlist(playlist_id, track_id)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn library_remove_track_from_playlist(
    state: State<'_, AppState>,
    playlist_id: i64,
    track_id: i64,
) -> Result<(), String> {
    state
        .db
        .remove_track_from_playlist(playlist_id, track_id)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn library_playlist_tracks(
    state: State<'_, AppState>,
    playlist_id: i64,
) -> Result<Vec<Track>, String> {
    state
        .db
        .playlist_tracks(playlist_id)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn library_record_playlist_play(
    state: State<'_, AppState>,
    playlist_id: i64,
) -> Result<(), String> {
    state
        .db
        .record_playlist_play(playlist_id)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn library_track_preferences(
    state: State<'_, AppState>,
) -> Result<Vec<TrackPreference>, String> {
    state
        .db
        .track_preferences()
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn library_favorite_tracks(state: State<'_, AppState>) -> Result<Vec<Track>, String> {
    state
        .db
        .favorite_tracks()
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn library_set_track_rating(
    state: State<'_, AppState>,
    track_id: i64,
    rating: i64,
) -> Result<(), String> {
    state
        .db
        .set_track_rating(track_id, rating)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn library_set_track_favorite(
    state: State<'_, AppState>,
    track_id: i64,
    favorite: bool,
) -> Result<(), String> {
    state
        .db
        .set_track_favorite(track_id, favorite)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn library_record_track_play(state: State<'_, AppState>, track_id: i64) -> Result<(), String> {
    state
        .db
        .record_track_play(track_id)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn library_record_listened_seconds(
    state: State<'_, AppState>,
    track_id: i64,
    seconds: f64,
) -> Result<(), String> {
    state
        .db
        .record_listened_seconds(track_id, seconds)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn library_listening_stats(state: State<'_, AppState>) -> Result<ListeningStats, String> {
    state
        .db
        .listening_stats()
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn library_get_listening_history_status(
    state: State<'_, AppState>,
) -> Result<ListeningHistoryStatus, String> {
    state
        .db
        .listening_history_status()
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn library_checkpoint_listening_session(
    state: State<'_, AppState>,
    checkpoint: ListeningSessionCheckpoint,
) -> Result<ListeningCheckpointResult, String> {
    state
        .db
        .checkpoint_listening_session(checkpoint)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn library_listening_stats_dashboard(
    state: State<'_, AppState>,
    range: Option<String>,
    metric: Option<String>,
) -> Result<ListeningStatsDashboard, String> {
    state
        .db
        .listening_stats_dashboard(range, metric)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn library_clear_detailed_listening_history(
    state: State<'_, AppState>,
) -> Result<ListeningHistoryStatus, String> {
    state
        .db
        .clear_detailed_listening_history()
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn library_recent_tracks(
    state: State<'_, AppState>,
    limit: Option<i64>,
) -> Result<Vec<RankedTrack>, String> {
    state
        .db
        .recent_tracks(limit.unwrap_or(10))
        .map_err(|error| error.to_string())
}

#[derive(Serialize)]
pub struct LyricsPayload {
    pub embedded: Option<String>,
    pub sidecar: Option<String>,
}

#[tauri::command]
pub fn library_lyrics(_state: State<'_, AppState>, path: String) -> Result<LyricsPayload, String> {
    if crate::library::is_remote_track_path(&path) {
        return Ok(LyricsPayload {
            embedded: None,
            sidecar: None,
        });
    }
    let file = Path::new(&path);
    // A sidecar should still work when the audio file has no readable tag
    // (or no supported metadata at all), so tag errors are not fatal here.
    let embedded = read_tags(file)
        .ok()
        .and_then(|meta| meta.lyrics)
        .and_then(|(_, text)| (!text.trim().is_empty()).then_some(text));
    Ok(LyricsPayload {
        embedded,
        sidecar: read_lrc_sidecar(file),
    })
}

#[derive(Serialize)]
pub struct ArtPayload {
    pub mime: String,
    pub path: String,
}

/// Return artwork for a track as a local file path.
///
/// Prefers the cached artwork file written at scan time (covers embedded art
/// and local cover.jpg / folder.jpg sidecars alike), falling back to re-reading
/// the file's tags and writing them into the art cache.
#[tauri::command]
pub async fn library_track_art(
    state: State<'_, AppState>,
    path: String,
) -> Result<Option<ArtPayload>, String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || track_art_for_path(&db, &path))
        .await
        .map_err(|error| error.to_string())?
}

fn track_art_for_path(db: &LibraryDb, path: &str) -> Result<Option<ArtPayload>, String> {
    let remote = crate::library::is_remote_track_path(path);
    if let Some(art_path) = db
        .track(path)
        .map_err(|error| error.to_string())?
        .and_then(|track| track.art_path)
    {
        let art_path_buf = Path::new(&art_path);
        if art_path_buf.is_file() {
            let version_marker = format!("-{}.", crate::library::ART_CACHE_VERSION);
            if !remote && !art_path.contains(&version_marker) {
                if let Ok(Some(upgraded)) = db.refresh_art_cache(path) {
                    let upgraded_path = Path::new(&upgraded);
                    return Ok(Some(ArtPayload {
                        mime: art_mime(upgraded_path).to_string(),
                        path: upgraded,
                    }));
                }
            }
            return Ok(Some(ArtPayload {
                mime: art_mime(art_path_buf).to_string(),
                path: art_path,
            }));
        }
    }

    if remote {
        return crate::network::media_server::fetch_art(db, path)
            .map(|art| {
                art.map(|path| ArtPayload {
                    mime: art_mime(Path::new(&path)).to_string(),
                    path,
                })
            })
            .map_err(|error| error.to_string());
    }

    // Cache misses can happen when artwork was added after the initial scan or
    // when the old cache file disappeared. Re-read both embedded tags and
    // local sidecars (cover.jpg/folder.jpg) and write a fresh cache entry.
    let cached = db
        .refresh_art_cache(path)
        .map_err(|error| error.to_string())?;
    Ok(cached.map(|cached_path| ArtPayload {
        mime: art_mime(Path::new(&cached_path)).to_string(),
        path: cached_path,
    }))
}

fn art_mime(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "png" => "image/png",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        _ => "image/jpeg",
    }
}

// ---------------------------------------------------------------------------
// App stats (titlebar HUD)
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn app_stats() -> Result<AppStats, String> {
    let root_pid = get_current_pid().map_err(|error| error.to_string())?;
    let mut s = sys().lock().unwrap();

    s.refresh_cpu_all();
    s.refresh_processes_specifics(
        ProcessesToUpdate::Some(&[root_pid]),
        ProcessRefreshKind::new().with_cpu().with_memory(),
    );

    let process = s
        .process(root_pid)
        .ok_or_else(|| "Could not find the TAstra process".to_string())?;
    // Report the TAstra process itself. Summing WebView/helper processes
    // double-counts shared memory and made the title bar wildly inaccurate.
    let memory_mb = process.memory() / 1024 / 1024;
    // Windows Task Manager reports CPU as a share of all logical cores. Sysinfo
    // returns one-core percentages, so normalize to 0-100 on Windows.
    #[cfg(target_os = "windows")]
    let cpu_percent =
        (process.cpu_usage() / s.cpus().len().max(1) as f32).clamp(0.0, 100.0);
    #[cfg(not(target_os = "windows"))]
    let cpu_percent = process.cpu_usage();

    Ok(AppStats {
        memory_mb,
        cpu_percent,
    })
}

// ---------------------------------------------------------------------------
// Settings (key/value, persisted in the library database)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Discord Rich Presence
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn discord_set_enabled(
    state: State<'_, AppState>,
    enabled: bool,
) -> crate::network::discord::DiscordStatus {
    state.discord.set_enabled(enabled)
}

#[tauri::command]
pub fn discord_get_status(state: State<'_, AppState>) -> crate::network::discord::DiscordStatus {
    state.discord.status()
}

#[tauri::command]
pub fn phone_remote_start(
    app: AppHandle,
    state: State<'_, AppState>,
    port: Option<u16>,
) -> crate::network::remote::PhoneRemoteStatus {
    state.phone_remote.start(app, port)
}

#[tauri::command]
pub fn phone_remote_stop(
    state: State<'_, AppState>,
) -> crate::network::remote::PhoneRemoteStatus {
    state.phone_remote.stop()
}

#[tauri::command]
pub fn phone_remote_status(
    state: State<'_, AppState>,
) -> crate::network::remote::PhoneRemoteStatus {
    state.phone_remote.status()
}

#[tauri::command]
pub fn phone_remote_approve(
    state: State<'_, AppState>,
    request_id: String,
) -> crate::network::remote::PhoneRemoteStatus {
    state.phone_remote.approve(&request_id)
}

#[tauri::command]
pub fn phone_remote_deny(
    state: State<'_, AppState>,
    request_id: String,
) -> crate::network::remote::PhoneRemoteStatus {
    state.phone_remote.deny(&request_id)
}

#[tauri::command]
pub fn phone_remote_revoke(
    state: State<'_, AppState>,
    device_id: String,
) -> crate::network::remote::PhoneRemoteStatus {
    state.phone_remote.revoke(&device_id)
}

// ---------------------------------------------------------------------------
// Media servers
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn media_servers_list(state: State<'_, AppState>) -> Result<Vec<MediaServerInfo>, String> {
    state.db.media_servers().map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn media_server_add(
    state: State<'_, AppState>,
    input: MediaServerInput,
) -> Result<MediaServerInfo, String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::network::media_server::add_server(&db, input)
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn media_server_update(
    state: State<'_, AppState>,
    id: i64,
    input: MediaServerUpdateInput,
) -> Result<MediaServerInfo, String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::network::media_server::update_server(&db, id, input)
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn media_server_remove(state: State<'_, AppState>, id: i64) -> Result<(), String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::network::media_server::remove_server(&db, id)
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn media_server_test(state: State<'_, AppState>, id: i64) -> Result<(), String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::network::media_server::test_server(&db, id)
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn media_server_sync(
    app: AppHandle,
    state: State<'_, AppState>,
    server_id: i64,
) -> Result<MediaServerSyncResult, String> {
    let db = state.db.clone();
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::network::media_server::sync_server(&db, server_id, &|progress: MediaServerSyncProgress| {
            let _ = handle.emit("media-server:sync-progress", &progress);
        })
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())
}

// ---------------------------------------------------------------------------
// Optional network features (compiled out unless the feature flag is on)
// ---------------------------------------------------------------------------

#[cfg(feature = "scrobbling")]
#[tauri::command]
pub async fn scrobble_submit(
    _state: State<'_, AppState>,
    artist: String,
    track: String,
    album: Option<String>,
    duration: Option<u64>,
) -> Result<(), String> {
    use crate::network::scrobbling::submit;
    submit(artist, track, album, duration)
        .await
        .map_err(|e| e.to_string())
}

#[cfg(not(feature = "scrobbling"))]
#[tauri::command]
pub async fn scrobble_submit(
    _state: State<'_, AppState>,
    _artist: String,
    _track: String,
    _album: Option<String>,
    _duration: Option<u64>,
) -> Result<(), String> {
    Err("scrobbling is disabled (enable the \"scrobbling\" feature and rebuild)".to_string())
}

#[cfg(feature = "lan-playback")]
#[tauri::command]
pub async fn lan_devices(_state: State<'_, AppState>) -> Result<Vec<String>, String> {
    use crate::network::lan::discover;
    discover().await.map_err(|e| e.to_string())
}

#[cfg(not(feature = "lan-playback"))]
#[tauri::command]
pub async fn lan_devices(_state: State<'_, AppState>) -> Result<Vec<String>, String> {
    Err("LAN playback is disabled (enable the \"lan-playback\" feature and rebuild)".to_string())
}
