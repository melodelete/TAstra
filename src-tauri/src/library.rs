use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::thread;
use std::time::SystemTime;

use std::sync::Arc;

use chrono::{Datelike, Duration, Local, NaiveDate, TimeZone, Utc};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use symphonia::core::codecs::audio::AudioDecoderOptions;
use symphonia::core::formats::FormatOptions;
use symphonia::core::formats::probe::Hint;
use symphonia::core::io::{MediaSourceStream, MediaSourceStreamOptions};
use symphonia::core::meta::MetadataOptions;
use symphonia::default::{get_codecs, get_probe};
use tauri::{AppHandle, Emitter};
use walkdir::WalkDir;

use crate::tags::{TrackMeta, read_tags};

const EXTENSIONS: &[&str] = &["mp3", "flac", "ogg", "opus", "m4a", "aac", "wav"];
const TRACK_METADATA_VERSION: i64 = 3;
const ART_CACHE_MAX_EDGE: u32 = 512;
pub(crate) const ART_CACHE_VERSION: &str = "512";
const LISTENING_GENERATION_KEY: &str = "listening_history_generation_v1";
const LISTENING_STARTED_AT_KEY: &str = "listening_history_started_at_v1";
const RECENT_PLAY_MIN_SECONDS: f64 = 15.0;

/// Reserved id for the built-in Favorites playlist. It is synthesized from
/// track preferences rather than stored in `playlists`, so it cannot be
/// renamed or deleted and always stays current.
pub const FAVORITES_PLAYLIST_ID: i64 = -1;
pub const BUILTIN_PLAYLIST_IDS: [i64; 1] = [FAVORITES_PLAYLIST_ID];

fn is_builtin_playlist_name(name: &str) -> bool {
    name.trim().eq_ignore_ascii_case("favorites")
}

/// Remote tracks use synthetic `kind://server/item` paths. They are streamed
/// from a media server and are not present on the local filesystem, so every
/// local-file-only code path must skip them.
pub fn is_remote_track_path(path: &str) -> bool {
    path.starts_with("jellyfin://") || path.starts_with("plex://") || path.starts_with("subsonic://")
}

