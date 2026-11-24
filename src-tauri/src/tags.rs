use std::path::Path;

use id3::{Tag, TagLike};
use lofty::file::TaggedFileExt;
use lofty::probe::Probe;
use lofty::tag::{Accessor, ItemKey};

/// Parsed metadata from an audio file.
#[derive(Clone, Debug, Default)]
pub struct TrackMeta {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album_artist: Option<String>,
    pub album: Option<String>,
    pub genre: Option<String>,
    pub year: Option<String>,
    pub track_no: Option<u32>,
    pub track_total: Option<u32>,
    pub disc_no: Option<u32>,
    pub disc_total: Option<u32>,
    /// Embedded cover art (MIME type + raw picture bytes).
    pub art: Option<(String, Vec<u8>)>,
    /// Embedded unsynchronised lyrics (description, text).
    pub lyrics: Option<(String, String)>,
}

/// Read supported audio tags, preferring the format's primary tag.
pub fn read_tags(path: &Path) -> anyhow::Result<TrackMeta> {
    let lofty_meta = read_lofty_tags(path);
    let id3_meta = read_id3_tags(path);

    match (lofty_meta, id3_meta) {
        (Ok(mut meta), Ok(id3_meta)) => {
            merge_missing(&mut meta, id3_meta);
            Ok(meta)
        }
        (Ok(meta), Err(_)) => Ok(meta),
        (Err(_), Ok(meta)) => Ok(meta),
        (Err(lofty_error), Err(_)) => Err(lofty_error),
    }
}

fn read_lofty_tags(path: &Path) -> anyhow::Result<TrackMeta> {
    let tagged_file = Probe::open(path)?.guess_file_type()?.read()?;
    let primary = tagged_file.primary_tag();
    let mut meta = primary.map(meta_from_lofty_tag).unwrap_or_default();
    for tag in tagged_file.tags() {
        if primary.is_some_and(|primary_tag| std::ptr::eq(primary_tag, tag)) {
            continue;
        }
        merge_missing(&mut meta, meta_from_lofty_tag(tag));
    }
    Ok(meta)
}

fn meta_from_lofty_tag(tag: &lofty::tag::Tag) -> TrackMeta {
    let art = tag.pictures().iter().find_map(|picture| {
        let data = picture.data();
        if data.is_empty() || data.len() > 4_000_000 {
            return None;
        }
        let mime = picture
            .mime_type()
            .map(|mime| mime.as_str().to_string())
            .unwrap_or_else(|| "image/jpeg".to_string());
        Some((mime, data.to_vec()))
    });

    TrackMeta {
        title: tag
            .title()
            .filter(|value| !value.trim().is_empty())
            .map(|value| value.into_owned()),
        artist: tag
            .artist()
            .filter(|value| !value.trim().is_empty())
            .map(|value| value.into_owned()),
        album_artist: tag.get_string(&ItemKey::AlbumArtist).map(str::to_string),
        album: tag
            .album()
            .filter(|value| !value.trim().is_empty())
            .map(|value| value.into_owned()),
        genre: tag
            .genre()
            .filter(|value| !value.trim().is_empty())
            .map(|value| value.into_owned()),
        year: tag.year().map(|value| value.to_string()),
        track_no: tag.track(),
        track_total: tag.track_total(),
        disc_no: tag.disk(),
        disc_total: tag.disk_total(),
        art,
        lyrics: tag
            .get_string(&ItemKey::Lyrics)
            .filter(|text| !text.trim().is_empty())
            .map(|text| (String::new(), text.to_string())),
    }
}

fn read_id3_tags(path: &Path) -> anyhow::Result<TrackMeta> {
    let mut file = std::fs::File::open(path)?;
    let tag = Tag::read_from2(&mut file)?;
    Ok(meta_from_tag(&tag))
}

fn merge_missing(target: &mut TrackMeta, fallback: TrackMeta) {
    target.title = target.title.take().or(fallback.title);
    target.artist = target.artist.take().or(fallback.artist);
    target.album_artist = target.album_artist.take().or(fallback.album_artist);
    target.album = target.album.take().or(fallback.album);
    target.genre = target.genre.take().or(fallback.genre);
    target.year = target.year.take().or(fallback.year);
    target.track_no = target.track_no.or(fallback.track_no);
    target.track_total = target.track_total.or(fallback.track_total);
    target.disc_no = target.disc_no.or(fallback.disc_no);
    target.disc_total = target.disc_total.or(fallback.disc_total);
    target.art = target.art.take().or(fallback.art);
    target.lyrics = target.lyrics.take().or(fallback.lyrics);
}

fn meta_from_tag(tag: &Tag) -> TrackMeta {
    let mut meta = TrackMeta::default();
    meta.title = tag.title().map(|s| s.to_string());
    meta.artist = tag.artist().map(|s| s.to_string());
    meta.album_artist = tag.album_artist().map(|s| s.to_string());
    meta.album = tag.album().map(|s| s.to_string());
    meta.genre = tag.genre().map(|s| s.to_string());
    meta.year = tag.year().map(|y| y.to_string());

    meta.track_no = tag.track();
    meta.track_total = tag.total_tracks();
    meta.disc_no = tag.disc();
    meta.disc_total = tag.total_discs();

    // Embedded cover art (first APIC frame wins).
    for picture in tag.pictures() {
        if picture.data.len() > 4_000_000 {
            continue; // skip absurdly large embeds
        }
        let mime = picture.mime_type.to_string();
        meta.art = Some((mime, picture.data.clone()));
        break;
    }

    // Embedded lyrics (first non-empty USLT frame wins).
    for lyrics in tag.lyrics() {
        let text = lyrics.text.to_string();
        if !text.trim().is_empty() {
            let desc = lyrics.description.clone();
            meta.lyrics = Some((desc, text));
            break;
        }
    }

    meta
}

/// Try reading an LRC sidecar file next to the audio file.
/// Returns the parsed (timestamped) lyrics text if present.
pub fn read_lrc_sidecar(path: &Path) -> Option<String> {
    let mut lrc = path.with_extension("lrc");
    if !lrc.exists() {
        // Some taggers use "<name>.lrc" exactly; with_extension handles ".mp3" -> ".lrc".
        lrc = path.with_file_name(path.file_name()?.to_string_lossy().replace('.', "_") + ".lrc");
    }
    std::fs::read_to_string(&lrc)
        .ok()
        .filter(|t| !t.trim().is_empty())
}
