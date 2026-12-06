//! Discord Rich Presence over the local Discord IPC socket.
//!
//! This intentionally uses only std: Discord IPC is a tiny length-prefixed JSON
//! protocol over a Unix socket (or named pipe on Windows), and avoiding another
//! networking dependency keeps the feature available in every build.

use std::collections::HashMap;
use std::io::Write;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::{Value, json};

use crate::audio::state::{PlaybackState, SharedAudioState};

const DISCORD_CLIENT_ID: &str = "1471059486100815915";
const OPCODE_HANDSHAKE: u32 = 0;
const OPCODE_FRAME: u32 = 1;
const MAX_FIELD_LENGTH: usize = 128;

#[derive(Clone, Debug, Serialize)]
pub struct DiscordStatus {
    pub enabled: bool,
    pub connected: bool,
    pub message: String,
}

struct DiscordConnection {
    stream: DiscordStream,
    nonce: u64,
}

#[cfg(unix)]
type DiscordStream = std::os::unix::net::UnixStream;

#[cfg(windows)]
type DiscordStream = std::fs::File;

impl DiscordConnection {
    fn send(&mut self, opcode: u32, payload: &Value) -> std::io::Result<()> {
        let body = serde_json::to_vec(payload).map_err(std::io::Error::other)?;
        if body.len() > 1024 * 1024 {
            return Err(std::io::Error::other("Discord RPC payload is too large"));
        }
        self.stream.write_all(&opcode.to_le_bytes())?;
        self.stream.write_all(&(body.len() as u32).to_le_bytes())?;
        self.stream.write_all(&body)?;
        self.stream.flush()
    }

    fn set_activity(&mut self, activity: Option<Value>) -> std::io::Result<()> {
        self.nonce += 1;
        let payload = json!({
            "cmd": "SET_ACTIVITY",
            "args": {
                "pid": std::process::id(),
                "activity": activity,
            },
            "nonce": format!("{}-{}", std::process::id(), self.nonce),
        });
        self.send(OPCODE_FRAME, &payload)
    }
}

#[cfg(unix)]
fn try_connect() -> Option<DiscordStream> {
    let mut bases = Vec::new();
    if let Ok(dir) = std::env::var("XDG_RUNTIME_DIR") {
        bases.push(std::path::PathBuf::from(dir));
    }
    if let Ok(dir) = std::env::var("TMPDIR") {
        bases.push(std::path::PathBuf::from(dir));
    }
    bases.push(std::path::PathBuf::from("/tmp"));

    for base in bases {
        for index in 0..10 {
            let path = base.join(format!("discord-ipc-{index}"));
            if let Ok(stream) = std::os::unix::net::UnixStream::connect(path) {
                let _ = stream.set_write_timeout(Some(Duration::from_secs(1)));
                return Some(stream);
            }
        }
    }
    None
}

#[cfg(windows)]
fn try_connect() -> Option<DiscordStream> {
    for index in 0..10 {
        let path = format!(r"\\.\pipe\discord-ipc-{index}");
        if let Ok(stream) = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(path)
        {
            return Some(stream);
        }
    }
    None
}

struct Inner {
    enabled: bool,
    connected: bool,
    message: String,
    connection: Option<DiscordConnection>,
    last_signature: Option<String>,
    cover_cache: HashMap<String, Option<String>>,
}

impl Inner {
    fn connect(&mut self) {
        if self.connection.is_some() {
            return;
        }
        let Some(stream) = try_connect() else {
            self.connected = false;
            self.message = "Discord is not running or its IPC socket is unavailable.".to_string();
            return;
        };
        let handshake = json!({
            "v": 1,
            "client_id": DISCORD_CLIENT_ID,
        });
        let mut connection = DiscordConnection { stream, nonce: 0 };
        if connection.send(OPCODE_HANDSHAKE, &handshake).is_err() {
            self.connected = false;
            self.message = "Could not complete the Discord RPC handshake.".to_string();
            return;
        }
        self.connection = Some(connection);
        self.connected = true;
        self.message = "Connected to Discord.".to_string();
        self.last_signature = None;
    }

    fn disconnect(&mut self, message: &str) {
        self.connection = None;
        self.connected = false;
        self.last_signature = None;
        self.message = message.to_string();
    }
}

pub struct DiscordRpcService {
    shared_state: SharedAudioState,
    inner: Arc<Mutex<Inner>>,
}