/// Lexically normalize a path so playlist entries and scanned track paths
/// compare consistently across slash styles and `..` segments.
pub fn normalize_track_path(path: &Path) -> String {
    let raw = path.to_string_lossy().replace('\\', "/");
    let unc = raw.starts_with("//");
    let bytes = raw.as_bytes();
    let drive = (bytes.len() >= 2 && bytes[1] == b':').then(|| raw[..2].to_string());
    let rest = drive.as_deref().map(|_| &raw[2..]).unwrap_or(raw.as_str());
    let absolute = rest.starts_with('/');
    let mut parts: Vec<&str> = Vec::new();
    for part in rest.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                if parts.last().is_some_and(|last| *last != "..") {
                    parts.pop();
                } else if !absolute && drive.is_none() {
                    parts.push("..");
                }
            }
            other => parts.push(other),
        }
    }
    let joined = parts.join("/");
    if let Some(drive) = drive {
        format!("{drive}/{joined}")
    } else if unc {
        format!("//{joined}")
    } else if absolute {
        format!("/{joined}")
    } else {
        joined
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct MediaServerInfo {
    pub id: i64,
    pub kind: String,
    pub name: String,
    pub base_url: String,
    pub username: String,
    #[serde(skip_serializing)]
    pub remote_user_id: String,
    pub last_sync_at: Option<i64>,
    pub last_error: Option<String>,
    pub track_count: i64,
}

#[derive(Debug, Clone)]
pub struct RemoteTrackRef {
    pub server_id: i64,
    pub remote_id: String,
    pub stream_ref: Option<String>,
    pub art_ref: Option<String>,
    pub ext: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PlaylistImportResult {
    pub playlist_id: i64,
    pub name: String,
    pub imported: usize,
    pub skipped: usize,
}

#[derive(Debug, Clone, Default)]
pub struct RemoteTrackInput {
    pub path: String,
    pub remote_id: String,
    pub stream_ref: Option<String>,
    pub art_ref: Option<String>,
    pub ext: Option<String>,
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub album_artist: Option<String>,
    pub genre: Option<String>,
    pub year: Option<String>,
    pub track_no: Option<u32>,
    pub track_total: Option<u32>,
    pub disc_no: Option<u32>,
    pub disc_total: Option<u32>,
    pub duration_sec: Option<i64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Track {
    pub id: i64,
    pub path: String,
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album_artist: Option<String>,
    pub album: Option<String>,
    pub genre: Option<String>,
    pub year: Option<String>,
    pub track_no: Option<i64>,
    pub track_total: Option<i64>,
    pub disc_no: Option<i64>,
    pub disc_total: Option<i64>,
    pub duration_sec: Option<i64>,
    pub art_path: Option<String>,
    pub has_lyrics: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct Artist {
    pub name: String,
    pub track_count: i64,
    /// True when this row is the full credit for a collaboration such as
    /// `Main; Guest`. Main artists are always listed separately.
    pub collaboration: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct Album {
    pub id: i64,
    pub title: String,
    pub artist: Option<String>,
    /// Key used to select this album's tracks. Two albums can share a title,
    /// so callers must filter by this artist as well. `None` means the album
    /// was grouped as a compilation and only the title identifies it.
    pub album_artist: Option<String>,
    pub track_count: i64,
    pub art_path: Option<String>,
    pub track_path: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct LibraryCounts {
    pub tracks: i64,
    pub albums: i64,
    pub artists: i64,
}

#[derive(Clone, Debug, Serialize)]
pub struct PhoneRemoteDevice {
    pub id: String,
    pub name: String,
    pub token: String,
    pub created_at: String,
    pub last_seen_at: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct Playlist {
    pub id: i64,
    pub name: String,
    pub track_count: i64,
    /// Path of the first track, used to show playlist cover art.
    pub track_path: Option<String>,
    /// When this playlist was last played, used for sidebar recents.
    pub last_played: Option<String>,
    /// `normal` for manual playlists, `dynamic` for rule-based playlists.
    pub kind: String,
    /// Serialized rules for dynamic playlists.
    pub rules_json: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DynamicPlaylistRules {
    #[serde(rename = "match", default)]
    pub match_mode: DynamicMatchMode,
    #[serde(default)]
    pub conditions: Vec<DynamicCondition>,
    #[serde(default)]
    pub sort: DynamicSort,
    #[serde(default)]
    pub limit: Option<usize>,
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DynamicMatchMode {
    #[default]
    All,
    Any,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DynamicCondition {
    Text {
        field: DynamicTextField,
        operator: DynamicTextOperator,
        value: String,
    },
    Numeric {
        field: DynamicNumericField,
        operator: DynamicNumericOperator,
        value: f64,
    },
    Exact {
        field: DynamicExactField,
        operator: DynamicExactOperator,
        value: bool,
    },
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DynamicTextField {
    Title,
    Artist,
    AlbumArtist,
    Album,
    Genre,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DynamicTextOperator {
    Contains,
    Is,
    IsNot,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DynamicNumericField {
    Year,
    DurationSeconds,
    PlayCount,
    Rating,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DynamicNumericOperator {
    Eq,
    Gte,
    Lte,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DynamicExactField {
    Favorite,
    Rated,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DynamicExactOperator {
    Is,
    IsNot,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DynamicSort {
    #[serde(default)]
    pub field: DynamicSortField,
    #[serde(default)]
    pub direction: DynamicSortDirection,
}

impl Default for DynamicSort {
    fn default() -> Self {
        Self {
            field: DynamicSortField::Title,
            direction: DynamicSortDirection::Asc,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DynamicSortField {
    #[default]
    Title,
    Artist,
    Album,
    Year,
    DurationSeconds,
    PlayCount,
    Rating,
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DynamicSortDirection {
    #[default]
    Asc,
    Desc,
}

impl DynamicPlaylistRules {
    fn validate(&self) -> anyhow::Result<()> {
        anyhow::ensure!(
            self.conditions.len() <= 24,
            "A smart playlist can have at most 24 rules"
        );
        if let Some(limit) = self.limit {
            anyhow::ensure!(
                (1..=5000).contains(&limit),
                "Smart playlist limit must be between 1 and 5000"
            );
        }
        for condition in &self.conditions {
            match condition {
                DynamicCondition::Text { value, .. } => {
                    anyhow::ensure!(
                        !value.trim().is_empty(),
                        "Smart playlist text rules cannot be empty"
                    );
                }
                DynamicCondition::Numeric { value, .. } => {
                    anyhow::ensure!(value.is_finite(), "Smart playlist numbers must be finite");
                }
                DynamicCondition::Exact { .. } => {}
            }
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct TrackPreference {
    pub track_id: i64,
    pub rating: i64,
    pub favorite: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct RankedTrack {
    pub track: Track,
    pub play_count: i64,
    pub listened_seconds: f64,
    pub last_played: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct ListeningStats {
    pub total_plays: i64,
    pub listened_seconds: f64,
    /// All-time listening time from the detailed session history. This is the
    /// same source used by the Time Tracking page's "All" range.
    pub total_listened_seconds: f64,
    pub tracks_played: i64,
    pub top_tracks: Vec<RankedTrack>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ListeningHistoryStatus {
    pub generation: i64,
    pub started_at: i64,
}

#[derive(Clone, Debug, Deserialize)]
pub struct ListeningSessionCheckpoint {
    pub generation: i64,
    pub session_key: String,
    pub segment_key: String,
    pub track_path: String,
    pub track_title: Option<String>,
    pub track_artist: Option<String>,
    pub track_album: Option<String>,
    pub session_started_at: i64,
    pub segment_started_at: i64,
    pub observed_at: i64,
    pub session_listened_seconds: f64,
    pub segment_listened_seconds: f64,
    pub track_duration_seconds: Option<f64>,
    pub qualification_eligible: bool,
    #[serde(default)]
    pub finalize_segment: bool,
    #[serde(default)]
    pub finalize_session: bool,
    #[serde(default)]
    pub completed_naturally: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct ListeningCheckpointResult {
    pub qualified_now: bool,
    pub listened_seconds: f64,
    pub generation: i64,
}

#[derive(Clone, Debug, Serialize)]
pub struct RankedArtist {
    pub id: String,
    pub name: String,
    pub play_count: i64,
    pub listened_seconds: f64,
    pub art_path: Option<String>,
    pub path: Option<String>,
    pub available: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct RankedAlbum {
    pub id: String,
    pub name: String,
    pub artist: String,
    pub play_count: i64,
    pub listened_seconds: f64,
    pub art_path: Option<String>,
    pub path: Option<String>,
    pub available: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct ListeningStatsSummary {
    pub listened_seconds: f64,
    pub qualified_plays: i64,
    pub tracks_played: i64,
    pub active_days: i64,
}

#[derive(Clone, Debug, Serialize)]
pub struct ActivityBucket {
    pub start_at: i64,
    pub label: String,
    pub listened_seconds: f64,
    pub qualified_plays: i64,
}

#[derive(Clone, Debug, Serialize)]
pub struct ListeningStatsDashboard {
    pub status: ListeningHistoryStatus,
    pub range: String,
    pub ranking_metric: String,
    pub range_start_at: i64,
    pub range_end_at: i64,
    pub granularity: String,
    pub summary: ListeningStatsSummary,
    pub activity: Vec<ActivityBucket>,
    pub top_tracks: Vec<RankedTrack>,
    pub top_artists: Vec<RankedArtist>,
    pub top_albums: Vec<RankedAlbum>,
}

#[derive(Clone, Debug, Serialize)]
pub struct ScanProgress {
    pub total: i64,
    pub done: i64,
    pub current: Option<String>,
    pub finished: bool,
}

#[derive(Clone)]
pub struct LibraryDb {
    conn: Arc<std::sync::Mutex<Connection>>,
}

fn now_ms() -> i64 {
    Utc::now().timestamp_millis()
}

fn meta_i64(conn: &Connection, key: &str, fallback: i64) -> anyhow::Result<i64> {
    let value: Option<String> = conn
        .query_row(
            "SELECT value FROM listening_history_meta WHERE key = ?1",
            params![key],
            |row| row.get(0),
        )
        .optional()?;
    Ok(value.and_then(|raw| raw.parse().ok()).unwrap_or(fallback))
}

fn set_meta_i64(conn: &Connection, key: &str, value: i64) -> anyhow::Result<()> {
    conn.execute(
        "INSERT INTO listening_history_meta (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value.to_string()],
    )?;
    Ok(())
}

fn utc_from_ms(ms: i64) -> chrono::DateTime<Utc> {
    Utc.timestamp_millis_opt(ms)
        .single()
        .unwrap_or_else(Utc::now)
}

fn local_from_ms(ms: i64) -> chrono::DateTime<Local> {
    Local
        .timestamp_millis_opt(ms)
        .single()
        .unwrap_or_else(Local::now)
}

fn iso_timestamp(ms: i64) -> String {
    utc_from_ms(ms).to_rfc3339()
}

impl LibraryDb {
    pub fn open(path: &Path) -> anyhow::Result<Self> {
        fs::create_dir_all(path.parent().unwrap_or(path))?;
        let conn = Connection::open(path)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS tracks (
                id INTEGER PRIMARY KEY,
                path TEXT UNIQUE NOT NULL,
                title TEXT, artist TEXT, album_artist TEXT, album TEXT,
                genre TEXT, year TEXT,
                track_no INTEGER, track_total INTEGER,
                disc_no INTEGER, disc_total INTEGER,
                duration_sec INTEGER,
                art_path TEXT,
                mtime REAL, size INTEGER, updated_at TEXT,
                metadata_version INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_tracks_path ON tracks(path);
            CREATE INDEX IF NOT EXISTS idx_tracks_artist ON tracks(artist);
            CREATE INDEX IF NOT EXISTS idx_tracks_album ON tracks(album);
            CREATE TABLE IF NOT EXISTS folders (path TEXT PRIMARY KEY);
            CREATE TABLE IF NOT EXISTS playlists (
                id INTEGER PRIMARY KEY,
                name TEXT NOT NULL UNIQUE,
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS playlist_tracks (
                playlist_id INTEGER NOT NULL,
                track_id INTEGER NOT NULL,
                position INTEGER NOT NULL,
                PRIMARY KEY (playlist_id, track_id)
            );
            CREATE TABLE IF NOT EXISTS playlist_stats (
                playlist_id INTEGER PRIMARY KEY,
                last_played TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS phone_remote_devices (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                token TEXT UNIQUE NOT NULL,
                created_at TEXT NOT NULL,
                last_seen_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS track_preferences (
                track_id INTEGER PRIMARY KEY,
                rating INTEGER NOT NULL DEFAULT 0,
                favorite INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS track_stats (
                track_id INTEGER PRIMARY KEY,
                play_count INTEGER NOT NULL DEFAULT 0,
                listened_seconds REAL NOT NULL DEFAULT 0,
                last_played TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS listening_history_meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS listening_sessions (
                id INTEGER PRIMARY KEY,
                session_key TEXT UNIQUE NOT NULL,
                generation INTEGER NOT NULL,
                track_id INTEGER,
                track_path TEXT NOT NULL,
                track_title TEXT,
                track_artist TEXT,
                track_album TEXT,
                started_at INTEGER NOT NULL,
                last_observed_at INTEGER NOT NULL,
                ended_at INTEGER,
                listened_seconds REAL NOT NULL DEFAULT 0,
                committed_seconds REAL NOT NULL DEFAULT 0,
                qualified INTEGER NOT NULL DEFAULT 0,
                completed_naturally INTEGER NOT NULL DEFAULT 0,
                duration_seconds REAL
            );
            CREATE TABLE IF NOT EXISTS listening_segments (
                id INTEGER PRIMARY KEY,
                session_key TEXT NOT NULL,
                segment_key TEXT NOT NULL,
                started_at INTEGER NOT NULL,
                observed_at INTEGER NOT NULL,
                listened_seconds REAL NOT NULL DEFAULT 0,
                UNIQUE (session_key, segment_key)
            );
            CREATE INDEX IF NOT EXISTS idx_listening_sessions_observed
                ON listening_sessions(last_observed_at);
            CREATE TABLE IF NOT EXISTS media_servers (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                kind TEXT NOT NULL,
                name TEXT NOT NULL,
                base_url TEXT NOT NULL,
                username TEXT NOT NULL DEFAULT '',
                remote_user_id TEXT NOT NULL DEFAULT '',
                created_at INTEGER NOT NULL,
                last_sync_at INTEGER,
                last_error TEXT
            );
            CREATE TABLE IF NOT EXISTS remote_track_refs (
                path TEXT PRIMARY KEY,
                server_id INTEGER NOT NULL,
                remote_id TEXT NOT NULL,
                stream_ref TEXT,
                art_ref TEXT,
                ext TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_remote_track_refs_server
                ON remote_track_refs(server_id);
        ",
        )?;
        conn.execute(
            "INSERT OR IGNORE INTO playlists (id, name, created_at) VALUES (?1, 'Favorites', ?2)",
            params![FAVORITES_PLAYLIST_ID, Utc::now().to_rfc3339()],
        )?;
        conn.execute(
            "INSERT OR IGNORE INTO listening_history_meta (key, value) VALUES (?1, '1')",
            params![LISTENING_GENERATION_KEY],
        )?;
        let has_metadata_version = {
            let mut statement = conn.prepare("PRAGMA table_info(tracks)")?;
            let names = statement
                .query_map([], |row| row.get::<_, String>(1))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            names.iter().any(|name| name == "metadata_version")
        };
        if !has_metadata_version {
            conn.execute(
                "ALTER TABLE tracks ADD COLUMN metadata_version INTEGER NOT NULL DEFAULT 0",
                [],
            )?;
        }
        let playlist_columns = {
            let mut statement = conn.prepare("PRAGMA table_info(playlists)")?;
            statement
                .query_map([], |row| row.get::<_, String>(1))?
                .collect::<rusqlite::Result<Vec<_>>>()?
        };
        if !playlist_columns.iter().any(|name| name == "kind") {
            conn.execute(
                "ALTER TABLE playlists ADD COLUMN kind TEXT NOT NULL DEFAULT 'normal'",
                [],
            )?;
        }
        if !playlist_columns
            .iter()
            .any(|name| name == "rules_json")
        {
            conn.execute("ALTER TABLE playlists ADD COLUMN rules_json TEXT", [])?;
        }
        Ok(Self {
            conn: Arc::new(std::sync::Mutex::new(conn)),
        })
    }

    pub fn add_folder(&self, path: &Path) -> anyhow::Result<()> {
        let conn = self.conn.lock().unwrap();
        let p = path.to_string_lossy().to_string();
        conn.execute(
            "INSERT OR IGNORE INTO folders (path) VALUES (?1)",
            params![p],
        )?;
        Ok(())
    }

    pub fn remove_folder(&self, path: &Path) -> anyhow::Result<()> {
        let conn = self.conn.lock().unwrap();
        let p = path.to_string_lossy().to_string();
        conn.execute("DELETE FROM folders WHERE path = ?1", params![p])?;
        // Delete tracks under this folder (and their per-track state). Using
        // the path separator avoids removing sibling folders such as
        // "/Music2" when "/Music" is removed.
        let root = p.trim_end_matches(['/', '\\']);
        let prefix = format!("{root}{}", std::path::MAIN_SEPARATOR);
        for table in ["track_preferences", "track_stats", "playlist_tracks"] {
            conn.execute(
                &format!(
                    "DELETE FROM {table} WHERE track_id IN
                     (SELECT id FROM tracks
                      WHERE substr(path, 1, length(?1)) = ?1)"
                ),
                params![prefix],
            )?;
        }
        conn.execute(
            "DELETE FROM tracks WHERE substr(path, 1, length(?1)) = ?1",
            params![prefix],
        )?;
        Ok(())
    }

    pub fn folders(&self) -> anyhow::Result<Vec<String>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT path FROM folders ORDER BY path")?;
        let rows = stmt
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    /// Rebuild a track's cached cover at the current thumbnail size. Used to
    /// upgrade caches written by older builds without forcing a full rescan.
    pub fn refresh_art_cache(&self, track_path: &str) -> anyhow::Result<Option<String>> {
        let meta = read_tags(Path::new(track_path))?;
        let Some((mime, data)) = meta.art.or_else(|| read_local_art(Path::new(track_path))) else {
            return Ok(None);
        };
        let Some(art_path) = write_art_cache(track_path, &mime, &data)? else {
            return Ok(None);
        };
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE tracks SET art_path = ?1 WHERE path = ?2",
            params![art_path, track_path],
        )?;
        Ok(Some(art_path))
    }

    pub fn track(&self, path: &str) -> anyhow::Result<Option<Track>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt =
            conn.prepare("SELECT id, path, title, artist, album_artist, album, genre, year, track_no, track_total, disc_no, disc_total, duration_sec, art_path FROM tracks WHERE path = ?1")?;
        let row = stmt
            .query_row(params![path], |r| Ok(track_from_row(r)?))
            .optional()?;
        Ok(row)
    }

    pub fn tracks(
        &self,
        offset: i64,
        limit: i64,
        query: Option<&str>,
        artist: Option<&str>,
        album: Option<&str>,
    ) -> anyhow::Result<Vec<Track>> {
        let conn = self.conn.lock().unwrap();
        let mut sql = String::from(
            "SELECT id, path, title, artist, album_artist, album, genre, year, track_no, track_total, disc_no, disc_total, duration_sec, art_path FROM tracks WHERE 1=1",
        );
        let mut params_vec: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
        if let Some(q) = query {
            sql.push_str(" AND (title LIKE ? OR artist LIKE ? OR album LIKE ?)");
            let like = format!("%{}%", q);
            params_vec.push(Box::new(like.clone()));
            params_vec.push(Box::new(like.clone()));
            params_vec.push(Box::new(like));
        }
        if let Some(a) = artist {
            // Artist pages use the primary credit. Collaboration credits are
            // stored as "Main; Guest", so match the first segment too.
            sql.push_str(
                " AND (artist = ? OR
                       (instr(artist, ';') > 0 AND
                        TRIM(substr(artist, 1, instr(artist, ';') - 1)) = ?))",
            );
            params_vec.push(Box::new(a.to_string()));
            params_vec.push(Box::new(a.to_string()));
        }
        if let Some(a) = album {
            sql.push_str(" AND album = ?");
            params_vec.push(Box::new(a.to_string()));
        }
        sql.push_str(" ORDER BY COALESCE(track_no, 9999), title LIMIT ? OFFSET ?");
        params_vec.push(Box::new(limit));
        params_vec.push(Box::new(offset));

        let mut stmt = conn.prepare(&sql)?;
        let params_ref: Vec<&dyn rusqlite::ToSql> = params_vec.iter().map(|p| p.as_ref()).collect();
        let rows = stmt
            .query_map(params_ref.as_slice(), |r| Ok(track_from_row(r)?))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    /// Indexed FLAC files, in a stable library order for integrity scans.
    pub fn flac_tracks(&self) -> anyhow::Result<Vec<Track>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, path, title, artist, album_artist, album, genre, year, track_no, track_total, disc_no, disc_total, duration_sec, art_path
             FROM tracks
             WHERE LOWER(path) LIKE '%.flac'
             ORDER BY artist COLLATE NOCASE, album COLLATE NOCASE, COALESCE(disc_no, 9999), COALESCE(track_no, 9999), path COLLATE NOCASE",
        )?;
        let rows = stmt
            .query_map([], |row| track_from_row(row))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    /// Artists are keyed by the primary credit: collaborations are stored as
    /// `Main; Guest`, so the library lists `Main` and only exposes the full
    /// collaboration credit as a separately flagged row.
    pub fn artists(&self) -> anyhow::Result<Vec<Artist>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "WITH credits AS (
                SELECT CASE
                           WHEN instr(artist, ';') > 0
                               THEN TRIM(substr(artist, 1, instr(artist, ';') - 1))
                           ELSE artist
                       END AS name,
                       0 AS collaboration
                FROM tracks
                WHERE artist IS NOT NULL AND artist != ''
                UNION ALL
                SELECT artist AS name, 1 AS collaboration
                FROM tracks
                WHERE artist IS NOT NULL AND artist != '' AND instr(artist, ';') > 0
            )
            SELECT name, COUNT(*) AS c, collaboration
            FROM credits
            GROUP BY name, collaboration
            ORDER BY name COLLATE NOCASE",
        )?;
        let rows = stmt
            .query_map([], |r| {
                Ok(Artist {
                    name: r.get(0)?,
                    track_count: r.get(1)?,
                    collaboration: r.get::<_, i64>(2)? != 0,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    /// Albums are grouped from each song's `album` metadata plus its album
    /// artist. Two different albums can share a title (for example a self-titled
    /// single by one artist and an album by another), so the title alone is not
    /// enough. Compilation albums whose tracks have no album artist still group
    /// by title and use "Various Artists" as the display artist.
    /// Whole-library totals for the Home greeting card. These must not depend
    /// on whichever page of tracks/albums happens to be loaded in the UI.
    pub fn counts(&self) -> anyhow::Result<LibraryCounts> {
        let conn = self.conn.lock().unwrap();
        let tracks: i64 = conn.query_row("SELECT COUNT(*) FROM tracks", [], |row| row.get(0))?;
        let albums: i64 = conn.query_row(
            "SELECT COUNT(*) FROM (
                SELECT album, COALESCE(NULLIF(album_artist, ''), '')
                FROM tracks
                WHERE album IS NOT NULL AND album != ''
                GROUP BY album, COALESCE(NULLIF(album_artist, ''), '')
            )",
            [],
            |row| row.get(0),
        )?;
        let artists: i64 = conn.query_row(
            "SELECT COUNT(DISTINCT CASE
                WHEN instr(artist, ';') > 0
                    THEN TRIM(substr(artist, 1, instr(artist, ';') - 1))
                ELSE TRIM(artist)
             END)
             FROM tracks
             WHERE artist IS NOT NULL AND TRIM(artist) != ''",
            [],
            |row| row.get(0),
        )?;
        Ok(LibraryCounts {
            tracks,
            albums,
            artists,
        })
    }

    pub fn albums(
        &self,
        artist: Option<&str>,
        exclude_singles: bool,
        limit: Option<i64>,
        random: bool,
    ) -> anyhow::Result<Vec<Album>> {
        let conn = self.conn.lock().unwrap();
        let artist_filter = if artist.is_some() {
            "AND (t.artist = ?1 OR t.album_artist = ?1
                  OR (instr(t.artist, ';') > 0 AND
                      TRIM(substr(t.artist, 1, instr(t.artist, ';') - 1)) = ?1)
                  OR (instr(t.album_artist, ';') > 0 AND
                      TRIM(substr(t.album_artist, 1, instr(t.album_artist, ';') - 1)) = ?1))"
        } else {
            ""
        };
        let single_filter = if exclude_singles {
            "WHERE is_single = 0"
        } else {
            ""
        };
        let order = if random {
            "ORDER BY RANDOM()"
        } else {
            "ORDER BY artist COLLATE NOCASE, album COLLATE NOCASE"
        };
        let limit_clause = limit
            .map(|limit| format!(" LIMIT {}", limit.clamp(0, 100_000)))
            .unwrap_or_default();
        let sql = format!(
            "WITH album_meta AS (
                SELECT album,
                       COUNT(DISTINCT NULLIF(album_artist, '')) AS album_artist_count
                FROM tracks
                WHERE album IS NOT NULL AND album != ''
                GROUP BY album
            ),
            keyed AS (
                SELECT t.id,
                       t.album,
                       t.artist,
                       t.art_path,
                       t.path,
                       t.track_total,
                       CASE
                           WHEN m.album_artist_count > 0
                               THEN COALESCE(NULLIF(t.album_artist, ''), NULLIF(t.artist, ''), '')
                           ELSE ''
                       END AS group_artist
                FROM tracks t
                INNER JOIN album_meta m ON m.album = t.album
                WHERE t.album IS NOT NULL AND t.album != '' {artist_filter}
            ),
            album_groups AS (
                SELECT MIN(id) AS id,
                       album,
                       CASE
                           WHEN group_artist != '' THEN group_artist
                           WHEN COUNT(DISTINCT NULLIF(artist, '')) > 1 THEN 'Various Artists'
                           ELSE MAX(NULLIF(artist, ''))
                       END AS artist,
                       NULLIF(group_artist, '') AS album_artist,
                       COUNT(*) AS track_count,
                       MAX(art_path) AS art_path,
                       MIN(CASE WHEN art_path IS NOT NULL AND art_path != ''
                                THEN path END) AS art_track_path,
                       MIN(path) AS fallback_track_path,
                       CASE WHEN COUNT(*) <= 1 AND MAX(COALESCE(track_total, 1)) <= 1
                            THEN 1 ELSE 0 END AS is_single
                FROM keyed
                GROUP BY album, group_artist
            )
            SELECT id, album, artist, album_artist, track_count, art_path,
                   COALESCE(art_track_path, fallback_track_path) AS track_path
            FROM album_groups
            {single_filter}
            {order}{limit_clause}"
        );
        let params_values: Vec<Box<dyn rusqlite::ToSql>> = match artist {
            Some(a) => vec![Box::new(a.to_string())],
            None => vec![],
        };
        let mut stmt = conn.prepare(&sql)?;
        let params_ref: Vec<&dyn rusqlite::ToSql> =
            params_values.iter().map(|p| p.as_ref()).collect();
        let rows = stmt
            .query_map(params_ref.as_slice(), |r| {
                Ok(Album {
                    id: r.get(0)?,
                    title: r.get(1)?,
                    artist: r.get::<_, Option<String>>(2)?,
                    album_artist: r.get::<_, Option<String>>(3)?,
                    track_count: r.get(4)?,
                    art_path: r.get(5)?,
                    track_path: r.get(6)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    pub fn album_tracks(&self, album: &str, artist: Option<&str>) -> anyhow::Result<Vec<Track>> {
        let conn = self.conn.lock().unwrap();
        let (sql, params_values): (String, Vec<Box<dyn rusqlite::ToSql>>) =
            match artist {
                Some(a) => (
                    "SELECT id, path, title, artist, album_artist, album, genre, year, track_no, track_total, disc_no, disc_total, duration_sec, art_path FROM tracks WHERE album = ? AND (album_artist = ? OR artist = ?) ORDER BY COALESCE(disc_no, 9999), COALESCE(track_no, 9999), path COLLATE NOCASE".to_string(),
                    vec![Box::new(album.to_string()), Box::new(a.to_string()), Box::new(a.to_string())],
                ),
                None => (
                    "SELECT id, path, title, artist, album_artist, album, genre, year, track_no, track_total, disc_no, disc_total, duration_sec, art_path FROM tracks WHERE album = ? ORDER BY COALESCE(disc_no, 9999), COALESCE(track_no, 9999), path COLLATE NOCASE".to_string(),
                    vec![Box::new(album.to_string())],
                ),
            };
        let mut stmt = conn.prepare(&sql)?;
        let params_ref: Vec<&dyn rusqlite::ToSql> =
            params_values.iter().map(|p| p.as_ref()).collect();
        let rows = stmt
            .query_map(params_ref.as_slice(), |r| Ok(track_from_row(r)?))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    /// Tracks by an artist, including collaborations where the artist is the
    /// primary credit. Collaborations are stored as `Main; Guest` in the
    /// `artist` tag, so match either the exact credit or the first segment.
    pub fn artist_tracks(&self, artist: &str) -> anyhow::Result<Vec<Track>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, path, title, artist, album_artist, album, genre, year, track_no, track_total, disc_no, disc_total, duration_sec, art_path FROM tracks WHERE artist = ?1 OR (instr(artist, ';') > 0 AND TRIM(substr(artist, 1, instr(artist, ';') - 1)) = ?1) ORDER BY COALESCE(year, ''), COALESCE(album, ''), COALESCE(disc_no, 9999), COALESCE(track_no, 9999), path COLLATE NOCASE",
        )?;
        let rows = stmt
            .query_map(params![artist], |r| Ok(track_from_row(r)?))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    pub fn phone_remote_devices(&self) -> anyhow::Result<Vec<PhoneRemoteDevice>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, name, token, created_at, last_seen_at FROM phone_remote_devices ORDER BY created_at",
        )?;
        let rows = stmt
            .query_map([], |row| {
                Ok(PhoneRemoteDevice {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    token: row.get(2)?,
                    created_at: row.get(3)?,
                    last_seen_at: row.get(4)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    pub fn add_phone_remote_device(
        &self,
        id: &str,
        name: &str,
        token: &str,
    ) -> anyhow::Result<()> {
        let conn = self.conn.lock().unwrap();
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO phone_remote_devices (id, name, token, created_at, last_seen_at)
             VALUES (?1, ?2, ?3, ?4, ?4)",
            params![id, name, token, now],
        )?;
        Ok(())
    }

    pub fn remove_phone_remote_device(&self, id: &str) -> anyhow::Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM phone_remote_devices WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn playlists(&self) -> anyhow::Result<Vec<Playlist>> {
        let conn = self.conn.lock().unwrap();
        let query = format!(
            "SELECT * FROM (
                SELECT {favorites} AS id, 'Favorites' AS name,
                    (SELECT COUNT(*) FROM track_preferences WHERE favorite = 1) AS track_count,
                    (SELECT t.path FROM track_preferences p
                     INNER JOIN tracks t ON t.id = p.track_id
                     WHERE p.favorite = 1
                     ORDER BY COALESCE(t.title, t.path) COLLATE NOCASE LIMIT 1) AS track_path,
                    NULL AS last_played,
                    'normal' AS kind,
                    NULL AS rules_json
             UNION ALL
             SELECT p.id, p.name, COUNT(pt.track_id) AS track_count,
                    (SELECT t.path FROM playlist_tracks pt2
                     INNER JOIN tracks t ON t.id = pt2.track_id
                     WHERE pt2.playlist_id = p.id
                     ORDER BY pt2.position LIMIT 1) AS track_path,
                    (SELECT s.last_played FROM playlist_stats s
                     WHERE s.playlist_id = p.id) AS last_played,
                    COALESCE(p.kind, 'normal') AS kind,
                    p.rules_json AS rules_json
             FROM playlists p
             LEFT JOIN playlist_tracks pt ON pt.playlist_id = p.id
             WHERE p.id >= 0 AND COALESCE(p.kind, 'normal') <> 'dynamic'
             GROUP BY p.id, p.name
            )",
            favorites = FAVORITES_PLAYLIST_ID,
        );
        let mut playlists = {
            let mut stmt = conn.prepare(&query)?;
            stmt.query_map([], |row| {
                Ok(Playlist {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    track_count: row.get(2)?,
                    track_path: row.get(3)?,
                    last_played: row.get(4)?,
                    kind: row.get(5)?,
                    rules_json: row.get(6)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?
        };

        let dynamic_rows = {
            let mut stmt = conn.prepare(
                "SELECT p.id, p.name, p.rules_json,
                        (SELECT s.last_played FROM playlist_stats s
                         WHERE s.playlist_id = p.id) AS last_played
                 FROM playlists p
                 WHERE p.id >= 0 AND p.kind = 'dynamic'",
            )?;
            stmt.query_map([], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<String>>(3)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?
        };
        for (id, name, rules_json, last_played) in dynamic_rows {
            let tracks = rules_json
                .as_deref()
                .and_then(|raw_rules| parse_dynamic_rules(raw_rules).ok())
                .and_then(|rules| dynamic_playlist_tracks_on(&conn, &rules).ok())
                .unwrap_or_default();
            playlists.push(Playlist {
                id,
                name,
                track_count: tracks.len() as i64,
                track_path: tracks.first().map(|track| track.path.clone()),
                last_played,
                kind: "dynamic".to_string(),
                rules_json,
            });
        }

        playlists.sort_by(|a, b| {
            let a_builtin = a.id == FAVORITES_PLAYLIST_ID;
            let b_builtin = b.id == FAVORITES_PLAYLIST_ID;
            b_builtin
                .cmp(&a_builtin)
                .then_with(|| match (&a.last_played, &b.last_played) {
                    (Some(a), Some(b)) => b.cmp(a),
                    (Some(_), None) => std::cmp::Ordering::Less,
                    (None, Some(_)) => std::cmp::Ordering::Greater,
                    (None, None) => std::cmp::Ordering::Equal,
                })
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });
        Ok(playlists)
    }

    pub fn create_playlist(&self, name: &str) -> anyhow::Result<i64> {
        let name = name.trim();
        anyhow::ensure!(!name.is_empty(), "playlist name cannot be empty");
        anyhow::ensure!(
            !is_builtin_playlist_name(name),
            "That name is reserved for a built-in playlist"
        );
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO playlists (name, created_at) VALUES (?1, ?2)",
            params![name, Utc::now().to_rfc3339()],
        )?;
        Ok(conn.last_insert_rowid())
    }

    pub fn create_dynamic_playlist(
        &self,
        name: &str,
        rules_json: &str,
    ) -> anyhow::Result<i64> {
        let name = name.trim();
        anyhow::ensure!(!name.is_empty(), "playlist name cannot be empty");
        anyhow::ensure!(
            !is_builtin_playlist_name(name),
            "That name is reserved for a built-in playlist"
        );
        let rules = parse_dynamic_rules(rules_json)?;
        let rules_json = serde_json::to_string(&rules)?;
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO playlists (name, created_at, kind, rules_json)
             VALUES (?1, ?2, 'dynamic', ?3)",
            params![name, Utc::now().to_rfc3339(), rules_json],
        )?;
        Ok(conn.last_insert_rowid())
    }

    pub fn update_dynamic_playlist(
        &self,
        id: i64,
        name: &str,
        rules_json: &str,
    ) -> anyhow::Result<()> {
        anyhow::ensure!(
            !BUILTIN_PLAYLIST_IDS.contains(&id),
            "built-in playlists cannot be edited"
        );
        let name = name.trim();
        anyhow::ensure!(!name.is_empty(), "playlist name cannot be empty");
        anyhow::ensure!(
            !is_builtin_playlist_name(name),
            "That name is reserved for a built-in playlist"
        );
        let rules = parse_dynamic_rules(rules_json)?;
        let rules_json = serde_json::to_string(&rules)?;
        let conn = self.conn.lock().unwrap();
        let changed = conn.execute(
            "UPDATE playlists SET name = ?1, rules_json = ?2
             WHERE id = ?3 AND COALESCE(kind, 'normal') = 'dynamic'",
            params![name, rules_json, id],
        )?;
        anyhow::ensure!(changed > 0, "smart playlist not found");
        Ok(())
    }

    pub fn delete_playlist(&self, id: i64) -> anyhow::Result<()> {
        anyhow::ensure!(
            !BUILTIN_PLAYLIST_IDS.contains(&id),
            "built-in playlists cannot be deleted"
        );
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "DELETE FROM playlist_tracks WHERE playlist_id = ?1",
            params![id],
        )?;
        conn.execute("DELETE FROM playlists WHERE id = ?1", params![id])?;
        conn.execute(
            "DELETE FROM playlist_stats WHERE playlist_id = ?1",
            params![id],
        )?;
        Ok(())
    }

    /// Record that a real playlist was played, so the sidebar can surface the
    /// most recently played playlists.
    pub fn record_playlist_play(&self, playlist_id: i64) -> anyhow::Result<()> {
        anyhow::ensure!(playlist_id >= 0, "built-in playlists have no play history");
        let conn = self.conn.lock().unwrap();
        let playlist_exists: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM playlists WHERE id = ?1)",
            params![playlist_id],
            |row| row.get(0),
        )?;
        anyhow::ensure!(playlist_exists, "playlist not found");
        conn.execute(
            "INSERT INTO playlist_stats (playlist_id, last_played) VALUES (?1, ?2)
             ON CONFLICT(playlist_id) DO UPDATE SET last_played = excluded.last_played",
            params![playlist_id, Utc::now().to_rfc3339()],
        )?;
        Ok(())
    }

    pub fn add_track_to_playlist(&self, playlist_id: i64, track_id: i64) -> anyhow::Result<()> {
        let conn = self.conn.lock().unwrap();
        let track_exists: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM tracks WHERE id = ?1)",
            params![track_id],
            |row| row.get(0),
        )?;
        anyhow::ensure!(track_exists, "track not found");
        if playlist_id == FAVORITES_PLAYLIST_ID {
            conn.execute(
                "INSERT INTO track_preferences (track_id, rating, favorite) VALUES (?1, 0, 1)
                 ON CONFLICT(track_id) DO UPDATE SET favorite = 1",
                params![track_id],
            )?;
            return Ok(());
        }
        let playlist_kind: Option<String> = conn
            .query_row(
                "SELECT COALESCE(kind, 'normal') FROM playlists WHERE id = ?1",
                params![playlist_id],
                |row| row.get(0),
            )
            .optional()?;
        let playlist_kind = playlist_kind.ok_or_else(|| anyhow::anyhow!("playlist not found"))?;
        anyhow::ensure!(
            playlist_kind != "dynamic",
            "Smart playlists are rule-based and cannot be edited manually"
        );
        let position: i64 = conn.query_row(
            "SELECT COALESCE(MAX(position) + 1, 0) FROM playlist_tracks WHERE playlist_id = ?1",
            params![playlist_id],
            |row| row.get(0),
        )?;
        conn.execute(
            "INSERT OR IGNORE INTO playlist_tracks (playlist_id, track_id, position) VALUES (?1, ?2, ?3)",
            params![playlist_id, track_id, position],
        )?;
        Ok(())
    }

    pub fn remove_track_from_playlist(
        &self,
        playlist_id: i64,
        track_id: i64,
    ) -> anyhow::Result<()> {
        let conn = self.conn.lock().unwrap();
        if playlist_id == FAVORITES_PLAYLIST_ID {
            conn.execute(
                "UPDATE track_preferences SET favorite = 0 WHERE track_id = ?1",
                params![track_id],
            )?;
            return Ok(());
        }
        let playlist_kind: Option<String> = conn
            .query_row(
                "SELECT COALESCE(kind, 'normal') FROM playlists WHERE id = ?1",
                params![playlist_id],
                |row| row.get(0),
            )
            .optional()?;
        anyhow::ensure!(
            playlist_kind.as_deref() != Some("dynamic"),
            "Smart playlists are rule-based and cannot be edited manually"
        );
        conn.execute(
            "DELETE FROM playlist_tracks WHERE playlist_id = ?1 AND track_id = ?2",
            params![playlist_id, track_id],
        )?;
        Ok(())
    }

    pub fn playlist_tracks(&self, playlist_id: i64) -> anyhow::Result<Vec<Track>> {
        let conn = self.conn.lock().unwrap();
        if playlist_id == FAVORITES_PLAYLIST_ID {
            let mut stmt = conn.prepare(
                "SELECT t.id, t.path, t.title, t.artist, t.album_artist, t.album, t.genre, t.year,
                        t.track_no, t.track_total, t.disc_no, t.disc_total, t.duration_sec, t.art_path
                 FROM track_preferences p
                 INNER JOIN tracks t ON t.id = p.track_id
                 WHERE p.favorite = 1
                 ORDER BY COALESCE(t.title, t.path) COLLATE NOCASE",
            )?;
            let rows = stmt
                .query_map([], |row| track_from_row(row))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            return Ok(rows);
        }
        let dynamic_rules: Option<String> = conn
            .query_row(
                "SELECT rules_json FROM playlists
                 WHERE id = ?1 AND COALESCE(kind, 'normal') = 'dynamic'",
                params![playlist_id],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(raw_rules) = dynamic_rules {
            let rules = parse_dynamic_rules(&raw_rules)?;
            return dynamic_playlist_tracks_on(&conn, &rules);
        }
        let mut stmt = conn.prepare(
            "SELECT t.id, t.path, t.title, t.artist, t.album_artist, t.album, t.genre, t.year,
                    t.track_no, t.track_total, t.disc_no, t.disc_total, t.duration_sec, t.art_path
             FROM playlist_tracks pt
             INNER JOIN tracks t ON t.id = pt.track_id
             WHERE pt.playlist_id = ?1 ORDER BY pt.position, t.title",
        )?;
        let rows = stmt
            .query_map(params![playlist_id], |row| track_from_row(row))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    pub fn import_playlist(
        &self,
        name: &str,
        paths: &[PathBuf],
    ) -> anyhow::Result<PlaylistImportResult> {
        let mut conn = self.conn.lock().unwrap();
        let (exact, folded) = {
            let mut stmt = conn.prepare("SELECT id, path FROM tracks")?;
            let rows = stmt.query_map([], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
            })?;
            let mut exact: HashMap<String, i64> = HashMap::new();
            let mut folded: HashMap<String, Vec<i64>> = HashMap::new();
            for row in rows {
                let (id, path) = row?;
                let normalized = normalize_track_path(Path::new(&path));
                exact.entry(normalized.clone()).or_insert(id);
                folded.entry(normalized.to_lowercase()).or_default().push(id);
            }
            (exact, folded)
        };

        let mut track_ids = Vec::new();
        let mut seen = HashSet::new();
        for path in paths {
            let normalized = normalize_track_path(path);
            let mut track_id = exact.get(&normalized).copied();
            if track_id.is_none() {
                if let Ok(canonical) = std::fs::canonicalize(path) {
                    track_id = exact.get(&normalize_track_path(&canonical)).copied();
                }
            }
            if track_id.is_none() {
                track_id = folded
                    .get(&normalized.to_lowercase())
                    .and_then(|ids| ids.first().copied());
            }
            if let Some(track_id) = track_id {
                if seen.insert(track_id) {
                    track_ids.push(track_id);
                }
            }
        }
        anyhow::ensure!(
            !track_ids.is_empty(),
            "None of the tracks in this playlist are in your library."
        );

        let requested_name = name.trim();
        let name = if requested_name.is_empty() {
            "Imported Playlist".to_string()
        } else if is_builtin_playlist_name(requested_name) {
            format!("{requested_name} (Imported)")
        } else {
            requested_name.to_string()
        };

        let transaction = conn.transaction()?;
        transaction.execute(
            "INSERT INTO playlists (name, created_at) VALUES (?1, ?2)",
            params![name, Utc::now().to_rfc3339()],
        )?;
        let playlist_id = transaction.last_insert_rowid();
        {
            let mut statement = transaction.prepare(
                "INSERT OR IGNORE INTO playlist_tracks (playlist_id, track_id, position)
                 VALUES (?1, ?2, ?3)",
            )?;
            for (position, track_id) in track_ids.iter().enumerate() {
                statement.execute(params![playlist_id, track_id, position as i64])?;
            }
        }
        transaction.commit()?;

        Ok(PlaylistImportResult {
            playlist_id,
            name,
            imported: track_ids.len(),
            skipped: paths.len().saturating_sub(track_ids.len()),
        })
    }

    pub fn track_preferences(&self) -> anyhow::Result<Vec<TrackPreference>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT track_id, rating, favorite FROM track_preferences ORDER BY track_id",
        )?;
        let rows = stmt
            .query_map([], |row| {
                Ok(TrackPreference {
                    track_id: row.get(0)?,
                    rating: row.get(1)?,
                    favorite: row.get::<_, i64>(2)? != 0,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    pub fn favorite_tracks(&self) -> anyhow::Result<Vec<Track>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT t.id, t.path, t.title, t.artist, t.album_artist, t.album, t.genre, t.year,
                    t.track_no, t.track_total, t.disc_no, t.disc_total, t.duration_sec, t.art_path
             FROM tracks t INNER JOIN track_preferences p ON p.track_id = t.id
             WHERE p.favorite = 1 ORDER BY COALESCE(t.title, t.path) COLLATE NOCASE",
        )?;
        let rows = stmt
            .query_map([], |row| track_from_row(row))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    pub fn set_track_rating(&self, track_id: i64, rating: i64) -> anyhow::Result<()> {
        anyhow::ensure!((0..=5).contains(&rating), "rating must be between 0 and 5");
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO track_preferences (track_id, rating, favorite) VALUES (?1, ?2, 0)
             ON CONFLICT(track_id) DO UPDATE SET rating = excluded.rating",
            params![track_id, rating],
        )?;
        Ok(())
    }

    pub fn set_track_favorite(&self, track_id: i64, favorite: bool) -> anyhow::Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO track_preferences (track_id, rating, favorite) VALUES (?1, 0, ?2)
             ON CONFLICT(track_id) DO UPDATE SET favorite = excluded.favorite",
            params![track_id, if favorite { 1_i64 } else { 0_i64 }],
        )?;
        Ok(())
    }

    pub fn record_track_play(&self, track_id: i64) -> anyhow::Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO track_stats (track_id, play_count, listened_seconds, last_played)
             VALUES (?1, 1, 0, ?2)
             ON CONFLICT(track_id) DO UPDATE SET
               play_count = play_count + 1, last_played = excluded.last_played",
            params![track_id, Utc::now().to_rfc3339()],
        )?;
        Ok(())
    }

    pub fn record_listened_seconds(&self, track_id: i64, seconds: f64) -> anyhow::Result<()> {
        anyhow::ensure!(
            seconds.is_finite() && (0.0..=60.0).contains(&seconds),
            "listen duration must be between 0 and 60 seconds"
        );
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO track_stats (track_id, play_count, listened_seconds, last_played)
             VALUES (?1, 0, ?2, ?3)
             ON CONFLICT(track_id) DO UPDATE SET
               listened_seconds = track_stats.listened_seconds + excluded.listened_seconds",
            params![track_id, seconds, Utc::now().to_rfc3339()],
        )?;
        Ok(())
    }

    pub fn listening_stats(&self) -> anyhow::Result<ListeningStats> {
        let conn = self.conn.lock().unwrap();
        let (total_plays, listened_seconds, tracks_played): (i64, f64, i64) = conn.query_row(
            "SELECT COALESCE(SUM(s.play_count), 0), COALESCE(SUM(s.listened_seconds), 0), COUNT(*)
             FROM track_stats s INNER JOIN tracks t ON t.id = s.track_id",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;
        let started_at = meta_i64(&conn, LISTENING_STARTED_AT_KEY, 0)?;
        let total_listened_seconds: f64 = conn.query_row(
            "SELECT COALESCE(SUM(listened_seconds), 0) FROM listening_sessions
             WHERE last_observed_at >= ?1 AND listened_seconds > 0",
            params![started_at],
            |row| row.get(0),
        )?;
        let mut stmt = conn.prepare(
            "SELECT t.id, t.path, t.title, t.artist, t.album_artist, t.album, t.genre, t.year,
                    t.track_no, t.track_total, t.disc_no, t.disc_total, t.duration_sec, t.art_path,
                    s.play_count, s.listened_seconds, s.last_played
             FROM track_stats s INNER JOIN tracks t ON t.id = s.track_id
             ORDER BY s.play_count DESC, s.listened_seconds DESC LIMIT 10",
        )?;
        let top_tracks = stmt
            .query_map([], |row| {
                Ok(RankedTrack {
                    track: track_from_row(row)?,
                    play_count: row.get(14)?,
                    listened_seconds: row.get(15)?,
                    last_played: row.get(16)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(ListeningStats {
            total_plays,
            listened_seconds,
            total_listened_seconds,
            tracks_played,
            top_tracks,
        })
    }

    pub fn listening_history_status(&self) -> anyhow::Result<ListeningHistoryStatus> {
        let conn = self.conn.lock().unwrap();
        Ok(ListeningHistoryStatus {
            generation: meta_i64(&conn, LISTENING_GENERATION_KEY, 1)?,
            started_at: meta_i64(&conn, LISTENING_STARTED_AT_KEY, 0)?,
        })
    }

    /// Store a pause-aware checkpoint for one listening session. Compact play
    /// counts and listened seconds are updated only from the delta reported by
    /// the frontend, and a session can qualify at most once.
    pub fn checkpoint_listening_session(
        &self,
        checkpoint: ListeningSessionCheckpoint,
    ) -> anyhow::Result<ListeningCheckpointResult> {
        anyhow::ensure!(
            checkpoint.session_listened_seconds.is_finite()
                && checkpoint.session_listened_seconds >= 0.0,
            "listened seconds must be a finite, non-negative number"
        );
        anyhow::ensure!(
            !checkpoint.session_key.trim().is_empty(),
            "session key is required"
        );
        anyhow::ensure!(
            !checkpoint.track_path.trim().is_empty(),
            "track path is required"
        );

        let mut conn = self.conn.lock().unwrap();
        let transaction = conn.transaction()?;
        let current_generation = meta_i64(&transaction, LISTENING_GENERATION_KEY, 1)?;
        anyhow::ensure!(
            checkpoint.generation == current_generation,
            "listening history was reset; restart playback to continue tracking"
        );

        let track_id: Option<i64> = transaction
            .query_row(
                "SELECT id FROM tracks WHERE path = ?1",
                params![checkpoint.track_path],
                |row| row.get(0),
            )
            .optional()?;
        let observed_at = checkpoint.observed_at.max(checkpoint.session_started_at);
        let listened = checkpoint.session_listened_seconds;

        // The Stats baseline starts with the first recorded session, not with
        // the database itself, so old play counts are never guessed as time.
        let baseline_exists: Option<String> = transaction
            .query_row(
                "SELECT value FROM listening_history_meta WHERE key = ?1",
                params![LISTENING_STARTED_AT_KEY],
                |row| row.get(0),
            )
            .optional()?;
        if baseline_exists.is_none() {
            set_meta_i64(
                &transaction,
                LISTENING_STARTED_AT_KEY,
                checkpoint.session_started_at,
            )?;
        }

        transaction.execute(
            "INSERT INTO listening_sessions (
                session_key, generation, track_id, track_path, track_title, track_artist,
                track_album, started_at, last_observed_at, listened_seconds, committed_seconds,
                qualified, completed_naturally, duration_seconds
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 0, 0, 0, ?11)
             ON CONFLICT(session_key) DO UPDATE SET
                last_observed_at = MAX(listening_sessions.last_observed_at, excluded.last_observed_at),
                listened_seconds = MAX(listening_sessions.listened_seconds, excluded.listened_seconds),
                duration_seconds = COALESCE(excluded.duration_seconds, listening_sessions.duration_seconds),
                track_title = COALESCE(listening_sessions.track_title, excluded.track_title),
                track_artist = COALESCE(listening_sessions.track_artist, excluded.track_artist),
                track_album = COALESCE(listening_sessions.track_album, excluded.track_album)",
            params![
                checkpoint.session_key,
                current_generation,
                track_id,
                checkpoint.track_path,
                checkpoint.track_title,
                checkpoint.track_artist,
                checkpoint.track_album,
                checkpoint.session_started_at,
                observed_at,
                listened,
                checkpoint.track_duration_seconds,
            ],
        )?;

        let (committed, was_qualified): (f64, i64) = transaction.query_row(
            "SELECT committed_seconds, qualified FROM listening_sessions WHERE session_key = ?1",
            params![checkpoint.session_key],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;

        let delta = (listened - committed).max(0.0);
        if delta > 0.0 {
            if let Some(track_id) = track_id {
                transaction.execute(
                    "INSERT INTO track_stats (track_id, play_count, listened_seconds, last_played)
                     VALUES (?1, 0, ?2, ?3)
                     ON CONFLICT(track_id) DO UPDATE SET
                       listened_seconds = track_stats.listened_seconds + excluded.listened_seconds",
                    params![track_id, delta, iso_timestamp(observed_at)],
                )?;
            }
            transaction.execute(
                "UPDATE listening_sessions SET committed_seconds = ?2 WHERE session_key = ?1",
                params![checkpoint.session_key, listened],
            )?;
        }

        let duration = checkpoint.track_duration_seconds;
        let short_track = duration.is_some_and(|value| value < RECENT_PLAY_MIN_SECONDS);
        let threshold = duration
            .map(|value| value.min(RECENT_PLAY_MIN_SECONDS).max(0.0))
            .unwrap_or(RECENT_PLAY_MIN_SECONDS);
        let qualifies = checkpoint.qualification_eligible
            && was_qualified == 0
            && if short_track {
                checkpoint.completed_naturally
            } else {
                listened + 1e-6 >= threshold
            };

        if qualifies {
            transaction.execute(
                "UPDATE listening_sessions
                 SET qualified = 1, completed_naturally = MAX(completed_naturally, ?2)
                 WHERE session_key = ?1",
                params![
                    checkpoint.session_key,
                    if checkpoint.completed_naturally {
                        1_i64
                    } else {
                        0_i64
                    },
                ],
            )?;
            if let Some(track_id) = track_id {
                transaction.execute(
                    "INSERT INTO track_stats (track_id, play_count, listened_seconds, last_played)
                     VALUES (?1, 1, 0, ?2)
                     ON CONFLICT(track_id) DO UPDATE SET
                       play_count = track_stats.play_count + 1,
                       last_played = excluded.last_played",
                    params![track_id, iso_timestamp(observed_at)],
                )?;
            }
        }

        if checkpoint.finalize_segment {
            transaction.execute(
                "INSERT INTO listening_segments (
                    session_key, segment_key, started_at, observed_at, listened_seconds
                 ) VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(session_key, segment_key) DO UPDATE SET
                   observed_at = excluded.observed_at,
                   listened_seconds = excluded.listened_seconds",
                params![
                    checkpoint.session_key,
                    checkpoint.segment_key,
                    checkpoint.segment_started_at,
                    observed_at,
                    checkpoint.segment_listened_seconds.max(0.0),
                ],
            )?;
        }

        if checkpoint.finalize_session {
            transaction.execute(
                "UPDATE listening_sessions
                 SET ended_at = ?2, completed_naturally = MAX(completed_naturally, ?3)
                 WHERE session_key = ?1",
                params![
                    checkpoint.session_key,
                    observed_at,
                    if checkpoint.completed_naturally {
                        1_i64
                    } else {
                        0_i64
                    },
                ],
            )?;
        }

        transaction.commit()?;
        Ok(ListeningCheckpointResult {
            qualified_now: qualifies,
            listened_seconds: listened,
            generation: current_generation,
        })
    }

    /// Remove detailed sessions while preserving compact play counts, recents,
    /// and last-played values. Rotating the generation invalidates in-flight
    /// frontend sessions so they cannot write into the cleared history.
    pub fn clear_detailed_listening_history(&self) -> anyhow::Result<ListeningHistoryStatus> {
        let mut conn = self.conn.lock().unwrap();
        let transaction = conn.transaction()?;
        transaction.execute("DELETE FROM listening_segments", [])?;
        transaction.execute("DELETE FROM listening_sessions", [])?;
        let current = meta_i64(&transaction, LISTENING_GENERATION_KEY, 1)?;
        let generation = current + 1;
        set_meta_i64(&transaction, LISTENING_GENERATION_KEY, generation)?;
        transaction.execute(
            "DELETE FROM listening_history_meta WHERE key = ?1",
            params![LISTENING_STARTED_AT_KEY],
        )?;
        transaction.commit()?;
        Ok(ListeningHistoryStatus {
            generation,
            started_at: 0,
        })
    }

    fn activity_buckets(&self, range: &str, start_ms: i64, end_ms: i64) -> Vec<ActivityBucket> {
        let end_local = local_from_ms(end_ms);
        let today = end_local.date_naive();
        let day_start = |date: NaiveDate| -> i64 {
            date.and_hms_opt(0, 0, 0)
                .and_then(|value| Local.from_local_datetime(&value).single())
                .map(|value| value.timestamp_millis())
                .unwrap_or(start_ms)
        };

        match range {
            "7d" | "30d" => {
                let days = if range == "7d" { 7 } else { 30 };
                (0..days)
                    .rev()
                    .map(|offset| {
                        let date = today - Duration::days(offset);
                        let start = day_start(date);
                        ActivityBucket {
                            start_at: start,
                            label: date.format("%m/%d").to_string(),
                            listened_seconds: 0.0,
                            qualified_plays: 0,
                        }
                    })
                    .collect()
            }
            "1y" => (0..52)
                .rev()
                .map(|offset| {
                    let week = today - Duration::weeks(offset);
                    let date = week - Duration::days(week.weekday().num_days_from_monday() as i64);
                    ActivityBucket {
                        start_at: day_start(date),
                        label: date.format("%m/%d").to_string(),
                        listened_seconds: 0.0,
                        qualified_plays: 0,
                    }
                })
                .collect(),
            _ => {
                let mut buckets = Vec::new();
                let start_date = local_from_ms(start_ms).date_naive();
                let mut cursor = NaiveDate::from_ymd_opt(start_date.year(), start_date.month(), 1)
                    .unwrap_or(start_date);
                let end_month = NaiveDate::from_ymd_opt(end_local.year(), end_local.month(), 1)
                    .unwrap_or(today);
                while cursor <= end_month {
                    let next = if cursor.month() == 12 {
                        NaiveDate::from_ymd_opt(cursor.year() + 1, 1, 1)
                    } else {
                        NaiveDate::from_ymd_opt(cursor.year(), cursor.month() + 1, 1)
                    }
                    .unwrap_or(end_month);
                    buckets.push(ActivityBucket {
                        start_at: day_start(cursor),
                        label: cursor.format("%b %Y").to_string(),
                        listened_seconds: 0.0,
                        qualified_plays: 0,
                    });
                    if next <= cursor {
                        break;
                    }
                    cursor = next;
                }
                buckets
            }
        }
    }

    pub fn listening_stats_dashboard(
        &self,
        range: Option<String>,
        ranking_metric: Option<String>,
    ) -> anyhow::Result<ListeningStatsDashboard> {
        let range = match range.as_deref() {
            Some("7d") => "7d",
            Some("1y") => "1y",
            Some("all") => "all",
            _ => "30d",
        }
        .to_string();
        let ranking_metric = if ranking_metric.as_deref() == Some("time") {
            "time"
        } else {
            "plays"
        }
        .to_string();
        let status = self.listening_history_status()?;
        let end_at = now_ms();
        let day_ms = 86_400_000_i64;
        let start_at = match range.as_str() {
            "7d" => end_at - 6 * day_ms,
            "30d" => end_at - 29 * day_ms,
            "1y" => end_at - 364 * day_ms,
            _ => status.started_at.min(end_at),
        };
        let granularity = match range.as_str() {
            "7d" | "30d" => "day",
            "1y" => "week",
            _ => "month",
        };
        let mut activity = self.activity_buckets(&range, start_at, end_at);

        let conn = self.conn.lock().unwrap();
        let mut statement = conn.prepare(
            "SELECT s.track_id, s.track_path, s.track_title, s.track_artist, s.track_album,
                    s.last_observed_at, s.listened_seconds, s.qualified,
                    t.artist, t.album, t.art_path
             FROM listening_sessions s
             LEFT JOIN tracks t ON t.id = s.track_id
             WHERE s.last_observed_at >= ?1 AND s.listened_seconds > 0",
        )?;
        let rows = statement
            .query_map(params![start_at], |row| {
                Ok((
                    row.get::<_, Option<i64>>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, i64>(5)?,
                    row.get::<_, f64>(6)?,
                    row.get::<_, i64>(7)?,
                    row.get::<_, Option<String>>(8)?,
                    row.get::<_, Option<String>>(9)?,
                    row.get::<_, Option<String>>(10)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        struct TrackAggregate {
            track: Track,
            plays: i64,
            seconds: f64,
            last_played: i64,
        }
        #[derive(Default)]
        struct NameAggregate {
            plays: i64,
            seconds: f64,
            art_path: Option<String>,
            path: Option<String>,
            available: bool,
        }

        let mut track_aggregates: HashMap<String, TrackAggregate> = HashMap::new();
        let mut artist_aggregates: HashMap<String, NameAggregate> = HashMap::new();
        let mut album_aggregates: HashMap<String, (String, String, NameAggregate)> = HashMap::new();
        let mut active_days = HashSet::new();
        let mut summary_seconds = 0.0;
        let mut summary_plays = 0_i64;
        let mut ranked_paths = HashSet::new();

        for (
            db_id,
            path,
            snapshot_title,
            snapshot_artist,
            snapshot_album,
            observed_at,
            seconds,
            qualified,
            current_artist,
            current_album,
            art_path,
        ) in rows
        {
            let artist = current_artist
                .or(snapshot_artist)
                .unwrap_or_else(|| "Unknown".to_string());
            let album = current_album
                .or(snapshot_album)
                .unwrap_or_else(|| "Unknown".to_string());
            let title = snapshot_title.unwrap_or_else(|| {
                Path::new(&path)
                    .file_stem()
                    .map(|value| value.to_string_lossy().to_string())
                    .unwrap_or_else(|| "Unknown".to_string())
            });
            let available = db_id.is_some();

            summary_seconds += seconds;
            summary_plays += qualified;
            ranked_paths.insert(path.clone());
            active_days.insert(local_from_ms(observed_at).format("%Y-%m-%d").to_string());

            if let Some(index) = activity
                .iter()
                .rposition(|bucket| observed_at >= bucket.start_at)
            {
                activity[index].listened_seconds += seconds;
                activity[index].qualified_plays += qualified;
            }

            let entry = track_aggregates
                .entry(path.clone())
                .or_insert_with(|| TrackAggregate {
                    track: Track {
                        id: db_id.unwrap_or(-1),
                        path: path.clone(),
                        title: Some(title.clone()),
                        artist: Some(artist.clone()),
                        album_artist: None,
                        album: Some(album.clone()),
                        genre: None,
                        year: None,
                        track_no: None,
                        track_total: None,
                        disc_no: None,
                        disc_total: None,
                        duration_sec: None,
                        art_path: art_path.clone(),
                        has_lyrics: false,
                    },
                    plays: 0,
                    seconds: 0.0,
                    last_played: observed_at,
                });
            entry.plays += qualified;
            entry.seconds += seconds;
            entry.last_played = entry.last_played.max(observed_at);

            let artist_entry = artist_aggregates.entry(artist.clone()).or_default();
            artist_entry.plays += qualified;
            artist_entry.seconds += seconds;
            artist_entry.available |= available;
            if artist_entry.art_path.is_none() {
                artist_entry.art_path = art_path.clone();
            }
            if artist_entry.path.is_none() {
                artist_entry.path = Some(path.clone());
            }

            let album_key = format!("{}\u{0}{}", artist, album);
            let album_entry = album_aggregates
                .entry(album_key.clone())
                .or_insert_with(|| (album_key.clone(), album.clone(), NameAggregate::default()));
            album_entry.2.plays += qualified;
            album_entry.2.seconds += seconds;
            album_entry.2.available |= available;
            if album_entry.2.art_path.is_none() {
                album_entry.2.art_path = art_path.clone();
            }
            if album_entry.2.path.is_none() {
                album_entry.2.path = Some(path.clone());
            }
        }

        let by_time = ranking_metric == "time";
        let mut top_tracks: Vec<RankedTrack> = track_aggregates
            .into_values()
            .map(|entry| RankedTrack {
                track: entry.track,
                play_count: entry.plays,
                listened_seconds: entry.seconds,
                last_played: iso_timestamp(entry.last_played),
            })
            .collect();
        top_tracks.sort_by(|a, b| {
            if by_time {
                b.listened_seconds
                    .partial_cmp(&a.listened_seconds)
                    .unwrap_or(std::cmp::Ordering::Equal)
                    .then_with(|| b.play_count.cmp(&a.play_count))
            } else {
                b.play_count.cmp(&a.play_count).then_with(|| {
                    b.listened_seconds
                        .partial_cmp(&a.listened_seconds)
                        .unwrap_or(std::cmp::Ordering::Equal)
                })
            }
        });
        top_tracks.truncate(10);

        let mut top_artists: Vec<RankedArtist> = artist_aggregates
            .into_iter()
            .map(|(name, entry)| RankedArtist {
                id: name.clone(),
                name,
                play_count: entry.plays,
                listened_seconds: entry.seconds,
                art_path: entry.art_path,
                path: entry.path,
                available: entry.available,
            })
            .collect();
        top_artists.sort_by(|a, b| {
            if by_time {
                b.listened_seconds
                    .partial_cmp(&a.listened_seconds)
                    .unwrap_or(std::cmp::Ordering::Equal)
                    .then_with(|| b.play_count.cmp(&a.play_count))
            } else {
                b.play_count.cmp(&a.play_count).then_with(|| {
                    b.listened_seconds
                        .partial_cmp(&a.listened_seconds)
                        .unwrap_or(std::cmp::Ordering::Equal)
                })
            }
        });
        top_artists.truncate(10);

        let mut top_albums: Vec<RankedAlbum> = album_aggregates
            .into_values()
            .map(|(id, album, entry)| RankedAlbum {
                id,
                name: album.clone(),
                artist: album.split('\u{0}').next().unwrap_or("Unknown").to_string(),
                play_count: entry.plays,
                listened_seconds: entry.seconds,
                art_path: entry.art_path,
                path: entry.path,
                available: entry.available,
            })
            .collect();
        top_albums.sort_by(|a, b| {
            if by_time {
                b.listened_seconds
                    .partial_cmp(&a.listened_seconds)
                    .unwrap_or(std::cmp::Ordering::Equal)
                    .then_with(|| b.play_count.cmp(&a.play_count))
            } else {
                b.play_count.cmp(&a.play_count).then_with(|| {
                    b.listened_seconds
                        .partial_cmp(&a.listened_seconds)
                        .unwrap_or(std::cmp::Ordering::Equal)
                })
            }
        });
        top_albums.truncate(10);

        Ok(ListeningStatsDashboard {
            status,
            range,
            ranking_metric,
            range_start_at: start_at,
            range_end_at: end_at,
            granularity: granularity.to_string(),
            summary: ListeningStatsSummary {
                listened_seconds: summary_seconds,
                qualified_plays: summary_plays,
                tracks_played: ranked_paths.len() as i64,
                active_days: active_days.len() as i64,
            },
            activity,
            top_tracks,
            top_artists,
            top_albums,
        })
    }

    pub fn recent_tracks(&self, limit: i64) -> anyhow::Result<Vec<RankedTrack>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT t.id, t.path, t.title, t.artist, t.album_artist, t.album, t.genre, t.year,
                    t.track_no, t.track_total, t.disc_no, t.disc_total, t.duration_sec, t.art_path,
                    s.play_count, s.listened_seconds, s.last_played
             FROM track_stats s INNER JOIN tracks t ON t.id = s.track_id
             ORDER BY s.last_played DESC LIMIT ?1",
        )?;
        let recent_tracks = stmt
            .query_map(params![limit], |row| {
                Ok(RankedTrack {
                    track: track_from_row(row)?,
                    play_count: row.get(14)?,
                    listened_seconds: row.get(15)?,
                    last_played: row.get(16)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(recent_tracks)
    }

    /// Scan all registered folders. Emits `library:scan-progress` events.
    pub fn scan(&self, handle: AppHandle) -> anyhow::Result<ScanProgress> {
        let folders = self.folders()?;
        let mut files: Vec<PathBuf> = Vec::new();
        for folder in &folders {
            for entry in WalkDir::new(folder).into_iter().filter_map(|e| e.ok()) {
                let p = entry.path();
                if p.is_file() {
                    if let Some(ext) = p.extension().and_then(|e| e.to_str()) {
                        if EXTENSIONS.contains(&ext.to_lowercase().as_str()) {
                            files.push(p.to_path_buf());
                        }
                    }
                }
            }
        }

        let (tx, _rx) = mpsc::channel();
        let db_for_thread = self.conn.clone();
        let handle_for_thread = handle.clone();

        thread::spawn(move || {
            let mut done = 0i64;

            // First pass: check which files need scanning
            let mut new_or_changed: Vec<PathBuf> = Vec::new();
            for path in &files {
                if needs_scan(&*db_for_thread, path) {
                    new_or_changed.push(path.clone());
                }
            }

            let actual_total = new_or_changed.len() as i64;

            // Emit initial progress
            let _ = emit(
                &handle_for_thread,
                "library:scan-progress",
                &ScanProgress {
                    total: actual_total,
                    done: 0,
                    current: None,
                    finished: false,
                },
            );

            // Second pass: actually process files that need scanning
            for path in &new_or_changed {
                let _ = emit(
                    &handle_for_thread,
                    "library:scan-progress",
                    &ScanProgress {
                        total: actual_total,
                        done,
                        current: Some(path.to_string_lossy().to_string()),
                        finished: false,
                    },
                );
                if let Err(e) = upsert_track(&*db_for_thread, path) {
                    eprintln!("scan error {}: {:?}", path.display(), e);
                }
                done += 1;
            }

            let _ = emit(
                &handle_for_thread,
                "library:scan-progress",
                &ScanProgress {
                    total: actual_total,
                    done,
                    current: None,
                    finished: true,
                },
            );
            let _ = tx.send(());
        });

        Ok(ScanProgress {
            total: 0, // Will be set correctly in the thread after first pass
            done: 0,
            current: None,
            finished: false,
        })
    }

    pub fn remove_missing(&self) -> anyhow::Result<usize> {
        let conn = self.conn.lock().unwrap();
        let rows: Vec<String> = conn
            .prepare("SELECT path FROM tracks")?
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut removed = 0usize;
        for path in rows {
            if is_remote_track_path(&path) {
                continue;
            }
            if !Path::new(&path).exists() {
                conn.execute("DELETE FROM tracks WHERE path = ?1", params![path])?;
                removed += 1;
            }
        }
        Ok(removed)
    }
}

fn parse_dynamic_rules(raw: &str) -> anyhow::Result<DynamicPlaylistRules> {
    let rules: DynamicPlaylistRules = serde_json::from_str(raw)
        .map_err(|error| anyhow::anyhow!("Invalid smart playlist rules: {error}"))?;
    rules.validate()?;
    Ok(rules)
}

fn dynamic_playlist_tracks_on(
    conn: &Connection,
    rules: &DynamicPlaylistRules,
) -> anyhow::Result<Vec<Track>> {
    let mut conditions = Vec::new();
    let mut params = Vec::new();
    for condition in &rules.conditions {
        match condition {
            DynamicCondition::Text {
                field,
                operator,
                value,
            } => {
                let expression = match field {
                    DynamicTextField::Title => "t.title",
                    DynamicTextField::Artist => "t.artist",
                    DynamicTextField::AlbumArtist => "t.album_artist",
                    DynamicTextField::Album => "t.album",
                    DynamicTextField::Genre => "t.genre",
                };
                let value = value.trim().to_lowercase();
                match operator {
                    DynamicTextOperator::Contains => {
                        conditions.push(format!(
                            "LOWER(COALESCE({expression}, '')) LIKE ? ESCAPE '\\'"
                        ));
                        params.push(rusqlite::types::Value::Text(format!(
                            "%{}%",
                            value
                                .replace('\\', "\\\\")
                                .replace('%', "\\%")
                                .replace('_', "\\_")
                        )));
                    }
                    DynamicTextOperator::Is | DynamicTextOperator::IsNot => {
                        let comparison = if matches!(operator, DynamicTextOperator::Is) {
                            "="
                        } else {
                            "<>"
                        };
                        conditions.push(format!(
                            "LOWER(COALESCE({expression}, '')) {comparison} ?"
                        ));
                        params.push(rusqlite::types::Value::Text(value));
                    }
                }
            }
            DynamicCondition::Numeric {
                field,
                operator,
                value,
            } => {
                let expression = match field {
                    DynamicNumericField::Year => "CAST(t.year AS INTEGER)",
                    DynamicNumericField::DurationSeconds => "COALESCE(t.duration_sec, 0)",
                    DynamicNumericField::PlayCount => "COALESCE(s.play_count, 0)",
                    DynamicNumericField::Rating => "COALESCE(p.rating, 0)",
                };
                let comparison = match operator {
                    DynamicNumericOperator::Eq => "=",
                    DynamicNumericOperator::Gte => ">=",
                    DynamicNumericOperator::Lte => "<=",
                };
                conditions.push(format!("{expression} {comparison} ?"));
                params.push(rusqlite::types::Value::Real(*value));
            }
            DynamicCondition::Exact {
                field,
                operator,
                value,
            } => {
                let expression = match field {
                    DynamicExactField::Favorite => {
                        format!(
                            "COALESCE(p.favorite, 0) = {}",
                            if *value { 1 } else { 0 }
                        )
                    }
                    DynamicExactField::Rated => {
                        if *value {
                            "COALESCE(p.rating, 0) > 0".to_string()
                        } else {
                            "COALESCE(p.rating, 0) = 0".to_string()
                        }
                    }
                };
                conditions.push(if matches!(operator, DynamicExactOperator::Is) {
                    expression
                } else {
                    format!("NOT ({expression})")
                });
            }
        }
    }

    let joiner = match rules.match_mode {
        DynamicMatchMode::All => " AND ",
        DynamicMatchMode::Any => " OR ",
    };
    let where_clause = if conditions.is_empty() {
        "1".to_string()
    } else {
        format!("({})", conditions.join(joiner))
    };

    let (sort_expression, nullable) = match rules.sort.field {
        DynamicSortField::Title => ("COALESCE(t.title, t.path) COLLATE NOCASE", false),
        DynamicSortField::Artist => ("COALESCE(t.artist, '') COLLATE NOCASE", false),
        DynamicSortField::Album => ("COALESCE(t.album, '') COLLATE NOCASE", false),
        DynamicSortField::Year => ("CAST(t.year AS INTEGER)", true),
        DynamicSortField::DurationSeconds => ("COALESCE(t.duration_sec, 0)", false),
        DynamicSortField::PlayCount => ("COALESCE(s.play_count, 0)", false),
        DynamicSortField::Rating => ("p.rating", true),
    };
    let direction = match rules.sort.direction {
        DynamicSortDirection::Asc => "ASC",
        DynamicSortDirection::Desc => "DESC",
    };
    let null_prefix = if nullable {
        format!("CASE WHEN {sort_expression} IS NULL THEN 1 ELSE 0 END, ")
    } else {
        String::new()
    };
    let limit_clause = if rules.limit.is_some() { " LIMIT ?" } else { "" };
    if let Some(limit) = rules.limit {
        params.push(rusqlite::types::Value::Integer(limit as i64));
    }

    let sql = format!(
        "SELECT t.id, t.path, t.title, t.artist, t.album_artist, t.album, t.genre, t.year,
                t.track_no, t.track_total, t.disc_no, t.disc_total, t.duration_sec, t.art_path
         FROM tracks t
         LEFT JOIN track_preferences p ON p.track_id = t.id
         LEFT JOIN track_stats s ON s.track_id = t.id
         WHERE {where_clause}
         ORDER BY {null_prefix}{sort_expression} {direction}, t.path COLLATE NOCASE ASC{limit_clause}"
    );
    let mut statement = conn.prepare(&sql)?;
    let tracks = statement
        .query_map(rusqlite::params_from_iter(params.iter()), track_from_row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(tracks)
}

fn track_from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Track> {
    Ok(Track {
        id: r.get(0)?,
        path: r.get(1)?,
        title: r.get(2)?,
        artist: r.get(3)?,
        album_artist: r.get(4)?,
        album: r.get(5)?,
        genre: r.get(6)?,
        year: r.get(7)?,
        track_no: r.get(8)?,
        track_total: r.get(9)?,
        disc_no: r.get(10)?,
        disc_total: r.get(11)?,
        duration_sec: r.get(12)?,
        art_path: r.get(13)?,
        has_lyrics: false, // filled in by commands when requested
    })
}

fn needs_scan(conn: &std::sync::Mutex<Connection>, path: &Path) -> bool {
    let Ok(conn) = conn.lock() else { return true };
    let meta = match path.metadata() {
        Ok(m) => m,
        Err(_) => return true,
    };
    let mtime = meta
        .modified()
        .map(|t| {
            t.duration_since(SystemTime::UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs_f64()
        })
        .unwrap_or(0.0);
    let size = meta.len() as i64;
    let row: Option<(f64, i64, i64)> = conn
        .query_row(
            "SELECT mtime, size, metadata_version FROM tracks WHERE path = ?1",
            params![path.to_string_lossy().to_string()],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .unwrap_or(None);
    match row {
        Some((old_mtime, old_size, metadata_version)) => {
            (old_mtime - mtime).abs() > 0.001
                || old_size != size
                || metadata_version < TRACK_METADATA_VERSION
        }
        None => true,
    }
}

fn upsert_track(conn: &std::sync::Mutex<Connection>, path: &Path) -> anyhow::Result<()> {
    let Ok(conn) = conn.lock() else { return Ok(()) };
    let path_str = path.to_string_lossy().to_string();

    let mut meta = match read_tags(path) {
        Ok(meta) => meta,
        Err(error) => {
            eprintln!("metadata read failed for {}: {error:#}", path.display());
            TrackMeta::default()
        }
    };
    fill_metadata_from_path(&mut meta, path);

    let file_metadata = path.metadata()?;
    let mtime = file_metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(SystemTime::UNIX_EPOCH).ok())
        .map(|duration| duration.as_secs_f64())
        .unwrap_or(0.0);
    let size = file_metadata.len() as i64;
    let cached: Option<(f64, i64, Option<i64>)> = conn
        .query_row(
            "SELECT mtime, size, duration_sec FROM tracks WHERE path = ?1",
            params![path_str],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    let duration_sec = match cached {
        Some((old_mtime, old_size, Some(duration)))
            if (old_mtime - mtime).abs() <= 0.001 && old_size == size =>
        {
            Some(duration as u64)
        }
        _ => probe_duration(path),
    };

    let art_path = meta
        .art
        .or_else(|| read_local_art(path))
        .and_then(|(mime, data)| write_art_cache(&path_str, &mime, &data).ok());

    let updated_at = Utc::now().to_rfc3339();

    conn.execute(
        "INSERT INTO tracks (path, title, artist, album, album_artist, genre, year, track_no, track_total, disc_no, disc_total, duration_sec, art_path, mtime, size, updated_at, metadata_version)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17)
         ON CONFLICT(path) DO UPDATE SET title=excluded.title, artist=excluded.artist, album=excluded.album, album_artist=excluded.album_artist, genre=excluded.genre, year=excluded.year, track_no=excluded.track_no, track_total=excluded.track_total, disc_no=excluded.disc_no, disc_total=excluded.disc_total, duration_sec=excluded.duration_sec, art_path=excluded.art_path, mtime=excluded.mtime, size=excluded.size, updated_at=excluded.updated_at, metadata_version=excluded.metadata_version",
        params![
            path_str,
            meta.title,
            meta.artist,
            meta.album,
            meta.album_artist,
            meta.genre,
            meta.year,
            meta.track_no.map(|n| n as i64),
            meta.track_total.map(|n| n as i64),
            meta.disc_no.map(|n| n as i64),
            meta.disc_total.map(|n| n as i64),
            duration_sec.map(|d| d as i64),
            art_path,
            mtime,
            size,
            updated_at,
            TRACK_METADATA_VERSION,
        ],
    )?;
    Ok(())
}

fn fill_metadata_from_path(meta: &mut TrackMeta, path: &Path) {
    let Some(stem) = path.file_stem().and_then(|value| value.to_str()) else {
        return;
    };
    let (clean_stem, track_no) = strip_track_number(stem);
    let (filename_artist, filename_title) = clean_stem
        .split_once(" - ")
        .map(|(artist, title)| (Some(artist.trim()), Some(title.trim())))
        .unwrap_or((None, Some(clean_stem.trim())));

    if meta
        .title
        .as_deref()
        .is_none_or(|value| value.trim().is_empty())
    {
        meta.title = filename_title
            .filter(|value| !value.is_empty())
            .map(str::to_string);
    }
    if meta.track_no.is_none() {
        meta.track_no = track_no;
    }

    let parent = path
        .parent()
        .and_then(Path::file_name)
        .and_then(|value| value.to_str());
    let grandparent = path
        .parent()
        .and_then(Path::parent)
        .and_then(Path::file_name)
        .and_then(|value| value.to_str());

    if meta
        .artist
        .as_deref()
        .is_none_or(|value| value.trim().is_empty())
    {
        if let Some(artist) = filename_artist.filter(|value| !value.is_empty()) {
            meta.artist = Some(artist.to_string());
        } else if let Some(parent) = parent.filter(|value| !is_generic_music_folder(value)) {
            if let Some(grandparent) = grandparent.filter(|value| !is_generic_music_folder(value)) {
                meta.artist = Some(grandparent.to_string());
                if meta
                    .album
                    .as_deref()
                    .is_none_or(|value| value.trim().is_empty())
                {
                    meta.album = Some(parent.to_string());
                }
            } else {
                meta.artist = Some(parent.to_string());
            }
        }
    }

    if meta
        .album
        .as_deref()
        .is_none_or(|value| value.trim().is_empty())
    {
        if let (Some(parent), Some(artist)) = (parent, meta.artist.as_deref()) {
            if !is_generic_music_folder(parent) && !parent.eq_ignore_ascii_case(artist) {
                meta.album = Some(parent.to_string());
            }
        }
    }
}

fn strip_track_number(stem: &str) -> (&str, Option<u32>) {
    let digits = stem.bytes().take_while(u8::is_ascii_digit).count();
    if digits == 0 || digits > 3 {
        return (stem, None);
    }

    let number = stem[..digits].parse().ok();
    let remainder = &stem[digits..];
    if remainder
        .chars()
        .next()
        .is_some_and(|character| matches!(character, ' ' | '.' | '_' | '-'))
    {
        let cleaned = remainder
            .trim_start_matches(|character| matches!(character, ' ' | '.' | '_' | '-'))
            .trim_start();
        (cleaned, number)
    } else {
        (stem, None)
    }
}

fn is_generic_music_folder(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "music" | "downloads" | "library" | "audio" | "songs" | "collection" | "media"
    )
}

fn read_local_art(path: &Path) -> Option<(String, Vec<u8>)> {
    let parent = path.parent()?;
    let stem = path.file_stem()?.to_string_lossy().to_lowercase();
    let mut candidates = vec![
        format!("{stem}.jpg"),
        format!("{stem}.jpeg"),
        format!("{stem}.png"),
        format!("{stem}.webp"),
        "cover.jpg".to_string(),
        "cover.jpeg".to_string(),
        "cover.png".to_string(),
        "cover.webp".to_string(),
        "folder.jpg".to_string(),
        "folder.jpeg".to_string(),
        "folder.png".to_string(),
        "folder.webp".to_string(),
        "front.jpg".to_string(),
        "front.jpeg".to_string(),
        "front.png".to_string(),
        "front.webp".to_string(),
    ];
    candidates.dedup();

    let entries = fs::read_dir(parent).ok()?;
    let mut files = entries
        .filter_map(|entry| entry.ok())
        .filter_map(|entry| {
            let file_name = entry.file_name().to_string_lossy().to_lowercase();
            let priority = candidates
                .iter()
                .position(|candidate| candidate == &file_name)?;
            Some((priority, entry.path()))
        })
        .collect::<Vec<_>>();
    files.sort_by_key(|(priority, _)| *priority);

    for (_, image_path) in files {
        let Ok(metadata) = image_path.metadata() else {
            continue;
        };
        if !metadata.is_file() || metadata.len() == 0 || metadata.len() > 4_000_000 {
            continue;
        }
        let Some(extension) = image_path.extension().and_then(|value| value.to_str()) else {
            continue;
        };
        let mime = match extension.to_ascii_lowercase().as_str() {
            "jpg" | "jpeg" => "image/jpeg",
            "png" => "image/png",
            "webp" => "image/webp",
            _ => continue,
        };
        if let Ok(data) = fs::read(image_path) {
            return Some((mime.to_string(), data));
        }
    }

    None
}

fn probe_duration(path: &Path) -> Option<u64> {
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
    let file = std::fs::File::open(path).ok()?;
    let mss = MediaSourceStream::new(Box::new(file), MediaSourceStreamOptions::default());
    let mut hint = Hint::new();
    hint.with_extension(ext);
    let mut format = get_probe()
        .probe(
            &hint,
            mss,
            FormatOptions::default(),
            MetadataOptions::default(),
        )
        .ok()?;
    let track_id = format.tracks()[0].id;
    let params = format.tracks()[0]
        .codec_params
        .as_ref()
        .and_then(|c| c.audio())?;
    let in_rate = params.sample_rate? as u64;
    let channels = params
        .channels
        .as_ref()
        .map(|c| c.count() as u64)
        .unwrap_or(1)
        .max(1);

    let decoder_reg = get_codecs().get_audio_decoder(params.codec)?;
    let mut decoder = (decoder_reg.factory)(params, &AudioDecoderOptions::default()).ok()?;

    let mut total_frames: u64 = 0;
    loop {
        match format.next_packet().ok()? {
            None => break,
            Some(pkt) => {
                if pkt.track_id != track_id {
                    continue;
                }
                let decoded = decoder.decode(&pkt).ok()?;
                total_frames += decoded.frames() as u64;
            }
        }
    }
    if total_frames == 0 {
        return None;
    }
    Some(total_frames / channels / in_rate)
}

fn original_art_extension(mime: &str) -> &'static str {
    if mime.contains("jpeg") || mime.contains("jpg") {
        "jpg"
    } else if mime.contains("png") {
        "png"
    } else if mime.contains("webp") {
        "webp"
    } else if mime.contains("gif") {
        "gif"
    } else if mime.contains("bmp") {
        "bmp"
    } else if mime.contains("tiff") {
        "tiff"
    } else {
        "bin"
    }
}

/// Decode an embedded cover once and re-encode it as a small thumbnail. Keeping
/// this at 512px means the WebView decodes ~1 MB per cover.
fn resized_art_bytes(data: &[u8]) -> Option<(Vec<u8>, &'static str)> {
    let image = image::load_from_memory(data).ok()?;
    let (width, height) = (image.width(), image.height());
    if width == 0 || height == 0 {
        return None;
    }
    let scale = (ART_CACHE_MAX_EDGE as f32 / width.max(height) as f32).min(1.0);
    let target_width = ((width as f32 * scale).round() as u32).max(1);
    let target_height = ((height as f32 * scale).round() as u32).max(1);
    let resized = if scale < 1.0 {
        image.resize_exact(
            target_width,
            target_height,
            image::imageops::FilterType::Lanczos3,
        )
    } else {
        image
    };

    let mut encoded = Vec::new();
    if resized.color().has_alpha() {
        resized
            .write_to(
                &mut std::io::Cursor::new(&mut encoded),
                image::ImageFormat::Png,
            )
            .ok()?;
        Some((encoded, "png"))
    } else {
        let mut cursor = std::io::Cursor::new(Vec::new());
        let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut cursor, 82);
        encoder.encode_image(&resized).ok()?;
        Some((cursor.into_inner(), "jpg"))
    }
}

pub fn write_art_cache(path_str: &str, mime: &str, data: &[u8]) -> anyhow::Result<Option<String>> {
    let cache_dir = dirs::cache_dir().unwrap_or_else(|| std::env::temp_dir());
    let art_dir = cache_dir.join("astra").join("art");
    fs::create_dir_all(&art_dir)?;
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    let mut h = DefaultHasher::new();
    path_str.hash(&mut h);
    let hash = h.finish();

    let (payload, ext) = match resized_art_bytes(data) {
        Some((payload, ext)) => (payload, ext),
        None => (data.to_vec(), original_art_extension(mime)),
    };
    let out = art_dir.join(format!("{hash}-{ART_CACHE_VERSION}.{ext}"));
    if !out.exists() {
        fs::write(&out, payload)?;
    }
    Ok(Some(out.to_string_lossy().to_string()))
}

impl LibraryDb {
    pub fn media_servers(&self) -> anyhow::Result<Vec<MediaServerInfo>> {
        let conn = self.conn.lock().unwrap();
        let mut statement = conn.prepare(
            "SELECT s.id, s.kind, s.name, s.base_url, s.username, s.remote_user_id,
                    s.last_sync_at, s.last_error,
                    (SELECT COUNT(*) FROM remote_track_refs r WHERE r.server_id = s.id)
             FROM media_servers s
             ORDER BY s.name COLLATE NOCASE",
        )?;
        let rows = statement
            .query_map([], media_server_from_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    pub fn media_server(&self, id: i64) -> anyhow::Result<Option<MediaServerInfo>> {
        let conn = self.conn.lock().unwrap();
        let mut statement = conn.prepare(
            "SELECT s.id, s.kind, s.name, s.base_url, s.username, s.remote_user_id,
                    s.last_sync_at, s.last_error,
                    (SELECT COUNT(*) FROM remote_track_refs r WHERE r.server_id = s.id)
             FROM media_servers s
             WHERE s.id = ?1",
        )?;
        Ok(statement.query_row(params![id], media_server_from_row).optional()?)
    }

    pub fn create_media_server(
        &self,
        kind: &str,
        name: &str,
        base_url: &str,
        username: &str,
    ) -> anyhow::Result<i64> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO media_servers (kind, name, base_url, username, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![kind, name, base_url, username, Utc::now().timestamp_millis()],
        )?;
        Ok(conn.last_insert_rowid())
    }

    pub fn update_media_server(
        &self,
        id: i64,
        name: &str,
        base_url: &str,
        username: &str,
        remote_user_id: &str,
    ) -> anyhow::Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE media_servers
             SET name = ?2, base_url = ?3, username = ?4, remote_user_id = ?5
             WHERE id = ?1",
            params![id, name, base_url, username, remote_user_id],
        )?;
        Ok(())
    }

    pub fn mark_media_server_synced(&self, id: i64, synced_at_ms: i64) -> anyhow::Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE media_servers SET last_sync_at = ?2, last_error = NULL WHERE id = ?1",
            params![id, synced_at_ms],
        )?;
        Ok(())
    }

    pub fn set_media_server_error(&self, id: i64, error: Option<&str>) -> anyhow::Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE media_servers SET last_error = ?2 WHERE id = ?1",
            params![id, error],
        )?;
        Ok(())
    }

    pub fn delete_media_server(&self, id: i64) -> anyhow::Result<()> {
        let mut conn = self.conn.lock().unwrap();
        let transaction = conn.transaction()?;
        delete_remote_tracks_for_server(&transaction, id)?;
        transaction.execute("DELETE FROM media_servers WHERE id = ?1", params![id])?;
        transaction.commit()?;
        Ok(())
    }

    /// Replace a server's catalog with the freshly fetched track list. Generation
    /// is atomic so a failed sync never leaves a half-updated library behind.
    pub fn replace_remote_tracks(
        &self,
        server_id: i64,
        tracks: &[RemoteTrackInput],
    ) -> anyhow::Result<usize> {
        let mut conn = self.conn.lock().unwrap();
        let transaction = conn.transaction()?;
        let updated_at = Utc::now().to_rfc3339();
        let mut seen = HashSet::with_capacity(tracks.len());

        {
            let mut upsert_track = transaction.prepare(
                "INSERT INTO tracks (path, title, artist, album, album_artist, genre, year,
                                     track_no, track_total, disc_no, disc_total, duration_sec,
                                     art_path, mtime, size, updated_at, metadata_version)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, NULL, 0, 0, ?13, ?14)
                 ON CONFLICT(path) DO UPDATE SET
                    title = excluded.title,
                    artist = excluded.artist,
                    album = excluded.album,
                    album_artist = excluded.album_artist,
                    genre = excluded.genre,
                    year = excluded.year,
                    track_no = excluded.track_no,
                    track_total = excluded.track_total,
                    disc_no = excluded.disc_no,
                    disc_total = excluded.disc_total,
                    duration_sec = excluded.duration_sec,
                    updated_at = excluded.updated_at,
                    metadata_version = excluded.metadata_version",
            )?;
            let mut upsert_ref = transaction.prepare(
                "INSERT INTO remote_track_refs (path, server_id, remote_id, stream_ref, art_ref, ext)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(path) DO UPDATE SET
                    server_id = excluded.server_id,
                    remote_id = excluded.remote_id,
                    stream_ref = excluded.stream_ref,
                    art_ref = excluded.art_ref,
                    ext = excluded.ext",
            )?;

            for track in tracks {
                if track.path.is_empty() || track.remote_id.is_empty() {
                    continue;
                }
                seen.insert(track.path.clone());
                upsert_track.execute(params![
                    track.path,
                    track.title,
                    track.artist,
                    track.album,
                    track.album_artist,
                    track.genre,
                    track.year,
                    track.track_no,
                    track.track_total,
                    track.disc_no,
                    track.disc_total,
                    track.duration_sec,
                    updated_at,
                    TRACK_METADATA_VERSION,
                ])?;
                upsert_ref.execute(params![
                    track.path,
                    server_id,
                    track.remote_id,
                    track.stream_ref,
                    track.art_ref,
                    track.ext,
                ])?;
            }
        }

        let existing: Vec<String> = {
            let mut statement =
                transaction.prepare("SELECT path FROM remote_track_refs WHERE server_id = ?1")?;
            statement
                .query_map(params![server_id], |row| row.get(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?
        };
        let mut removed = 0usize;
        for path in existing {
            if seen.contains(&path) {
                continue;
            }
            delete_remote_track(&transaction, &path)?;
            removed += 1;
        }

        transaction.commit()?;
        Ok(removed)
    }

    pub fn remote_track_ref(&self, path: &str) -> anyhow::Result<Option<RemoteTrackRef>> {
        let conn = self.conn.lock().unwrap();
        let mut statement = conn.prepare(
            "SELECT server_id, remote_id, stream_ref, art_ref, ext
             FROM remote_track_refs WHERE path = ?1",
        )?;
        Ok(statement
            .query_row(params![path], |row| {
                Ok(RemoteTrackRef {
                    server_id: row.get(0)?,
                    remote_id: row.get(1)?,
                    stream_ref: row.get(2)?,
                    art_ref: row.get(3)?,
                    ext: row.get(4)?,
                })
            })
            .optional()?)
    }

    pub fn set_track_art(&self, path: &str, art_path: &str) -> anyhow::Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE tracks SET art_path = ?2 WHERE path = ?1",
            params![path, art_path],
        )?;
        Ok(())
    }

    pub fn clear_media_server_art(&self, server_id: i64) -> anyhow::Result<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE tracks SET art_path = NULL
             WHERE path IN (SELECT path FROM remote_track_refs WHERE server_id = ?1)",
            params![server_id],
        )?;
        Ok(())
    }
}

fn media_server_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<MediaServerInfo> {
    Ok(MediaServerInfo {
        id: row.get(0)?,
        kind: row.get(1)?,
        name: row.get(2)?,
        base_url: row.get(3)?,
        username: row.get(4)?,
        remote_user_id: row.get(5)?,
        last_sync_at: row.get(6)?,
        last_error: row.get(7)?,
        track_count: row.get(8)?,
    })
}

fn delete_remote_tracks_for_server(
    transaction: &rusqlite::Transaction<'_>,
    server_id: i64,
) -> anyhow::Result<()> {
    let paths: Vec<String> = {
        let mut statement =
            transaction.prepare("SELECT path FROM remote_track_refs WHERE server_id = ?1")?;
        statement
            .query_map(params![server_id], |row| row.get(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?
    };
    for path in paths {
        delete_remote_track(transaction, &path)?;
    }
    Ok(())
}

fn delete_remote_track(transaction: &rusqlite::Transaction<'_>, path: &str) -> anyhow::Result<()> {
    transaction.execute(
        "DELETE FROM playlist_tracks
         WHERE track_id IN (SELECT id FROM tracks WHERE path = ?1)",
        params![path],
    )?;
    transaction.execute(
        "DELETE FROM track_preferences
         WHERE track_id IN (SELECT id FROM tracks WHERE path = ?1)",
        params![path],
    )?;
    transaction.execute(
        "DELETE FROM track_stats
         WHERE track_id IN (SELECT id FROM tracks WHERE path = ?1)",
        params![path],
    )?;
    transaction.execute("DELETE FROM tracks WHERE path = ?1", params![path])?;
    transaction.execute("DELETE FROM remote_track_refs WHERE path = ?1", params![path])?;
    Ok(())
}

fn emit(handle: &AppHandle, event: &str, payload: &impl Serialize) -> anyhow::Result<()> {
    handle.emit(event, payload)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn phone_remote_devices_persist_and_can_be_removed() -> anyhow::Result<()> {
        let unique = SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "astra-phone-remote-test-{}-{unique}.sqlite",
            std::process::id()
        ));
        let db = LibraryDb::open(&path)?;
        db.add_phone_remote_device("device-1", "Phone browser", "token-1")?;
        let devices = db.phone_remote_devices()?;
        assert_eq!(devices.len(), 1);
        assert_eq!(devices[0].name, "Phone browser");
        assert_eq!(devices[0].token, "token-1");
        db.remove_phone_remote_device("device-1")?;
        assert!(db.phone_remote_devices()?.is_empty());
        drop(db);
        for suffix in ["", "-wal", "-shm"] {
            let mut file = path.as_os_str().to_os_string();
            file.push(suffix);
            let _ = fs::remove_file(file);
        }
        Ok(())
    }

    #[test]
    fn supported_extensions_known() {
        assert!(EXTENSIONS.contains(&"mp3"));
        assert!(EXTENSIONS.contains(&"flac"));
    }

    #[test]
    fn artwork_is_resized_to_the_cache_limit() {
        let image = image::RgbaImage::from_fn(1000, 500, |x, y| {
            image::Rgba([(x % 255) as u8, (y % 255) as u8, 180, 255])
        });
        let mut source = Vec::new();
        image::DynamicImage::ImageRgba8(image)
            .write_to(
                &mut std::io::Cursor::new(&mut source),
                image::ImageFormat::Png,
            )
            .unwrap();

        let (thumbnail, extension) = resized_art_bytes(&source).expect("thumbnail");
        let decoded = image::load_from_memory(&thumbnail).expect("decode thumbnail");
        assert_eq!(extension, "png");
        assert_eq!(decoded.width(), ART_CACHE_MAX_EDGE);
        assert_eq!(decoded.height(), ART_CACHE_MAX_EDGE / 2);
    }

    #[test]
    fn small_artwork_is_not_upscaled() {
        let image = image::RgbImage::from_fn(120, 80, |x, y| {
            image::Rgb([(x % 255) as u8, (y % 255) as u8, 90])
        });
        let mut source = Vec::new();
        image::DynamicImage::ImageRgb8(image)
            .write_to(
                &mut std::io::Cursor::new(&mut source),
                image::ImageFormat::Png,
            )
            .unwrap();

        let (thumbnail, extension) = resized_art_bytes(&source).expect("thumbnail");
        let decoded = image::load_from_memory(&thumbnail).expect("decode thumbnail");
        assert_eq!(extension, "jpg");
        assert_eq!(decoded.width(), 120);
        assert_eq!(decoded.height(), 80);
    }

    #[test]
    fn filename_fallback_extracts_artist_title_and_track_number() {
        let path = Path::new("/Music/Adrianne Lenker/02 - Adrianne Lenker - anything.flac");
        let mut metadata = TrackMeta::default();

        fill_metadata_from_path(&mut metadata, path);

        assert_eq!(metadata.artist.as_deref(), Some("Adrianne Lenker"));
        assert_eq!(metadata.title.as_deref(), Some("anything"));
        assert_eq!(metadata.track_no, Some(2));
    }

    #[test]
    fn legacy_library_reindexes_metadata_once() -> anyhow::Result<()> {
        let unique = SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_nanos();
        let db_path = std::env::temp_dir().join(format!(
            "astra-legacy-library-test-{}-{unique}.sqlite",
            std::process::id()
        ));
        let media_path = std::env::temp_dir().join(format!(
            "astra-legacy-track-{}-{unique}.flac",
            std::process::id()
        ));
        fs::write(&media_path, b"legacy track")?;
        let metadata = media_path.metadata()?;
        let mtime = metadata
            .modified()?
            .duration_since(SystemTime::UNIX_EPOCH)?
            .as_secs_f64();
        let size = metadata.len() as i64;

        let legacy = Connection::open(&db_path)?;
        legacy.execute_batch(
            "CREATE TABLE tracks (
                id INTEGER PRIMARY KEY, path TEXT UNIQUE NOT NULL, title TEXT,
                artist TEXT, album_artist TEXT, album TEXT, genre TEXT, year TEXT,
                track_no INTEGER, track_total INTEGER, disc_no INTEGER, disc_total INTEGER,
                duration_sec INTEGER, art_path TEXT, mtime REAL, size INTEGER, updated_at TEXT
            );",
        )?;
        legacy.execute(
            "INSERT INTO tracks (path, title, mtime, size) VALUES (?1, ?2, ?3, ?4)",
            params![media_path.to_string_lossy(), "old title", mtime, size],
        )?;
        drop(legacy);

        let db = LibraryDb::open(&db_path)?;
        assert!(needs_scan(&db.conn, &media_path));

        drop(db);
        for suffix in ["", "-wal", "-shm"] {
            let mut file = db_path.as_os_str().to_os_string();
            file.push(suffix);
            let _ = fs::remove_file(file);
        }
        fs::remove_file(media_path)?;
        Ok(())
    }

    #[test]
    fn playlists_preferences_and_listening_stats_persist() -> anyhow::Result<()> {
        let unique = SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "astra-library-test-{}-{unique}.sqlite",
            std::process::id()
        ));
        let db = LibraryDb::open(&path)?;
        {
            let conn = db.conn.lock().unwrap();
            conn.execute(
                "INSERT INTO tracks (id, path, title, artist) VALUES (1, '/music/track.flac', 'Track', 'Artist')",
                [],
            )?;
        }

        let playlists = db.playlists()?;
        assert_eq!(playlists[0].id, FAVORITES_PLAYLIST_ID);
        assert_eq!(playlists[0].name, "Favorites");
        assert_eq!(playlists[0].track_count, 0);
        assert!(db.delete_playlist(FAVORITES_PLAYLIST_ID).is_err());
        assert!(db.create_playlist("Favorites").is_err());

        let playlist_id = db.create_playlist("Road Trip")?;
        db.add_track_to_playlist(playlist_id, 1)?;
        assert!(
            db.playlists()?
                .iter()
                .any(|playlist| playlist.id == playlist_id && playlist.track_count == 1)
        );
        assert_eq!(
            db.playlist_tracks(playlist_id)?[0].title.as_deref(),
            Some("Track")
        );

        db.add_track_to_playlist(FAVORITES_PLAYLIST_ID, 1)?;
        assert_eq!(db.playlists()?[0].track_count, 1);
        assert_eq!(
            db.playlist_tracks(FAVORITES_PLAYLIST_ID)?[0]
                .title
                .as_deref(),
            Some("Track")
        );

        db.set_track_rating(1, 5)?;
        db.set_track_favorite(1, true)?;
        db.record_track_play(1)?;
        db.record_listened_seconds(1, 42.5)?;

        let playlists = db.playlists()?;
        assert_eq!(playlists[1].id, playlist_id);
        assert_eq!(playlists[1].track_count, 1);
        assert_eq!(
            playlists[1].track_path.as_deref(),
            Some("/music/track.flac")
        );
        assert_eq!(playlists[1].last_played, None);

        db.record_playlist_play(playlist_id)?;
        let playlists = db.playlists()?;
        assert!(playlists[1].last_played.is_some());
        assert!(db.record_playlist_play(FAVORITES_PLAYLIST_ID).is_err());

        let preferences = db.track_preferences()?;
        assert_eq!(preferences[0].rating, 5);
        assert!(preferences[0].favorite);
        let stats = db.listening_stats()?;
        assert_eq!(stats.total_plays, 1);
        assert_eq!(stats.tracks_played, 1);
        assert_eq!(stats.listened_seconds, 42.5);
        assert_eq!(stats.top_tracks[0].track.id, 1);

        drop(db);
        for suffix in ["", "-wal", "-shm"] {
            let mut file = path.as_os_str().to_os_string();
            file.push(suffix);
            let _ = fs::remove_file(file);
        }
        Ok(())
    }

    #[test]
    fn detailed_listening_history_qualifies_and_dashboard_filters() -> anyhow::Result<()> {
        let unique = SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "astra-listening-history-test-{}-{unique}.sqlite",
            std::process::id()
        ));
        let db = LibraryDb::open(&path)?;
        {
            let conn = db.conn.lock().unwrap();
            conn.execute_batch(
                "INSERT INTO tracks (id, path, title, artist, album, duration_sec) VALUES
                    (1, '/music/long.flac', 'Long', 'Artist', 'Album', 180),
                    (2, '/music/short.flac', 'Short', 'Artist', 'Album', 8);",
            )?;
        }

        let status = db.listening_history_status()?;
        assert_eq!(status.started_at, 0);
        let checkpoint = |index: i64,
                          track_path: &str,
                          title: &str,
                          duration: f64,
                          listened: f64,
                          natural: bool| ListeningSessionCheckpoint {
            generation: status.generation,
            session_key: format!("session-{index}"),
            segment_key: format!("segment-{index}"),
            track_path: track_path.to_string(),
            track_title: Some(title.to_string()),
            track_artist: Some("Artist".to_string()),
            track_album: Some("Album".to_string()),
            session_started_at: now_ms() - (listened * 1000.0) as i64,
            segment_started_at: now_ms() - (listened * 1000.0) as i64,
            observed_at: now_ms(),
            session_listened_seconds: listened,
            segment_listened_seconds: listened,
            track_duration_seconds: Some(duration),
            qualification_eligible: true,
            finalize_segment: true,
            finalize_session: natural,
            completed_naturally: natural,
        };

        let early = db.checkpoint_listening_session(checkpoint(
            1,
            "/music/long.flac",
            "Long",
            180.0,
            14.9,
            false,
        ))?;
        assert!(!early.qualified_now);
        assert!(db.listening_history_status()?.started_at > 0);
        let qualified = db.checkpoint_listening_session(checkpoint(
            1,
            "/music/long.flac",
            "Long",
            180.0,
            15.1,
            false,
        ))?;
        assert!(qualified.qualified_now);
        let repeat = db.checkpoint_listening_session(checkpoint(
            1,
            "/music/long.flac",
            "Long",
            180.0,
            15.1,
            false,
        ))?;
        assert!(!repeat.qualified_now);

        let short = db.checkpoint_listening_session(checkpoint(
            2,
            "/music/short.flac",
            "Short",
            8.0,
            7.0,
            true,
        ))?;
        assert!(short.qualified_now);

        let dashboard =
            db.listening_stats_dashboard(Some("all".to_string()), Some("plays".to_string()))?;
        assert_eq!(dashboard.summary.qualified_plays, 2);
        assert_eq!(dashboard.summary.tracks_played, 2);
        assert_eq!(dashboard.summary.active_days, 1);
        assert_eq!(dashboard.top_tracks.len(), 2);
        assert_eq!(dashboard.top_tracks[0].track.id, 1);
        assert!((dashboard.summary.listened_seconds - 22.1).abs() < 0.01);

        let compact = db.listening_stats()?;
        assert_eq!(compact.total_plays, 2);
        assert!((compact.listened_seconds - 22.1).abs() < 0.01);
        assert!((compact.total_listened_seconds - 22.1).abs() < 0.01);

        let cleared = db.clear_detailed_listening_history()?;
        assert_eq!(cleared.generation, status.generation + 1);
        assert_eq!(cleared.started_at, 0);
        assert_eq!(db.listening_history_status()?.started_at, 0);
        let compact_after_clear = db.listening_stats()?;
        assert_eq!(compact_after_clear.total_plays, 2);
        assert!((compact_after_clear.listened_seconds - 22.1).abs() < 0.01);
        assert_eq!(compact_after_clear.total_listened_seconds, 0.0);
        assert!(
            db.checkpoint_listening_session(checkpoint(
                3,
                "/music/long.flac",
                "Long",
                180.0,
                1.0,
                false,
            ))
            .is_err()
        );

        drop(db);
        for suffix in ["", "-wal", "-shm"] {
            let mut file = path.as_os_str().to_os_string();
            file.push(suffix);
            let _ = fs::remove_file(file);
        }
        Ok(())
    }

    #[test]
    fn albums_group_by_album_metadata_and_can_hide_singles() -> anyhow::Result<()> {
        let unique = SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "astra-album-group-test-{}-{unique}.sqlite",
            std::process::id()
        ));
        let db = LibraryDb::open(&path)?;
        {
            let conn = db.conn.lock().unwrap();
            conn.execute_batch(
                "INSERT INTO tracks (id, path, title, artist, album, track_total, art_path) VALUES
                    (1, '/music/a.flac', 'A', 'Artist One', 'Compilation', 2, NULL),
                    (2, '/music/b.flac', 'B', 'Artist Two', 'Compilation', 2, '/cache/b.jpg'),
                    (3, '/music/single.flac', 'Single', 'Solo Artist', 'Single', 1, NULL);",
            )?;
        }

        let albums = db.albums(None, false, None, false)?;
        assert_eq!(albums.len(), 2);
        let compilation = albums
            .iter()
            .find(|album| album.title == "Compilation")
            .expect("compilation album");
        assert_eq!(compilation.track_count, 2);
        assert_eq!(compilation.artist.as_deref(), Some("Various Artists"));
        // Album cards must use a track that actually has artwork, not simply
        // the first path in the album.
        assert_eq!(compilation.track_path.as_deref(), Some("/music/b.flac"));
        let single = albums
            .iter()
            .find(|album| album.title == "Single")
            .expect("single album");
        assert_eq!(single.track_path.as_deref(), Some("/music/single.flac"));

        let albums_without_singles = db.albums(None, true, None, false)?;
        assert_eq!(albums_without_singles.len(), 1);
        assert_eq!(albums_without_singles[0].title, "Compilation");
        assert_eq!(db.album_tracks("Compilation", None)?.len(), 2);
        assert_eq!(db.albums(None, false, Some(1), false)?.len(), 1);
        assert_eq!(db.albums(None, false, Some(1), true)?.len(), 1);

        let counts = db.counts()?;
        assert_eq!(counts.tracks, 3);
        assert_eq!(counts.albums, 2);
        assert_eq!(counts.artists, 3);

        drop(db);
        for suffix in ["", "-wal", "-shm"] {
            let mut file = path.as_os_str().to_os_string();
            file.push(suffix);
            let _ = fs::remove_file(file);
        }
        Ok(())
    }

    #[test]
    fn same_titled_albums_stay_separate_and_artists_match_main_credit() -> anyhow::Result<()> {
        let unique = SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "astra-album-title-collision-test-{}-{unique}.sqlite",
            std::process::id()
        ));
        let db = LibraryDb::open(&path)?;
        {
            let conn = db.conn.lock().unwrap();
            conn.execute_batch(
                "INSERT INTO tracks (id, path, title, artist, album_artist, album, track_total) VALUES
                    (1, '/music/sb1.flac', 'A', 'Malcolm Todd', 'Malcolm Todd', 'Sweet Boy', 2),
                    (2, '/music/sb2.flac', 'B', 'Malcolm Todd; Eem Triplin', 'Malcolm Todd', 'Sweet Boy', 2),
                    (3, '/music/sb3.flac', 'C', 'Sweet Boy', 'Sweet Boy', 'Sweet Boy', 1),
                    (4, '/music/df.flac', 'D', 'Dominic Fike; Hether', 'Dominic Fike', 'Album X', 2);",
            )?;
        }

        let albums = db.albums(None, false, None, false)?;
        let sweet_boy: Vec<_> = albums
            .iter()
            .filter(|album| album.title == "Sweet Boy")
            .collect();
        assert_eq!(sweet_boy.len(), 2);
        let malcolm = sweet_boy
            .iter()
            .find(|album| album.album_artist.as_deref() == Some("Malcolm Todd"))
            .expect("Malcolm Todd album");
        assert_eq!(malcolm.artist.as_deref(), Some("Malcolm Todd"));
        assert_eq!(malcolm.track_count, 2);
        let self_titled = sweet_boy
            .iter()
            .find(|album| album.album_artist.as_deref() == Some("Sweet Boy"))
            .expect("Sweet Boy album");
        assert_eq!(self_titled.track_count, 1);
        assert_eq!(db.album_tracks("Sweet Boy", Some("Malcolm Todd"))?.len(), 2);
        assert_eq!(db.album_tracks("Sweet Boy", Some("Sweet Boy"))?.len(), 1);

        // A collaboration is reachable from either the main artist or the exact
        // credit, but does not leak into the other artist's solo page.
        assert_eq!(db.artist_tracks("Dominic Fike")?.len(), 1);
        assert_eq!(db.artist_tracks("Dominic Fike; Hether")?.len(), 1);
        assert!(db.artist_tracks("Hether")?.is_empty());

        // The artist list exposes the main credit plus the full collaboration
        // credit, which callers can hide behind a toggle.
        let artists = db.artists()?;
        let main = artists
            .iter()
            .find(|artist| artist.name == "Dominic Fike")
            .expect("main artist");
        assert_eq!(main.track_count, 1);
        assert!(!main.collaboration);
        let collab = artists
            .iter()
            .find(|artist| artist.name == "Dominic Fike; Hether")
            .expect("collaboration credit");
        assert_eq!(collab.track_count, 1);
        assert!(collab.collaboration);
        assert!(!artists.iter().any(|artist| artist.name == "Hether"));

        drop(db);
        for suffix in ["", "-wal", "-shm"] {
            let mut file = path.as_os_str().to_os_string();
            file.push(suffix);
            let _ = fs::remove_file(file);
        }
        Ok(())
    }

    #[test]
    fn album_tracks_follow_disc_and_track_order() -> anyhow::Result<()> {
        let unique = SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "astra-album-order-test-{}-{unique}.sqlite",
            std::process::id()
        ));
        let db = LibraryDb::open(&path)?;
        {
            let conn = db.conn.lock().unwrap();
            conn.execute_batch(
                "INSERT INTO tracks (id, path, title, artist, album, disc_no, track_no, track_total) VALUES
                    (1, '/music/album/2-01.flac', 'Disc 2 Track 1', 'Artist', 'Multi Disc', 2, 1, 2),
                    (2, '/music/album/1-02.flac', 'Disc 1 Track 2', 'Artist', 'Multi Disc', 1, 2, 2),
                    (3, '/music/album/1-01.flac', 'Disc 1 Track 1', 'Artist', 'Multi Disc', 1, 1, 2),
                    (4, '/music/album/03 - Untagged.flac', 'Untagged 3', 'Artist', 'Multi Disc', NULL, NULL, NULL),
                    (5, '/music/album/01 - Untagged.flac', 'Untagged 1', 'Artist', 'Multi Disc', NULL, NULL, NULL);",
            )?;
        }

        // Multi-disc albums must not interleave discs, and untagged tracks
        // should fall back to filename/path order after the numbered discs.
        let paths: Vec<String> = db
            .album_tracks("Multi Disc", None)?
            .into_iter()
            .map(|track| track.path)
            .collect();
        assert_eq!(
            paths,
            vec![
                "/music/album/1-01.flac",
                "/music/album/1-02.flac",
                "/music/album/2-01.flac",
                "/music/album/01 - Untagged.flac",
                "/music/album/03 - Untagged.flac",
            ]
        );

        drop(db);
        for suffix in ["", "-wal", "-shm"] {
            let mut file = path.as_os_str().to_os_string();
            file.push(suffix);
            let _ = fs::remove_file(file);
        }
        Ok(())
    }

    #[test]
    fn remote_tracks_sync_reconcile_and_delete() -> anyhow::Result<()> {
        let unique = SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "astra-media-server-test-{}-{unique}.sqlite",
            std::process::id()
        ));
        let db = LibraryDb::open(&path)?;
        let server_id = db.create_media_server(
            "jellyfin",
            "Home",
            "http://127.0.0.1:8096",
            "listener",
        )?;
        db.update_media_server(
            server_id,
            "Home",
            "http://127.0.0.1:8096",
            "listener",
            "user-id",
        )?;

        let first = RemoteTrackInput {
            path: "jellyfin://1/616263".to_string(),
            remote_id: "abc".to_string(),
            title: "First".to_string(),
            artist: Some("Artist".to_string()),
            album: Some("Album".to_string()),
            album_artist: Some("Artist".to_string()),
            ext: Some("flac".to_string()),
            ..RemoteTrackInput::default()
        };
        let second = RemoteTrackInput {
            path: "jellyfin://1/646566".to_string(),
            remote_id: "def".to_string(),
            title: "Second".to_string(),
            album: Some("Album".to_string()),
            ..RemoteTrackInput::default()
        };

        assert_eq!(db.replace_remote_tracks(server_id, &[first.clone(), second])?, 0);
        assert_eq!(db.tracks(0, 100, None, None, None)?.len(), 2);
        assert_eq!(db.media_server(server_id)?.unwrap().track_count, 2);
        assert!(db.remote_track_ref("jellyfin://1/616263")?.is_some());

        db.set_track_art("jellyfin://1/616263", "/tmp/cover.jpg")?;
        assert_eq!(
            db.track("jellyfin://1/616263")?.unwrap().art_path.as_deref(),
            Some("/tmp/cover.jpg")
        );

        assert_eq!(db.replace_remote_tracks(server_id, &[first])?, 1);
        assert_eq!(db.tracks(0, 100, None, None, None)?.len(), 1);
        assert!(db.remote_track_ref("jellyfin://1/646566")?.is_none());

        db.delete_media_server(server_id)?;
        assert!(db.media_server(server_id)?.is_none());
        assert!(db.tracks(0, 100, None, None, None)?.is_empty());
        assert!(db.remote_track_ref("jellyfin://1/616263")?.is_none());

        drop(db);
        for suffix in ["", "-wal", "-shm"] {
            let mut file = path.as_os_str().to_os_string();
            file.push(suffix);
            let _ = fs::remove_file(file);
        }
        Ok(())
    }

    #[test]
    fn remote_paths_are_recognized() {
        assert!(is_remote_track_path("jellyfin://1/616263"));
        assert!(is_remote_track_path("plex://2/313233"));
        assert!(is_remote_track_path("subsonic://3/343536"));
        assert!(!is_remote_track_path("/music/local.flac"));
    }

    #[test]
    fn dynamic_playlists_evaluate_rules_and_sort() -> anyhow::Result<()> {
        let unique = SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "astra-dynamic-playlist-test-{}-{unique}.sqlite",
            std::process::id()
        ));
        let db = LibraryDb::open(&path)?;
        let first_id = {
            let conn = db.conn.lock().unwrap();
            conn.execute(
                "INSERT INTO tracks (path, title, artist, genre, year, duration_sec)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    "/music/jazz-one.flac",
                    "Blue",
                    "Miles",
                    "Jazz",
                    "1959",
                    300
                ],
            )?;
            let first_id = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO tracks (path, title, artist, genre, year, duration_sec)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    "/music/rock.flac",
                    "Rock",
                    "Band",
                    "Rock",
                    "1999",
                    200
                ],
            )?;
            conn.execute(
                "INSERT INTO tracks (path, title, artist, genre, year, duration_sec)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    "/music/jazz-two.flac",
                    "Kind",
                    "Miles",
                    "Jazz",
                    "1960",
                    400
                ],
            )?;
            conn.execute(
                "INSERT INTO track_preferences (track_id, rating, favorite)
                 VALUES (?1, 5, 1)",
                params![first_id],
            )?;
            first_id
        };

        let rules = serde_json::json!({
            "match": "all",
            "conditions": [{
                "kind": "text",
                "field": "genre",
                "operator": "is",
                "value": "jazz"
            }],
            "sort": { "field": "year", "direction": "desc" },
            "limit": null
        })
        .to_string();
        let playlist_id = db.create_dynamic_playlist("Jazz", &rules)?;
        let tracks = db.playlist_tracks(playlist_id)?;
        assert_eq!(tracks.len(), 2);
        assert_eq!(tracks[0].title.as_deref(), Some("Kind"));
        assert_eq!(tracks[1].title.as_deref(), Some("Blue"));

        let summaries = db.playlists()?;
        let summary = summaries
            .iter()
            .find(|playlist| playlist.id == playlist_id)
            .expect("dynamic playlist summary");
        assert_eq!(summary.kind, "dynamic");
        assert_eq!(summary.track_count, 2);

        let updated_rules = serde_json::json!({
            "match": "all",
            "conditions": [
                {
                    "kind": "text",
                    "field": "artist",
                    "operator": "contains",
                    "value": "miles"
                },
                {
                    "kind": "numeric",
                    "field": "rating",
                    "operator": "gte",
                    "value": 5
                }
            ],
            "sort": { "field": "title", "direction": "asc" },
            "limit": null
        })
        .to_string();
        db.update_dynamic_playlist(playlist_id, "Jazz favorites", &updated_rules)?;
        let tracks = db.playlist_tracks(playlist_id)?;
        assert_eq!(tracks.len(), 1);
        assert_eq!(tracks[0].title.as_deref(), Some("Blue"));
        assert!(db.add_track_to_playlist(playlist_id, first_id).is_err());

        let favorite_rules = serde_json::json!({
            "match": "all",
            "conditions": [{
                "kind": "exact",
                "field": "favorite",
                "operator": "is",
                "value": true
            }],
            "sort": { "field": "title", "direction": "asc" },
            "limit": 1
        })
        .to_string();
        let favorite_id = db.create_dynamic_playlist("Favorites only", &favorite_rules)?;
        let tracks = db.playlist_tracks(favorite_id)?;
        assert_eq!(tracks.len(), 1);
        assert_eq!(tracks[0].title.as_deref(), Some("Blue"));

        drop(db);
        for suffix in ["", "-wal", "-shm"] {
            let mut file = path.as_os_str().to_os_string();
            file.push(suffix);
            let _ = fs::remove_file(file);
        }
        Ok(())
    }

    #[test]
    fn removing_folder_drops_only_its_tracks_and_state() -> anyhow::Result<()> {
        let unique = SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "astra-folder-remove-test-{}-{unique}.sqlite",
            std::process::id()
        ));
        let db = LibraryDb::open(&path)?;
        db.add_folder(Path::new("/music"))?;
        let music_track_id = {
            let conn = db.conn.lock().unwrap();
            conn.execute(
                "INSERT INTO tracks (path, title, artist)
                 VALUES ('/music/a.flac', 'A', 'Artist')",
                [],
            )?;
            let music_track_id = conn.last_insert_rowid();
            conn.execute(
                "INSERT INTO tracks (path, title, artist)
                 VALUES ('/music2/b.flac', 'B', 'Artist')",
                [],
            )?;
            conn.execute(
                "INSERT INTO track_preferences (track_id, rating, favorite)
                 VALUES (?1, 4, 1)",
                params![music_track_id],
            )?;
            conn.execute(
                "INSERT INTO track_stats (track_id, play_count, last_played)
                 VALUES (?1, 3, '2026-01-01T00:00:00Z')",
                params![music_track_id],
            )?;
            music_track_id
        };
        let playlist_id = db.create_playlist("Mix")?;
        db.add_track_to_playlist(playlist_id, music_track_id)?;

        db.remove_folder(Path::new("/music"))?;

        let conn = db.conn.lock().unwrap();
        let count = |table: &str, id: i64| -> anyhow::Result<i64> {
            Ok(conn.query_row(
                &format!("SELECT COUNT(*) FROM {table} WHERE track_id = ?1"),
                params![id],
                |row| row.get(0),
            )?)
        };
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM tracks WHERE path = '/music/a.flac'",
                [],
                |row| row.get::<_, i64>(0),
            )?,
            0
        );
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM tracks WHERE path = '/music2/b.flac'",
                [],
                |row| row.get::<_, i64>(0),
            )?,
            1
        );
        assert_eq!(count("track_preferences", music_track_id)?, 0);
        assert_eq!(count("track_stats", music_track_id)?, 0);
        assert_eq!(count("playlist_tracks", music_track_id)?, 0);
        drop(conn);
        drop(db);
        for suffix in ["", "-wal", "-shm"] {
            let mut file = path.as_os_str().to_os_string();
            file.push(suffix);
            let _ = fs::remove_file(file);
        }
        Ok(())
    }

    #[test]
    fn artist_filters_match_primary_collaboration_credit() -> anyhow::Result<()> {
        let unique = SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "astra-artist-credit-test-{}-{unique}.sqlite",
            std::process::id()
        ));
        let db = LibraryDb::open(&path)?;
        {
            let conn = db.conn.lock().unwrap();
            conn.execute_batch(
                "INSERT INTO tracks (path, title, artist, album) VALUES
                    ('/music/beach.flac', 'Song on the Beach', 'Arcade Fire; Owen Pallett', 'Song on the Beach'),
                    ('/music/friends.flac', 'more than friends', 'Nafeesisboujee; Barney Sku', 'more than friends');",
            )?;
        }

        assert_eq!(
            db.tracks(0, 20, None, Some("Arcade Fire"), None)?.len(),
            1
        );
        let albums = db.albums(Some("Arcade Fire"), false, None, false)?;
        assert_eq!(albums.len(), 1);
        assert_eq!(albums[0].title, "Song on the Beach");
        assert_eq!(db.artist_tracks("Arcade Fire")?.len(), 1);
        assert_eq!(db.artist_tracks("Owen Pallett")?.len(), 0);

        drop(db);
        for suffix in ["", "-wal", "-shm"] {
            let mut file = path.as_os_str().to_os_string();
            file.push(suffix);
            let _ = fs::remove_file(file);
        }
        Ok(())
    }

    #[test]
    fn imports_playlist_by_normalized_track_path() -> anyhow::Result<()> {
        let unique = SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "astra-playlist-import-db-test-{}-{unique}.sqlite",
            std::process::id()
        ));
        let db = LibraryDb::open(&path)?;
        {
            let conn = db.conn.lock().unwrap();
            conn.execute(
                "INSERT INTO tracks (path, title, artist) VALUES (?1, ?2, ?3)",
                params!["/music/a.flac", "A", "Artist"],
            )?;
            conn.execute(
                "INSERT INTO tracks (path, title, artist) VALUES (?1, ?2, ?3)",
                params!["/music/b.flac", "B", "Artist"],
            )?;
        }

        let result = db.import_playlist(
            "Favorites",
            &[
                PathBuf::from("/music/a.flac"),
                PathBuf::from("/music/../music/b.flac"),
                PathBuf::from("/music/missing.flac"),
            ],
        )?;
        assert_eq!(result.name, "Favorites (Imported)");
        assert_eq!(result.imported, 2);
        assert_eq!(result.skipped, 1);
        let tracks = db.playlist_tracks(result.playlist_id)?;
        assert_eq!(tracks.len(), 2);
        assert!(db
            .import_playlist("Empty", &[PathBuf::from("/music/missing.flac")])
            .is_err());

        drop(db);
        for suffix in ["", "-wal", "-shm"] {
            let mut file = path.as_os_str().to_os_string();
            file.push(suffix);
            let _ = fs::remove_file(file);
        }
        Ok(())
    }
}
