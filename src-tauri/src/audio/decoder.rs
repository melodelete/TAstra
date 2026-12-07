use std::collections::VecDeque;
use std::fs::File;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, anyhow};
use cpal::traits::{DeviceTrait, HostTrait};
use crossbeam_channel::{Receiver, RecvTimeoutError, Sender, TryRecvError, bounded};
use rubato::{
    Resampler, SincFixedIn, SincInterpolationParameters, SincInterpolationType, WindowFunction,
};
use symphonia::core::audio::{Audio, GenericAudioBufferRef};
use symphonia::core::codecs::audio::{
    AudioCodecParameters, AudioDecoder as SymphoniaAudioDecoder, AudioDecoderOptions,
};
use symphonia::core::formats::{FormatOptions, FormatReader, SeekMode, SeekTo, Track, probe::Hint};
use symphonia::core::io::{MediaSourceStream, MediaSourceStreamOptions};
use symphonia::core::meta::{MetadataOptions, StandardTag};
use symphonia::core::units::Time;
use symphonia::default::{get_codecs, get_probe};

use crate::audio::channel::ChannelMapper;
use crate::audio::dsp::VisualizerEngine;
use crate::audio::dsp::eq::BiquadFilter;
use crate::audio::dsp::spatial::SpatialProcessor;
use crate::audio::output::{
    AudioChunk, NativeOutputStatus, OutputParams, OutputSink, SharedVolume, SourceFormat,
    open_output,
};
use crate::audio::state::{
    AudioEngineConfig, CrossfadeTrack, DecoderCommand, EqFilterType, NativeDspSettings,
    NativeNormalizationSettings, NativeSpatialSettings, NormalizationMode, OutputDevice,
    PlaybackEvent, PlaybackOutputMode, SharedAudioState,
};
use crate::tags::ReplayGain;

mod crossfade;
mod decode_thread;
mod format;
mod native_dsp;
mod output;
#[cfg(test)]
mod tests;

use crossfade::CrossfadeMixer;
use format::{TrackMetadata, read_track_metadata, seek_format_to, track_duration_seconds};
use native_dsp::{NativeDspProcessor, replay_gain_linear};
pub use output::list_output_devices;

const CHUNK_SIZE: usize = 1024; // Frames per callback
const CHANNEL_BUFFER_SIZE: usize = 16; // Keep pause/seek latency low (~0.3s at 48kHz)

// Debug logging macro - only logs in debug builds
macro_rules! debug_log {
    ($($arg:tt)*) => {
        #[cfg(debug_assertions)]
        eprintln!($($arg)*);
    };
}

/// Decoder thread handle for communication
pub struct DecoderThread {
    command_tx: Sender<DecoderCommand>,
    visualizer: Arc<VisualizerEngine>,
    _thread_handle: thread::JoinHandle<()>,
}

impl DecoderThread {
    pub fn new(config: AudioEngineConfig, shared_state: SharedAudioState) -> Result<Self> {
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
        let visualizer =
            visualizer.unwrap_or_else(|| Arc::new(VisualizerEngine::new(shared_state.clone())));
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
        self.command_tx
            .send(cmd)
            .map_err(|e| anyhow!("Decoder thread disconnected: {}", e))
    }

