use std::fs;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail};
use url::Url;

/// Read an M3U/M3U8 or PLS playlist and resolve its entries relative to the
/// playlist file. Non-file URLs and comments are ignored.
pub fn parse_file(path: &Path) -> Result<Vec<PathBuf>> {
    let bytes = fs::read(path)
        .with_context(|| format!("Could not read the playlist file: {}", path.display()))?;
    let text = String::from_utf8_lossy(&bytes);
    let text = text.trim_start_matches('\u{feff}');
    let extension = path
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();

    let entries = if extension == "pls" {
        parse_pls(text)
    } else if extension == "m3u" || extension == "m3u8" {
        parse_m3u(text)
    } else if text.lines().any(|line| {
        line.trim_start()
            .to_ascii_lowercase()
            .starts_with("file")
    }) {
        parse_pls(text)
    } else {
        parse_m3u(text)
    };

    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    let tracks: Vec<PathBuf> = entries
        .into_iter()
        .filter_map(|entry| resolve_entry(&entry, parent))
        .collect();
    if tracks.is_empty() {
        bail!("No local track paths were found in this playlist file.");
    }
    Ok(tracks)
}

pub fn playlist_name(path: &Path) -> String {
    let name = path
        .file_stem()
        .and_then(|stem| stem.to_str())
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .unwrap_or("Imported Playlist");
    name.chars().take(80).collect()
}

fn parse_m3u(text: &str) -> Vec<String> {
    text.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .map(str::to_string)
        .collect()
}

fn parse_pls(text: &str) -> Vec<String> {
    text.lines()
        .filter_map(|line| {
            let line = line.trim();
            if line.is_empty() || line.starts_with(';') || line.starts_with('#') {
                return None;
            }
            let (key, value) = line.split_once('=')?;
            let key = key.trim().to_ascii_lowercase();
            if !key.starts_with("file") {
                return None;
            }
            let value = value.trim();
            (!value.is_empty()).then(|| value.to_string())
        })
        .collect()
}

fn resolve_entry(entry: &str, base: &Path) -> Option<PathBuf> {
    let value = entry.trim().trim_matches('"');
    if value.is_empty() || value.starts_with('#') {
        return None;
    }

    if let Ok(url) = Url::parse(value) {
        if url.scheme() == "file" {
            if let Ok(path) = url.to_file_path() {
                return Some(path);
            }
        } else if url.scheme().len() > 1 {
            // A single-letter scheme is a Windows drive, not a remote URL.
            return None;
        }
    }

    if let Some(relative) = value.strip_prefix("~/") {
        if let Some(home) = dirs::home_dir() {
            return Some(home.join(relative));
        }
    }

    let path = PathBuf::from(value);
    Some(if path.is_absolute() {
        path
    } else {
        base.join(path)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir() -> PathBuf {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let directory = std::env::temp_dir().join(format!(
            "astra-playlist-import-test-{}-{unique}",
            std::process::id()
        ));
        std::fs::create_dir_all(&directory).unwrap();
        directory
    }

    #[test]
    fn parses_extended_m3u_relative_entries() {
        let directory = temp_dir();
        let playlist = directory.join("Road Trip.m3u8");
        std::fs::write(
            &playlist,
            "#EXTM3U\n#EXTINF:180,Artist - Song\nsong.flac\n\nsub/other.mp3\nhttps://example.com/stream\n",
        )
        .unwrap();
        let tracks = parse_file(&playlist).unwrap();
        assert_eq!(
            tracks,
            vec![directory.join("song.flac"), directory.join("sub/other.mp3")]
        );
        assert_eq!(playlist_name(&playlist), "Road Trip");
        let _ = std::fs::remove_dir_all(directory);
    }

    #[test]
    fn parses_pls_file_entries() {
        let directory = temp_dir();
        let playlist = directory.join("Mix.pls");
        std::fs::write(
            &playlist,
            "[playlist]\nNumberOfEntries=2\nFile1=song.flac\nTitle1=Song\nFile2=file:///tmp/second.mp3\n",
        )
        .unwrap();
        let tracks = parse_file(&playlist).unwrap();
        assert_eq!(tracks.len(), 2);
        assert_eq!(tracks[0], directory.join("song.flac"));
        assert_eq!(tracks[1], PathBuf::from("/tmp/second.mp3"));
        let _ = std::fs::remove_dir_all(directory);
    }

    #[test]
    fn rejects_playlists_without_local_paths() {
        let directory = temp_dir();
        let playlist = directory.join("empty.m3u");
        std::fs::write(&playlist, "#EXTM3U\nhttps://example.com/stream\n").unwrap();
        assert!(parse_file(&playlist).is_err());
        let _ = std::fs::remove_dir_all(directory);
    }
}
