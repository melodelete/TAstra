//! Output sinks for the three TAstra playback paths.
//!
//! Standard playback keeps CPAL's shared stream. Exclusive and bit-perfect
//! playback acquire real platform ownership (CoreAudio hog mode, WASAPI
//! exclusive mode, or direct ALSA hardware output) before samples are written.

use std::fmt;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
#[cfg(any(windows, target_os = "linux"))]
use std::thread::JoinHandle;

use anyhow::{Context, Result, anyhow};
use cpal::{
    Device, FromSample, Sample, SampleFormat, SizedSample, Stream, StreamConfig,
    traits::{DeviceTrait, HostTrait, StreamTrait},
};
use crossbeam_channel::Receiver;
use serde::{Deserialize, Serialize};

use super::channel::ChannelMapper;
use super::dsp::VisualizerEngine;
use super::state::{PlaybackOutputMode, SharedAudioState};

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows;

pub type AudioChunk = Vec<f32>;
pub type SharedVolume = Arc<Mutex<f32>>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NativeBackend {
    Cpal,
    CoreAudio,
    Wasapi,
    Alsa,
}

impl fmt::Display for NativeBackend {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Cpal => write!(f, "CPAL shared"),
            Self::CoreAudio => write!(f, "CoreAudio HAL"),
            Self::Wasapi => write!(f, "WASAPI Exclusive"),
            Self::Alsa => write!(f, "ALSA hw"),
        }
    }
}

/// TAstra-style native status: a request is not the same as a verified result.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NativeOutputStatus {
    pub backend: NativeBackend,
    pub device_id: Option<String>,
    pub requested_format: Option<String>,
    pub wire_format: Option<String>,
    pub exclusive_requested: bool,
    pub exclusive_reserved: bool,
    pub stream_initialized: bool,
    pub bit_perfect_active: bool,
    pub error: Option<String>,
}

