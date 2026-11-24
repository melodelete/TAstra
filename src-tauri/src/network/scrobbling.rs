//! Scrobbling stub — real implementation posts play events to a scrobbling
//! service (e.g. Last.fm) via reqwest when the `scrobbling` feature is on.

use std::time::Duration;

pub async fn submit(
    _artist: String,
    _track: String,
    _album: Option<String>,
    _duration: Option<u64>,
) -> Result<(), String> {
    let _ = Duration::from_secs(0);
    Err("scrobbling is not yet implemented".to_string())
}