    pub fn visualizer(&self) -> &Arc<VisualizerEngine> {
        &self.visualizer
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

struct OpenedTrack {
    format: Box<dyn FormatReader>,
    decoder: Box<dyn SymphoniaAudioDecoder>,
    track_id: u32,
    metadata: TrackMetadata,
    codec_name: String,
    in_rate: u32,
    in_channels: u16,
    bits_per_sample: u16,
    duration_sec: f64,
    total_frames: u64,
    start_frames: u64,
    media_path: PathBuf,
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
            if let Err(_e) = self.init_output_device(None) {
                debug_log!("[DECODER] Failed to initialize default audio device: {}", _e);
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
            if self.playing.load(Ordering::Acquire)
                && self.position_frames >= self.total_frames
                && self.total_frames > 0
            {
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
            DecoderCommand::PrepareCrossfade {
                track,
                duration_sec,
            } => {
                self.prepare_crossfade(track, duration_sec)?;
            }
            DecoderCommand::ClearCrossfade => {
                self.clear_crossfade();
            }
            DecoderCommand::SetDevice(device_id) => {
                self.init_output_device(Some(device_id))?;
            }
            DecoderCommand::SetOutputMode(mode, reply) => {
                let result = self
                    .set_output_mode(mode)
                    .map_err(|error| error.to_string());
                let _ = reply.send(result);
            }
            DecoderCommand::SetNativeDspSettings(settings, reply) => {
                self.normalization = settings.normalization;
                self.stereo_upmix = settings.stereo_upmix;
                let result = {
                    let mut processor = self.dsp_processor.lock().expect("audio mutex poisoned");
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
                    let mut failed = status.lock().expect("audio mutex poisoned");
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

        let status_snapshot = {
            self.native_status
                .lock()
                .expect("audio mutex poisoned")
                .clone()
        };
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
        let status = {
            self.native_status
                .lock()
                .expect("audio mutex poisoned")
                .clone()
        };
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
        let OpenedTrack {
            format,
            decoder,
            track_id,
            metadata,
            codec_name,
            in_rate,
            in_channels,
            bits_per_sample,
            duration_sec,
            total_frames,
            start_frames,
            media_path,
        } = self.open_track(&path, start_pos)?;

        // ReplayGain normalization is a processed-path feature. Bit-perfect
        // PCM must stay untouched. A missing tag or disabled setting is unity.
        let normalization_gain =
            if self.normalization.enabled && self.output_mode != PlaybackOutputMode::BitPerfect {
                replay_gain_linear(
                    crate::tags::read_replay_gain(&media_path),
                    self.normalization.mode,
                )
            } else {
                1.0
            };

        self.configure_output(in_rate, in_channels, bits_per_sample)?;

        let out_rate = self.config.sample_rate;
        let out_channels = self.config.channels;
        self.configure_resampler(in_rate, in_channels)?;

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
            let mut gen_lock = self.track_generation.lock().expect("audio mutex poisoned");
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

        decode_thread::spawn(decode_thread::DecodeThreadParams {
            format,
            decoder,
            track_id,
            audio_tx: self.audio_tx.clone(),
            playing: self.playing.clone(),
            thread_path: path.clone(),
            next_track_path: Arc::new(Mutex::new(self.next_track_path.take())),
            shared_state: self.shared_state.clone(),
            position_frames: Arc::new(Mutex::new(start_frames)),
            resampler: self.resampler.take(),
            resample_ratio: self.resample_ratio,
            out_channels: out_channels as usize,
            stereo_upmix: self.stereo_upmix,
            my_generation,
            track_generation,
            normalization_gain,
            dsp_processor,
            dsp_volume,
            crossfade,
            source_mode,
            native_dsp,
            dsp_applies_volume,
            in_rate,
            out_rate,
        });

        // Start new track (for main thread's track-end detection)
        self.playing.store(true, Ordering::Release);
        self.flush_epoch.fetch_add(1, Ordering::AcqRel);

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

    fn open_track(&self, path: &str, start_pos: Option<f64>) -> Result<OpenedTrack> {
        let media_path = match self.config.remote_playback.as_ref() {
            Some(remote) => remote.resolve(path)?.unwrap_or_else(|| PathBuf::from(path)),
            None => PathBuf::from(path),
        };
        // Open file and probe format
        let file = File::open(&media_path)
            .with_context(|| format!("Failed to open audio file: {}", media_path.display()))?;
        let mss = MediaSourceStream::new(Box::new(file), MediaSourceStreamOptions::default());

        let mut hint = Hint::new();
        if let Some(ext) = media_path.extension().and_then(|e| e.to_str()) {
            hint.with_extension(ext);
        }

        let probed = get_probe()
            .probe(
                &hint,
                mss,
                FormatOptions::default(),
                MetadataOptions::default(),
            )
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
        let in_channels = params
            .channels
            .as_ref()
            .map(|c| c.count() as u16)
            .unwrap_or(2);
        let bits_per_sample = params.bits_per_sample.unwrap_or(16) as u16;

        let decoder_reg = get_codecs()
            .get_audio_decoder(params.codec)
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

        Ok(OpenedTrack {
            format,
            decoder,
            track_id,
            metadata,
            codec_name,
            in_rate,
            in_channels,
            bits_per_sample,
            duration_sec,
            total_frames,
            start_frames,
            media_path,
        })
    }

    fn configure_output(
        &mut self,
        in_rate: u32,
        in_channels: u16,
        bits_per_sample: u16,
    ) -> Result<()> {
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
                crate::audio::output::widest_output_channels(device_id.as_deref(), in_rate)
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
                crate::audio::output::widest_output_channels(device_id.as_deref(), in_rate)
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

        Ok(())
    }

    fn configure_resampler(&mut self, in_rate: u32, in_channels: u16) -> Result<()> {
        let out_rate = self.config.sample_rate;
        let out_channels = self.config.channels;

        self.resample_ratio = out_rate as f64 / in_rate as f64;
        eprintln!(
            "[DECODER] Sample rate: in={}, out={}, ratio={}, channels: in={}, out={}",
            in_rate, out_rate, self.resample_ratio, in_channels, out_channels
        );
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
        *self.volume.lock().expect("audio mutex poisoned") = clamped;
        self.shared_state.update_state(|state| {
            state.volume = clamped;
        });
        self.shared_state
            .emit_event(crate::audio::state::PlaybackEvent::VolumeChanged(clamped));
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
            let mixer = self.crossfade.lock().expect("audio mutex poisoned");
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
            let mut mixer = self.crossfade.lock().expect("audio mutex poisoned");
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
        *self.crossfade.lock().expect("audio mutex poisoned") = None;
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
            self.shared_state
                .emit_event(crate::audio::state::PlaybackEvent::TrackEnded { next_queued: false });
        }
    }
}
