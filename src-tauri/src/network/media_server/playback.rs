use std::collections::hash_map::DefaultHasher;
use std::fs::{self, File};
use std::hash::{Hash, Hasher};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail};
use reqwest::blocking::Client;

use super::{
    HttpRequest, MediaServerKind, clean_extension, ensure_success, http_client, keychain,
    stream_request,
};
use crate::library::LibraryDb;

const STREAM_CACHE_LIMIT_BYTES: u64 = 3 * 1024 * 1024 * 1024;

/// Resolves synthetic media-server paths to a local cached audio file. Playback
/// downloads the original file on first use and reuses it afterwards, so the
/// decoder, DSP and crossfade paths keep operating on ordinary local files.
pub struct RemotePlaybackResolver {
    db: LibraryDb,
    download_client: Client,
}

impl RemotePlaybackResolver {
    pub fn new(db: LibraryDb) -> Self {
        Self {
            db,
            download_client: http_client(600).expect("failed to create the media download client"),
        }
    }

    pub fn resolve(&self, path: &str) -> Result<Option<PathBuf>> {
        if !crate::library::is_remote_track_path(path) {
            return Ok(None);
        }
        let Some(reference) = self.db.remote_track_ref(path)? else {
            return Ok(None);
        };
        let server = self
            .db
            .media_server(reference.server_id)?
            .with_context(|| format!("The media server for this track is no longer configured."))?;
        let target = stream_cache_path(path, &server.base_url, reference.ext.as_deref());
        if is_usable_file(&target) {
            return Ok(Some(target));
        }

        let kind = MediaServerKind::from_db(&server.kind)?;
        let secret = keychain::load(reference.server_id)?;
        let request = stream_request(&server, kind, &secret, &reference)?;
        self.download(&request, &target)?;
        prune_stream_cache(&target);
        Ok(Some(target))
    }

    fn download(&self, request: &HttpRequest, target: &Path) -> Result<()> {
        let parent = target
            .parent()
            .context("The media cache directory is unavailable.")?;
        fs::create_dir_all(parent)?;

        let mut builder = self.download_client.get(&request.url);
        for (key, value) in &request.headers {
            builder = builder.header(key, value);
        }
        let mut response = ensure_success(
            builder
                .send()
                .context("Could not reach the media server for this track.")?,
            "Downloading the track",
        )?;
        let content_type = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default()
            .to_ascii_lowercase();
        if content_type.starts_with("text/")
            || content_type.contains("json")
            || content_type.contains("xml")
        {
            bail!("The media server returned a non-audio response for this track.");
        }
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|value| value.as_nanos())
            .unwrap_or_default();
        let partial = target.with_extension(format!("part-{}-{unique}", std::process::id()));
        let file = File::create(&partial)
            .with_context(|| format!("Could not create {}.", partial.display()))?;
        let mut writer = BufWriter::new(file);
        if let Err(error) = std::io::copy(&mut response, &mut writer) {
            let _ = fs::remove_file(&partial);
            return Err(error).context("The media download was interrupted.");
        }
        if let Err(error) = writer.flush() {
            let _ = fs::remove_file(&partial);
            return Err(error).context("Could not write the downloaded track.");
        }
        drop(writer);
        let written = fs::metadata(&partial).map(|meta| meta.len()).unwrap_or(0);
        if written == 0 {
            let _ = fs::remove_file(&partial);
            bail!("The media server returned an empty track.");
        }
        if target.exists() {
            let _ = fs::remove_file(target);
        }
        fs::rename(&partial, target)
            .with_context(|| format!("Could not finish caching {}.", target.display()))?;
        Ok(())
    }
}

impl std::fmt::Debug for RemotePlaybackResolver {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("RemotePlaybackResolver")
            .finish_non_exhaustive()
    }
}

fn stream_cache_path(path: &str, base_url: &str, ext: Option<&str>) -> PathBuf {
    let dir = dirs::cache_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("astra")
        .join("streams");
    let mut hasher = DefaultHasher::new();
    path.hash(&mut hasher);
    base_url.hash(&mut hasher);
    let hash = hasher.finish();
    match clean_extension(ext) {
        Some(ext) => dir.join(format!("{hash}.{ext}")),
        None => dir.join(format!("{hash}")),
    }
}

fn is_usable_file(path: &Path) -> bool {
    fs::metadata(path)
        .map(|metadata| metadata.is_file() && metadata.len() > 0)
        .unwrap_or(false)
}

fn prune_stream_cache(keep: &Path) {
    let Some(dir) = keep.parent() else {
        return;
    };
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<(std::time::SystemTime, u64, PathBuf)> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            let metadata = entry.metadata().ok()?;
            if !metadata.is_file()
                || path
                    .file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(|name| name.contains(".part-"))
            {
                return None;
            }
            let modified = metadata.modified().ok()?;
            Some((modified, metadata.len(), path))
        })
        .collect();
    let mut total: u64 = files.iter().map(|(_, size, _)| *size).sum();
    if total <= STREAM_CACHE_LIMIT_BYTES {
        return;
    }
    files.sort_by_key(|(modified, _, _)| *modified);
    for (_, size, path) in files {
        if total <= STREAM_CACHE_LIMIT_BYTES {
            break;
        }
        if path == keep {
            continue;
        }
        if fs::remove_file(&path).is_ok() {
            total = total.saturating_sub(size);
        }
    }
}