impl Default for NativeOutputStatus {
    fn default() -> Self {
        Self {
            backend: NativeBackend::Cpal,
            device_id: None,
            requested_format: None,
            wire_format: None,
            exclusive_requested: false,
            exclusive_reserved: false,
            stream_initialized: false,
            bit_perfect_active: false,
            error: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WireFormat {
    F32,
    I16,
    I24,
    I24In32,
    I32,
}

impl WireFormat {
    fn label(self) -> &'static str {
        match self {
            Self::F32 => "F32",
            Self::I16 => "I16",
            Self::I24 => "I24",
            Self::I24In32 => "I24-in-32",
            Self::I32 => "I32",
        }
    }
}

impl fmt::Display for WireFormat {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.label())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OutputConfig {
    pub sample_rate: u32,
    pub channels: u16,
    pub format: WireFormat,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SourceFormat {
    pub sample_rate: u32,
    pub channels: u16,
    pub bits_per_sample: u16,
}

impl SourceFormat {
    pub fn label(&self) -> String {
        format!(
            "{} Hz / {} ch / {}-bit",
            self.sample_rate, self.channels, self.bits_per_sample
        )
    }
}

pub struct OutputParams {
    pub mode: PlaybackOutputMode,
    pub device_id: Option<String>,
    pub desired: Option<SourceFormat>,
    /// Bit-perfect must never fall back to another format. Exclusive DSP may.
    pub strict_format: bool,
    pub audio_rx: Receiver<AudioChunk>,
    pub volume: SharedVolume,
    pub playing: Arc<AtomicBool>,
    pub flush_epoch: Arc<AtomicU64>,
    pub visualizer: Arc<VisualizerEngine>,
    #[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
    pub shared_state: SharedAudioState,
}

pub struct OutputHandle {
    pub sink: OutputSink,
    pub status: Arc<Mutex<NativeOutputStatus>>,
    pub config: OutputConfig,
    pub device_id: String,
}

pub struct SharedOutput {
    pub stream: Option<Stream>,
    pub release_ownership: Option<Box<dyn FnOnce() + Send>>,
}

impl Drop for SharedOutput {
    fn drop(&mut self) {
        // Stop the IO proc before giving up hog mode. `Drop::drop` runs before
        // fields are dropped, so this has to be explicit.
        drop(self.stream.take());
        if let Some(release) = self.release_ownership.take() {
            release();
        }
    }
}

#[cfg(any(windows, target_os = "linux"))]
pub struct NativeThreadOutput {
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

#[cfg(any(windows, target_os = "linux"))]
impl Drop for NativeThreadOutput {
    fn drop(&mut self) {
        self.stop.store(true, std::sync::atomic::Ordering::Relaxed);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

pub enum OutputSink {
    #[allow(dead_code)]
    Shared(SharedOutput),
    #[cfg(windows)]
    Wasapi(NativeThreadOutput),
    #[cfg(target_os = "linux")]
    Alsa(NativeThreadOutput),
}

pub fn open_output(params: OutputParams) -> Result<OutputHandle> {
    if params.mode == PlaybackOutputMode::Standard {
        open_shared(params)
    } else {
        open_native(params)
    }
}

fn open_shared(params: OutputParams) -> Result<OutputHandle> {
    let device = select_cpal_device(params.device_id.as_deref())?;
    let device_id = device.name().context("Could not read output device name")?;
    let selection = select_cpal_config(&device, params.desired, false)?;
    let sample_rate = selection.config.sample_rate.0;
    let channels = selection.channels;
    let sample_format = selection.sample_format;
    let config: StreamConfig = selection.config;

    let renderer = PcmRenderer::new(
        params.audio_rx,
        channels as usize,
        params.mode,
        params.volume,
        params.playing.clone(),
        params.flush_epoch.clone(),
        params.visualizer,
    );
    let stream = build_cpal_stream_for_format(&device, &config, sample_format, renderer)?;

    let status = Arc::new(Mutex::new(NativeOutputStatus {
        backend: NativeBackend::Cpal,
        device_id: Some(device_id.clone()),
        requested_format: params.desired.map(|d| d.label()),
        wire_format: Some(format!(
            "{} Hz / {} ch / {}",
            sample_rate,
            channels,
            cpal_format_label(sample_format)
        )),
        exclusive_requested: false,
        exclusive_reserved: false,
        stream_initialized: true,
        bit_perfect_active: false,
        error: None,
    }));

    Ok(OutputHandle {
        sink: OutputSink::Shared(SharedOutput {
            stream: Some(stream),
            release_ownership: None,
        }),
        status,
        config: OutputConfig {
            sample_rate,
            channels,
            format: wire_format_from_cpal(sample_format)?,
        },
        device_id,
    })
}

fn open_native(params: OutputParams) -> Result<OutputHandle> {
    #[cfg(target_os = "macos")]
    return macos::open(params);

    #[cfg(windows)]
    return windows::open(params);

    #[cfg(target_os = "linux")]
    return linux::open(params);

    #[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
    {
        let _ = params;
        Err(anyhow!(
            "Exclusive output is not implemented on this platform"
        ))
    }
}

fn select_cpal_device(device_id: Option<&str>) -> Result<Device> {
    let host = cpal::default_host();
    if let Some(id) = device_id {
        host.output_devices()?
            .find(|device| device.name().map(|name| name == id).unwrap_or(false))
            .ok_or_else(|| anyhow!("Output device not found: {}", id))
    } else {
        host.default_output_device()
            .ok_or_else(|| anyhow!("No default output device found"))
    }
}

/// Select the closest device channel count for a multichannel source at the
/// source sample rate. Exact matches win; otherwise a wider layout is preferred
/// over dropping surround channels. `None` means the device only has mono.
pub(crate) fn best_output_channels(
    device_id: Option<&str>,
    source_channels: u16,
    sample_rate: u32,
) -> Result<Option<u16>> {
    let device = select_cpal_device(device_id)?;
    let mut channels: Vec<u16> = device
        .supported_output_configs()?
        .filter(|config| {
            config.channels() >= 2
                && config.min_sample_rate().0 <= sample_rate
                && sample_rate <= config.max_sample_rate().0
        })
        .map(|config| config.channels())
        .collect();
    channels.sort_unstable();
    channels.dedup();

    Ok(closest_channels(&channels, source_channels))
}

/// Exact match first, then the nearest wider layout, then the nearest narrower
/// layout. Kept separate from device enumeration so the policy is testable.
fn closest_channels(channels: &[u16], source_channels: u16) -> Option<u16> {
    channels.iter().copied().min_by_key(|channels| {
        (
            channels.abs_diff(source_channels),
            u8::from(*channels < source_channels),
        )
    })
}

/// Widest surround layout available at this rate. Used by stereo upmix so a
/// 5.1/7.1 device is promoted instead of staying on its stereo default.
pub(crate) fn widest_output_channels(
    device_id: Option<&str>,
    sample_rate: u32,
) -> Result<Option<u16>> {
    let device = select_cpal_device(device_id)?;
    Ok(device
        .supported_output_configs()?
        .filter(|config| {
            config.min_sample_rate().0 <= sample_rate && sample_rate <= config.max_sample_rate().0
        })
        .map(|config| config.channels())
        .filter(|channels| *channels > 2)
        .max())
}

pub(crate) struct CpalConfigSelection {
    pub config: StreamConfig,
    pub channels: u16,
    pub sample_format: SampleFormat,
}

/// CPAL is used on macOS after CoreAudio hog mode is acquired. The same
/// lossless-source checks as the old bit-perfect path apply before opening.
pub(crate) fn select_cpal_config(
    device: &Device,
    desired: Option<SourceFormat>,
    strict: bool,
) -> Result<CpalConfigSelection> {
    let supported_config = match desired {
        Some(source) if strict || source.channels > 2 || source.bits_per_sample <= 24 => {
            let candidates: Vec<_> = device
                .supported_output_configs()?
                .filter(|config| {
                    config.channels() == source.channels
                        && config.min_sample_rate().0 <= source.sample_rate
                        && source.sample_rate <= config.max_sample_rate().0
                        // The processed paths convert to the device wire format;
                        // only bit-perfect needs the filter to be lossless.
                        && (!strict
                            || sample_format_can_carry_source(
                                source.bits_per_sample,
                                config.sample_format(),
                            ))
                })
                .collect();

            let preferred = preferred_sample_formats(source.bits_per_sample)
                .iter()
                .find_map(|format| {
                    candidates
                        .iter()
                        .find(|config| config.sample_format() == *format)
                })
                .or_else(|| candidates.first());

            match preferred {
                Some(config) => config
                    .clone()
                    .with_sample_rate(cpal::SampleRate(source.sample_rate)),
                None if strict => {
                    return Err(anyhow!(
                        "Exclusive bit-perfect playback needs a lossless {} Hz / {} ch / {}-bit wire format, but this device does not offer one",
                        source.sample_rate,
                        source.channels,
                        source.bits_per_sample
                    ));
                }
                None => device.default_output_config()?,
            }
        }
        _ => device.default_output_config()?,
    };

    let sample_rate = supported_config.sample_rate().0;
    let channels = supported_config.channels();
    let sample_format = supported_config.sample_format();

    if let Some(source) = desired {
        if strict
            && (sample_rate != source.sample_rate
                || channels != source.channels
                || !sample_format_can_carry_source(source.bits_per_sample, sample_format))
        {
            return Err(anyhow!(
                "Exclusive bit-perfect playback could not open a lossless {} Hz / {} ch / {}-bit wire format; device selected {} Hz / {} ch / {}",
                source.sample_rate,
                source.channels,
                source.bits_per_sample,
                sample_rate,
                channels,
                cpal_format_label(sample_format)
            ));
        }
    }

    Ok(CpalConfigSelection {
        config: supported_config.into(),
        channels,
        sample_format,
    })
}

fn sample_format_can_carry_source(bits_per_sample: u16, format: SampleFormat) -> bool {
    match format {
        SampleFormat::I16 => bits_per_sample <= 16,
        SampleFormat::I32 | SampleFormat::F32 => bits_per_sample <= 24,
        _ => false,
    }
}

fn preferred_sample_formats(bits_per_sample: u16) -> &'static [SampleFormat] {
    if bits_per_sample <= 16 {
        &[SampleFormat::F32, SampleFormat::I16, SampleFormat::I32]
    } else if bits_per_sample <= 24 {
        &[SampleFormat::F32, SampleFormat::I32]
    } else {
        &[]
    }
}

fn cpal_format_label(format: SampleFormat) -> &'static str {
    match format {
        SampleFormat::I16 => "I16",
        SampleFormat::U16 => "U16",
        SampleFormat::I32 => "I32",
        SampleFormat::U32 => "U32",
        SampleFormat::F32 => "F32",
        SampleFormat::I64 => "I64",
        SampleFormat::U64 => "U64",
        _ => "unknown",
    }
}

fn wire_format_from_cpal(format: SampleFormat) -> Result<WireFormat> {
    match format {
        SampleFormat::F32 => Ok(WireFormat::F32),
        SampleFormat::I16 => Ok(WireFormat::I16),
        SampleFormat::I32 => Ok(WireFormat::I32),
        _ => Err(anyhow!(
            "Unsupported output sample format: {}",
            cpal_format_label(format)
        )),
    }
}

fn build_cpal_stream<T>(
    device: &Device,
    config: &StreamConfig,
    sample_format: SampleFormat,
    renderer: PcmRenderer,
) -> Result<Stream>
where
    T: Sample + SizedSample + FromSample<f32> + Send + 'static,
{
    let _ = sample_format;
    let channels = config.channels as usize;
    let renderer = Arc::new(Mutex::new(renderer));
    let error_fn = |error| eprintln!("[CPAL ERROR] Audio stream error: {:?}", error);
    let mut scratch = vec![0.0f32; 8192];

    let stream = device.build_output_stream(
        config,
        move |data: &mut [T], _: &cpal::OutputCallbackInfo| {
            let needed = (data.len() / channels) * channels;
            if scratch.len() < needed {
                scratch.resize(needed, 0.0);
            }
            renderer.lock().unwrap().render(&mut scratch[..needed]);
            for (output, sample) in data.iter_mut().zip(scratch.iter().copied()) {
                *output = T::from_sample_(sample);
            }
        },
        error_fn,
        None,
    )?;
    stream.play()?;
    Ok(stream)
}

pub(crate) fn build_cpal_stream_for_format(
    device: &Device,
    config: &StreamConfig,
    sample_format: SampleFormat,
    renderer: PcmRenderer,
) -> Result<Stream> {
    match sample_format {
        SampleFormat::F32 => build_cpal_stream::<f32>(device, config, sample_format, renderer),
        SampleFormat::I16 => build_cpal_stream::<i16>(device, config, sample_format, renderer),
        SampleFormat::U16 => build_cpal_stream::<u16>(device, config, sample_format, renderer),
        SampleFormat::I32 => build_cpal_stream::<i32>(device, config, sample_format, renderer),
        SampleFormat::I64 => build_cpal_stream::<i64>(device, config, sample_format, renderer),
        SampleFormat::U32 => build_cpal_stream::<u32>(device, config, sample_format, renderer),
        SampleFormat::U64 => build_cpal_stream::<u64>(device, config, sample_format, renderer),
        other => Err(anyhow!(
            "Unsupported output sample format: {}",
            cpal_format_label(other)
        )),
    }
}

/// Shared PCM renderer used by CPAL, WASAPI, and ALSA sinks. It converts the
/// decoder's chunk stream into callback-sized buffers and taps pre-volume f32
/// PCM for the analyser so visualizers do not change with the volume slider.
pub struct PcmRenderer {
    rx: Receiver<AudioChunk>,
    ring: Vec<f32>,
    channels: usize,
    mode: PlaybackOutputMode,
    volume: SharedVolume,
    playing: Arc<AtomicBool>,
    flush_epoch: Arc<AtomicU64>,
    last_epoch: u64,
    visualizer: Arc<VisualizerEngine>,
    visualizer_mapper: Option<ChannelMapper>,
    visualizer_scratch: Vec<f32>,
}

impl PcmRenderer {
    pub fn new(
        rx: Receiver<AudioChunk>,
        channels: usize,
        mode: PlaybackOutputMode,
        volume: SharedVolume,
        playing: Arc<AtomicBool>,
        flush_epoch: Arc<AtomicU64>,
        visualizer: Arc<VisualizerEngine>,
    ) -> Self {
        let channels = channels.max(1);
        Self {
            rx,
            ring: Vec::with_capacity(8192),
            channels,
            mode,
            volume,
            playing,
            flush_epoch,
            last_epoch: 0,
            visualizer,
            visualizer_mapper: (channels != 2).then(|| ChannelMapper::new(channels, 2)),
            visualizer_scratch: Vec::new(),
        }
    }

    fn tap_visualizer(&mut self, samples: &[f32]) {
        self.visualizer_scratch.clear();
        if let Some(mapper) = self.visualizer_mapper.as_ref() {
            let frames = samples.len() / self.channels;
            let needed = frames * 2;
            self.visualizer_scratch.resize(needed, 0.0);
            mapper.map_interleaved(samples, &mut self.visualizer_scratch[..needed]);
            if self.mode == PlaybackOutputMode::Exclusive {
                compensate_visualizer_volume(&mut self.visualizer_scratch[..needed], &self.volume);
            }
            self.visualizer
                .push_samples(&self.visualizer_scratch[..needed]);
        } else if self.mode == PlaybackOutputMode::Exclusive {
            self.visualizer_scratch.extend_from_slice(samples);
            compensate_visualizer_volume(&mut self.visualizer_scratch, &self.volume);
            self.visualizer.push_samples(&self.visualizer_scratch);
        } else {
            self.visualizer.push_samples(samples);
        }
    }

    fn flush(&mut self) {
        self.ring.clear();
        while self.rx.try_recv().is_ok() {}
    }

    pub fn render(&mut self, out: &mut [f32]) {
        let needed = (out.len() / self.channels) * self.channels;
        if needed == 0 {
            return;
        }

        let epoch = self.flush_epoch.load(Ordering::Acquire);
        if epoch != self.last_epoch {
            self.last_epoch = epoch;
            self.flush();
        }

        if !self.playing.load(Ordering::Acquire) {
            self.flush();
            out[..needed].fill(0.0);
            self.tap_visualizer(&out[..needed]);
            return;
        }

        while self.ring.len() < needed {
            match self.rx.try_recv() {
                Ok(chunk) => self.ring.extend(chunk),
                Err(_) => break,
            }
        }

        let available = self.ring.len().min(needed);
        if available > 0 {
            out[..available].copy_from_slice(&self.ring[..available]);
            self.ring.drain(..available);
        }
        if available < needed {
            out[available..needed].fill(0.0);
        }

        // Tap before app volume so the analyser always sees 100% level.
        self.tap_visualizer(&out[..needed]);

        if self.mode != PlaybackOutputMode::Standard {
            return;
        }
        let volume = *self.volume.lock().unwrap();
        for sample in &mut out[..needed] {
            *sample *= volume;
        }
    }
}

fn compensate_visualizer_volume(samples: &mut [f32], volume: &SharedVolume) {
    let volume = *volume.lock().unwrap();
    if volume <= 0.0001 {
        return;
    }
    let gain = 1.0 / volume;
    for sample in samples {
        *sample = (*sample * gain).clamp(-1.0, 1.0);
    }
}

#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
pub(crate) fn write_native_samples(samples: &[f32], format: WireFormat, bytes: &mut [u8]) {
    let sample_size = match format {
        WireFormat::I16 => 2,
        WireFormat::I24 => 3,
        WireFormat::F32 | WireFormat::I24In32 | WireFormat::I32 => 4,
    };
    for (sample, chunk) in samples.iter().zip(bytes.chunks_exact_mut(sample_size)) {
        let value = sample.clamp(-1.0, 1.0);
        match format {
            WireFormat::F32 => chunk.copy_from_slice(&value.to_ne_bytes()),
            WireFormat::I16 => {
                let pcm = (value * 32767.0).round() as i16;
                chunk.copy_from_slice(&pcm.to_ne_bytes());
            }
            WireFormat::I24 => {
                let pcm = (value * 8388607.0).round() as i32;
                let bytes = pcm.to_ne_bytes();
                chunk.copy_from_slice(&bytes[..3]);
            }
            WireFormat::I24In32 => {
                let pcm = ((value * 8388607.0).round() as i32) << 8;
                chunk.copy_from_slice(&pcm.to_ne_bytes());
            }
            WireFormat::I32 => {
                let pcm = (value * 2147483647.0).round() as i32;
                chunk.copy_from_slice(&pcm.to_ne_bytes());
            }
        }
    }
}

pub(crate) fn update_status<F>(status: &Arc<Mutex<NativeOutputStatus>>, update: F)
where
    F: FnOnce(&mut NativeOutputStatus),
{
    let mut status = status.lock().unwrap();
    update(&mut status);
}

#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
pub(crate) fn report_native_error(
    status: &Arc<Mutex<NativeOutputStatus>>,
    shared_state: &SharedAudioState,
    error: &str,
) {
    update_status(status, |s| {
        s.error = Some(error.to_string());
        s.bit_perfect_active = false;
    });
    shared_state.emit_event(super::state::PlaybackEvent::Error(error.to_string()));
}

#[cfg(test)]
mod tests {
    use super::{SharedVolume, closest_channels, compensate_visualizer_volume};
    use std::sync::{Arc, Mutex};

    #[test]
    fn closest_channel_count_prefers_exact_then_wider_then_narrower() {
        assert_eq!(closest_channels(&[2, 6, 8], 6), Some(6));
        assert_eq!(closest_channels(&[2, 8], 6), Some(8));
        assert_eq!(closest_channels(&[2, 6], 8), Some(6));
    }

    #[test]
    fn visualizer_volume_compensation_restores_full_scale() {
        let volume: SharedVolume = Arc::new(Mutex::new(0.25));
        let mut samples = vec![0.25, -0.25, 0.125, -0.125];
        compensate_visualizer_volume(&mut samples, &volume);
        assert_eq!(samples, vec![1.0, -1.0, 0.5, -0.5]);
    }

    #[test]
    fn visualizer_volume_compensation_ignores_silence() {
        let volume: SharedVolume = Arc::new(Mutex::new(0.0));
        let mut samples = vec![0.0, 0.0];
        compensate_visualizer_volume(&mut samples, &volume);
        assert_eq!(samples, vec![0.0, 0.0]);
    }
}
