use std::collections::VecDeque;
use std::fs::File;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use anyhow::{anyhow, Context, Result};
use cpal::traits::{DeviceTrait, HostTrait};
use crossbeam_channel::{bounded, Receiver, RecvTimeoutError, Sender, TryRecvError};
use rubato::{Resampler, SincFixedIn, SincInterpolationParameters, SincInterpolationType, WindowFunction};
use symphonia::core::audio::{Audio, GenericAudioBufferRef};
use symphonia::core::codecs::audio::{AudioCodecParameters, AudioDecoderOptions};
use symphonia::core::formats::{FormatOptions, FormatReader, SeekMode, SeekTo, Track, probe::Hint};
use symphonia::core::io::{MediaSourceStream, MediaSourceStreamOptions};
use symphonia::core::meta::{MetadataOptions, StandardTag};
use symphonia::core::units::Time;
use symphonia::default::{get_codecs, get_probe};

use crate::audio::channel::ChannelMapper;
use crate::audio::dsp::eq::BiquadFilter;
use crate::audio::dsp::spatial::SpatialProcessor;
use crate::audio::dsp::VisualizerEngine;
use crate::audio::output::{
    open_output, AudioChunk, NativeOutputStatus, OutputParams, OutputSink, SharedVolume,
    SourceFormat,
};
use crate::audio::state::{
    AudioEngineConfig, CrossfadeTrack, DecoderCommand, EqFilterType, NativeDspSettings,
    NativeNormalizationSettings, NativeSpatialSettings, NormalizationMode, OutputDevice,
    PlaybackEvent, PlaybackOutputMode, SharedAudioState,
};
use crate::tags::ReplayGain;

const CHUNK_SIZE: usize = 1024; // Frames per callback
const CHANNEL_BUFFER_SIZE: usize = 16; // Keep pause/seek latency low (~0.3s at 48kHz)

// Debug logging macro - only logs in debug builds
macro_rules! debug_log {
    ($($arg:tt)*) => {
        #[cfg(debug_assertions)]
        eprintln!($($arg)*);
    };
}

