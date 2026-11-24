use std::path::Path;
use std::sync::Mutex;

use base64::Engine;
use serde::Serialize;
use tauri::{AppHandle, State};

use crate::library::{LibraryDb, ListeningStats, Playlist, RankedTrack, ScanProgress, Track, TrackPreference};
use crate::tags::{read_lrc_sidecar, read_tags};

use std::sync::OnceLock;

#[derive(serde::Serialize)]
pub struct SystemStats {
    pub memory_used_mb: u64,
    pub memory_total_mb: u64,
    pub cpu_percent: f32,
}

static SYS: OnceLock<Mutex<sysinfo::System>> = OnceLock::new();

fn sys() -> &'static Mutex<sysinfo::System> {
    SYS.get_or_init(|| Mutex::new(sysinfo::System::new_all()))
}

fn cpu_usage() -> f32 {
    let mut s = sys().lock().unwrap();
    s.refresh_cpu_all();
    let cpus: Vec<f32> = s.cpus().iter().map(|c| c.cpu_usage()).collect();
    drop(s);
    if cpus.is_empty() {
        return 0.0;
    }
    cpus.iter().sum::<f32>() / cpus.len() as f32
}

pub struct AppState {
    pub db: LibraryDb,
}

impl AppState {
    pub fn new(db: LibraryDb) -> Self {
        Self { db }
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
pub fn library_albums(
    state: State<'_, AppState>,
    artist: Option<String>,
) -> Result<Vec<crate::library::Album>, String> {
    state
        .db
        .albums(artist.as_deref())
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
    state
        .db
        .artist_tracks(&artist)
        .map_err(|e| e.to_string())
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
pub fn library_track_preferences(
    state: State<'_, AppState>,
) -> Result<Vec<TrackPreference>, String> {
    state
        .db
        .track_preferences()
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn library_favorite_tracks(
    state: State<'_, AppState>,
) -> Result<Vec<Track>, String> {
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
pub fn library_recent_tracks(state: State<'_, AppState>, limit: Option<i64>) -> Result<Vec<RankedTrack>, String> {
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
    let meta = read_tags(Path::new(&path)).map_err(|e| e.to_string())?;
    Ok(LyricsPayload {
        embedded: meta.lyrics.map(|(_, text)| text),
        sidecar: read_lrc_sidecar(Path::new(&path)),
    })
}

#[derive(Serialize)]
pub struct ArtPayload {
    pub mime: String,
    pub data_url: String, // base64 data URL
}

/// Return artwork for a track as a base64 data URL.
///
/// Prefers the cached artwork file written at scan time (covers embedded art
/// and local cover.jpg / folder.jpg sidecars alike), falling back to re-reading
/// the file's tags when no cache file is available.
#[tauri::command]
pub fn library_track_art(
    state: State<'_, AppState>,
    path: String,
) -> Result<Option<ArtPayload>, String> {
    if let Some(art_path) = state
        .db
        .track(&path)
        .map_err(|e| e.to_string())?
        .and_then(|track| track.art_path)
    {
        if let Ok(data) = std::fs::read(&art_path) {
            let mime = art_mime(Path::new(&art_path));
            let encoded = base64_engine().encode(&data);
            return Ok(Some(ArtPayload {
                mime: mime.to_string(),
                data_url: format!("data:{mime};base64,{encoded}"),
            }));
        }
    }

    let meta = read_tags(Path::new(&path)).map_err(|e| e.to_string())?;
    let Some((mime, data)) = meta.art else {
        return Ok(None);
    };
    let encoded = base64_engine().encode(&data);
    Ok(Some(ArtPayload {
        mime: mime.clone(),
        data_url: format!("data:{mime};base64,{encoded}"),
    }))
}

fn art_mime(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase().as_str() {
        "png" => "image/png",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        _ => "image/jpeg",
    }
}

// ---------------------------------------------------------------------------
// System stats (titlebar HUD)
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn system_stats() -> Result<SystemStats, String> {
    let mut s = sys().lock().unwrap();
    s.refresh_memory();
    let total = s.total_memory() / 1024 / 1024;
    let used = s.used_memory() / 1024 / 1024;
    drop(s);
    Ok(SystemStats {
        memory_used_mb: used,
        memory_total_mb: total,
        cpu_percent: cpu_usage(),
    })
}

// ---------------------------------------------------------------------------
// Settings (key/value, persisted in the library database)
// ---------------------------------------------------------------------------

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

fn base64_engine() -> base64::engine::GeneralPurpose {
    base64::engine::general_purpose::STANDARD
}