impl DiscordRpcService {
    pub fn new(shared_state: SharedAudioState) -> Self {
        let inner = Arc::new(Mutex::new(Inner {
            enabled: false,
            connected: false,
            message: "Discord Rich Presence is disabled.".to_string(),
            connection: None,
            last_signature: None,
            cover_cache: HashMap::new(),
        }));
        let worker_inner = inner.clone();
        let worker_state = shared_state.clone();
        thread::spawn(move || {
            loop {
                thread::sleep(Duration::from_millis(750));
                let mut inner = worker_inner.lock().unwrap();
                if !inner.enabled {
                    continue;
                }
                if inner.connection.is_none() {
                    inner.connect();
                }
                if inner.connection.is_some() {
                    sync_presence(&mut inner, &worker_state);
                }
            }
        });
        Self {
            shared_state,
            inner,
        }
    }

    pub fn set_enabled(&self, enabled: bool) -> DiscordStatus {
        let mut inner = self.inner.lock().unwrap();
        inner.enabled = enabled;
        inner.last_signature = None;
        if enabled {
            inner.connect();
            if inner.connection.is_some() {
                sync_presence(&mut inner, &self.shared_state);
            }
        } else {
            inner.disconnect("Discord Rich Presence is disabled.");
        }
        status_from_inner(&inner)
    }

    pub fn status(&self) -> DiscordStatus {
        status_from_inner(&self.inner.lock().unwrap())
    }
}

fn status_from_inner(inner: &Inner) -> DiscordStatus {
    DiscordStatus {
        enabled: inner.enabled,
        connected: inner.connected,
        message: inner.message.clone(),
    }
}

fn sync_presence(inner: &mut Inner, shared_state: &SharedAudioState) {
    let state = shared_state.get_state();
    let cover_url = resolve_cover_url(inner, &state);
    let signature = format!(
        "{}|{}",
        presence_signature(&state),
        cover_url.as_deref().unwrap_or("")
    );
    if inner.last_signature.as_deref() == Some(signature.as_str()) {
        return;
    }

    let activity = build_activity(&state, cover_url.as_deref());
    let Some(connection) = inner.connection.as_mut() else {
        return;
    };
    match connection.set_activity(activity) {
        Ok(()) => {
            inner.last_signature = Some(signature);
            inner.message = "Connected to Discord.".to_string();
        }
        Err(_) => inner.disconnect("Lost the Discord connection; retrying."),
    }
}

fn resolve_cover_url(inner: &mut Inner, state: &PlaybackState) -> Option<String> {
    let album = state.track_album.as_deref()?.trim();
    let artist = state.track_artist.as_deref().unwrap_or("").trim();
    if album.is_empty() {
        return None;
    }
    let cache_key = format!("{}|{}", artist.to_lowercase(), album.to_lowercase());
    if let Some(cached) = inner.cover_cache.get(&cache_key) {
        return cached.clone();
    }

    let cover = lookup_cover_url(artist, album);
    if inner.cover_cache.len() >= 128 {
        inner.cover_cache.clear();
    }
    inner.cover_cache.insert(cache_key, cover.clone());
    cover
}

fn lookup_cover_url(artist: &str, album: &str) -> Option<String> {
    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(4))
        .user_agent("TAstra/0.1 (local music player; Discord cover lookup)")
        .build()
        .ok()?;
    let escape = |value: &str| value.replace('"', " ");
    let query = format!(
        "release:\"{}\" AND artist:\"{}\"",
        escape(album),
        escape(artist)
    );
    let musicbrainz = client
        .get("https://musicbrainz.org/ws/2/release")
        .query(&[("query", query.as_str()), ("fmt", "json"), ("limit", "1")])
        .send()
        .ok()
        .and_then(|response| response.error_for_status().ok())
        .and_then(|response| response.json::<Value>().ok())
        .and_then(|response| {
            let release_id = response["releases"][0]["id"].as_str()?.to_string();
            let cover_url = format!("https://coverartarchive.org/release/{release_id}/front-500");
            let resolved = client.get(&cover_url).send().ok()?.error_for_status().ok()?;
            Some(resolved.url().to_string())
        });
    if musicbrainz.is_some() {
        return musicbrainz;
    }

    // Deezer has broad coverage and a stable public artwork URL.
    let deezer_query = format!("artist:\"{}\" album:\"{}\"", escape(artist), escape(album));
    let deezer = client
        .get("https://api.deezer.com/search/album")
        .query(&[("q", deezer_query.as_str()), ("limit", "1")])
        .send()
        .ok()
        .and_then(|response| response.error_for_status().ok())
        .and_then(|response| response.json::<Value>().ok())
        .and_then(|response| {
            response["data"][0]["cover_xl"]
                .as_str()
                .or_else(|| response["data"][0]["cover_big"].as_str())
                .map(str::to_string)
        });
    if deezer.is_some() {
        return deezer;
    }

    // iTunes Search is a useful fallback when MusicBrainz is busy or the
    // release has no Cover Art Archive image.
    let term = format!("{artist} {album}");
    let result = client
        .get("https://itunes.apple.com/search")
        .query(&[("term", term.as_str()), ("entity", "album"), ("limit", "1")])
        .send()
        .ok()?
        .error_for_status()
        .ok()?
        .json::<Value>()
        .ok()?;
    let artwork = result["results"][0]["artworkUrl100"].as_str()?;
    Some(artwork.replace("100x100bb", "600x600bb"))
}

