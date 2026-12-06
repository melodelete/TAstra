use super::*;

/// Read the container's advertised duration instead of decoding the whole
/// track. Decoding every packet just to measure duration blocks the command
/// thread for seconds on long files and starves the output visualizer tap.
pub(super) fn track_duration_seconds(track: &Track, params: &AudioCodecParameters) -> f64 {
    if let (Some(time_base), Some(duration)) = (track.time_base, track.duration) {
        if let Some(time) = time_base.calc_duration(duration) {
            let seconds = time.as_secs_f64();
            if seconds.is_finite() && seconds > 0.0 {
                return seconds;
            }
        }
    }

    match (track.num_frames, params.sample_rate) {
        (Some(frames), Some(rate)) if rate > 0 => frames as f64 / rate as f64,
        _ => 0.0,
    }
}

#[derive(Default)]
pub(super) struct TrackMetadata {
    pub(super) title: Option<String>,
    pub(super) artist: Option<String>,
    pub(super) album: Option<String>,
}

/// Read the container's embedded title/artist/album tags for the player bar.
pub(super) fn read_track_metadata(format: &mut dyn FormatReader) -> TrackMetadata {
    let mut metadata = TrackMetadata::default();
    let mut metadata_log = format.metadata();
    let revision = match metadata_log.skip_to_latest() {
        Some(revision) => revision,
        None => return metadata,
    };

    let mut apply_tag = |tag: &symphonia::core::meta::Tag| {
        let key = tag.raw.key.to_ascii_lowercase();
        let value = tag.raw.value.to_string();
        let value = value.trim();
        if value.is_empty() {
            return;
        }

        match &tag.std {
            Some(StandardTag::TrackTitle(title)) => {
                metadata.title.get_or_insert_with(|| title.to_string());
            }
            Some(StandardTag::Artist(artist)) => {
                metadata.artist.get_or_insert_with(|| artist.to_string());
            }
            Some(StandardTag::Album(album)) => {
                metadata.album.get_or_insert_with(|| album.to_string());
            }
            _ => match key.as_str() {
                "title" | "tracktitle" | "track_title" | "tit2" => {
                    metadata.title.get_or_insert_with(|| value.to_string());
                }
                "artist" | "albumartist" | "album_artist" | "tpe1" => {
                    metadata.artist.get_or_insert_with(|| value.to_string());
                }
                "album" | "talb" => {
                    metadata.album.get_or_insert_with(|| value.to_string());
                }
                _ => {}
            },
        }
    };

    for tag in &revision.media.tags {
        apply_tag(tag);
    }
    for track_metadata in &revision.per_track {
        for tag in &track_metadata.metadata.tags {
            apply_tag(tag);
        }
    }

    metadata
}

/// Move a freshly opened reader to `pos`. Prefer container seek tables, then
/// fall back to decoding and discarding packets for formats without an index.
pub(super) fn seek_format_to(
    pos: f64,
    format: &mut dyn FormatReader,
    track_id: u32,
    decoder: &mut Box<dyn symphonia::core::codecs::audio::AudioDecoder>,
    sample_rate: u32,
) -> Result<u64> {
    let position = pos.max(0.0);
    let target_frames = (position * sample_rate as f64).round() as u64;

    for mode in [SeekMode::Accurate, SeekMode::Coarse] {
        let result = format.seek(
            mode,
            SeekTo::Time {
                time: Time::try_from_secs_f64(position).unwrap_or(Time::ZERO),
                track_id: Some(track_id),
            },
        );
        if result.is_ok() {
            decoder.reset();
            return Ok(target_frames);
        }
    }

    let mut decoded_frames = 0u64;
    while decoded_frames < target_frames {
        match format.next_packet() {
            Ok(Some(packet)) if packet.track_id == track_id => {
                if let Ok(decoded) = decoder.decode(&packet) {
                    decoded_frames += decoded.frames() as u64;
                }
            }
            Ok(Some(_)) => continue,
            Ok(None) => break,
            Err(_) => break,
        }
    }
    decoder.reset();
    Ok(decoded_frames)
}
