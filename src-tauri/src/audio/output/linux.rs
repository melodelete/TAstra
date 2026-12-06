//! Direct ALSA hardware output. The `default` plugin path is rejected for
//! bit-perfect playback because it is a shared software route.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::thread;
use std::time::Duration;

use alsa::ValueOr;
use alsa::pcm::{Access, Format, Frames, HwParams, IO, PCM};
use anyhow::{Context, Result, anyhow, bail};

use super::{
    NativeBackend, NativeOutputStatus, NativeThreadOutput, OutputConfig, OutputHandle,
    OutputParams, OutputSink, PcmRenderer, SourceFormat, WireFormat, report_native_error,
    update_status, write_native_samples,
};
use crate::audio::state::PlaybackOutputMode;

#[derive(Clone, Copy)]
struct Candidate {
    format: Format,
    wire: WireFormat,
    sample_rate: u32,
    channels: u16,
}

enum AlsaIo<'a> {
    F32(IO<'a, f32>),
    I16(IO<'a, i16>),
    I32(IO<'a, i32>),
    Bytes(IO<'a, u8>),
}

pub(super) fn open(params: OutputParams) -> Result<OutputHandle> {
    let requested_format = params.desired.map(|format| format.label());
    let strict = params.strict_format && params.mode == PlaybackOutputMode::BitPerfect;
    let device_id = resolve_device(params.device_id.as_deref())?;

    let stop = Arc::new(AtomicBool::new(false));
    let (ready_tx, ready_rx) = mpsc::sync_channel(1);
    let thread_stop = stop.clone();

    let thread = thread::spawn(move || {
        if let Err(error) = render_loop(
            params,
            device_id,
            requested_format,
            strict,
            thread_stop,
            &ready_tx,
        ) {
            let _ = ready_tx.send(Err(error));
        }
    });

    let ready = ready_rx
        .recv()
        .context("ALSA render thread stopped before initialization")??;

    Ok(OutputHandle {
        sink: OutputSink::Alsa(NativeThreadOutput {
            stop,
            thread: Some(thread),
        }),
        status: ready.status,
        config: ready.config,
        device_id: ready.device_id,
    })
}

struct ReadyOutput {
    status: Arc<Mutex<NativeOutputStatus>>,
    config: OutputConfig,
    device_id: String,
}

fn render_loop(
    params: OutputParams,
    device_id: String,
    requested_format: Option<String>,
    strict: bool,
    stop: Arc<AtomicBool>,
    ready_tx: &mpsc::SyncSender<Result<ReadyOutput>>,
) -> Result<()> {
    let pcm = PCM::new(&device_id, alsa::Direction::Playback, false)
        .with_context(|| format!("Could not open direct ALSA device {device_id}"))?;

    let candidates = build_candidates(params.desired, strict);
    let mut last_error = None;
    let mut selected: Option<Candidate> = None;

    for mut candidate in candidates {
        let result = (|| -> Result<()> {
            let hw = HwParams::any(&pcm)?;
            hw.set_access(Access::RWInterleaved)?;
            hw.set_format(candidate.format)?;
            let actual_rate = hw.set_rate_near(candidate.sample_rate, ValueOr::Nearest)?;
            if strict && actual_rate != candidate.sample_rate {
                bail!(
                    "ALSA hardware rounded {} Hz to {} Hz",
                    candidate.sample_rate,
                    actual_rate
                );
            }
            candidate.sample_rate = actual_rate;
            hw.set_channels(candidate.channels as u32)?;
            hw.set_period_size_near(Frames(512), ValueOr::Nearest)?;
            hw.set_buffer_size_near(Frames(2048))?;
            pcm.hw_params(&hw)?;
            Ok(())
        })();

        match result {
            Ok(()) => {
                selected = Some(candidate);
                break;
            }
            Err(error) => last_error = Some(error),
        }
    }

    let selected = selected.ok_or_else(|| {
        anyhow!(
            "ALSA hardware rejected the requested format{}",
            last_error
                .map(|error| format!(": {error}"))
                .unwrap_or_default()
        )
    })?;

    pcm.prepare()
        .context("Could not prepare the ALSA hardware stream")?;
    let actual_channels = pcm.hw_params_current().and_then(|hw| hw.get_channels())? as u16;
    if strict
        && params
            .desired
            .map(|source| source.channels != actual_channels)
            .unwrap_or(false)
    {
        bail!(
            "ALSA hardware opened {} channels instead of the requested {}",
            actual_channels,
            params.desired.unwrap().channels
        );
    }

    let wire_format = selected.wire;
    let label = format!(
        "{} Hz / {} ch / {}",
        selected.sample_rate, actual_channels, wire_format
    );
    let bit_perfect_active = params.mode == PlaybackOutputMode::BitPerfect;
    let status = Arc::new(Mutex::new(NativeOutputStatus {
        backend: NativeBackend::Alsa,
        device_id: Some(device_id.clone()),
        requested_format,
        wire_format: Some(label),
        exclusive_requested: true,
        exclusive_reserved: true,
        stream_initialized: true,
        bit_perfect_active: false,
        error: None,
    }));

    let _ = ready_tx.send(Ok(ReadyOutput {
        status: status.clone(),
        config: OutputConfig {
            sample_rate: selected.sample_rate,
            channels: actual_channels,
            format: wire_format,
        },
        device_id: device_id.clone(),
    }));

    let mut renderer = PcmRenderer::new(
        params.audio_rx,
        actual_channels as usize,
        true,
        params.volume,
        params.playing.clone(),
        params.flush_epoch.clone(),
        params.visualizer,
    );
    let shared_state = params.shared_state;

    let io = match wire_format {
        WireFormat::F32 => AlsaIo::F32(pcm.io_f32()?),
        WireFormat::I16 => AlsaIo::I16(pcm.io_i16()?),
        WireFormat::I32 | WireFormat::I24In32 => AlsaIo::I32(pcm.io_i32()?),
        WireFormat::I24 => AlsaIo::Bytes(pcm.io_bytes()),
    };

    let period = 512usize;
    let mut samples = vec![0.0f32; period * actual_channels as usize];
    let mut bytes = vec![0u8; period * actual_channels as usize * bytes_per_sample(wire_format)];
    let mut first_write = true;

    while !stop.load(Ordering::Relaxed) {
        renderer.render(&mut samples);
        write_native_samples(&samples, wire_format, &mut bytes);

        let write = (|| -> Result<usize> {
            match &io {
                AlsaIo::F32(io) => Ok(io.writei(&samples)?),
                AlsaIo::I16(io) => {
                    let mut pcm_samples = vec![0i16; samples.len()];
                    for (sample, output) in samples.iter().zip(pcm_samples.iter_mut()) {
                        *output = (sample.clamp(-1.0, 1.0) * 32767.0).round() as i16;
                    }
                    Ok(io.writei(&pcm_samples)?)
                }
                AlsaIo::I32(io) => {
                    let mut pcm_samples = vec![0i32; samples.len()];
                    // SAFETY: `bytes` contains one 32-bit container per sample
                    // and `pcm_samples` has exactly that many i32 slots.
                    unsafe {
                        std::ptr::copy_nonoverlapping(
                            bytes.as_ptr(),
                            pcm_samples.as_mut_ptr().cast::<u8>(),
                            bytes.len(),
                        );
                    }
                    Ok(io.writei(&pcm_samples)?)
                }
                AlsaIo::Bytes(io) => Ok(io.writei(&bytes)?),
            }
        })();

        let written = match write {
            Ok(written) => written,
            Err(error) => {
                report_native_error(
                    &status,
                    &shared_state,
                    &format!("ALSA write error: {error}"),
                );
                break;
            }
        };

        if first_write {
            first_write = false;
            update_status(&status, |status| {
                status.bit_perfect_active = bit_perfect_active
            });
        }
        if written < period {
            thread::sleep(Duration::from_millis(1));
        }
    }

    let _ = pcm.drop();
    Ok(())
}

fn bytes_per_sample(format: WireFormat) -> usize {
    match format {
        WireFormat::I16 => 2,
        WireFormat::I24 => 3,
        WireFormat::F32 | WireFormat::I24In32 | WireFormat::I32 => 4,
    }
}

fn build_candidates(desired: Option<SourceFormat>, strict: bool) -> Vec<Candidate> {
    let Some(source) = desired else {
        return vec![Candidate {
            format: Format::FloatLE,
            wire: WireFormat::F32,
            sample_rate: 48_000,
            channels: 2,
        }];
    };

    let rates = if strict {
        vec![source.sample_rate]
    } else {
        vec![source.sample_rate, 48_000, 44_100]
    };
    let channels = if strict {
        vec![source.channels]
    } else {
        vec![source.channels, 2]
    };

    let mut candidates = Vec::new();
    for rate in rates {
        for channel_count in channels.iter().copied() {
            match source.bits_per_sample {
                bits if bits <= 16 => {
                    candidates.push(Candidate {
                        format: Format::S16LE,
                        wire: WireFormat::I16,
                        sample_rate: rate,
                        channels: channel_count,
                    });
                    candidates.push(Candidate {
                        format: Format::FloatLE,
                        wire: WireFormat::F32,
                        sample_rate: rate,
                        channels: channel_count,
                    });
                }
                bits if bits <= 24 => {
                    candidates.push(Candidate {
                        format: Format::S243LE,
                        wire: WireFormat::I24,
                        sample_rate: rate,
                        channels: channel_count,
                    });
                    candidates.push(Candidate {
                        format: Format::FloatLE,
                        wire: WireFormat::F32,
                        sample_rate: rate,
                        channels: channel_count,
                    });
                    if !strict {
                        candidates.push(Candidate {
                            format: Format::S16LE,
                            wire: WireFormat::I16,
                            sample_rate: rate,
                            channels: channel_count,
                        });
                    }
                }
                _ => {
                    candidates.push(Candidate {
                        format: Format::S32LE,
                        wire: WireFormat::I32,
                        sample_rate: rate,
                        channels: channel_count,
                    });
                    candidates.push(Candidate {
                        format: Format::FloatLE,
                        wire: WireFormat::F32,
                        sample_rate: rate,
                        channels: channel_count,
                    });
                }
            }
        }
    }
    candidates
}

fn resolve_device(id: Option<&str>) -> Result<String> {
    let Some(id) = id else {
        bail!(
            "Exclusive playback requires a direct ALSA hardware device (for example hw:0,0), not the shared default route"
        );
    };

    if id.starts_with("hw:") {
        return Ok(id.to_string());
    }

    // CPAL names often look like "default:CARD=USB". Map the card name to a
    // direct hardware device; shared and conversion plugin routes are rejected.
    if let Some(card) = id
        .split("CARD=")
        .nth(1)
        .and_then(|rest| rest.split(',').next())
    {
        return Ok(format!("hw:CARD={card},DEV=0"));
    }

    bail!("Exclusive playback requires an ALSA hw: device; current selection is {id}")
}
