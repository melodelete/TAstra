//! Media server integrations (Jellyfin, Plex, Subsonic-compatible).
//!
//! Catalog sync stores remote tracks in the normal `tracks` table using
//! synthetic `kind://server/item` paths. Playback resolves those paths to a
//! local cache file so the existing decoder and DSP pipeline can be reused.

pub mod jellyfin;
pub mod playback;
pub mod plex;
pub mod subsonic;

mod keychain;

use std::time::Duration;

use anyhow::{Context, Result, bail};
use chrono::Utc;
use md5::{Digest, Md5};
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use url::Url;

use crate::library::{LibraryDb, MediaServerInfo, RemoteTrackRef};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MediaServerKind {
    Jellyfin,
    Plex,
    Subsonic,
}

impl MediaServerKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Jellyfin => "jellyfin",
            Self::Plex => "plex",
            Self::Subsonic => "subsonic",
        }
    }

    pub fn from_db(value: &str) -> Result<Self> {
        match value {
            "jellyfin" => Ok(Self::Jellyfin),
            "plex" => Ok(Self::Plex),
            "subsonic" => Ok(Self::Subsonic),
            other => bail!("Unknown media server type: {other}"),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct MediaServerSyncProgress {
    pub server_id: i64,
    pub phase: &'static str,
    pub fetched: usize,
    pub total: Option<usize>,
}

#[derive(Debug, Clone, Serialize)]
pub struct MediaServerSyncResult {
    pub total: usize,
    pub removed: usize,
    pub synced_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaServerInput {
    pub kind: MediaServerKind,
    pub name: String,
    pub base_url: String,
    pub username: Option<String>,
    pub secret: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaServerUpdateInput {
    pub name: String,
    pub base_url: String,
    pub username: Option<String>,
    pub secret: Option<String>,
}

pub struct HttpRequest {
    pub url: String,
    pub headers: Vec<(String, String)>,
}

pub fn http_client(timeout_secs: u64) -> Result<Client> {
    Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(timeout_secs))
        .user_agent(format!("TAstra/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .context("Could not create the HTTP client.")
}

pub fn ensure_success(
    response: reqwest::blocking::Response,
    context: &str,
) -> Result<reqwest::blocking::Response> {
    let status = response.status();
    if status.is_success() {
        return Ok(response);
    }
    let body = response.text().unwrap_or_default();
    let detail = body.trim();
    if detail.is_empty() {
        bail!("{context} failed ({status}).");
    }
    bail!("{context} failed ({status}): {}", truncate(detail, 240));
}

fn truncate(value: &str, max: usize) -> String {
    if value.len() <= max {
        return value.to_string();
    }
    let mut end = max;
    while !value.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…", &value[..end])
}

pub fn normalize_base_url(input: &str) -> Result<String> {
    let trimmed = input.trim();
    let parsed = Url::parse(trimmed).context("Enter a valid server URL.")?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        bail!("Server URL must start with http:// or https://.");
    }
    if parsed.host_str().is_none() {
        bail!("Server URL must include a host.");
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        bail!("Do not include credentials in the server URL.");
    }
    if parsed.query().is_some() || parsed.fragment().is_some() {
        bail!("Server URL must not include a query or fragment.");
    }
    Ok(trimmed.trim_end_matches('/').to_string())
}

/// Hex-encode a provider id so it is safe inside a synthetic track path.
pub fn synthetic_path(kind: MediaServerKind, server_id: i64, remote_id: &str) -> String {
    let encoded: String = remote_id
        .as_bytes()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    format!("{}://{}/{}", kind.as_str(), server_id, encoded)
}

pub fn stream_request(
    server: &MediaServerInfo,
    kind: MediaServerKind,
    secret: &str,
    track: &RemoteTrackRef,
) -> Result<HttpRequest> {
    match kind {
        MediaServerKind::Jellyfin => Ok(HttpRequest {
            url: format!(
                "{}/Items/{}/Download",
                server.base_url.trim_end_matches('/'),
                encode_segment(&track.remote_id)
            ),
            headers: jellyfin_token_headers(secret),
        }),
        MediaServerKind::Plex => {
            let part = track
                .stream_ref
                .as_deref()
                .context("This Plex track has no downloadable media part.")?;
            Ok(HttpRequest {
                url: join_server_path(&server.base_url, part),
                headers: plex_token_headers(secret),
            })
        }
        MediaServerKind::Subsonic => subsonic_request(
            &server.base_url,
            "stream",
            &[("id", track.remote_id.as_str()), ("format", "raw")],
            &server.username,
            secret,
        ),
    }
}

pub fn art_request(
    server: &MediaServerInfo,
    kind: MediaServerKind,
    secret: &str,
    track: &RemoteTrackRef,
) -> Result<HttpRequest> {
    match kind {
        MediaServerKind::Jellyfin => Ok(HttpRequest {
            url: format!(
                "{}/Items/{}/Images/Primary?maxWidth=512&quality=90",
                server.base_url.trim_end_matches('/'),
                encode_segment(track.art_ref.as_deref().unwrap_or(&track.remote_id))
            ),
            headers: jellyfin_token_headers(secret),
        }),
        MediaServerKind::Plex => {
            let art = track
                .art_ref
                .as_deref()
                .with_context(|| format!("{} has no cover artwork.", server.name))?;
            Ok(HttpRequest {
                url: join_server_path(&server.base_url, art),
                headers: plex_token_headers(secret),
            })
        }
        MediaServerKind::Subsonic => subsonic_request(
            &server.base_url,
            "getCoverArt",
            &[
                ("id", track.art_ref.as_deref().unwrap_or(&track.remote_id)),
                ("size", "512"),
            ],
            &server.username,
            secret,
        ),
    }
}

pub fn jellyfin_token_headers(token: &str) -> Vec<(String, String)> {
    vec![("X-Emby-Token".to_string(), token.to_string())]
}

pub fn plex_token_headers(token: &str) -> Vec<(String, String)> {
    vec![
        ("X-Plex-Token".to_string(), token.to_string()),
        ("X-Plex-Client-Identifier".to_string(), "tastra-desktop".to_string()),
        ("X-Plex-Product".to_string(), "TAstra".to_string()),
        ("X-Plex-Version".to_string(), env!("CARGO_PKG_VERSION").to_string()),
    ]
}

pub fn plex_json_headers(token: &str) -> Vec<(String, String)> {
    let mut headers = plex_token_headers(token);
    headers.push(("Accept".to_string(), "application/json".to_string()));
    headers
}

pub fn subsonic_request(
    base_url: &str,
    method: &str,
    params: &[(&str, &str)],
    username: &str,
    secret: &str,
) -> Result<HttpRequest> {
    let salt = format!(
        "{:x}{:x}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|value| value.as_nanos())
            .unwrap_or_default(),
        std::process::id()
    );
    let token = format!("{:x}", Md5::digest(format!("{secret}{salt}")));
    let mut url = Url::parse(&format!(
        "{}/rest/{}.view",
        base_url.trim_end_matches('/'),
        method
    ))
    .with_context(|| format!("Could not build the Subsonic {method} URL."))?;
    {
        let mut query = url.query_pairs_mut();
        query.append_pair("u", username);
        query.append_pair("t", &token);
        query.append_pair("s", &salt);
        query.append_pair("v", "1.16.1");
        query.append_pair("c", "TAstra");
        query.append_pair("f", "json");
        for (key, value) in params {
            query.append_pair(key, value);
        }
    }
    Ok(HttpRequest {
        url: url.to_string(),
        headers: Vec::new(),
    })
}

pub fn join_server_path(base_url: &str, path: &str) -> String {
    if path.starts_with('/') {
        format!("{}{}", base_url.trim_end_matches('/'), path)
    } else {
        format!("{}/{}", base_url.trim_end_matches('/'), path)
    }
}

fn encode_segment(value: &str) -> String {
    url::form_urlencoded::byte_serialize(value.as_bytes()).collect()
}

pub fn extension_from_path(path: &str) -> Option<String> {
    std::path::Path::new(path)
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
        .filter(|value| !value.is_empty() && value.len() <= 8)
}

pub fn is_supported_extension(ext: &str) -> bool {
    matches!(
        ext,
        "mp3" | "flac" | "ogg" | "opus" | "m4a" | "mp4" | "m4b" | "aac" | "wav"
    )
}

pub fn clean_extension(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|value| {
            value
                .chars()
                .filter(|ch| ch.is_ascii_alphanumeric())
                .take(8)
                .collect::<String>()
                .to_ascii_lowercase()
        })
        .filter(|value| !value.is_empty())
}

pub fn add_server(db: &LibraryDb, input: MediaServerInput) -> Result<MediaServerInfo> {
    let kind = input.kind;
    let name = validate_name(&input.name)?;
    let base_url = normalize_base_url(&input.base_url)?;
    let username = validate_username(kind, input.username.as_deref())?;
    let secret = validate_secret(kind, &input.secret)?;

    let server_id = db.create_media_server(kind.as_str(), &name, &base_url, &username)?;
    let remote_user_id = match authenticate(kind, &base_url, &username, &secret) {
        Ok(remote_user_id) => remote_user_id,
        Err(error) => {
            let _ = db.delete_media_server(server_id);
            return Err(error);
        }
    };
    if let Err(error) = keychain::store(server_id, &secret) {
        let _ = db.delete_media_server(server_id);
        return Err(error);
    }
    if let Err(error) = db.update_media_server(server_id, &name, &base_url, &username, &remote_user_id)
    {
        let _ = keychain::delete(server_id);
        let _ = db.delete_media_server(server_id);
        return Err(error);
    }
    db.media_server(server_id)?
        .context("The media server was saved but could not be reloaded.")
}

pub fn update_server(
    db: &LibraryDb,
    server_id: i64,
    input: MediaServerUpdateInput,
) -> Result<MediaServerInfo> {
    let existing = db
        .media_server(server_id)?
        .context("That media server no longer exists.")?;
    let kind = MediaServerKind::from_db(&existing.kind)?;
    let name = validate_name(&input.name)?;
    let base_url = normalize_base_url(&input.base_url)?;
    let username = validate_username(kind, input.username.as_deref())?;
    let secret = input.secret.filter(|value| !value.trim().is_empty());
    let identity_changed = base_url != existing.base_url || username != existing.username;

    if identity_changed && secret.is_none() {
        bail!("Enter the server password or token to change the address or account.");
    }

    let remote_user_id = if let Some(secret) = secret.as_deref() {
        authenticate(kind, &base_url, &username, secret)?
    } else {
        existing.remote_user_id.clone()
    };
    if let Some(secret) = secret.as_deref() {
        keychain::store(server_id, secret)?;
    }
    db.update_media_server(server_id, &name, &base_url, &username, &remote_user_id)?;
    let _ = db.set_media_server_error(server_id, None);
    if identity_changed {
        db.clear_media_server_art(server_id)?;
    }
    db.media_server(server_id)?
        .context("The media server was saved but could not be reloaded.")
}

pub fn remove_server(db: &LibraryDb, server_id: i64) -> Result<()> {
    keychain::delete(server_id);
    db.delete_media_server(server_id)
}

pub fn test_server(db: &LibraryDb, server_id: i64) -> Result<()> {
    let server = db
        .media_server(server_id)?
        .context("That media server no longer exists.")?;
    let kind = MediaServerKind::from_db(&server.kind)?;
    let secret = keychain::load(server_id)?;
    let result = match kind {
        MediaServerKind::Jellyfin => jellyfin::test(&server.base_url, &secret),
        MediaServerKind::Plex => plex::test(&server.base_url, &secret),
        MediaServerKind::Subsonic => subsonic::test(&server.base_url, &server.username, &secret),
    };
    if result.is_ok() {
        let _ = db.set_media_server_error(server_id, None);
    }
    result
}

pub fn sync_server(
    db: &LibraryDb,
    server_id: i64,
    progress: &dyn Fn(MediaServerSyncProgress),
) -> Result<MediaServerSyncResult> {
    let server = db
        .media_server(server_id)?
        .context("That media server no longer exists.")?;
    let kind = MediaServerKind::from_db(&server.kind)?;
    let secret = keychain::load(server_id)?;

    let result = match kind {
        MediaServerKind::Jellyfin => jellyfin::tracks(&server, &secret, progress),
        MediaServerKind::Plex => plex::tracks(&server, &secret, progress),
        MediaServerKind::Subsonic => subsonic::tracks(&server, &secret, progress),
    };
    let mut tracks = match result {
        Ok(tracks) => tracks,
        Err(error) => {
            let _ = db.set_media_server_error(server_id, Some(&error.to_string()));
            return Err(error);
        }
    };
    if tracks.is_empty() && server.track_count > 0 {
        let error = anyhow::anyhow!(
            "The server returned no tracks. The existing library was kept to avoid deleting it."
        );
        let _ = db.set_media_server_error(server_id, Some(&error.to_string()));
        return Err(error);
    }
    for track in &mut tracks {
        track.path = synthetic_path(kind, server_id, &track.remote_id);
    }
    let removed = match db.replace_remote_tracks(server_id, &tracks) {
        Ok(removed) => removed,
        Err(error) => {
            let _ = db.set_media_server_error(server_id, Some(&error.to_string()));
            return Err(error);
        }
    };
    let synced_at = Utc::now().timestamp_millis();
    db.mark_media_server_synced(server_id, synced_at)?;
    Ok(MediaServerSyncResult {
        total: tracks.len(),
        removed,
        synced_at,
    })
}

pub fn fetch_art(db: &LibraryDb, track_path: &str) -> Result<Option<String>> {
    let Some(track) = db.remote_track_ref(track_path)? else {
        return Ok(None);
    };
    let server = db
        .media_server(track.server_id)?
        .context("The media server for this track no longer exists.")?;
    let kind = MediaServerKind::from_db(&server.kind)?;
    let secret = keychain::load(track.server_id)?;
    if kind == MediaServerKind::Plex && track.art_ref.is_none() {
        return Ok(None);
    }
    let request = art_request(&server, kind, &secret, &track)?;
    let client = http_client(60)?;
    let mut request_builder = client.get(&request.url);
    for (key, value) in &request.headers {
        request_builder = request_builder.header(key, value);
    }
    let response = request_builder
        .send()
        .context("Could not reach the media server for cover artwork.")?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    let response = ensure_success(response, "Fetching cover artwork")?;
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("image/jpeg")
        .to_string();
    if !content_type.starts_with("image/") && !content_type.contains("octet-stream") {
        bail!("The server did not return an image for {}.", server.name);
    }
    let bytes = response.bytes()?;
    if bytes.is_empty() {
        return Ok(None);
    }
    let art_path = crate::library::write_art_cache(track_path, &content_type, &bytes)?;
    if let Some(path) = art_path.as_deref() {
        db.set_track_art(track_path, path)?;
    }
    Ok(art_path)
}

fn validate_name(value: &str) -> Result<String> {
    let name = value.trim();
    if name.is_empty() {
        bail!("Give the media server a name.");
    }
    if name.chars().count() > 80 {
        bail!("The media server name must be 80 characters or fewer.");
    }
    Ok(name.to_string())
}

fn validate_username(kind: MediaServerKind, value: Option<&str>) -> Result<String> {
    let username = value.unwrap_or_default().trim();
    if kind != MediaServerKind::Plex && username.is_empty() {
        bail!("Enter the account username for this media server.");
    }
    Ok(username.to_string())
}

fn validate_secret(kind: MediaServerKind, value: &str) -> Result<String> {
    let secret = value.trim();
    if secret.is_empty() {
        bail!(
            "Enter the {} for this media server.",
            if kind == MediaServerKind::Plex {
                "Plex token"
            } else {
                "password"
            }
        );
    }
    Ok(secret.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn server(kind: &str) -> MediaServerInfo {
        MediaServerInfo {
            id: 7,
            kind: kind.to_string(),
            name: "Test".to_string(),
            base_url: "http://127.0.0.1:8096".to_string(),
            username: "listener".to_string(),
            remote_user_id: "user-id".to_string(),
            last_sync_at: None,
            last_error: None,
            track_count: 0,
        }
    }

    fn remote(id: &str) -> RemoteTrackRef {
        RemoteTrackRef {
            server_id: 7,
            remote_id: id.to_string(),
            stream_ref: Some("/library/parts/1/file.flac".to_string()),
            art_ref: Some("/library/metadata/1/thumb/1".to_string()),
            ext: Some("flac".to_string()),
        }
    }

    #[test]
    fn synthetic_paths_are_stable_and_hex_encoded() {
        let path = synthetic_path(MediaServerKind::Jellyfin, 7, "abc");
        assert_eq!(path, "jellyfin://7/616263");
        assert_eq!(path, synthetic_path(MediaServerKind::Jellyfin, 7, "abc"));
        assert!(path.starts_with("jellyfin://"));
    }

    #[test]
    fn jellyfin_requests_use_token_headers() {
        let request = stream_request(
            &server("jellyfin"),
            MediaServerKind::Jellyfin,
            "token",
            &remote("abc"),
        )
        .unwrap();
        assert_eq!(request.url, "http://127.0.0.1:8096/Items/abc/Download");
        assert!(request
            .headers
            .iter()
            .any(|(key, value)| key == "X-Emby-Token" && value == "token"));
    }

    #[test]
    fn plex_requests_use_the_media_part_path() {
        let request = stream_request(
            &server("plex"),
            MediaServerKind::Plex,
            "token",
            &remote("12"),
        )
        .unwrap();
        assert_eq!(
            request.url,
            "http://127.0.0.1:8096/library/parts/1/file.flac"
        );
        assert!(request
            .headers
            .iter()
            .any(|(key, value)| key == "X-Plex-Token" && value == "token"));
    }

    #[test]
    fn subsonic_requests_include_token_auth() {
        let request = subsonic_request(
            "http://127.0.0.1:4533",
            "stream",
            &[("id", "42")],
            "listener",
            "secret",
        )
        .unwrap();
        assert!(request.url.contains("/rest/stream.view"));
        assert!(request.url.contains("u=listener"));
        assert!(request.url.contains("t="));
        assert!(request.url.contains("s="));
        assert!(request.url.contains("id=42"));
    }

    #[test]
    fn output_payloads_keep_the_frontend_contract() {
        let info = serde_json::to_value(server("jellyfin")).unwrap();
        assert!(info.get("base_url").is_some());
        assert!(info.get("track_count").is_some());
        assert!(info.get("remote_user_id").is_none());

        let progress = serde_json::to_value(MediaServerSyncProgress {
            server_id: 7,
            phase: "tracks",
            fetched: 3,
            total: Some(10),
        })
        .unwrap();
        assert_eq!(progress.get("server_id").and_then(|v| v.as_i64()), Some(7));

        let result = serde_json::to_value(MediaServerSyncResult {
            total: 3,
            removed: 1,
            synced_at: 1,
        })
        .unwrap();
        assert!(result.get("synced_at").is_some());
    }

    #[test]
    fn base_urls_are_normalized() {
        assert_eq!(
            normalize_base_url(" https://music.example.com/ ").unwrap(),
            "https://music.example.com"
        );
        assert!(normalize_base_url("ftp://music.example.com").is_err());
        assert!(normalize_base_url("not a url").is_err());
    }
}

fn authenticate(
    kind: MediaServerKind,
    base_url: &str,
    username: &str,
    secret: &str,
) -> Result<String> {
    match kind {
        MediaServerKind::Jellyfin => jellyfin::authenticate(base_url, username, secret),
        MediaServerKind::Plex => {
            plex::test(base_url, secret)?;
            Ok(String::new())
        }
        MediaServerKind::Subsonic => {
            subsonic::test(base_url, username, secret)?;
            Ok(String::new())
        }
    }
}
