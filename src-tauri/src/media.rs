//! OS Now Playing / media key integration.
//!
//! The Rust audio engine owns the authoritative playback state and embedded
//! metadata. The frontend owns the queue and shuffle/repeat preferences, so it
//! publishes that context here. Native controls are translated into Tauri
//! events and handled by the same frontend playback paths used by the UI.

use std::collections::hash_map::DefaultHasher;
use std::fs;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use playwire::{
    Capabilities, Event as MediaEvent, MediaControls, PlaybackState, PlayerConfig, Repeat, Track,
    TrackListEntry,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, Emitter, Manager, State, async_runtime};
use url::Url;

use crate::audio::state::SharedAudioState;
use crate::commands::AppState;
use crate::tags::read_tags;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaQueueEntry {
    pub id: String,
    pub path: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub duration_sec: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaContext {
    pub queue: Vec<MediaQueueEntry>,
    pub current_index: i64,
    pub shuffle: bool,
    pub repeat: String,
}

impl Default for MediaContext {
    fn default() -> Self {
        Self {
            queue: Vec::new(),
            current_index: -1,
            shuffle: false,
            repeat: "none".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct MediaStatus {
    pub attached: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
struct MediaCommandPayload {
    action: &'static str,
    value: Option<serde_json::Value>,
}

#[derive(Clone)]
pub struct MediaSession {
    inner: Arc<Mutex<MediaSessionInner>>,
}

struct MediaSessionInner {
    app: AppHandle,
    controls: Option<MediaControls>,
    error: Option<String>,
    context: MediaContext,
    art_path: Option<String>,
    art_url: Option<String>,
}

impl MediaSession {
    pub fn new(app: AppHandle) -> Self {
        Self {
            inner: Arc::new(Mutex::new(MediaSessionInner {
                app,
                controls: None,
                error: None,
                context: MediaContext::default(),
                art_path: None,
                art_url: None,
            })),
        }
    }

    /// Register with the OS media service. On macOS this must run on the main
    /// thread, after the app delegate has been installed.
    pub fn attach(&self) {
        let mut inner = self.inner.lock().unwrap();
        if inner.controls.is_some() {
            return;
        }

        let app = inner.app.clone();
        let handler_app = app.clone();
        let config = PlayerConfig::new("TAstra")
            .desktop_entry("com.tastra.music")
            .track_id_prefix("/com/tastra/music/track")
            .app_media_id("com.tastra.music");

        #[cfg(target_os = "windows")]
        let config = {
            let hwnd = app
                .get_webview_window("main")
                .and_then(|window| window.hwnd().ok())
                .map(|handle| handle.0 as u64);
            match hwnd {
                Some(handle) => config.hwnd(handle),
                None => {
                    inner.error = Some(
                        "Could not attach media controls: the main window handle is unavailable"
                            .to_string(),
                    );
                    return;
                }
            }
        };

        match MediaControls::new(config, move |event| {
            let Some((action, value)) = command_from_event(event) else {
                return;
            };
            let _ = handler_app.emit("media:command", MediaCommandPayload { action, value });
        }) {
            Ok(controls) => {
                eprintln!("[MEDIA] Registered OS Now Playing / media key controls");
                inner.controls = Some(controls);
                inner.error = None;
            }
            Err(error) => {
                let message = format!("Media controls unavailable: {error}");
                eprintln!("[MEDIA] {message}");
                inner.error = Some(message);
            }
        }
    }

    pub fn set_context(&self, context: MediaContext) {
        let mut inner = self.inner.lock().unwrap();
        inner.context = context.clone();
        if let Some(controls) = inner.controls.as_mut() {
            let entries: Vec<TrackListEntry> = context
                .queue
                .iter()
                .map(|entry| TrackListEntry {
                    track: Track {
                        id: entry.id.clone(),
                        title: entry.title.clone(),
                        artists: artist_list(&entry.artist),
                        album: entry.album.clone(),
                        artwork_url: String::new(),
                        url: media_track_url(&entry.path),
                    },
                    duration: positive_duration(entry.duration_sec),
                })
                .collect();
            if let Err(error) = controls.set_tracklist(Some(&entries)) {
                inner.error = Some(format!("Could not publish media track list: {error}"));
            }
        }
    }

    pub fn status(&self) -> MediaStatus {
        let inner = self.inner.lock().unwrap();
        MediaStatus {
            attached: inner.controls.is_some(),
            error: inner.error.clone(),
        }
    }

    /// Publish the current playback snapshot at ~10 Hz. Playwire diffs the
    /// snapshots, so unchanged fields do not spam the OS media surface.
    pub fn start_publisher(&self, state: Arc<SharedAudioState>) {
        let session = self.clone();
        async_runtime::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_millis(100));
            loop {
                interval.tick().await;
                session.publish(&state);
            }
        });
    }

    fn publish(&self, shared: &SharedAudioState) {
        let playback = shared.get_state();
        let path = playback.track_path.as_deref();
        let (artwork_url, context) = {
            let mut inner = self.inner.lock().unwrap();
            let artwork_url = self.artwork_url_locked(&mut inner, path);
            (artwork_url, inner.context.clone())
        };

        let current = context
            .queue
            .get(context.current_index.max(0) as usize)
            .filter(|entry| path.is_some_and(|value| value == entry.path));

        let title = first_nonempty(
            playback.track_title.as_deref(),
            current.map(|entry| entry.title.as_str()),
        )
        .unwrap_or_else(|| {
            path.and_then(|value| Path::new(value).file_name())
                .and_then(|name| name.to_str())
                .unwrap_or("Unknown track")
                .to_string()
        });

        let artist = first_nonempty(
            playback.track_artist.as_deref(),
            current.map(|entry| entry.artist.as_str()),
        )
        .unwrap_or_default();

        let album = first_nonempty(
            playback.track_album.as_deref(),
            current.map(|entry| entry.album.as_str()),
        )
        .unwrap_or_default();

        let duration = positive_duration(playback.duration_sec)
            .or_else(|| current.and_then(|entry| positive_duration(entry.duration_sec)));
        let id = current
            .map(|entry| entry.id.clone())
            .or_else(|| path.map(ToString::to_string))
            .unwrap_or_else(|| "idle".to_string());
        let len = context.queue.len() as i64;
        let capabilities = Capabilities {
            can_go_next: len > 0
                && (context.current_index + 1 < len
                    || context.repeat == "all"
                    || context.shuffle && len > 1),
            can_go_previous: context.current_index > 0 || (context.repeat == "all" && len > 1),
            can_seek: duration.is_some(),
        };

        let track = path.map(|value| Track {
            id,
            title,
            artists: artist_list(&artist),
            album,
            artwork_url,
            url: media_track_url(value),
        });
        let state = PlaybackState {
            track,
            playing: playback.playing,
            position: Duration::from_secs_f64(playback.position_sec.max(0.0)),
            duration,
            volume: playback.volume as f64,
            repeat: repeat_mode(&context.repeat),
            shuffle: context.shuffle,
            capabilities,
        };

        let mut inner = self.inner.lock().unwrap();
        let Some(controls) = inner.controls.as_mut() else {
            return;
        };
        if let Err(error) = controls.set_state(&state) {
            inner.error = Some(format!("Could not publish Now Playing state: {error}"));
        }
    }

    fn artwork_url_locked(&self, inner: &mut MediaSessionInner, path: Option<&str>) -> String {
        let Some(path) = path else {
            inner.art_path = None;
            inner.art_url = None;
            return String::new();
        };
        if inner.art_path.as_deref() == Some(path)
            && (inner.art_url.is_some() || !crate::library::is_remote_track_path(path))
        {
            return inner.art_url.clone().unwrap_or_default();
        }
        inner.art_path = Some(path.to_string());
        inner.art_url = None;

        let mut url = String::new();
        if let Ok(Some(track)) = inner.app.state::<AppState>().db.track(path) {
            if let Some(art_path) = track.art_path {
                let art_path = Path::new(&art_path);
                if art_path.is_file() {
                    url = file_url(art_path);
                }
            }
        }

        if url.is_empty() && !crate::library::is_remote_track_path(path) {
            if let Ok(meta) = read_tags(Path::new(path)) {
                if let Some((mime, data)) = meta.art {
                    if let Some(file) = write_artwork_cache(path, &mime, &data) {
                        url = file_url(&file);
                    }
                }
            }
        }

        inner.art_url = (!url.is_empty()).then(|| url.clone());
        url
    }
}

#[tauri::command]
pub fn media_update_context(
    session: State<'_, MediaSession>,
    context: MediaContext,
) -> Result<(), String> {
    session.set_context(context);
    Ok(())
}

#[tauri::command]
pub fn media_status(session: State<'_, MediaSession>) -> MediaStatus {
    session.status()
}

fn command_from_event(event: MediaEvent) -> Option<(&'static str, Option<serde_json::Value>)> {
    match event {
        MediaEvent::Play => Some(("play", None)),
        MediaEvent::Pause => Some(("pause", None)),
        MediaEvent::PlayPause => Some(("toggle", None)),
        MediaEvent::Stop => Some(("stop", None)),
        MediaEvent::Next => Some(("next", None)),
        MediaEvent::Previous => Some(("previous", None)),
        MediaEvent::SeekTo(position) => Some(("seek", Some(json!(position.as_secs_f64())))),
        MediaEvent::SeekBy(seconds) => Some(("seek_by", Some(json!(seconds)))),
        MediaEvent::SetVolume(volume) => Some(("volume", Some(json!(volume)))),
        MediaEvent::SetShuffle(enabled) => Some(("shuffle", Some(json!(enabled)))),
        MediaEvent::SetRepeat(mode) => Some((
            "repeat",
            Some(json!(match mode {
                Repeat::One => "one",
                Repeat::All => "all",
                Repeat::Off => "none",
            })),
        )),
        MediaEvent::GoTo(id) => Some(("goto", Some(json!(id)))),
        MediaEvent::Raise => Some(("raise", None)),
        // Opening URIs and quitting the whole app are not part of this local
        // library player's media contract.
        _ => None,
    }
}

fn first_nonempty<'a>(first: Option<&'a str>, second: Option<&'a str>) -> Option<String> {
    first
        .filter(|value| !value.trim().is_empty())
        .or_else(|| second.filter(|value| !value.trim().is_empty()))
        .map(ToString::to_string)
}

fn artist_list(artist: &str) -> Vec<String> {
    if artist.is_empty() {
        return Vec::new();
    }
    if artist.contains(',') {
        artist
            .split(',')
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(ToString::to_string)
            .collect()
    } else {
        vec![artist.to_string()]
    }
}

fn repeat_mode(value: &str) -> Repeat {
    match value {
        "one" => Repeat::One,
        "all" => Repeat::All,
        _ => Repeat::Off,
    }
}

fn positive_duration(seconds: f64) -> Option<Duration> {
    if seconds.is_finite() && seconds > 0.0 {
        Some(Duration::from_secs_f64(seconds))
    } else {
        None
    }
}

fn media_track_url(path: &str) -> String {
    if crate::library::is_remote_track_path(path) {
        String::new()
    } else {
        file_url(Path::new(path))
    }
}

fn file_url(path: &Path) -> String {
    let absolute = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .unwrap_or_else(|_| PathBuf::from("/"))
            .join(path)
    };
    Url::from_file_path(&absolute)
        .map(|url| url.to_string())
        .unwrap_or_default()
}

