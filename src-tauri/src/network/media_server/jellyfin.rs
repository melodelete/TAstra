use anyhow::{Context, Result, bail};
use serde::Deserialize;

use super::{
    MediaServerSyncProgress, clean_extension, ensure_success, extension_from_path, http_client,
    is_supported_extension, jellyfin_token_headers,
};
use crate::library::{MediaServerInfo, RemoteTrackInput};

const PAGE_SIZE: usize = 500;
const MAX_TRACKS: usize = 200_000;

#[derive(Deserialize)]
struct AuthResponse {
    #[serde(rename = "AccessToken")]
    access_token: String,
    #[serde(rename = "User")]
    user: AuthUser,
}

#[derive(Deserialize)]
struct AuthUser {
    #[serde(rename = "Id")]
    id: String,
}

#[derive(Deserialize)]
struct MeResponse {
    #[serde(rename = "Id")]
    id: String,
}

#[derive(Deserialize)]
struct ItemsResponse {
    #[serde(rename = "Items", default)]
    items: Vec<Item>,
    #[serde(rename = "TotalRecordCount", default)]
    total: usize,
}

#[derive(Deserialize)]
struct Item {
    #[serde(rename = "Id")]
    id: String,
    #[serde(rename = "Name", default)]
    name: String,
    #[serde(rename = "Album", default)]
    album: Option<String>,
    #[serde(rename = "AlbumArtist", default)]
    album_artist: Option<String>,
    #[serde(rename = "Artists", default)]
    artists: Vec<String>,
    #[serde(rename = "IndexNumber", default)]
    index_number: Option<u32>,
    #[serde(rename = "ParentIndexNumber", default)]
    parent_index_number: Option<u32>,
    #[serde(rename = "RunTimeTicks", default)]
    run_time_ticks: Option<i64>,
    #[serde(rename = "ProductionYear", default)]
    production_year: Option<i32>,
    #[serde(rename = "Genres", default)]
    genres: Vec<String>,
    #[serde(rename = "MediaSources", default)]
    media_sources: Vec<MediaSource>,
}

#[derive(Deserialize)]
struct MediaSource {
    #[serde(rename = "Container", default)]
    container: Option<String>,
    #[serde(rename = "Path", default)]
    path: Option<String>,
}

pub fn authenticate(base_url: &str, username: &str, password: &str) -> Result<String> {
    let client = http_client(60)?;
    let url = format!("{}/Users/AuthenticateByName", base_url.trim_end_matches('/'));
    let response = client
        .post(url)
        .header(
            "X-Emby-Authorization",
            "MediaBrowser Client=\"TAstra\", Device=\"Desktop\", DeviceId=\"tastra-desktop\", Version=\"0.1.0\"",
        )
        .json(&serde_json::json!({ "Username": username, "Pw": password }))
        .send()
        .context("Could not reach the Jellyfin server.")?;
    let response = ensure_success(response, "Jellyfin sign-in")?;
    let auth: AuthResponse = response
        .json()
        .context("Jellyfin returned an unexpected sign-in response.")?;
    if auth.access_token.trim().is_empty() {
        bail!("Jellyfin did not return an access token.");
    }
    Ok(auth.user.id)
}

pub fn test(base_url: &str, token: &str) -> Result<()> {
    let client = http_client(30)?;
    let url = format!("{}/Users/Me", base_url.trim_end_matches('/'));
    let mut request = client.get(url);
    for (key, value) in jellyfin_token_headers(token) {
        request = request.header(key, value);
    }
    let response = ensure_success(
        request
            .send()
            .context("Could not reach the Jellyfin server.")?,
        "Connecting to Jellyfin",
    )?;
    let me: MeResponse = response
        .json()
        .context("Jellyfin returned an unexpected account response.")?;
    if me.id.trim().is_empty() {
        bail!("Jellyfin rejected the saved access token.");
    }
    Ok(())
}

