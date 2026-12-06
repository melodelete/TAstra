use std::fs::{self, File};
use std::path::Path;

use serde::Serialize;
use symphonia::core::codecs::audio::{
    AudioDecoderOptions, VerificationCheck, well_known::CODEC_ID_FLAC,
};
use symphonia::core::formats::FormatOptions;
use symphonia::core::formats::probe::Hint;
use symphonia::core::io::{MediaSourceStream, MediaSourceStreamOptions};
use symphonia::core::meta::MetadataOptions;
use symphonia::default::{get_codecs, get_probe};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum FlacIntegritySeverity {
    Error,
    Warning,
}

#[derive(Clone, Debug, Serialize)]
pub struct FlacIntegrityIssue {
    pub path: String,
    pub title: Option<String>,
    pub severity: FlacIntegritySeverity,
    pub code: &'static str,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct FlacIntegrityProgress {
    pub total: usize,
    pub done: usize,
    pub current: Option<String>,
    pub finished: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct FlacIntegrityReport {
    pub total: usize,
    pub passed: usize,
    pub failed: usize,
    pub errors: usize,
    pub warnings: usize,
    pub issues: Vec<FlacIntegrityIssue>,
}

#[derive(Clone, Debug)]
pub struct FlacIntegrityTarget {
    pub path: String,
    pub title: Option<String>,
}

#[derive(Debug)]
struct FlacFinding {
    severity: FlacIntegritySeverity,
    code: &'static str,
    message: String,
}

fn finding(
    severity: FlacIntegritySeverity,
    code: &'static str,
    message: impl Into<String>,
) -> FlacFinding {
    FlacFinding {
        severity,
        code,
        message: message.into(),
    }
}

/// Decode a FLAC file end-to-end and compare the PCM stream with the
/// STREAMINFO checksum and sample count. This never modifies the file.
fn verify_flac(path: &Path) -> Vec<FlacFinding> {
    let metadata = match fs::metadata(path) {
        Ok(metadata) => metadata,
        Err(error) => {
            return vec![finding(
                FlacIntegritySeverity::Error,
                "file_unreadable",
                format!("File could not be read: {error}"),
            )];
        }
    };
    if !metadata.is_file() {
        return vec![finding(
            FlacIntegritySeverity::Error,
            "not_a_file",
            "Path is not a regular file.",
        )];
    }
    if metadata.len() == 0 {
        return vec![finding(
            FlacIntegritySeverity::Error,
            "empty_file",
            "File is empty.",
        )];
    }

    let file = match File::open(path) {
        Ok(file) => file,
        Err(error) => {
            return vec![finding(
                FlacIntegritySeverity::Error,
                "file_unreadable",
                format!("File could not be opened: {error}"),
            )];
        }
    };
    let source = MediaSourceStream::new(Box::new(file), MediaSourceStreamOptions::default());
    let mut hint = Hint::new();
    hint.with_extension("flac");
    let mut format = match get_probe().probe(
        &hint,
        source,
        FormatOptions::default(),
        MetadataOptions::default(),
    ) {
        Ok(format) => format,
        Err(error) => {
            return vec![finding(
                FlacIntegritySeverity::Error,
                "flac_unreadable",
                format!("FLAC structure could not be read: {error}"),
            )];
        }
    };

    let Some(track) = format.tracks().iter().find(|track| {
        track
            .codec_params
            .as_ref()
            .and_then(|params| params.audio())
            .is_some()
    }) else {
        return vec![finding(
            FlacIntegritySeverity::Error,
            "flac_unreadable",
            "No decodable FLAC audio track was found.",
        )];
    };
    let track_id = track.id;
    let expected_frames = track.num_frames.filter(|frames| *frames > 0);
    let Some(params) = track
        .codec_params
        .as_ref()
        .and_then(|params| params.audio())
    else {
        return vec![finding(
            FlacIntegritySeverity::Error,
            "flac_unreadable",
            "FLAC codec parameters are missing.",
        )];
    };
    if params.codec != CODEC_ID_FLAC {
        return vec![finding(
            FlacIntegritySeverity::Error,
            "not_flac",
            "File is not encoded as FLAC.",
        )];
    }
    let expects_checksum = matches!(params.verification_check, Some(VerificationCheck::Md5(_)));

    let Some(decoder_registration) = get_codecs().get_audio_decoder(params.codec) else {
        return vec![finding(
            FlacIntegritySeverity::Error,
            "flac_decoder_unavailable",
            "The FLAC decoder is unavailable.",
        )];
    };
    let mut decoder = match (decoder_registration.factory)(
        params,
        &AudioDecoderOptions::default().verify(true),
    ) {
        Ok(decoder) => decoder,
        Err(error) => {
            return vec![finding(
                FlacIntegritySeverity::Error,
                "flac_decode_failed",
                format!("FLAC decoder could not be initialized: {error}"),
            )];
        }
    };

    let mut decoded_frames = 0u64;
    loop {
        let packet = match format.next_packet() {
            Ok(Some(packet)) => packet,
            Ok(None) => break,
            Err(error) => {
                return vec![finding(
                    FlacIntegritySeverity::Error,
                    "flac_decode_failed",
                    format!("FLAC decoding stopped: {error}"),
                )];
            }
        };
        if packet.track_id != track_id {
            continue;
        }
        match decoder.decode(&packet) {
            Ok(audio) => decoded_frames += audio.frames() as u64,
            Err(error) => {
                return vec![finding(
                    FlacIntegritySeverity::Error,
                    "flac_decode_failed",
                    format!("FLAC decoding stopped: {error}"),
                )];
            }
        }
    }

    if decoded_frames == 0 {
        return vec![finding(
            FlacIntegritySeverity::Error,
            "flac_empty_audio",
            "No decodable audio frames were found.",
        )];
    }

    let mut findings = Vec::new();
    let verification = decoder.finalize();
    match verification.verify_ok {
        Some(true) => {}
        Some(false) => findings.push(finding(
            FlacIntegritySeverity::Error,
            "flac_checksum_mismatch",
            "Decoded audio does not match the FLAC STREAMINFO MD5 checksum.",
        )),
        None if expects_checksum => findings.push(finding(
            FlacIntegritySeverity::Warning,
            "flac_checksum_unavailable",
            "The FLAC checksum was present but could not be verified.",
        )),
        None => findings.push(finding(
            FlacIntegritySeverity::Warning,
            "flac_no_checksum",
            "FLAC STREAMINFO has no MD5 checksum, so audio corruption cannot be verified.",
        )),
    }

    match expected_frames {
        Some(expected) if decoded_frames != expected => findings.push(finding(
            FlacIntegritySeverity::Error,
            "flac_sample_count_mismatch",
            format!(
                "Decoded sample count does not match FLAC STREAMINFO (expected {expected}, decoded {decoded_frames})."
            ),
        )),
        None => findings.push(finding(
            FlacIntegritySeverity::Warning,
            "flac_unknown_sample_count",
            "FLAC STREAMINFO does not declare a sample count, so truncation cannot be verified.",
        )),
        _ => {}
    }

    findings
}

pub fn scan_flac_files(
    targets: Vec<FlacIntegrityTarget>,
    mut on_progress: impl FnMut(FlacIntegrityProgress),
) -> FlacIntegrityReport {
    let total = targets.len();
    on_progress(FlacIntegrityProgress {
        total,
        done: 0,
        current: None,
        finished: false,
    });

    let mut report = FlacIntegrityReport {
        total,
        passed: 0,
        failed: 0,
        errors: 0,
        warnings: 0,
        issues: Vec::new(),
    };

    for (index, target) in targets.into_iter().enumerate() {
        on_progress(FlacIntegrityProgress {
            total,
            done: index,
            current: Some(target.path.clone()),
            finished: false,
        });

        let findings = verify_flac(Path::new(&target.path));
        let failed = findings
            .iter()
            .any(|finding| finding.severity == FlacIntegritySeverity::Error);
        if failed {
            report.failed += 1;
        } else {
            report.passed += 1;
        }
        for finding in findings {
            match finding.severity {
                FlacIntegritySeverity::Error => report.errors += 1,
                FlacIntegritySeverity::Warning => report.warnings += 1,
            }
            report.issues.push(FlacIntegrityIssue {
                path: target.path.clone(),
                title: target.title.clone(),
                severity: finding.severity,
                code: finding.code,
                message: finding.message,
            });
        }
    }

    on_progress(FlacIntegrityProgress {
        total,
        done: total,
        current: None,
        finished: true,
    });
    report
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_path(extension: &str) -> std::path::PathBuf {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!(
            "astra-integrity-test-{}-{unique}.{extension}",
            std::process::id()
        ))
    }

