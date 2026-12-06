use anyhow::{Context, Result, bail};
use serde_json::Value;

use super::{
    MediaServerSyncProgress, clean_extension, ensure_success, extension_from_path, http_client,
    is_supported_extension, plex_json_headers,
};
use crate::library::{MediaServerInfo, RemoteTrackInput};

const PAGE_SIZE: usize = 500;
const MAX_TRACKS: usize = 200_000;

pub fn test(base_url: &str, token: &str) -> Result<()> {
    let client = http_client(60)?;
    let container = get_json(&client, base_url, "/library/sections", token)?;
    let sections = container
        .get("Directory")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if sections.is_empty() {
        bail!("Plex is reachable but returned no libraries.");
    }
    Ok(())
}

pub fn tracks(
    server: &MediaServerInfo,
    token: &str,
    progress: &dyn Fn(MediaServerSyncProgress),
) -> Result<Vec<RemoteTrackInput>> {
    let client = http_client(60)?;
    let sections = get_json(&client, &server.base_url, "/library/sections", token)?;
    let music_sections: Vec<String> = sections
        .get("Directory")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|section| section.get("type").and_then(Value::as_str) == Some("artist"))
        .filter_map(|section| section.get("key").and_then(Value::as_str).map(str::to_string))
        .collect();
    if music_sections.is_empty() {
        bail!("No Plex music library was found for this token.");
    }

    let mut tracks = Vec::new();
    for section in music_sections {
        let mut start = 0usize;
        loop {
            let path = format!(
                "/library/sections/{section}/all?type=10\
                 &X-Plex-Container-Start={start}&X-Plex-Container-Size={PAGE_SIZE}"
            );
            let container = get_json(&client, &server.base_url, &path, token)?;
            let items = container
                .get("Metadata")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let total = container
                .get("totalSize")
                .and_then(Value::as_u64)
                .unwrap_or(0) as usize;
            if items.is_empty() {
                break;
            }
            let page_len = items.len();
            for item in items {
                if let Some(track) = map_item(&item) {
                    tracks.push(track);
                }
            }
            progress(MediaServerSyncProgress {
                server_id: server.id,
                phase: "tracks",
                fetched: tracks.len(),
                total: None,
            });
            start += page_len;
            if total > 0 && start >= total {
                break;
            }
            if tracks.len() > MAX_TRACKS {
                bail!("This Plex library is too large to sync in one pass.");
            }
        }
    }
    Ok(tracks)
}

fn get_json(
    client: &reqwest::blocking::Client,
    base_url: &str,
    path: &str,
    token: &str,
) -> Result<Value> {
    let mut request = client.get(format!(
        "{}{}",
        base_url.trim_end_matches('/'),
        path
    ));
    for (key, value) in plex_json_headers(token) {
        request = request.header(key, value);
    }
    let response = ensure_success(
        request
            .send()
            .context("Could not reach the Plex server.")?,
        "Connecting to Plex",
    )?;
    response
        .json::<Value>()
        .context("Plex returned an unexpected response. Check the server URL and token.")
}

fn map_item(item: &Value) -> Option<RemoteTrackInput> {
    let id = text(item, "ratingKey")?;
    let media = item
        .get("Media")
        .and_then(Value::as_array)
        .and_then(|media| media.first())?;
    let part = media
        .get("Part")
        .and_then(Value::as_array)
        .and_then(|parts| parts.first())?;
    let stream_ref = text(part, "key")?;
    let ext = clean_extension(text(media, "container").as_deref())
        .or_else(|| extension_from_path(&stream_ref));
    if ext.as_deref().is_some_and(|value| !is_supported_extension(value)) {
        return None;
    }
    let art_ref = text(item, "thumb")
        .or_else(|| text(item, "parentThumb"))
        .or_else(|| text(item, "grandparentThumb"));
    let title = text(item, "title").unwrap_or_else(|| "Unknown track".to_string());
    let album = text(item, "parentTitle");
    let album_artist = text(item, "grandparentTitle");
    let genre = item
        .get("Genre")
        .and_then(Value::as_array)
        .and_then(|genres| genres.first())
        .and_then(|genre| text(genre, "tag"));

    Some(RemoteTrackInput {
        remote_id: id,
        stream_ref: Some(stream_ref),
        art_ref,
        ext,
        title,
        artist: album_artist.clone(),
        album,
        album_artist,
        genre,
        year: item
            .get("year")
            .and_then(Value::as_i64)
            .map(|year| year.to_string()),
        track_no: number(item, "index"),
        disc_no: number(item, "parentIndex"),
        duration_sec: item
            .get("duration")
            .and_then(Value::as_i64)
            .map(|millis| millis.max(0) / 1000),
        ..RemoteTrackInput::default()
    })
}

fn text(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

fn number(value: &Value, key: &str) -> Option<u32> {
    value
        .get(key)
        .and_then(Value::as_u64)
        .map(|value| value.min(u32::MAX as u64) as u32)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_a_plex_track_json_item() {
        let value = serde_json::json!({
            "ratingKey": "42",
            "title": "Song",
            "parentTitle": "Album",
            "grandparentTitle": "Artist",
            "index": 3,
            "parentIndex": 1,
            "duration": 180000,
            "year": 2020,
            "thumb": "/library/metadata/1/thumb/1",
            "Genre": [{ "tag": "Rock" }],
            "Media": [{
                "container": "flac",
                "Part": [{ "key": "/library/parts/1/song.flac" }]
            }]
        });
        let track = map_item(&value).unwrap();
        assert_eq!(track.remote_id, "42");
        assert_eq!(track.title, "Song");
        assert_eq!(track.album.as_deref(), Some("Album"));
        assert_eq!(track.album_artist.as_deref(), Some("Artist"));
        assert_eq!(track.track_no, Some(3));
        assert_eq!(track.disc_no, Some(1));
        assert_eq!(track.duration_sec, Some(180));
        assert_eq!(track.ext.as_deref(), Some("flac"));
        assert_eq!(track.stream_ref.as_deref(), Some("/library/parts/1/song.flac"));
        assert_eq!(track.art_ref.as_deref(), Some("/library/metadata/1/thumb/1"));
        assert_eq!(track.genre.as_deref(), Some("Rock"));
    }

    #[test]
    fn tracks_without_media_parts_are_skipped() {
        let value = serde_json::json!({ "ratingKey": "42", "title": "Song" });
        assert!(map_item(&value).is_none());
    }
}