pub fn tracks(
    server: &MediaServerInfo,
    token: &str,
    progress: &dyn Fn(MediaServerSyncProgress),
) -> Result<Vec<RemoteTrackInput>> {
    if server.remote_user_id.trim().is_empty() {
        bail!("Reconnect this Jellyfin server to refresh its account.");
    }
    let client = http_client(60)?;
    let mut tracks = Vec::new();
    let mut start = 0usize;
    let base = server.base_url.trim_end_matches('/');

    loop {
        let url = format!(
            "{base}/Users/{}/Items?IncludeItemTypes=Audio&Recursive=true\
             &Fields=Genres,MediaSources,ProductionYear,RunTimeTicks\
             &SortBy=SortName&SortOrder=Ascending\
             &Limit={PAGE_SIZE}&StartIndex={start}",
            server.remote_user_id
        );
        let mut request = client.get(url);
        for (key, value) in jellyfin_token_headers(token) {
            request = request.header(key, value);
        }
        let response = ensure_success(
            request
                .send()
                .context("Could not reach the Jellyfin server.")?,
            "Reading the Jellyfin music library",
        )?;
        let page: ItemsResponse = response
            .json()
            .context("Jellyfin returned an unexpected library response.")?;
        let page_len = page.items.len();
        for item in page.items {
            if let Some(track) = map_item(item) {
                tracks.push(track);
            }
        }
        progress(MediaServerSyncProgress {
            server_id: server.id,
            phase: "tracks",
            fetched: tracks.len(),
            total: (page.total > 0).then_some(page.total),
        });
        if page_len == 0
            || page_len < PAGE_SIZE
            || (page.total > 0 && start + page_len >= page.total)
        {
            break;
        }
        start += page_len;
        if tracks.len() > MAX_TRACKS {
            bail!("This Jellyfin library is too large to sync in one pass.");
        }
    }
    Ok(tracks)
}

fn map_item(item: Item) -> Option<RemoteTrackInput> {
    if item.id.trim().is_empty() {
        return None;
    }
    let source = item.media_sources.first();
    let ext = source
        .and_then(|source| clean_extension(source.container.as_deref()))
        .or_else(|| source.and_then(|source| source.path.as_deref()).and_then(extension_from_path));
    if ext.as_deref().is_some_and(|value| !is_supported_extension(value)) {
        return None;
    }
    let album_artist = item
        .album_artist
        .filter(|value| !value.trim().is_empty());
    let artist = album_artist
        .clone()
        .or_else(|| item.artists.into_iter().find(|value| !value.trim().is_empty()));
    Some(RemoteTrackInput {
        remote_id: item.id,
        ext,
        title: if item.name.trim().is_empty() {
            "Unknown track".to_string()
        } else {
            item.name
        },
        artist,
        album: item.album.filter(|value| !value.trim().is_empty()),
        album_artist,
        genre: item.genres.first().cloned(),
        year: item.production_year.map(|year| year.to_string()),
        track_no: item.index_number,
        disc_no: item.parent_index_number,
        duration_sec: item
            .run_time_ticks
            .map(|ticks| (ticks.max(0) / 10_000_000) as i64),
        ..RemoteTrackInput::default()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_item_page_and_maps_track() {
        let json = r#"{
            "Items": [{
                "Id": "abc",
                "Name": "Song",
                "Album": "Album",
                "AlbumArtist": "Artist",
                "Artists": ["Artist"],
                "IndexNumber": 2,
                "ParentIndexNumber": 1,
                "RunTimeTicks": 1800000000,
                "ProductionYear": 2020,
                "Genres": ["Rock"],
                "MediaSources": [{ "Container": "flac", "Path": "/music/song.flac" }]
            }],
            "TotalRecordCount": 1
        }"#;
        let page: ItemsResponse = serde_json::from_str(json).unwrap();
        assert_eq!(page.total, 1);
        let track = map_item(page.items.into_iter().next().unwrap()).unwrap();
        assert_eq!(track.remote_id, "abc");
        assert_eq!(track.title, "Song");
        assert_eq!(track.album.as_deref(), Some("Album"));
        assert_eq!(track.album_artist.as_deref(), Some("Artist"));
        assert_eq!(track.track_no, Some(2));
        assert_eq!(track.disc_no, Some(1));
        assert_eq!(track.duration_sec, Some(180));
        assert_eq!(track.ext.as_deref(), Some("flac"));
    }

    #[test]
    fn unsupported_containers_are_skipped() {
        let item = Item {
            id: "abc".to_string(),
            name: "Song".to_string(),
            album: None,
            album_artist: None,
            artists: Vec::new(),
            index_number: None,
            parent_index_number: None,
            run_time_ticks: None,
            production_year: None,
            genres: Vec::new(),
            media_sources: vec![MediaSource {
                container: Some("wma".to_string()),
                path: None,
            }],
        };
        assert!(map_item(item).is_none());
    }
}