/// Read the container's advertised duration instead of decoding the whole
/// track. Decoding every packet just to measure duration blocks the command
/// thread for seconds on long files and starves the output visualizer tap.
fn track_duration_seconds(track: &Track, params: &AudioCodecParameters) -> f64 {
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
struct TrackMetadata {
    title: Option<String>,
    artist: Option<String>,
    album: Option<String>,
}

/// Read the container's embedded title/artist/album tags for the player bar.
fn read_track_metadata(format: &mut dyn FormatReader) -> TrackMetadata {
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
fn seek_format_to(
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

/// Decoder thread handle for communication
pub struct DecoderThread {
    command_tx: Sender<DecoderCommand>,
    visualizer: Arc<VisualizerEngine>,
    _thread_handle: thread::JoinHandle<()>,
}

impl DecoderThread {
    pub fn new(
        config: AudioEngineConfig,
        shared_state: SharedAudioState,
    ) -> Result<Self> {
        Self::new_inner(config, shared_state, false, None, None)
    }

    /// A crossfade source decodes into a side channel. It does not own an
    /// output device and reuses the main decoder's visualizer engine.
    pub fn new_source(
        config: AudioEngineConfig,
        shared_state: SharedAudioState,
        visualizer: Arc<VisualizerEngine>,
        audio_tx: Sender<AudioChunk>,
    ) -> Result<Self> {
        Self::new_inner(config, shared_state, true, Some(visualizer), Some(audio_tx))
    }

    fn new_inner(
        config: AudioEngineConfig,
        shared_state: SharedAudioState,
        source_mode: bool,
        visualizer: Option<Arc<VisualizerEngine>>,
        source_tx: Option<Sender<AudioChunk>>,
    ) -> Result<Self> {
        let (cmd_tx, cmd_rx) = bounded(32);
        let visualizer = visualizer.unwrap_or_else(|| Arc::new(VisualizerEngine::new(shared_state.clone())));
        if !source_mode {
            visualizer.clone().spawn();
        }

        let decoder_visualizer = visualizer.clone();
        let thread_handle = thread::spawn(move || {
            let mut decoder = AudioDecoder::new(
                config,
                shared_state,
                decoder_visualizer,
                source_mode,
                source_tx,
            );
            decoder.run(cmd_rx);
        });

        Ok(Self {
            command_tx: cmd_tx,
            visualizer,
            _thread_handle: thread_handle,
        })
    }

    pub fn send_command(&self, cmd: DecoderCommand) -> Result<()> {
        self.command_tx.send(cmd).map_err(|e| anyhow!("Decoder thread disconnected: {}", e))
    }

    pub fn visualizer(&self) -> &Arc<VisualizerEngine> {
        &self.visualizer
    }
}

/// A small native DSP chain used by the Exclusive • DSP playback path.
/// It runs on decoded PCM before the samples are handed to the device.
struct NativeDspProcessor {
    settings: NativeDspSettings,
    filters: Vec<Vec<BiquadFilter>>,
    spatial: SpatialProcessor,
    built_rate: u32,
    built_channels: u16,
    dirty: bool,
}

impl NativeDspProcessor {
    fn new() -> Self {
        Self {
            settings: NativeDspSettings::default(),
            filters: Vec::new(),
            spatial: SpatialProcessor::new(),
            built_rate: 0,
            built_channels: 0,
            dirty: true,
        }
    }

    fn set_settings(&mut self, settings: NativeDspSettings) {
        if !settings.spatial.enabled {
            self.spatial.reset();
        }
        self.settings = settings;
        self.dirty = true;
    }

    fn ensure_filters(&mut self, sample_rate: u32, channels: usize) {
        if !self.dirty
            && self.built_rate == sample_rate
            && self.built_channels == channels as u16
        {
            return;
        }

        let rate = sample_rate.max(1) as f32;
        self.filters = (0..channels)
            .map(|_| {
                self.settings
                    .bands
                    .iter()
                    .filter(|band| band.enabled)
                    .map(|band| {
                        let mut filter = BiquadFilter::new();
                        match band.filter_type {
                            EqFilterType::Peaking => {
                                filter.set_peaking(band.frequency, rate, band.gain_db, band.q)
                            }
                            EqFilterType::LowShelf => {
                                filter.set_low_shelf(band.frequency, rate, band.gain_db, band.q)
                            }
                            EqFilterType::HighShelf => {
                                filter.set_high_shelf(band.frequency, rate, band.gain_db, band.q)
                            }
                            EqFilterType::HighPass => filter.set_high_pass(band.frequency, rate, band.q),
                            EqFilterType::LowPass => filter.set_low_pass(band.frequency, rate, band.q),
                        }
                        filter
                    })
                    .collect()
            })
            .collect();
        self.built_rate = sample_rate;
        self.built_channels = channels as u16;
        self.dirty = false;
    }

    fn process(
        &mut self,
        chunk: &mut [f32],
        channels: usize,
        sample_rate: u32,
        volume: f32,
        apply_volume: bool,
        apply_exclusive_dsp: bool,
    ) {
        if chunk.is_empty() || channels == 0 {
            return;
        }
        // Standard playback is untouched unless EQ or spatial processing is
        // enabled. Exclusive DSP keeps its existing preamp/limiter behavior.
        let spatial_enabled = self.settings.spatial.enabled;
        if !self.settings.eq_enabled && !spatial_enabled && !apply_exclusive_dsp {
            return;
        }

        self.ensure_filters(sample_rate, channels);
        let preamp_gain = 10.0_f32.powf(self.settings.preamp_db.clamp(-12.0, 12.0) / 20.0);
        let volume_gain = if apply_volume { volume.clamp(0.0, 1.0) } else { 1.0 };
        let gain = volume_gain * preamp_gain;
        let eq_enabled = self.settings.eq_enabled;
        let limiter_enabled = self.settings.limiter_enabled;

        for frame in chunk.chunks_exact_mut(channels) {
            for (channel, sample) in frame.iter_mut().enumerate() {
                let mut value = *sample * gain;
                if eq_enabled {
                    if let Some(filters) = self.filters.get_mut(channel) {
                        for filter in filters.iter_mut() {
                            value = filter.process(value);
                        }
                    }
                }
                *sample = value;
            }
            if spatial_enabled {
                self.spatial
                    .process_frame(frame, sample_rate, &self.settings.spatial);
            }
            for sample in frame.iter_mut() {
                if limiter_enabled {
                    *sample = soft_limit(*sample);
                }
                *sample = sample.clamp(-1.0, 1.0);
            }
        }
    }
}

/// Soft-knee ceiling approximating TAstra's native safety limiter.
fn soft_limit(value: f32) -> f32 {
    let ceiling = 0.891; // -1 dBFS
    let magnitude = value.abs();
    if magnitude <= ceiling {
        return value;
    }
    let excess = ((magnitude - ceiling) / (1.0 - ceiling)).min(4.0);
    let limited = ceiling + (1.0 - ceiling) * excess.tanh();
    if value.is_sign_negative() { -limited } else { limited }
}

/// Convert ReplayGain metadata into a linear gain. Peak tags cap the gain so
/// normalization cannot clip; without a peak, only attenuation is applied.
fn replay_gain_linear(gain: ReplayGain, mode: NormalizationMode) -> f32 {
    let Some(gain_db) = gain.gain_db(mode == NormalizationMode::Album) else {
        return 1.0;
    };
    let gain_db = gain_db.clamp(-24.0, 24.0);
    let mut linear = 10.0_f32.powf(gain_db / 20.0);
    match gain
        .peak(mode == NormalizationMode::Album)
        .filter(|peak| peak.is_finite() && *peak > 0.0)
    {
        Some(peak) => linear = linear.min(1.0 / peak),
        None if linear > 1.0 => linear = 1.0,
        None => {}
    }
    linear.clamp(0.0, 16.0)
}

/// Frame-aligned equal-power overlap between two decoded sources. The first
/// overlap is mixed into the outgoing decoder's PCM before DSP; after that, the
/// same mixer forwards the current source while mixing in each next one.
struct CrossfadeMixer {
    current_rx: Receiver<AudioChunk>,
    next_rx: Option<Receiver<AudioChunk>>,
    duration_frames: u32,
    channels: usize,
    fade_frames: u32,
    position_frames: u64,
    current_pending: VecDeque<f32>,
    next_pending: VecDeque<f32>,
    current_done: bool,
    next_done: bool,
    /// The current source has reached full gain after the first overlap.
    finished: bool,
}

impl CrossfadeMixer {
    fn new(current_rx: Receiver<AudioChunk>, duration_sec: f64, sample_rate: u32, channels: usize) -> Self {
        Self {
            current_rx,
            next_rx: None,
            duration_frames: ((duration_sec.max(0.0) * sample_rate as f64).round() as u32).max(1),
            channels: channels.max(1),
            fade_frames: 0,
            position_frames: 0,
            current_pending: VecDeque::new(),
            next_pending: VecDeque::new(),
            current_done: false,
            next_done: false,
            finished: false,
        }
    }

    fn gains(&self) -> (f32, f32) {
        let t = (self.fade_frames as f32 / self.duration_frames as f32).min(1.0);
        (
            (t * std::f32::consts::FRAC_PI_2).cos(),
            (t * std::f32::consts::FRAC_PI_2).sin(),
        )
    }

    fn top_up_try(
        rx: &Receiver<AudioChunk>,
        pending: &mut VecDeque<f32>,
        done: &mut bool,
        needed: usize,
    ) {
        while pending.len() < needed && !*done {
            match rx.try_recv() {
                Ok(chunk) => pending.extend(chunk),
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => *done = true,
            }
        }
    }

    fn top_up_wait(
        rx: &Receiver<AudioChunk>,
        pending: &mut VecDeque<f32>,
        done: &mut bool,
        needed: usize,
    ) {
        while pending.len() < needed && !*done {
            match rx.recv_timeout(Duration::from_millis(50)) {
                Ok(chunk) => pending.extend(chunk),
                Err(RecvTimeoutError::Timeout) => continue,
                Err(RecvTimeoutError::Disconnected) => *done = true,
            }
        }
    }

    /// Start fading a new incoming source in against the current source.
    fn start_next(&mut self, next_rx: Receiver<AudioChunk>, duration_sec: f64, sample_rate: u32) {
        debug_assert!(self.finished);
        self.next_rx = Some(next_rx);
        self.next_pending.clear();
        self.next_done = false;
        self.duration_frames =
            ((duration_sec.max(0.0) * sample_rate as f64).round() as u32).max(1);
        self.fade_frames = 0;
        self.position_frames = 0;
    }

    fn promote_next(&mut self) {
        if let Some(next_rx) = self.next_rx.take() {
            self.current_rx = next_rx;
            self.current_pending = std::mem::take(&mut self.next_pending);
            self.current_done = self.next_done;
            self.next_done = false;
            self.fade_frames = 0;
            self.finished = true;
        }
    }

    /// Mix the incoming source into the outgoing chunk. Returns true once the
    /// fade is complete and the outgoing decoder can stop decoding its own PCM.
    fn mix_outgoing(&mut self, chunk: &mut [f32]) -> bool {
        if self.finished {
            // Once the fade is over the outgoing source is silent; keep
            // forwarding incoming PCM until the decode loop exits.
            Self::top_up_try(
                &self.current_rx,
                &mut self.current_pending,
                &mut self.current_done,
                chunk.len(),
            );
            for sample in chunk.iter_mut() {
                *sample = self.current_pending.pop_front().unwrap_or(0.0);
            }
            self.position_frames += (chunk.len() / self.channels) as u64;
            return true;
        }
        let frames = chunk.len() / self.channels;
        if frames == 0 {
            return false;
        }
        Self::top_up_try(
            &self.current_rx,
            &mut self.current_pending,
            &mut self.current_done,
            chunk.len(),
        );

        for frame in 0..frames {
            let (out_gain, in_gain) = self.gains();
            for channel in 0..self.channels {
                let index = frame * self.channels + channel;
                let incoming = self.current_pending.pop_front().unwrap_or(0.0);
                chunk[index] = chunk[index] * out_gain + incoming * in_gain;
            }
            self.fade_frames += 1;
            self.position_frames += 1;
        }
        self.finished = self.fade_frames >= self.duration_frames;
        self.finished
    }

    /// Produce a chunk after the outgoing source has ended. The current source
    /// continues at its fade gain, or mixes against the next source if one has
    /// been prepared.
    fn forward(&mut self, max_frames: usize) -> Option<AudioChunk> {
        let wanted = max_frames * self.channels;
        Self::top_up_wait(
            &self.current_rx,
            &mut self.current_pending,
            &mut self.current_done,
            wanted,
        );
        if self.next_rx.is_some() {
            if let Some(next_rx) = self.next_rx.as_ref() {
                Self::top_up_wait(
                    next_rx,
                    &mut self.next_pending,
                    &mut self.next_done,
                    wanted,
                );
            }
        }

        let has_next = self.next_rx.is_some();
        let current_available = self.current_pending.len() / self.channels;
        let next_available = self.next_pending.len() / self.channels;
        let available = if has_next {
            current_available.max(next_available)
        } else {
            current_available
        };
        let frames = available.min(max_frames);
        if frames == 0 {
            return None;
        }

        let mut chunk = Vec::with_capacity(frames * self.channels);
        for _ in 0..frames {
            let has_next = self.next_rx.is_some();
            let (out_gain, in_gain) = if has_next {
                self.gains()
            } else if self.finished {
                (1.0, 0.0)
            } else {
                let (_, in_gain) = self.gains();
                (in_gain, 0.0)
            };
            for _ in 0..self.channels {
                let current = self.current_pending.pop_front().unwrap_or(0.0);
                let next = if has_next {
                    self.next_pending.pop_front().unwrap_or(0.0)
                } else {
                    0.0
                };
                chunk.push(current * out_gain + next * in_gain);
            }

            self.position_frames += 1;
            if has_next {
                self.fade_frames += 1;
                if self.fade_frames >= self.duration_frames {
                    self.promote_next();
                }
            } else if !self.finished {
                self.fade_frames += 1;
                if self.fade_frames >= self.duration_frames {
                    self.finished = true;
                }
            }
        }
        Some(chunk)
    }

    fn advance_position(&self, sample_rate: u32) -> f64 {
        self.position_frames as f64 / sample_rate.max(1) as f64
    }
}

/// Main audio decoder running on a dedicated thread
struct AudioDecoder {
    config: AudioEngineConfig,
    shared_state: SharedAudioState,
    visualizer: Arc<VisualizerEngine>,

    // Shared (CPAL) or native exclusive output sink
    output: Option<OutputSink>,
    native_status: Arc<Mutex<NativeOutputStatus>>,
    last_native_status: Option<NativeOutputStatus>,
    current_device_id: Option<String>,

    // Channel for audio samples (bounded, lock-free)
    audio_tx: Sender<AudioChunk>,
    audio_rx: Receiver<AudioChunk>,

    // Track generation - incremented on each new track to invalidate old decoder threads
    track_generation: Arc<Mutex<u64>>,

    // Current track info
    current_path: Option<String>,
    current_duration: f64,
    current_sample_rate: u32,
    current_channels: u16,
    current_bit_depth: u16,
    current_codec: String,

    // Playback state
    playing: Arc<AtomicBool>,
    flush_epoch: Arc<AtomicU64>,
    position_frames: u64,
    total_frames: u64,
    volume: SharedVolume,

    // Gapless playback: next track queued
    next_track_path: Option<String>,

    // Resampler for sample rate conversion
    resampler: Option<SincFixedIn<f32>>,
    resample_ratio: f64,

    // Playback path selected in Settings > Audio Output
    output_mode: PlaybackOutputMode,

    // Native DSP chain used only by Exclusive • DSP
    dsp_processor: Arc<Mutex<NativeDspProcessor>>,

    // ReplayGain normalization settings. The gain itself is read from each
    // track's tags before decoding.
    normalization: NativeNormalizationSettings,

    // Spread stereo across a multichannel output layout.
    stereo_upmix: bool,

    // Standard-path crossfade: outgoing decoder mixes the incoming source in
    // before DSP and forwards its PCM once the outgoing track finishes.
    crossfade: Arc<Mutex<Option<CrossfadeMixer>>>,

    // Crossfade sources decode into a channel instead of owning an output.
    source_mode: bool,
}

impl AudioDecoder {
    fn new(
        config: AudioEngineConfig,
        shared_state: SharedAudioState,
        visualizer: Arc<VisualizerEngine>,
        source_mode: bool,
        source_tx: Option<Sender<AudioChunk>>,
    ) -> Self {
        let (audio_tx, audio_rx) = bounded(CHANNEL_BUFFER_SIZE);
        let audio_tx = source_tx.unwrap_or(audio_tx);

        Self {
            config,
            shared_state,
            visualizer,
            output: None,
            native_status: Arc::new(Mutex::new(NativeOutputStatus::default())),
            last_native_status: None,
            current_device_id: None,
            audio_tx,
            audio_rx,
            track_generation: Arc::new(Mutex::new(0)),
            current_path: None,
            current_duration: 0.0,
            current_sample_rate: 48000,
            current_channels: 2,
            current_bit_depth: 16,
            current_codec: String::new(),
            playing: Arc::new(AtomicBool::new(false)),
            flush_epoch: Arc::new(AtomicU64::new(0)),
            position_frames: 0,
            total_frames: 0,
            volume: Arc::new(Mutex::new(1.0f32)),
            next_track_path: None,
            resampler: None,
            resample_ratio: 1.0,
            output_mode: PlaybackOutputMode::default(),
            dsp_processor: Arc::new(Mutex::new(NativeDspProcessor::new())),
            normalization: NativeNormalizationSettings::default(),
            stereo_upmix: false,
            crossfade: Arc::new(Mutex::new(None)),
            source_mode,
        }
    }

    fn run(&mut self, cmd_rx: Receiver<DecoderCommand>) {
        debug_log!("[DECODER] run() started, initializing output device...");
        // Crossfade sources feed the outgoing decoder's channel instead of a device.
        if !self.source_mode {
            if let Err(e) = self.init_output_device(None) {
                debug_log!("[DECODER] Failed to initialize default audio device: {}", e);
            } else {
                debug_log!("[DECODER] Output device initialized successfully");
            }
        }

        loop {
            // Handle commands
            match cmd_rx.try_recv() {
                Ok(cmd) => {
                    if let Err(e) = self.handle_command(cmd) {
                        eprintln!("Command error: {:?}", e);
                    }
                }
                Err(TryRecvError::Empty) => {}
                Err(TryRecvError::Disconnected) => {
                    break;
                }
            }

            // Check if current track ended and we have a next track queued
            if self.playing.load(Ordering::Acquire) && self.position_frames >= self.total_frames && self.total_frames > 0 {
                self.handle_track_end();
            }

            self.sync_native_status();

            // Small sleep to prevent busy loop
            thread::sleep(Duration::from_millis(10));
        }
    }

    fn handle_command(&mut self, cmd: DecoderCommand) -> Result<()> {
        match cmd {
            DecoderCommand::Play { path, start_pos } => {
                self.play_track(path, start_pos)?;
            }
            DecoderCommand::Pause => {
                self.pause()?;
            }
            DecoderCommand::Resume => {
                self.resume()?;
            }
            DecoderCommand::Seek(pos) => {
                self.seek(pos)?;
            }
            DecoderCommand::SetVolume(vol) => {
                self.set_volume(vol);
            }
            DecoderCommand::QueueNext { path } => {
                self.queue_next(path);
            }
            DecoderCommand::PrepareCrossfade { track, duration_sec } => {
                self.prepare_crossfade(track, duration_sec)?;
            }
            DecoderCommand::ClearCrossfade => {
                self.clear_crossfade();
            }
            DecoderCommand::SetDevice(device_id) => {
                self.init_output_device(Some(device_id))?;
            }
            DecoderCommand::SetOutputMode(mode, reply) => {
                let result = self.set_output_mode(mode).map_err(|error| error.to_string());
                let _ = reply.send(result);
            }
            DecoderCommand::SetNativeDspSettings(settings, reply) => {
                self.normalization = settings.normalization;
                self.stereo_upmix = settings.stereo_upmix;
                let result = {
                    let mut processor = self.dsp_processor.lock().unwrap();
                    processor.set_settings(settings);
                    Ok::<(), String>(())
                };
                let _ = reply.send(result);
            }
        }
        Ok(())
    }

    fn set_output_mode(&mut self, mode: PlaybackOutputMode) -> Result<()> {
        if self.output_mode == mode {
            return Ok(());
        }

        // TAstra stops playback when the output path changes.
        if self.playing.load(Ordering::Acquire) {
            self.pause()?;
        }

        let previous_mode = self.output_mode;
        self.output_mode = mode;
        self.shared_state.update_state(|state| {
            state.output_mode = mode;
            state.bit_perfect_requested = mode == PlaybackOutputMode::BitPerfect;
            state.exclusive_dsp_requested = mode == PlaybackOutputMode::Exclusive;
        });

        // Re-open the stream for the loaded track so DSP bypass takes effect immediately.
        if self.current_path.is_some() {
            let source_rate = self.current_sample_rate;
            let source_channels = self.current_channels;
            let source_bits = self.current_bit_depth;
            let device_id = self.current_device_id.clone();
            let desired = if mode == PlaybackOutputMode::Standard {
                None
            } else {
                Some((source_rate, source_channels, source_bits))
            };
            if let Err(error) = self.init_output_device_with_format(device_id, desired) {
                self.output_mode = previous_mode;
                self.shared_state.update_state(|state| {
                    state.output_mode = previous_mode;
                    state.bit_perfect_requested = previous_mode == PlaybackOutputMode::BitPerfect;
                    state.exclusive_dsp_requested = previous_mode == PlaybackOutputMode::Exclusive;
                });
                return Err(error);
            }
        }

        Ok(())
    }

    fn init_output_device(&mut self, device_id: Option<String>) -> Result<()> {
        self.init_output_device_with_format(device_id, None)
    }

    fn init_output_device_with_format(
        &mut self,
        device_id: Option<String>,
        desired: Option<(u32, u16, u16)>,
    ) -> Result<()> {
        // A device or output-mode change invalidates any overlap already in
        // flight because the side channel targets the previous output format.
        self.clear_crossfade();

        // Create a fresh sample channel. The old sink is dropped first so it
        // releases device ownership before the new one acquires it.
        self.output.take();
        let (audio_tx, audio_rx) = bounded(CHANNEL_BUFFER_SIZE);
        self.audio_tx = audio_tx;
        self.audio_rx = audio_rx.clone();

        let desired = desired.map(|(sample_rate, channels, bits_per_sample)| SourceFormat {
            sample_rate,
            channels,
            bits_per_sample,
        });
        let status = Arc::new(Mutex::new(NativeOutputStatus::default()));

        let opened = open_output(OutputParams {
            mode: self.output_mode,
            device_id: device_id.clone(),
            desired,
            strict_format: self.output_mode == PlaybackOutputMode::BitPerfect,
            audio_rx,
            volume: self.volume.clone(),
            playing: self.playing.clone(),
            flush_epoch: self.flush_epoch.clone(),
            visualizer: self.visualizer.clone(),
            shared_state: self.shared_state.clone(),
        });

        let opened = match opened {
            Ok(opened) => opened,
            Err(error) => {
                {
                    let mut failed = status.lock().unwrap();
                    failed.error = Some(error.to_string());
                    failed.bit_perfect_active = false;
                }
                self.native_status = status.clone();
                self.sync_native_status();
                return Err(error);
            }
        };

        self.output = Some(opened.sink);
        self.native_status = opened.status;
        self.last_native_status = None;
        self.current_device_id = Some(opened.device_id.clone());
        self.config.sample_rate = opened.config.sample_rate;
        self.config.channels = opened.config.channels;
        self.visualizer.set_sample_rate(opened.config.sample_rate);

        debug_log!(
            "[AUDIO] Output device: {} @ {}Hz {}ch {:?}",
            opened.device_id,
            opened.config.sample_rate,
            opened.config.channels,
            opened.config.format
        );

        let status_snapshot = { self.native_status.lock().unwrap().clone() };
        debug_log!(
            "[AUDIO] Native status: backend={}, requested={:?}, wire={:?}, hog={}, stream={}, bit_perfect={}, error={:?}",
            status_snapshot.backend,
            status_snapshot.requested_format,
            status_snapshot.wire_format,
            status_snapshot.exclusive_reserved,
            status_snapshot.stream_initialized,
            status_snapshot.bit_perfect_active,
            status_snapshot.error,
        );
        self.shared_state.update_state(|state| {
            state.device_id = self.current_device_id.clone();
            state.sample_rate = opened.config.sample_rate;
            state.native_status = Some(status_snapshot);
        });

        self.shared_state.emit_event(PlaybackEvent::DeviceChanged {
            device_id: self.current_device_id.clone().unwrap_or_default(),
        });

        Ok(())
    }

    fn sync_native_status(&mut self) {
        let status = { self.native_status.lock().unwrap().clone() };
        if self.last_native_status.as_ref() == Some(&status) {
            return;
        }
        self.last_native_status = Some(status.clone());
        self.shared_state.update_state(|state| {
            state.native_status = Some(status.clone());
        });
        if let Some(error) = status.error.clone() {
            self.shared_state.emit_event(PlaybackEvent::Error(error));
        }
    }

    fn play_track(&mut self, path: String, start_pos: Option<f64>) -> Result<()> {
        // A new authoritative track cancels any in-progress overlap.
        self.clear_crossfade();
        if !self.source_mode {
            self.visualizer.reset();
        }
        // Open file and probe format
        let file = File::open(&path)
            .with_context(|| format!("Failed to open audio file: {}", path))?;
        let mss = MediaSourceStream::new(Box::new(file), MediaSourceStreamOptions::default());

        let mut hint = Hint::new();
        if let Some(ext) = Path::new(&path).extension().and_then(|e| e.to_str()) {
            hint.with_extension(ext);
        }

        let probed = get_probe()
            .probe(&hint, mss, FormatOptions::default(), MetadataOptions::default())
            .context("Failed to probe audio format")?;

        let mut format = probed;
        let metadata = read_track_metadata(format.as_mut());
        let track_id = format.tracks()[0].id;
        let params = format.tracks()[0]
            .codec_params
            .as_ref()
            .and_then(|c| c.audio())
            .ok_or_else(|| anyhow!("No audio codec parameters"))?;

        let codec_name = params.codec.to_string();
        let in_rate = params.sample_rate.unwrap_or(48000);
        let in_channels = params.channels.as_ref().map(|c| c.count() as u16).unwrap_or(2);
        let bits_per_sample = params.bits_per_sample.unwrap_or(16) as u16;

        let decoder_reg = get_codecs().get_audio_decoder(params.codec)
            .ok_or_else(|| anyhow!("No decoder for codec: {}", codec_name))?;
        let mut decoder = (decoder_reg.factory)(params, &AudioDecoderOptions::default())
            .context("Failed to create decoder")?;

        // Use the duration advertised by the container. The old approach decoded
        // the entire file before playback, which stalled track switches and
        // starved the visualizer tap while the command thread was blocked.
        let duration_sec = track_duration_seconds(&format.tracks()[0], params);
        let total_frames = if in_rate > 0 {
            (duration_sec * in_rate as f64).round() as u64
        } else {
            0
        };
        debug_log!(
            "[DECODER] Container duration: {:.2}s ({} frames)",
            duration_sec,
            total_frames
        );

        let start_frames = match start_pos {
            Some(pos) => seek_format_to(pos, format.as_mut(), track_id, &mut decoder, in_rate)?,
            None => 0,
        };

        // ReplayGain normalization is a processed-path feature. Bit-perfect
        // PCM must stay untouched. A missing tag or disabled setting is unity.
        let normalization_gain = if self.normalization.enabled
            && self.output_mode != PlaybackOutputMode::BitPerfect
        {
            replay_gain_linear(
                crate::tags::read_replay_gain(Path::new(&path)),
                self.normalization.mode,
            )
        } else {
            1.0
        };

        // Bit-perfect path: the output stream must match the source exactly.
        // Fail closed (like TAstra) instead of silently resampling or changing format.
        if self.output_mode == PlaybackOutputMode::BitPerfect {
            let device_id = self.current_device_id.clone();
            self.init_output_device_with_format(
                device_id,
                Some((in_rate, in_channels, bits_per_sample)),
            )?;
            if self.config.sample_rate != in_rate || self.config.channels != in_channels {
                return Err(anyhow!(
                    "Bit-perfect playback requires the source format ({}Hz / {}ch), but the output stream is {}Hz / {}ch",
                    in_rate,
                    in_channels,
                    self.config.sample_rate,
                    self.config.channels
                ));
            }
        } else if self.output_mode == PlaybackOutputMode::Exclusive {
            // Re-acquire native ownership for each track. The processed path may
            // fall back to a device-supported format, but never to shared mode.
            let device_id = self.current_device_id.clone();
            let desired_channels = if self.stereo_upmix && in_channels == 2 {
                crate::audio::output::widest_output_channels(
                    device_id.as_deref(),
                    in_rate,
                )
                .unwrap_or(None)
                .unwrap_or(in_channels)
            } else {
                in_channels
            };
            self.init_output_device_with_format(
                device_id,
                Some((in_rate, desired_channels, bits_per_sample)),
            )?;
        } else if !self.source_mode
            && self.output_mode == PlaybackOutputMode::Standard
            && (in_channels > 2 || (self.stereo_upmix && in_channels == 2))
        {
            // Standard normally keeps the device default format (usually
            // stereo). Promote the shared stream to the source channel count
            // when the device offers it; otherwise the channel mapper below
            // folds the surround mix down to the current output. Stereo upmix
            // asks for the widest layout instead of the closest count.
            let device_id = self.current_device_id.clone();
            let target_channels = if self.stereo_upmix && in_channels == 2 {
                crate::audio::output::widest_output_channels(
                    device_id.as_deref(),
                    in_rate,
                )
                .ok()
                .flatten()
                .or_else(|| {
                    crate::audio::output::best_output_channels(
                        device_id.as_deref(),
                        in_channels,
                        in_rate,
                    )
                    .ok()
                    .flatten()
                })
            } else {
                crate::audio::output::best_output_channels(
                    device_id.as_deref(),
                    in_channels,
                    in_rate,
                )
                .unwrap_or(None)
            };
            if let Some(target_channels) = target_channels.filter(|target_channels| {
                self.config.channels != *target_channels || self.config.sample_rate != in_rate
            }) {
                self.init_output_device_with_format(
                    device_id,
                    Some((in_rate, target_channels, bits_per_sample)),
                )?;
            }
        }

        // Setup resampler if needed. Channel-layout conversion happens before
        // resampling, so the resampler always matches the output channel count.
        let out_rate = self.config.sample_rate;
        let out_channels = self.config.channels;

        self.resample_ratio = out_rate as f64 / in_rate as f64;
        eprintln!("[DECODER] Sample rate: in={}, out={}, ratio={}, channels: in={}, out={}", in_rate, out_rate, self.resample_ratio, in_channels, out_channels);
        if in_rate != out_rate {
            let params = SincInterpolationParameters {
                sinc_len: 256,
                f_cutoff: 0.95,
                interpolation: SincInterpolationType::Linear,
                oversampling_factor: 128,
                window: WindowFunction::BlackmanHarris2,
            };
            self.resampler = Some(SincFixedIn::<f32>::new(
                self.resample_ratio,
                1.0,
                params,
                CHUNK_SIZE,
                out_channels as usize,
            )?);
            eprintln!("[DECODER] Resampler created successfully");
        } else {
            self.resampler = None;
            eprintln!("[DECODER] No resampler needed (rates match)");
        }

        // Update state
        self.current_path = Some(path.clone());
        self.current_duration = duration_sec;
        self.current_sample_rate = in_rate;
        self.current_channels = in_channels;
        self.current_bit_depth = bits_per_sample;
        self.current_codec = codec_name.clone();
        self.total_frames = total_frames;
        self.position_frames = start_frames;

        // Stop any currently playing track and increment generation to invalidate old decoder thread
        let my_generation = {
            let mut gen_lock = self.track_generation.lock().unwrap();
            *gen_lock += 1;
            eprintln!("[DECODER] Generation incremented to: {}", *gen_lock);
            *gen_lock
        };
        let track_generation = self.track_generation.clone();
        let dsp_processor = self.dsp_processor.clone();
        let dsp_volume = self.volume.clone();
        let crossfade = self.crossfade.clone();
        let source_mode = self.source_mode;
        // Standard and Exclusive are processed paths. Bit-perfect never touches PCM.
        let native_dsp = self.output_mode != PlaybackOutputMode::BitPerfect;
        // Exclusive owns volume in this processor; Standard applies it in PcmRenderer.
        let dsp_applies_volume = self.output_mode == PlaybackOutputMode::Exclusive;

        // Start new track (for main thread's track-end detection)
        self.playing.store(true, Ordering::Release);
        self.flush_epoch.fetch_add(1, Ordering::AcqRel);

        // Start decoding thread using shared playing flag and generation
        let audio_tx = self.audio_tx.clone();
        let playing_clone = self.playing.clone();
        let thread_path = path.clone(); // Clone for the thread
        let _duration = duration_sec;
        let _sample_rate = in_rate;
        let _channels = in_channels;
        let _bit_depth = self.current_bit_depth;
        let _codec = codec_name.clone();
        let next_track_path = Arc::new(Mutex::new(self.next_track_path.take()));
        let shared_state = self.shared_state.clone();
        let position_frames = Arc::new(Mutex::new(start_frames));
        let _total_frames = total_frames;
        let mut resampler = self.resampler.take();
        let _resample_ratio = self.resample_ratio;
        let out_channels = out_channels as usize;
        let in_channels_usize = in_channels as usize;
        let stereo_upmix = self.stereo_upmix;
        let my_generation = my_generation;
        let track_generation = track_generation;

        thread::spawn(move || {
            eprintln!("[DECODER-THREAD] Starting decoding thread, my_generation={}", my_generation);
            let mut format = format;
            let mut decoder = decoder;
            let mut next_track_path_guard = next_track_path.lock().unwrap();
            let next_path = next_track_path_guard.take();
            drop(next_track_path_guard);

            let _scratch_buffer = vec![0.0f32; CHUNK_SIZE * in_channels_usize];
            // Output buffer must be large enough for resampler output (max CHUNK_SIZE * ratio + sinc_len frames)
            let max_output_frames = (CHUNK_SIZE as f64 * _resample_ratio).ceil() as usize + 512;
            let mut output_buffer = vec![0.0f32; max_output_frames * out_channels];
            let mut _packets_decoded = 0u64;
            let mut _chunks_sent = 0u64;
            let mut last_position_emit = Instant::now();

            loop {
                // Check if we should stop - use generation check only (playing flag is shared and causes races)
                let current_gen = *track_generation.lock().unwrap();
                if my_generation != current_gen {
                    eprintln!("[DECODER-THREAD] Generation mismatch: my_gen={}, current_gen={}, stopping decoder thread", my_generation, current_gen);
                    break;
                }

                // Pause gates the decoder itself. The renderer clears its ring and
                // emits silence immediately, so audio really stops instead of
                // draining a buffered queue while only the UI state changes.
                let is_playing = playing_clone.load(Ordering::Acquire);
                if !is_playing {
                    thread::sleep(Duration::from_millis(20));
                    continue;
                }

                // Once the overlap completes, this decoder stops producing its
                // own PCM; the forwarding path below carries the incoming track.
                {
                    let mixer = crossfade.lock().unwrap();
                    if mixer.as_ref().is_some_and(|mix| mix.finished) {
                        break;
                    }
                }

                // Decode next packet
                let packet = match format.next_packet() {
                    Ok(Some(pkt)) => {
                        eprintln!("[DECODER-THREAD] Got packet: track_id={}, track_id_expected={}", pkt.track_id, track_id);
                        pkt
                    }
                    Ok(None) => {
                        eprintln!("[DECODER-THREAD] End of stream (no more packets)");
                        break; // End of stream
                    }
                    Err(e) => {
                        eprintln!("[DECODER-THREAD] next_packet error: {:?}", e);
                        thread::sleep(Duration::from_millis(1));
                        continue;
                    }
                };

                if packet.track_id != track_id {
                    eprintln!("[DECODER-THREAD] Skipping packet for wrong track: {} != {}", packet.track_id, track_id);
                    continue;
                }

                let decoded = match decoder.decode(&packet) {
                    Ok(buf) => {
                        // Determine if planar by checking if plane(1) exists (interleaved only has plane(0))
                        let is_planar = match &buf {
                            GenericAudioBufferRef::U8(b) => b.plane(1).is_some(),
                            GenericAudioBufferRef::U16(b) => b.plane(1).is_some(),
                            GenericAudioBufferRef::U24(b) => b.plane(1).is_some(),
                            GenericAudioBufferRef::U32(b) => b.plane(1).is_some(),
                            GenericAudioBufferRef::S8(b) => b.plane(1).is_some(),
                            GenericAudioBufferRef::S16(b) => b.plane(1).is_some(),
                            GenericAudioBufferRef::S24(b) => b.plane(1).is_some(),
                            GenericAudioBufferRef::S32(b) => b.plane(1).is_some(),
                            GenericAudioBufferRef::F32(b) => b.plane(1).is_some(),
                            GenericAudioBufferRef::F64(b) => b.plane(1).is_some(),
                        };
                        // DEBUG: Print raw buffer data for first packet
                        if _packets_decoded == 0 {
                            eprintln!("[DECODER-THREAD] Raw buffer debug: frames={}, channels={}, rate={}, planar={}, format={:?}",
                                buf.frames(), buf.spec().channels().count(), buf.spec().rate(), is_planar, std::any::type_name_of_val(&buf));
                            // Need to match on concrete type to access plane()
                            match &buf {
                                GenericAudioBufferRef::U8(b) => {
                                    if let Some(p) = b.plane(0) { eprintln!("[DECODER-THREAD] plane(0) len={}, first_10={:?}", p.len(), &p[..10.min(p.len())]); }
                                    if let Some(p) = b.plane(1) { eprintln!("[DECODER-THREAD] plane(1) len={}, first_10={:?}", p.len(), &p[..10.min(p.len())]); }
                                }
                                GenericAudioBufferRef::U16(b) => {
                                    if let Some(p) = b.plane(0) { eprintln!("[DECODER-THREAD] plane(0) len={}, first_10={:?}", p.len(), &p[..10.min(p.len())]); }
                                    if let Some(p) = b.plane(1) { eprintln!("[DECODER-THREAD] plane(1) len={}, first_10={:?}", p.len(), &p[..10.min(p.len())]); }
                                }
                                GenericAudioBufferRef::U24(b) => {
                                    if let Some(p) = b.plane(0) { eprintln!("[DECODER-THREAD] plane(0) len={}, first_10={:?}", p.len(), &p[..10.min(p.len())]); }
                                    if let Some(p) = b.plane(1) { eprintln!("[DECODER-THREAD] plane(1) len={}, first_10={:?}", p.len(), &p[..10.min(p.len())]); }
                                }
                                GenericAudioBufferRef::U32(b) => {
                                    if let Some(p) = b.plane(0) { eprintln!("[DECODER-THREAD] plane(0) len={}, first_10={:?}", p.len(), &p[..10.min(p.len())]); }
                                    if let Some(p) = b.plane(1) { eprintln!("[DECODER-THREAD] plane(1) len={}, first_10={:?}", p.len(), &p[..10.min(p.len())]); }
                                }
                                GenericAudioBufferRef::S8(b) => {
                                    if let Some(p) = b.plane(0) { eprintln!("[DECODER-THREAD] plane(0) len={}, first_10={:?}", p.len(), &p[..10.min(p.len())]); }
                                    if let Some(p) = b.plane(1) { eprintln!("[DECODER-THREAD] plane(1) len={}, first_10={:?}", p.len(), &p[..10.min(p.len())]); }
                                }
                                GenericAudioBufferRef::S16(b) => {
                                    if let Some(p) = b.plane(0) { eprintln!("[DECODER-THREAD] plane(0) len={}, first_10={:?}", p.len(), &p[..10.min(p.len())]); }
                                    if let Some(p) = b.plane(1) { eprintln!("[DECODER-THREAD] plane(1) len={}, first_10={:?}", p.len(), &p[..10.min(p.len())]); }
                                }
                                GenericAudioBufferRef::S24(b) => {
                                    if let Some(p) = b.plane(0) { eprintln!("[DECODER-THREAD] plane(0) len={}, first_10={:?}", p.len(), &p[..10.min(p.len())]); }
                                    if let Some(p) = b.plane(1) { eprintln!("[DECODER-THREAD] plane(1) len={}, first_10={:?}", p.len(), &p[..10.min(p.len())]); }
                                }
                                GenericAudioBufferRef::S32(b) => {
                                    if let Some(p) = b.plane(0) { eprintln!("[DECODER-THREAD] plane(0) len={}, first_10={:?}", p.len(), &p[..10.min(p.len())]); }
                                    if let Some(p) = b.plane(1) { eprintln!("[DECODER-THREAD] plane(1) len={}, first_10={:?}", p.len(), &p[..10.min(p.len())]); }
                                }
                                GenericAudioBufferRef::F32(b) => {
                                    if let Some(p) = b.plane(0) { eprintln!("[DECODER-THREAD] plane(0) len={}, first_10={:?}", p.len(), &p[..10.min(p.len())]); }
                                    if let Some(p) = b.plane(1) { eprintln!("[DECODER-THREAD] plane(1) len={}, first_10={:?}", p.len(), &p[..10.min(p.len())]); }
                                }
                                GenericAudioBufferRef::F64(b) => {
                                    if let Some(p) = b.plane(0) { eprintln!("[DECODER-THREAD] plane(0) len={}, first_10={:?}", p.len(), &p[..10.min(p.len())]); }
                                    if let Some(p) = b.plane(1) { eprintln!("[DECODER-THREAD] plane(1) len={}, first_10={:?}", p.len(), &p[..10.min(p.len())]); }
                                }
                            }
                        }
                        eprintln!("[DECODER-THREAD] Decoded: frames={}, channels={}, rate={}, planar={}", buf.frames(), buf.spec().channels().count(), buf.spec().rate(), is_planar);
                        _packets_decoded += 1;
                        buf
                    }
                    Err(e) => {
                        eprintln!("[DECODER] Decode error: {:?}", e);
                        continue;
                    }
                };

                let frames = decoded.frames();
                let spec = decoded.spec();
                let channels_decoded = spec.channels().count();
                // Determine if planar by checking if plane(1) exists (use the one from decode result)
                let is_planar = match &decoded {
                    GenericAudioBufferRef::U8(b) => b.plane(1).is_some(),
                    GenericAudioBufferRef::U16(b) => b.plane(1).is_some(),
                    GenericAudioBufferRef::U24(b) => b.plane(1).is_some(),
                    GenericAudioBufferRef::U32(b) => b.plane(1).is_some(),
                    GenericAudioBufferRef::S8(b) => b.plane(1).is_some(),
                    GenericAudioBufferRef::S16(b) => b.plane(1).is_some(),
                    GenericAudioBufferRef::S24(b) => b.plane(1).is_some(),
                    GenericAudioBufferRef::S32(b) => b.plane(1).is_some(),
                    GenericAudioBufferRef::F32(b) => b.plane(1).is_some(),
                    GenericAudioBufferRef::F64(b) => b.plane(1).is_some(),
                };

                // Convert to f32 interleaved
                // decoded is GenericAudioBufferRef
                let mut input_channels = vec![vec![0.0f32; frames]; channels_decoded];

                // DEBUG: Log which match arm we're hitting (only first packet)
                if _packets_decoded == 1 {
                    eprintln!("[DECODER-THREAD] Packet 1: frames={}, ch={}, planar={}, spec_rate={}", frames, channels_decoded, is_planar, spec.rate());
                }

                // Extract samples from GenericAudioBufferRef - handle both planar and interleaved
                macro_rules! convert_planar {
                    ($buf:expr, $divisor:expr) => {{
                        for ch in 0..channels_decoded {
                            if let Some(plane) = $buf.plane(ch) {
                                for (i, &s) in plane.iter().enumerate() {
                                    if i < frames {
                                        input_channels[ch][i] = s as f32 / $divisor;
                                    }
                                }
                            } else if _packets_decoded == 1 {
                                eprintln!("[DECODER-THREAD] WARNING: plane({}) is None for planar buffer", ch);
                            }
                        }
                    }};
                }
                macro_rules! convert_interleaved {
                    ($buf:expr, $divisor:expr) => {{
                        if let Some(plane) = $buf.plane(0) {
                            // Interleaved: plane(0) contains all channels: [ch0_frame0, ch1_frame0, ch0_frame1, ch1_frame1, ...]
                            for (i, &s) in plane.iter().enumerate() {
                                let frame_idx = i / channels_decoded;
                                let ch_idx = i % channels_decoded;
                                if frame_idx < frames && ch_idx < channels_decoded {
                                    input_channels[ch_idx][frame_idx] = s as f32 / $divisor;
                                }
                            }
                        } else if _packets_decoded == 1 {
                            eprintln!("[DECODER-THREAD] WARNING: plane(0) is None for interleaved buffer");
                        }
                    }};
                }

                match decoded {
                    GenericAudioBufferRef::U8(buf) => {
                        if is_planar { convert_planar!(buf, 255.0); } else { convert_interleaved!(buf, 255.0); }
                    }
                    GenericAudioBufferRef::U16(buf) => {
                        if is_planar { convert_planar!(buf, 65535.0); } else { convert_interleaved!(buf, 65535.0); }
                    }
                    GenericAudioBufferRef::U24(buf) => {
                        if is_planar {
                            for ch in 0..channels_decoded {
                                if let Some(plane) = buf.plane(ch) {
                                    for (i, &s) in plane.iter().enumerate() {
                                        if i < frames { input_channels[ch][i] = (s.0 as f32) / 16777215.0; }
                                    }
                                }
                            }
                        } else {
                            if let Some(plane) = buf.plane(0) {
                                for (i, &s) in plane.iter().enumerate() {
                                    let frame_idx = i / channels_decoded;
                                    let ch_idx = i % channels_decoded;
                                    if frame_idx < frames && ch_idx < channels_decoded {
                                        input_channels[ch_idx][frame_idx] = (s.0 as f32) / 16777215.0;
                                    }
                                }
                            }
                        }
                    }
                    GenericAudioBufferRef::U32(buf) => {
                        if is_planar { convert_planar!(buf, 4294967295.0); } else { convert_interleaved!(buf, 4294967295.0); }
                    }
                    GenericAudioBufferRef::S8(buf) => {
                        if is_planar { convert_planar!(buf, 127.0); } else { convert_interleaved!(buf, 127.0); }
                    }
                    GenericAudioBufferRef::S16(buf) => {
                        if is_planar { convert_planar!(buf, 32767.0); } else { convert_interleaved!(buf, 32767.0); }
                    }
                    GenericAudioBufferRef::S24(buf) => {
                        if is_planar {
                            for ch in 0..channels_decoded {
                                if let Some(plane) = buf.plane(ch) {
                                    for (i, &s) in plane.iter().enumerate() {
                                        if i < frames { input_channels[ch][i] = (s.0 as f32) / 8388607.0; }
                                    }
                                }
                            }
                        } else {
                            if let Some(plane) = buf.plane(0) {
                                for (i, &s) in plane.iter().enumerate() {
                                    let frame_idx = i / channels_decoded;
                                    let ch_idx = i % channels_decoded;
                                    if frame_idx < frames && ch_idx < channels_decoded {
                                        input_channels[ch_idx][frame_idx] = (s.0 as f32) / 8388607.0;
                                    }
                                }
                            }
                        }
                    }
                    GenericAudioBufferRef::S32(buf) => {
                        if is_planar { convert_planar!(buf, 2147483647.0); } else { convert_interleaved!(buf, 2147483647.0); }
                    }
                    GenericAudioBufferRef::F32(buf) => {
                        if is_planar {
                            for ch in 0..channels_decoded {
                                if let Some(plane) = buf.plane(ch) {
                                    for (i, &s) in plane.iter().enumerate() {
                                        if i < frames { input_channels[ch][i] = s; }
                                    }
                                }
                            }
                        } else {
                            if let Some(plane) = buf.plane(0) {
                                for (i, &s) in plane.iter().enumerate() {
                                    let frame_idx = i / channels_decoded;
                                    let ch_idx = i % channels_decoded;
                                    if frame_idx < frames && ch_idx < channels_decoded {
                                        input_channels[ch_idx][frame_idx] = s;
                                    }
                                }
                            }
                        }
                    }
                    GenericAudioBufferRef::F64(buf) => {
                        if is_planar {
                            for ch in 0..channels_decoded {
                                if let Some(plane) = buf.plane(ch) {
                                    for (i, &s) in plane.iter().enumerate() {
                                        if i < frames { input_channels[ch][i] = s as f32; }
                                    }
                                }
                            }
                        } else {
                            if let Some(plane) = buf.plane(0) {
                                for (i, &s) in plane.iter().enumerate() {
                                    let frame_idx = i / channels_decoded;
                                    let ch_idx = i % channels_decoded;
                                    if frame_idx < frames && ch_idx < channels_decoded {
                                        input_channels[ch_idx][frame_idx] = s as f32;
                                    }
                                }
                            }
                        }
                    }
                }

                // DEBUG: check input_channels after conversion (fixed condition: _packets_decoded == 1 after increment)
                if _packets_decoded == 1 {
                    for ch in 0..channels_decoded {
                        let max_val = input_channels[ch].iter().fold(0.0f32, |acc, &x| acc.max(x.abs()));
                        let min_val = input_channels[ch].iter().fold(0.0f32, |acc, &x| acc.min(x));
                        eprintln!("[DECODER-THREAD] input_ch[{}] max_abs={}, min={}, first_5={:?}", ch, max_val, min_val, &input_channels[ch][..5.min(frames)]);
                    }
                }

                // Map the source layout (mono/stereo/5.1/7.1) onto the output
                // layout once per packet. Direct truncation used to drop the
                // center, LFE, and surround channels.
                let mapper = if stereo_upmix {
                    ChannelMapper::with_stereo_upmix(channels_decoded, out_channels)
                } else {
                    ChannelMapper::new(channels_decoded, out_channels)
                };
                let mut source_channels = mapper.map_planar(&input_channels, frames);
                if normalization_gain != 1.0 {
                    for channel in source_channels.iter_mut() {
                        for sample in channel.iter_mut() {
                            *sample = (*sample * normalization_gain).clamp(-1.0, 1.0);
                        }
                    }
                }

                // Process ALL frames from the decoded packet in CHUNK_SIZE chunks
                // Volume is applied in the CPAL callback for real-time control
                let mut frames_processed = 0;
                while frames_processed < frames {
                    let remaining = frames - frames_processed;
                    let chunk_frames = remaining.min(CHUNK_SIZE);

                    if let Some(ref mut resampler) = resampler {
                        // Resample - process chunk_frames worth of input
                        // For upsampling, we need more output buffer space: chunk_frames * ratio
                        let max_output_frames = ((chunk_frames as f64 * _resample_ratio).ceil() as usize + 32).max(CHUNK_SIZE);
                        let input_refs: Vec<&[f32]> = source_channels
                            .iter()
                            .map(|v| &v[frames_processed..frames_processed + chunk_frames])
                            .collect();
                        let mut output_channels = vec![vec![0.0f32; max_output_frames]; out_channels];
                        let mut output_refs: Vec<&mut [f32]> = output_channels.iter_mut()
                            .map(|v| v.as_mut_slice())
                            .collect();

                        // DEBUG: log resampler input on first few calls
                        if _packets_decoded <= 2 {
                            eprintln!("[DECODER-THREAD] Resampler input: chunk_frames={}, input_refs[0].len()={}, input_refs[1].len()={}",
                                chunk_frames, input_refs[0].len(), input_refs.get(1).map(|v| v.len()).unwrap_or(0));
                        }

                        let (frames_in_consumed, frames_out) = match resampler.process_into_buffer(&input_refs, &mut output_refs, None) {
                            Ok(r) => r,
                            Err(e) => {
                                eprintln!("[DECODER] Resampler error: {:?}", e);
                                break;
                            }
                        };

                        // DEBUG: log resampler output
                        if _packets_decoded <= 2 {
                            eprintln!("[DECODER-THREAD] Resampler output: frames_in_consumed={}, frames_out={}, output_channels[0].len()={}", frames_in_consumed, frames_out, output_channels[0].len());
                            if frames_out > 0 {
                                let max_val = output_channels[0].iter().take(frames_out).fold(0.0f32, |acc, &x| acc.max(x.abs()));
                                eprintln!("[DECODER-THREAD] Resampler output max_abs={}", max_val);
                            }
                        }

                        // Interleave using actual frames_out
                        for frame in 0..frames_out {
                            for ch in 0..out_channels {
                                output_buffer[frame * out_channels + ch] = output_channels[ch][frame];
                            }
                        }

                        // Advance by actual input frames consumed
                        frames_processed += frames_in_consumed;

                        // Use frames_out for send_len
                        let send_len = frames_out * out_channels;
                        let mut chunk = output_buffer[..send_len].to_vec();
                        {
                            let mut mixer = crossfade.lock().unwrap();
                            if let Some(mix) = mixer.as_mut() {
                                mix.mix_outgoing(&mut chunk);
                            }
                        }
                        if native_dsp {
                            let volume = *dsp_volume.lock().unwrap();
                            dsp_processor
                                .lock()
                                .unwrap()
                                .process(&mut chunk, out_channels, out_rate, volume, dsp_applies_volume, dsp_applies_volume);
                        }
                        // Debug: check sample values
                        if _chunks_sent == 0 || _chunks_sent == 1 {
                            let max_sample = chunk.iter().fold(0.0f32, |acc, &x| acc.max(x.abs()));
                            let min_sample = chunk.iter().fold(0.0f32, |acc, &x| acc.min(x));
                            eprintln!("[DECODER-THREAD] Chunk {}: len={}, max_abs={}, min={}, first_10={:?}",
                                _chunks_sent, chunk.len(), max_sample, min_sample, &chunk[..chunk.len().min(10)]);
                        }
                        // Check if this decoder thread is still the current one (generation check)
                        let current_gen = *track_generation.lock().unwrap();
                        if my_generation != current_gen {
                            eprintln!("[DECODER-THREAD] Generation mismatch: my_gen={}, current_gen={}, stopping decoder thread", my_generation, current_gen);
                            break;
                        }
                        match audio_tx.send(chunk) {
                            Ok(_) => {
                                _chunks_sent += 1;
                                if _chunks_sent % 100 == 0 {
                                    eprintln!("[DECODER-THREAD] Sent {} chunks, frames_processed={}", _chunks_sent, frames_processed);
                                }
                            }
                            Err(e) => {
                                eprintln!("[DECODER] Channel disconnected: {:?}", e);
                                break;
                            }
                        }

                        continue; // Skip the rest of the loop for resampler case
                    } else if channels_decoded == out_channels && spec.rate() == out_rate {
                        // Direct copy - interleave
                        for frame in 0..chunk_frames {
                            for ch in 0..out_channels {
                                output_buffer[frame * out_channels + ch] =
                                    source_channels[ch][frames_processed + frame];
                            }
                        }

                        // Push to audio channel (blocking - paces decoder to output rate)
                        let send_len = chunk_frames * out_channels;
                        let mut chunk = output_buffer[..send_len].to_vec();
                        {
                            let mut mixer = crossfade.lock().unwrap();
                            if let Some(mix) = mixer.as_mut() {
                                mix.mix_outgoing(&mut chunk);
                            }
                        }
                        if native_dsp {
                            let volume = *dsp_volume.lock().unwrap();
                            dsp_processor
                                .lock()
                                .unwrap()
                                .process(&mut chunk, out_channels, out_rate, volume, dsp_applies_volume, dsp_applies_volume);
                        }
                        // Debug: check sample values
                        if _chunks_sent == 0 || _chunks_sent == 1 {
                            let max_sample = chunk.iter().fold(0.0f32, |acc, &x| acc.max(x.abs()));
                            let min_sample = chunk.iter().fold(0.0f32, |acc, &x| acc.min(x));
                            eprintln!("[DECODER-THREAD] Chunk {}: len={}, max_abs={}, min={}, first_10={:?}",
                                _chunks_sent, chunk.len(), max_sample, min_sample, &chunk[..chunk.len().min(10)]);
                        }
                        // Check if this decoder thread is still the current one (generation check)
                        let current_gen = *track_generation.lock().unwrap();
                        if my_generation != current_gen {
                            eprintln!("[DECODER-THREAD] Generation mismatch: my_gen={}, current_gen={}, stopping decoder thread", my_generation, current_gen);
                            break;
                        }
                        // Check if this decoder thread is still the current one (generation check)
                        let current_gen = *track_generation.lock().unwrap();
                        if my_generation != current_gen {
                            eprintln!("[DECODER-THREAD] Generation mismatch: my_gen={}, current_gen={}, stopping decoder thread", my_generation, current_gen);
                            break;
                        }
                        match audio_tx.send(chunk) {
                            Ok(_) => {
                                _chunks_sent += 1;
                                if _chunks_sent % 100 == 0 {
                                    eprintln!("[DECODER-THREAD] Sent {} chunks, frames_processed={}", _chunks_sent, frames_processed);
                                }
                            }
                            Err(e) => {
                                eprintln!("[DECODER] Channel disconnected: {:?}", e);
                                break;
                            }
                        }

                        frames_processed += chunk_frames;
                    } else {
                        // Simple channel conversion without resampling
                        for frame in 0..chunk_frames {
                            for ch in 0..out_channels {
                                output_buffer[frame * out_channels + ch] =
                                    source_channels[ch][frames_processed + frame];
                            }
                        }

                        // Push to audio channel (blocking - paces decoder to output rate)
                        let send_len = chunk_frames * out_channels;
                        let mut chunk = output_buffer[..send_len].to_vec();
                        {
                            let mut mixer = crossfade.lock().unwrap();
                            if let Some(mix) = mixer.as_mut() {
                                mix.mix_outgoing(&mut chunk);
                            }
                        }
                        if native_dsp {
                            let volume = *dsp_volume.lock().unwrap();
                            dsp_processor
                                .lock()
                                .unwrap()
                                .process(&mut chunk, out_channels, out_rate, volume, dsp_applies_volume, dsp_applies_volume);
                        }
                        // Debug: check sample values
                        if _chunks_sent == 0 || _chunks_sent == 1 {
                            let max_sample = chunk.iter().fold(0.0f32, |acc, &x| acc.max(x.abs()));
                            let min_sample = chunk.iter().fold(0.0f32, |acc, &x| acc.min(x));
                            eprintln!("[DECODER-THREAD] Chunk {}: len={}, max_abs={}, min={}, first_10={:?}",
                                _chunks_sent, chunk.len(), max_sample, min_sample, &chunk[..chunk.len().min(10)]);
                        }
                        // Check if this decoder thread is still the current one (generation check)
                        let current_gen = *track_generation.lock().unwrap();
                        if my_generation != current_gen {
                            eprintln!("[DECODER-THREAD] Generation mismatch: my_gen={}, current_gen={}, stopping decoder thread", my_generation, current_gen);
                            break;
                        }
                        match audio_tx.send(chunk) {
                            Ok(_) => {
                                _chunks_sent += 1;
                                if _chunks_sent % 100 == 0 {
                                    eprintln!("[DECODER-THREAD] Sent {} chunks, frames_processed={}", _chunks_sent, frames_processed);
                                }
                            }
                            Err(e) => {
                                eprintln!("[DECODER] Channel disconnected: {:?}", e);
                                break;
                            }
                        }

                        frames_processed += chunk_frames;
                    }
                }

                // Update position. During a crossfade the mixer's frame count
                // tracks the incoming track, which is what the UI follows.
                let crossfade_position = {
                    let mixer = crossfade.lock().unwrap();
                    mixer.as_ref().map(|mix| mix.advance_position(out_rate))
                };
                if let Some(pos_sec) = crossfade_position {
                    if last_position_emit.elapsed() >= Duration::from_millis(100) {
                        shared_state.update_state(|state| {
                            state.position_sec = pos_sec;
                        });
                        last_position_emit = Instant::now();
                    }
                } else {
                    *position_frames.lock().unwrap() += frames as u64;
                    if last_position_emit.elapsed() >= Duration::from_millis(100) {
                        let pos_sec = *position_frames.lock().unwrap() as f64 / in_rate as f64;
                        // Once a crossfade has published the incoming track this
                        // outgoing decoder no longer owns the displayed position.
                        let owns_track = shared_state
                            .get_state()
                            .track_path
                            .as_deref()
                            .is_some_and(|path| path == thread_path.as_str());
                        if owns_track {
                            shared_state.update_state(|state| {
                                state.position_sec = pos_sec;
                            });
                        }
                        last_position_emit = Instant::now();
                    }
                }
            }

            // If the incoming source is still playing after this track's PCM
            // ends, keep its frames flowing through the real output channel.
            loop {
                let current_gen = *track_generation.lock().unwrap();
                if my_generation != current_gen {
                    return;
                }
                // Mirror the main loop so a pause freezes the forwarded track
                // instead of letting its position run on.
                if !playing_clone.load(Ordering::Acquire) {
                    thread::sleep(Duration::from_millis(20));
                    continue;
                }
                let next_chunk = {
                    let mut mixer = crossfade.lock().unwrap();
                    match mixer.as_mut() {
                        Some(mix) => mix.forward(CHUNK_SIZE),
                        None => None,
                    }
                };
                let Some(mut chunk) = next_chunk else {
                    break;
                };
                if native_dsp {
                    let volume = *dsp_volume.lock().unwrap();
                    dsp_processor.lock().unwrap().process(
                        &mut chunk,
                        out_channels,
                        out_rate,
                        volume,
                        dsp_applies_volume,
                        dsp_applies_volume,
                    );
                }
                if audio_tx.send(chunk).is_err() {
                    break;
                }

                // The forwarded track is now authoritative for the UI. Keep its
                // position advancing so the frontend can arm the next overlap.
                if last_position_emit.elapsed() >= Duration::from_millis(100) {
                    let pos_sec = {
                        let mixer = crossfade.lock().unwrap();
                        mixer
                            .as_ref()
                            .map(|mix| mix.advance_position(out_rate))
                            .unwrap_or(0.0)
                    };
                    shared_state.update_state(|state| {
                        state.position_sec = pos_sec;
                    });
                    last_position_emit = Instant::now();
                }
            }

            // A stale decoder thread must not publish track-ended state. When a
            // user switches songs, the old thread stops on the generation
            // mismatch and the new track owns playback state from then on.
            {
                let current_gen = *track_generation.lock().unwrap();
                if my_generation != current_gen {
                    eprintln!("[DECODER-THREAD] Stale generation {} finished; current is {}. Keeping new track state.", my_generation, current_gen);
                    return;
                }
            }

            // A crossfade source is only a PCM feeder. The outgoing decoder
            // publishes TrackEnded once, after the last incoming source ends.
            if source_mode {
                return;
            }

            // Track ended
            playing_clone.store(false, Ordering::Release);

            // Check if there's a next track queued
            let next_queued = next_path.is_some();

            shared_state.update_state(|state| {
                state.playing = false;
                state.position_sec = state.duration_sec;
                state.track_ended = true;
            });
            shared_state.emit_event(crate::audio::state::PlaybackEvent::TrackEnded { next_queued });
        });

        // Update shared state
        self.shared_state.update_state(|state| {
            state.playing = true;
            state.position_sec = start_frames as f64 / in_rate as f64;
            state.duration_sec = duration_sec;
            state.track_path = Some(path);
            state.track_title = metadata.title.clone();
            state.track_artist = metadata.artist.clone();
            state.track_album = metadata.album.clone();
            state.track_sample_rate = in_rate;
            state.track_channels = in_channels;
            state.track_bit_depth = self.current_bit_depth;
            state.track_codec = codec_name;
            state.track_ended = false;
        });

        Ok(())
    }

    fn seek(&mut self, pos: f64) -> Result<()> {
        let mut position = pos.max(0.0);
        if self.current_duration > 0.0 {
            position = position.min(self.current_duration);
        }

        let Some(path) = self.current_path.clone() else {
            self.shared_state.update_state(|state| {
                state.position_sec = position;
                state.track_ended = false;
            });
            return Ok(());
        };

        // Reopen at the requested offset. This owns one authoritative reader and
        // decoder, so the audio output and the progress bar cannot disagree.
        let was_playing = self.playing.load(Ordering::Acquire);
        self.play_track(path, Some(position))?;

        // play_track starts a new track; a seek while paused must stay paused.
        if !was_playing {
            self.playing.store(false, Ordering::Release);
            self.shared_state.update_state(|state| {
                state.playing = false;
                state.track_ended = false;
            });
        }

        Ok(())
    }

    fn pause(&mut self) -> Result<()> {
        self.playing.store(false, Ordering::Release);
        self.shared_state.update_state(|state| {
            state.playing = false;
        });
        Ok(())
    }

    fn resume(&mut self) -> Result<()> {
        self.playing.store(true, Ordering::Release);
        self.shared_state.update_state(|state| {
            state.playing = true;
        });
        Ok(())
    }

    fn set_volume(&mut self, vol: f32) {
        let clamped = vol.clamp(0.0, 1.0);
        *self.volume.lock().unwrap() = clamped;
        self.shared_state.update_state(|state| {
            state.volume = clamped;
        });
        self.shared_state.emit_event(crate::audio::state::PlaybackEvent::VolumeChanged(clamped));
    }

    fn queue_next(&mut self, path: String) {
        self.next_track_path = Some(path);
    }

    /// Start decoding the queue's next track into a side channel. Only the
    /// Standard path supports overlap: Exclusive/Bit-perfect reacquire the
    /// device per track, and Bit-perfect PCM must remain untouched.
    fn prepare_crossfade(&mut self, track: CrossfadeTrack, duration_sec: f64) -> Result<()> {
        if self.source_mode
            || self.output_mode != PlaybackOutputMode::Standard
            || !self.playing.load(Ordering::Acquire)
            || duration_sec <= 0.0
        {
            return Ok(());
        }

        // Chain onto the current source when its previous fade has completed.
        // Otherwise this is the first overlap and starts from outgoing PCM.
        let can_chain = {
            let mixer = self.crossfade.lock().unwrap();
            mixer.as_ref().is_some_and(|mix| mix.finished)
        };
        if !can_chain {
            self.clear_crossfade();
        }

        let (incoming_tx, incoming_rx) = bounded(CHANNEL_BUFFER_SIZE);
        let source_state = self.shared_state.silent_fork();
        let source = DecoderThread::new_source(
            self.config.clone(),
            source_state,
            self.visualizer.clone(),
            incoming_tx,
        )?;
        // The incoming source supplies raw PCM. DSP is applied once by the
        // output-owning decoder after the sources are mixed.
        let neutral = NativeDspSettings {
            eq_enabled: false,
            preamp_db: 0.0,
            limiter_enabled: false,
            bands: Vec::new(),
            spatial: NativeSpatialSettings::default(),
            // Each source applies its own ReplayGain before mixing. Passing the
            // current setting lets the incoming decoder honor the same mode.
            normalization: self.normalization,
            stereo_upmix: self.stereo_upmix,
        };
        let (reply_tx, _reply_rx) = tokio::sync::oneshot::channel();
        source.send_command(DecoderCommand::SetNativeDspSettings(neutral, reply_tx))?;
        source.send_command(DecoderCommand::Play {
            path: track.path.clone(),
            start_pos: None,
        })?;
        // The source owns no output. Its decode thread keeps writing into the
        // mixer channel after this command handle is dropped, and exits when
        // the mixer drops the receiver.
        drop(source);

        // Arm the mixer after the source has been asked to decode, so its first
        // frames are ready before the current PCM starts fading into them.
        {
            let mut mixer = self.crossfade.lock().unwrap();
            if can_chain {
                if let Some(current) = mixer.as_mut() {
                    current.start_next(incoming_rx, duration_sec, self.config.sample_rate);
                } else {
                    *mixer = Some(CrossfadeMixer::new(
                        incoming_rx,
                        duration_sec,
                        self.config.sample_rate,
                        self.config.channels as usize,
                    ));
                }
            } else {
                *mixer = Some(CrossfadeMixer::new(
                    incoming_rx,
                    duration_sec,
                    self.config.sample_rate,
                    self.config.channels as usize,
                ));
            }
        }

        // Keep the command-side bookkeeping on the track the user now hears, so
        // a seek or device change during the overlap targets the incoming track.
        self.current_path = Some(track.path.clone());
        self.current_duration = track.duration_sec;
        self.current_sample_rate = track.sample_rate;
        self.current_channels = track.channels;
        self.current_bit_depth = track.bit_depth;
        self.current_codec = track.codec.clone();

        // Publish the incoming track metadata now so the UI follows the audio.
        self.shared_state.update_state(|state| {
            state.track_path = Some(track.path);
            state.track_title = track.title;
            state.track_artist = track.artist;
            state.track_album = track.album;
            state.track_sample_rate = track.sample_rate;
            state.track_channels = track.channels;
            state.track_bit_depth = track.bit_depth;
            state.track_codec = track.codec;
            state.duration_sec = track.duration_sec;
            state.position_sec = 0.0;
            state.track_ended = false;
        });
        Ok(())
    }

    fn clear_crossfade(&mut self) {
        *self.crossfade.lock().unwrap() = None;
    }

    fn handle_track_end(&mut self) {
        if let Some(next_path) = self.next_track_path.take() {
            // Start next track seamlessly
            let _ = self.play_track(next_path, None);
        } else {
            self.playing.store(false, Ordering::Release);
            self.shared_state.update_state(|state| {
                state.playing = false;
                state.position_sec = state.duration_sec;
                state.track_ended = true;
            });
            self.shared_state.emit_event(crate::audio::state::PlaybackEvent::TrackEnded { next_queued: false });
        }
    }
}

/// List available output devices
pub fn list_output_devices() -> Result<Vec<OutputDevice>> {
    let host = cpal::default_host();
    let devices = host.output_devices()?;
    let default_device = host.default_output_device();
    let default_name = default_device.as_ref().and_then(|d| d.name().ok());

    let mut result = Vec::new();
    for device in devices {
        let name = device.name().unwrap_or_else(|_| "Unknown".to_string());
        let is_default = default_name.as_ref() == Some(&name);

        let mut sample_rates = Vec::new();
        let mut max_channels = 0;
        if let Ok(configs) = device.supported_output_configs() {
            for config in configs {
                max_channels = max_channels.max(config.channels());
                let min_rate = config.min_sample_rate().0;
                let max_rate = config.max_sample_rate().0;
                sample_rates.extend(min_rate..=max_rate);
            }
        }
        sample_rates.sort();
        sample_rates.dedup();

        result.push(OutputDevice {
            id: name.clone(),
            name,
            is_default,
            sample_rates,
            max_channels,
        });
    }

    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settings(eq_enabled: bool, preamp_db: f32, limiter_enabled: bool) -> NativeDspSettings {
        NativeDspSettings {
            eq_enabled,
            preamp_db,
            limiter_enabled,
            bands: Vec::new(),
            spatial: NativeSpatialSettings::default(),
            ..NativeDspSettings::default()
        }
    }

    #[test]
    fn standard_path_bypasses_pcm_when_eq_is_disabled() {
        let mut processor = NativeDspProcessor::new();
        processor.set_settings(settings(false, 6.0, true));

        let mut chunk = vec![0.25_f32; 4];
        processor.process(&mut chunk, 2, 48_000, 0.4, false, false);

        assert!(chunk.iter().all(|sample| (*sample - 0.25).abs() < f32::EPSILON));
    }

    #[test]
    fn standard_path_applies_preamp_without_applying_volume_twice() {
        let mut processor = NativeDspProcessor::new();
        processor.set_settings(settings(true, 6.0, false));

        let mut chunk = vec![0.1_f32; 2];
        processor.process(&mut chunk, 2, 48_000, 0.25, false, false);

        let expected = 0.1 * 10.0_f32.powf(6.0 / 20.0);
        assert!((chunk[0] - expected).abs() < 1e-5);
        assert!((chunk[1] - expected).abs() < 1e-5);
    }

    #[test]
    fn standard_path_applies_spatial_when_eq_is_disabled() {
        let mut processor = NativeDspProcessor::new();
        let mut dsp_settings = settings(false, 0.0, false);
        dsp_settings.spatial = NativeSpatialSettings {
            enabled: true,
            width: 0.0,
            crossfeed: 0.0,
        };
        processor.set_settings(dsp_settings);

        let mut chunk = vec![1.0_f32, 0.0];
        processor.process(&mut chunk, 2, 48_000, 1.0, false, false);

        assert!((chunk[0] - 0.5).abs() < 1e-6);
        assert!((chunk[1] - 0.5).abs() < 1e-6);
    }

    #[test]
    fn crossfade_mixes_incoming_with_equal_power() {
        let (incoming_tx, incoming_rx) = bounded(4);
        incoming_tx.send(vec![1.0_f32; 8]).unwrap();
        let mut mixer = CrossfadeMixer::new(incoming_rx, 1.0, 4, 2);

        let mut outgoing = vec![1.0_f32; 8];
        assert!(mixer.mix_outgoing(&mut outgoing));

        // Four frames at 4 Hz complete a one-second fade. The first frame is
        // entirely outgoing and the last is mostly incoming.
        assert!((outgoing[0] - 1.0).abs() < 1e-6);
        assert!((outgoing[1] - 1.0).abs() < 1e-6);
        let last_out = (3.0 * std::f32::consts::FRAC_PI_2 / 4.0).cos();
        let last_in = (3.0 * std::f32::consts::FRAC_PI_2 / 4.0).sin();
        assert!((outgoing[6] - (last_out + last_in)).abs() < 1e-6);
        assert!((outgoing[7] - (last_out + last_in)).abs() < 1e-6);
        assert!(last_out < last_in);
    }

    #[test]
    fn crossfade_forwards_incoming_after_the_outgoing_track_ends() {
        let (incoming_tx, incoming_rx) = bounded(4);
        incoming_tx.send(vec![1.0_f32; 8]).unwrap();
        drop(incoming_tx);
        let mut mixer = CrossfadeMixer::new(incoming_rx, 0.5, 4, 2);

        let mut outgoing = vec![0.0_f32; 4];
        assert!(mixer.mix_outgoing(&mut outgoing));

        let first_forward = mixer.forward(1).expect("incoming chunk");
        assert_eq!(first_forward.len(), 2);
        assert!(first_forward.iter().all(|sample| (*sample - 1.0).abs() < 1e-6));

        let final_forward = mixer.forward(1).expect("incoming tail");
        assert_eq!(final_forward.len(), 2);
        assert!(final_forward.iter().all(|sample| (*sample - 1.0).abs() < 1e-6));
        assert!(mixer.forward(1).is_none());
    }

    #[test]
    fn crossfade_chains_the_next_transition_without_cutting_off_the_current_source() {
        let (first_tx, first_rx) = bounded(2);
        first_tx.send(vec![1.0_f32; 8]).unwrap();
        drop(first_tx);
        let mut mixer = CrossfadeMixer::new(first_rx, 1.0, 4, 2);

        let mut outgoing = vec![0.0_f32; 8];
        assert!(mixer.mix_outgoing(&mut outgoing));

        let (next_tx, next_rx) = bounded(4);
        next_tx.send(vec![0.5_f32; 16]).unwrap();
        drop(next_tx);
        mixer.start_next(next_rx, 1.0, 4);

        let transition = mixer.forward(4).expect("transition chunk");
        assert_eq!(transition.len(), 8);
        assert!(transition[0].abs() < 1e-6);
        let last_in = (3.0 * std::f32::consts::FRAC_PI_2 / 4.0).sin() * 0.5;
        assert!((transition[6] - last_in).abs() < 1e-6);

        let promoted = mixer.forward(4).expect("promoted source");
        assert_eq!(promoted.len(), 8);
        assert!(promoted.iter().all(|sample| (*sample - 0.5).abs() < 1e-6));
        assert!((mixer.advance_position(4) - 2.0).abs() < 1e-6);
    }

    #[test]
    fn replay_gain_uses_track_or_album_and_caps_at_peak() {
        let gain = ReplayGain {
            track_gain_db: Some(-6.0206),
            album_gain_db: Some(12.0),
            track_peak: Some(0.5),
            album_peak: Some(0.5),
        };
        assert!((replay_gain_linear(gain, NormalizationMode::Track) - 0.5).abs() < 1e-4);
        // Album gain +12 dB would clip a 0.5 peak, so gain is capped at 2x.
        assert!((replay_gain_linear(gain, NormalizationMode::Album) - 2.0).abs() < 1e-4);

        let peak_limited = ReplayGain {
            track_gain_db: Some(6.0206),
            track_peak: Some(0.8),
            ..ReplayGain::default()
        };
        assert!((replay_gain_linear(peak_limited, NormalizationMode::Track) - 1.25).abs() < 1e-4);

        let untagged = ReplayGain::default();
        assert_eq!(replay_gain_linear(untagged, NormalizationMode::Track), 1.0);
    }

    #[test]
    fn replay_gain_without_a_peak_only_attenuates() {
        let boost = ReplayGain {
            track_gain_db: Some(6.0),
            ..ReplayGain::default()
        };
        assert_eq!(replay_gain_linear(boost, NormalizationMode::Track), 1.0);

        let cut = ReplayGain {
            track_gain_db: Some(-6.0),
            ..ReplayGain::default()
        };
        assert!((replay_gain_linear(cut, NormalizationMode::Track) - 0.501).abs() < 0.01);
    }

    #[test]
    fn exclusive_path_applies_volume_and_limiter() {
        let mut processor = NativeDspProcessor::new();
        processor.set_settings(settings(false, 0.0, false));

        let mut chunk = vec![0.5_f32; 2];
        processor.process(&mut chunk, 2, 48_000, 0.5, true, true);
        assert!((chunk[0] - 0.25).abs() < 1e-5);

        processor.set_settings(settings(false, 0.0, true));
        let mut chunk = vec![1.0_f32; 2];
        processor.process(&mut chunk, 2, 48_000, 1.0, true, true);
        assert!(chunk[0] < 1.0);
        assert!(chunk[0] > 0.89);
    }
}