    #[test]
    fn scan_reports_missing_files_and_progress() {
        let path = temp_path("flac");
        let mut progress = Vec::new();
        let report = scan_flac_files(
            vec![FlacIntegrityTarget {
                path: path.to_string_lossy().to_string(),
                title: Some("Missing".to_string()),
            }],
            |event| progress.push(event),
        );

        assert_eq!(report.total, 1);
        assert_eq!(report.passed, 0);
        assert_eq!(report.failed, 1);
        assert_eq!(report.errors, 1);
        assert_eq!(report.warnings, 0);
        assert_eq!(report.issues[0].code, "file_unreadable");
        assert_eq!(report.issues[0].title.as_deref(), Some("Missing"));
        assert_eq!(progress.len(), 3);
        assert!(!progress[0].finished);
        assert_eq!(progress[1].done, 0);
        assert_eq!(
            progress[1].current.as_deref(),
            Some(path.to_string_lossy().as_ref())
        );
        assert!(progress[2].finished);
        assert_eq!(progress[2].done, 1);
    }

    #[test]
    fn scan_rejects_files_that_are_not_flac() {
        let path = temp_path("flac");
        fs::write(&path, b"not a flac file").unwrap();
        let report = scan_flac_files(
            vec![FlacIntegrityTarget {
                path: path.to_string_lossy().to_string(),
                title: None,
            }],
            |_| {},
        );
        let _ = fs::remove_file(path);

        assert_eq!(report.failed, 1);
        assert_eq!(report.issues[0].code, "flac_unreadable");
    }
}
