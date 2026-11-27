use std::fs;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::thread;
use std::time::SystemTime;

use std::sync::Arc;

use chrono::Utc;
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
const TRACK_METADATA_VERSION: i64 = 1;

/// Reserved id for the built-in Favorites playlist. It is synthesized from
/// track preferences rather than stored in `playlists`, so it cannot be
/// renamed or deleted and always stays current.
pub const FAVORITES_PLAYLIST_ID: i64 = -1;
pub const BUILTIN_PLAYLIST_IDS: [i64; 1] = [FAVORITES_PLAYLIST_ID];

fn is_builtin_playlist_name(name: &str) -> bool {
    name.trim().eq_ignore_ascii_case("favorites")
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
}

#[derive(Clone, Debug, Serialize)]
pub struct Album {
    pub id: i64,
    pub title: String,
    pub artist: Option<String>,
    pub track_count: i64,
    pub art_path: Option<String>,
    pub track_path: Option<String>,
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
    pub tracks_played: i64,
    pub top_tracks: Vec<RankedTrack>,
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
        ",
        )?;
        conn.execute(
            "INSERT OR IGNORE INTO playlists (id, name, created_at) VALUES (?1, 'Favorites', ?2)",
            params![FAVORITES_PLAYLIST_ID, Utc::now().to_rfc3339()],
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
        // Delete tracks whose path starts with this folder.
        let like = format!("{}%", p);
        conn.execute("DELETE FROM tracks WHERE path LIKE ?1", params![like])?;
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
            sql.push_str(" AND artist = ?");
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

    pub fn artists(&self) -> anyhow::Result<Vec<Artist>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT artist, COUNT(*) AS c FROM tracks WHERE artist IS NOT NULL AND artist != '' GROUP BY artist ORDER BY artist",
        )?;
        let rows = stmt
            .query_map([], |r| {
                Ok(Artist {
                    name: r.get(0)?,
                    track_count: r.get(1)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    /// Albums are grouped from each song's `album` metadata, not from the
    /// per-track artist. Compilation albums with different artists therefore
    /// stay together and use the album artist (or "Various Artists") as the
    /// display artist.
    pub fn albums(&self, artist: Option<&str>, exclude_singles: bool) -> anyhow::Result<Vec<Album>> {
        let conn = self.conn.lock().unwrap();
        let artist_filter = if artist.is_some() {
            "AND (artist = ?1 OR album_artist = ?1)"
        } else {
            ""
        };
        let single_filter = if exclude_singles {
            "WHERE is_single = 0"
        } else {
            ""
        };
        let sql = format!(
            "WITH album_groups AS (
                SELECT MIN(id) AS id,
                       album,
                       COALESCE(
                           MAX(NULLIF(album_artist, '')),
                           CASE WHEN COUNT(DISTINCT NULLIF(artist, '')) > 1
                                THEN 'Various Artists'
                                ELSE MAX(NULLIF(artist, ''))
                           END
                       ) AS artist,
                       COUNT(*) AS track_count,
                       MAX(art_path) AS art_path,
                       MIN(path) AS track_path,
                       CASE WHEN COUNT(*) <= 1 AND MAX(COALESCE(track_total, 1)) <= 1
                            THEN 1 ELSE 0 END AS is_single
                FROM tracks
                WHERE album IS NOT NULL AND album != '' {artist_filter}
                GROUP BY album
            )
            SELECT id, album, artist, track_count, art_path, track_path
            FROM album_groups
            {single_filter}
            ORDER BY artist COLLATE NOCASE, album COLLATE NOCASE"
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
                    track_count: r.get(3)?,
                    art_path: r.get(4)?,
                    track_path: r.get(5)?,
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
                    "SELECT id, path, title, artist, album_artist, album, genre, year, track_no, track_total, disc_no, disc_total, duration_sec, art_path FROM tracks WHERE album = ? AND artist = ? ORDER BY COALESCE(disc_no, 9999), COALESCE(track_no, 9999), path COLLATE NOCASE".to_string(),
                    vec![Box::new(album.to_string()), Box::new(a.to_string())],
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

    pub fn artist_tracks(&self, artist: &str) -> anyhow::Result<Vec<Track>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, path, title, artist, album_artist, album, genre, year, track_no, track_total, disc_no, disc_total, duration_sec, art_path FROM tracks WHERE artist = ? ORDER BY COALESCE(year, ''), COALESCE(album, ''), COALESCE(disc_no, 9999), COALESCE(track_no, 9999), path COLLATE NOCASE",
        )?;
        let rows = stmt
            .query_map(params![artist], |r| Ok(track_from_row(r)?))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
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
                    NULL AS last_played
             UNION ALL
             SELECT p.id, p.name, COUNT(pt.track_id) AS track_count,
                    (SELECT t.path FROM playlist_tracks pt2
                     INNER JOIN tracks t ON t.id = pt2.track_id
                     WHERE pt2.playlist_id = p.id
                     ORDER BY pt2.position LIMIT 1) AS track_path,
                    (SELECT s.last_played FROM playlist_stats s
                     WHERE s.playlist_id = p.id) AS last_played
             FROM playlists p
             LEFT JOIN playlist_tracks pt ON pt.playlist_id = p.id
             WHERE p.id >= 0
             GROUP BY p.id, p.name
            )
            ORDER BY CASE WHEN id = {favorites} THEN 0 ELSE 1 END,
                     CASE WHEN last_played IS NULL THEN 1 ELSE 0 END,
                     last_played DESC,
                     name COLLATE NOCASE",
            favorites = FAVORITES_PLAYLIST_ID,
        );
        let mut stmt = conn.prepare(&query)?;
        let rows = stmt
            .query_map([], |row| {
                Ok(Playlist {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    track_count: row.get(2)?,
                    track_path: row.get(3)?,
                    last_played: row.get(4)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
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
        conn.execute("DELETE FROM playlist_stats WHERE playlist_id = ?1", params![id])?;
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
        let playlist_exists: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM playlists WHERE id = ?1)",
            params![playlist_id],
            |row| row.get(0),
        )?;
        anyhow::ensure!(playlist_exists, "playlist not found");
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
            tracks_played,
            top_tracks,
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
            if !Path::new(&path).exists() {
                conn.execute("DELETE FROM tracks WHERE path = ?1", params![path])?;
                removed += 1;
            }
        }
        Ok(removed)
    }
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
        .and_then(|(mime, data)| write_art(&path_str, &mime, &data).ok());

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

fn write_art(path_str: &str, mime: &str, data: &[u8]) -> anyhow::Result<Option<String>> {
    let cache_dir = dirs::cache_dir().unwrap_or_else(|| std::env::temp_dir());
    let art_dir = cache_dir.join("astra").join("art");
    fs::create_dir_all(&art_dir)?;
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    let mut h = DefaultHasher::new();
    path_str.hash(&mut h);
    let hash = h.finish();
    let ext = if mime.contains("jpeg") || mime.contains("jpg") {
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
    };
    let out = art_dir.join(format!("{hash}.{ext}"));
    fs::write(&out, data)?;
    Ok(Some(out.to_string_lossy().to_string()))
}

fn emit(handle: &AppHandle, event: &str, payload: &impl Serialize) -> anyhow::Result<()> {
    handle.emit(event, payload)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn supported_extensions_known() {
        assert!(EXTENSIONS.contains(&"mp3"));
        assert!(EXTENSIONS.contains(&"flac"));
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
        assert!(db
            .playlists()?
            .iter()
            .any(|playlist| playlist.id == playlist_id && playlist.track_count == 1));
        assert_eq!(
            db.playlist_tracks(playlist_id)?[0].title.as_deref(),
            Some("Track")
        );

        db.add_track_to_playlist(FAVORITES_PLAYLIST_ID, 1)?;
        assert_eq!(db.playlists()?[0].track_count, 1);
        assert_eq!(
            db.playlist_tracks(FAVORITES_PLAYLIST_ID)?[0].title.as_deref(),
            Some("Track")
        );

        db.set_track_rating(1, 5)?;
        db.set_track_favorite(1, true)?;
        db.record_track_play(1)?;
        db.record_listened_seconds(1, 42.5)?;

        let playlists = db.playlists()?;
        assert_eq!(playlists[1].id, playlist_id);
        assert_eq!(playlists[1].track_count, 1);
        assert_eq!(playlists[1].track_path.as_deref(), Some("/music/track.flac"));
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
                "INSERT INTO tracks (id, path, title, artist, album, track_total) VALUES
                    (1, '/music/a.flac', 'A', 'Artist One', 'Compilation', 2),
                    (2, '/music/b.flac', 'B', 'Artist Two', 'Compilation', 2),
                    (3, '/music/single.flac', 'Single', 'Solo Artist', 'Single', 1);",
            )?;
        }

        let albums = db.albums(None, false)?;
        assert_eq!(albums.len(), 2);
        let compilation = albums
            .iter()
            .find(|album| album.title == "Compilation")
            .expect("compilation album");
        assert_eq!(compilation.track_count, 2);
        assert_eq!(compilation.artist.as_deref(), Some("Various Artists"));

        let albums_without_singles = db.albums(None, true)?;
        assert_eq!(albums_without_singles.len(), 1);
        assert_eq!(albums_without_singles[0].title, "Compilation");
        assert_eq!(db.album_tracks("Compilation", None)?.len(), 2);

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
}