fn write_artwork_cache(path: &str, mime: &str, data: &[u8]) -> Option<PathBuf> {
    let dir = dirs::cache_dir()?.join("astra").join("media-art");
    fs::create_dir_all(&dir).ok()?;

    let mut hasher = DefaultHasher::new();
    path.hash(&mut hasher);
    let extension = match mime.to_ascii_lowercase().as_str() {
        "image/png" => "png",
        "image/webp" => "webp",
        "image/gif" => "gif",
        "image/bmp" => "bmp",
        _ => "jpg",
    };
    let file = dir.join(format!("now-playing-{:016x}.{extension}", hasher.finish()));
    fs::write(&file, data).ok()?;
    Some(file)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn media_events_map_to_playback_actions() {
        let (action, value) = command_from_event(MediaEvent::PlayPause).unwrap();
        assert_eq!(action, "toggle");
        assert_eq!(value, None);

        let (action, _value) = command_from_event(MediaEvent::Next).unwrap();
        assert_eq!(action, "next");

        let (action, value) =
            command_from_event(MediaEvent::SeekTo(Duration::from_secs(12))).unwrap();
        assert_eq!(action, "seek");
        assert_eq!(value, Some(json!(12.0)));

        let (action, value) = command_from_event(MediaEvent::SetRepeat(Repeat::All)).unwrap();
        assert_eq!(action, "repeat");
        assert_eq!(value, Some(json!("all")));
    }

    #[test]
    fn artist_list_preserves_credits() {
        assert_eq!(artist_list(""), Vec::<String>::new());
        assert_eq!(artist_list("Sheeno Mirin"), vec!["Sheeno Mirin"]);
        assert_eq!(
            artist_list("Sheeno Mirin, Reol"),
            vec!["Sheeno Mirin", "Reol"]
        );
    }
}