fn presence_signature(state: &PlaybackState) -> String {
    format!(
        "{}|{}|{}|{}|{}",
        state.track_path.as_deref().unwrap_or(""),
        state.playing,
        state.track_title.as_deref().unwrap_or(""),
        state.track_artist.as_deref().unwrap_or(""),
        state.duration_sec.round() as i64,
    )
}

fn truncate(value: &str) -> String {
    let normalized = value.trim();
    if normalized.chars().count() <= MAX_FIELD_LENGTH {
        return normalized.to_string();
    }
    let mut result: String = normalized.chars().take(MAX_FIELD_LENGTH - 1).collect();
    result.push('…');
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn playing_state() -> PlaybackState {
        let mut state = PlaybackState::default();
        state.track_path = Some("/music/song.flac".to_string());
        state.track_title = Some("A".repeat(200));
        state.track_artist = Some("Artist".to_string());
        state.track_album = Some("Album".to_string());
        state.playing = true;
        state.duration_sec = 180.0;
        state.position_sec = 60.0;
        state
    }

    #[test]
    fn activity_contains_track_cover_and_playback_window() {
        let activity = build_activity(
            &playing_state(),
            Some("https://coverartarchive.org/release/example/front-500"),
        )
        .expect("activity");
        let details = activity["details"].as_str().expect("details");
        assert!(details.chars().count() <= MAX_FIELD_LENGTH);
        assert_eq!(activity["name"], "TAstra");
        assert_eq!(activity["state"], "Artist · Album");
        assert_eq!(
            activity["assets"]["large_image"],
            "https://coverartarchive.org/release/example/front-500"
        );
        let start = activity["timestamps"]["start"].as_i64().expect("start");
        let end = activity["timestamps"]["end"].as_i64().expect("end");
        assert_eq!(end - start, 180);
    }

    #[test]
    fn no_track_clears_activity() {
        assert!(build_activity(&PlaybackState::default(), None).is_none());
    }
}

fn build_activity(state: &PlaybackState, cover_url: Option<&str>) -> Option<Value> {
    let path = state.track_path.as_ref()?;
    let title = state
        .track_title
        .clone()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| {
            if crate::library::is_remote_track_path(path) {
                return None;
            }
            std::path::Path::new(path)
                .file_stem()
                .map(|value| value.to_string_lossy().to_string())
        })
        .unwrap_or_else(|| "Unknown track".to_string());
    let artist = state
        .track_artist
        .clone()
        .filter(|value| !value.trim().is_empty());
    let album = state
        .track_album
        .clone()
        .filter(|value| !value.trim().is_empty());

    let secondary = match (artist.as_deref(), album.as_deref()) {
        (Some(artist), Some(album)) => Some(format!("{artist} · {album}")),
        (Some(artist), None) => Some(artist.to_string()),
        (None, Some(album)) => Some(album.to_string()),
        (None, None) => None,
    };

    let details = truncate(&title);
    let mut activity = json!({
        "name": "TAstra",
        "type": 2,
        "status_display_type": 1,
        "instance": false,
        "details": details,
    });

    if let Some(ref secondary) = secondary {
        activity["state"] = Value::String(truncate(secondary));
    }

    if state.playing && state.duration_sec > 0.5 {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs() as i64;
        let position = state.position_sec.max(0.0).min(state.duration_sec) as i64;
        let start = now - position;
        let end = start + state.duration_sec.round().max(1.0) as i64;
        activity["timestamps"] = json!({ "start": start, "end": end });
    } else if !state.playing {
        activity["state"] = Value::String(truncate(&match secondary {
            Some(secondary) => format!("Paused · {secondary}"),
            None => "Paused".to_string(),
        }));
    }

    if let Some(cover_url) = cover_url {
        activity["assets"] = json!({
            "large_image": cover_url,
            "large_text": truncate(album.as_deref().unwrap_or(&title)),
        });
    }

    Some(activity)
}
