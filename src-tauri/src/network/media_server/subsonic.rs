use anyhow::{Context, Result, bail};
use serde::Deserialize;

use super::{
    MediaServerSyncProgress, clean_extension, ensure_success, http_client,
    is_supported_extension, subsonic_request,
};
use crate::library::{MediaServerInfo, RemoteTrackInput};

const PAGE_SIZE: usize = 500;
const MAX_TRACKS: usize = 200_000;

#[derive(Deserialize)]
struct SubResponse {
    #[serde(rename = "subsonic-response")]
    body: SubBody,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SubBody {
    status: String,
    #[serde(default)]
    error: Option<SubError>,
    #[serde(default)]
    album_list2: Option<AlbumList>,
    #[serde(default)]
    album: Option<Album>,
}

#[derive(Deserialize)]
struct SubError {
    #[serde(default)]
    message: Option<String>,
}

#[derive(Deserialize)]
struct AlbumList {
    #[serde(default)]
    album: Vec<AlbumSummary>,
}

#[derive(Deserialize)]
struct AlbumSummary {
    id: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    artist: Option<String>,
    #[serde(default)]
    year: Option<i32>,
    #[serde(default)]
    genre: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Album {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    artist: Option<String>,
    #[serde(default)]
    album_artist: Option<String>,
    #[serde(default)]
    cover_art: Option<String>,
    #[serde(default)]
    year: Option<i32>,
    #[serde(default)]
    genre: Option<String>,
    #[serde(default)]
    song: Vec<Song>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Song {
    id: String,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    album: Option<String>,
    #[serde(default)]
    artist: Option<String>,
    #[serde(default)]
    album_artist: Option<String>,
    #[serde(default)]
    track: Option<u32>,
    #[serde(default)]
    disc_number: Option<u32>,
    #[serde(default)]
    year: Option<i32>,
    #[serde(default)]
    genre: Option<String>,
    #[serde(default)]
    duration: Option<u32>,
    #[serde(default)]
    suffix: Option<String>,
    #[serde(default)]
    cover_art: Option<String>,
}

pub fn test(base_url: &str, username: &str, secret: &str) -> Result<()> {
    let client = http_client(60)?;
    let body = request(&client, base_url, "ping", &[], username, secret)?;
    if body.status != "ok" {
        bail!("Subsonic rejected the server credentials.");
    }
    Ok(())
}

pub fn tracks(
    server: &MediaServerInfo,
    secret: &str,
    progress: &dyn Fn(MediaServerSyncProgress),
) -> Result<Vec<RemoteTrackInput>> {
    let client = http_client(60)?;
    let mut albums = Vec::new();
    let mut offset = 0usize;
    loop {
        let offset_text = offset.to_string();
        let body = request(
            &client,
            &server.base_url,
            "getAlbumList2",
            &[
                ("type", "alphabeticalByName"),
                ("size", &PAGE_SIZE.to_string()),
                ("offset", &offset_text),
            ],
            &server.username,
            secret,
        )?;
        let page = body.album_list2.map(|list| list.album).unwrap_or_default();
        let page_len = page.len();
        albums.extend(page);
        progress(MediaServerSyncProgress {
            server_id: server.id,
            phase: "albums",
            fetched: albums.len(),
            total: None,
        });
        if page_len < PAGE_SIZE || albums.len() > MAX_TRACKS {
            break;
        }
        offset += page_len;
    }

    let total = albums.len();
    let mut tracks = Vec::new();
    for (index, summary) in albums.into_iter().enumerate() {
        if summary.id.trim().is_empty() {
            continue;
        }
        let body = request(
            &client,
            &server.base_url,
            "getAlbum",
            &[("id", &summary.id)],
            &server.username,
            secret,
        )?;
        if let Some(album) = body.album {
            let song_total = album.song.len() as u32;
            let album_name = clean(album.name).or_else(|| clean(summary.name));
            let album_artist = clean(album.album_artist)
                .or_else(|| clean(summary.artist))
                .or_else(|| clean(album.artist.clone()));
            let cover_art = album.cover_art;
            let album_year = album.year.or(summary.year);
            let album_genre = clean(album.genre).or_else(|| clean(summary.genre));
            for song in album.song {
                if song.id.trim().is_empty() {
                    continue;
                }
                let ext = clean_extension(song.suffix.as_deref());
                if ext
                    .as_deref()
                    .is_some_and(|value| !is_supported_extension(value))
                {
                    continue;
                }
                tracks.push(RemoteTrackInput {
                    remote_id: song.id,
                    ext,
                    art_ref: clean(song.cover_art).or_else(|| cover_art.clone()),
                    title: clean(song.title).unwrap_or_else(|| "Unknown track".to_string()),
                    artist: clean(song.artist).or_else(|| album_artist.clone()),
                    album: clean(song.album).or_else(|| album_name.clone()),
                    album_artist: clean(song.album_artist).or_else(|| album_artist.clone()),
                    genre: clean(song.genre).or_else(|| album_genre.clone()),
                    year: song.year.or(album_year).map(|year| year.to_string()),
                    track_no: song.track,
                    track_total: (song_total > 0).then_some(song_total),
                    disc_no: song.disc_number,
                    duration_sec: song.duration.map(|seconds| seconds as i64),
                    ..RemoteTrackInput::default()
                });
            }
        }
        progress(MediaServerSyncProgress {
            server_id: server.id,
            phase: "tracks",
            fetched: index + 1,
            total: Some(total),
        });
        if tracks.len() > MAX_TRACKS {
            bail!("This Subsonic library is too large to sync in one pass.");
        }
    }
    Ok(tracks)
}

fn clean(value: Option<String>) -> Option<String> {
    value.filter(|value| !value.trim().is_empty())
}

fn request(
    client: &reqwest::blocking::Client,
    base_url: &str,
    method: &str,
    params: &[(&str, &str)],
    username: &str,
    secret: &str,
) -> Result<SubBody> {
    let request = subsonic_request(base_url, method, params, username, secret)?;
    let response = ensure_success(
        client
            .get(&request.url)
            .send()
            .context("Could not reach the Subsonic server.")?,
        &format!("Subsonic {method}"),
    )?;
    let payload: SubResponse = response
        .json()
        .context("The server returned an unexpected Subsonic response.")?;
    if payload.body.status != "ok" {
        let message = payload
            .body
            .error
            .and_then(|error| error.message)
            .unwrap_or_else(|| "The Subsonic request failed.".to_string());
        bail!("{message}");
    }
    Ok(payload.body)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_album_list_and_album_songs() {
        let list_json = r#"{
            "subsonic-response": {
                "status": "ok",
                "albumList2": {
                    "album": [{ "id": "a1", "name": "Album", "artist": "Artist", "year": 2020, "genre": "Rock" }]
                }
            }
        }"#;
        let list: SubResponse = serde_json::from_str(list_json).unwrap();
        assert_eq!(list.body.status, "ok");
        assert_eq!(list.body.album_list2.unwrap().album.len(), 1);

        let album_json = r#"{
            "subsonic-response": {
                "status": "ok",
                "album": {
                    "name": "Album",
                    "artist": "Artist",
                    "albumArtist": "Artist",
                    "coverArt": "c1",
                    "song": [{
                        "id": "s1",
                        "title": "Song",
                        "album": "Album",
                        "artist": "Artist",
                        "track": 1,
                        "discNumber": 1,
                        "duration": 180,
                        "suffix": "flac",
                        "coverArt": "c2"
                    }]
                }
            }
        }"#;
        let parsed: SubResponse = serde_json::from_str(album_json).unwrap();
        let album = parsed.body.album.unwrap();
        assert_eq!(album.album_artist.as_deref(), Some("Artist"));
        assert_eq!(album.song[0].disc_number, Some(1));
        assert_eq!(album.song[0].suffix.as_deref(), Some("flac"));
    }
}
