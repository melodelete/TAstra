use std::fs::File;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use anyhow::{anyhow, Context, Result};
use cpal::{FromSample, traits::{DeviceTrait, HostTrait, StreamTrait}};
use crossbeam_channel::{bounded, Receiver, Sender, TryRecvError};
use rubato::{Resampler, SincFixedIn, SincInterpolationParameters, SincInterpolationType, WindowFunction};
use symphonia::core::audio::{Audio, GenericAudioBufferRef};
use symphonia::core::codecs::audio::AudioDecoderOptions;
use symphonia::core::formats::{FormatOptions, FormatReader, probe::Hint};
use symphonia::core::io::{MediaSourceStream, MediaSourceStreamOptions};
use symphonia::core::meta::MetadataOptions;
use symphonia::default::{get_codecs, get_probe};

use crate::audio::dsp::eq::BiquadFilter;
use crate::audio::dsp::VisualizerEngine;
use crate::audio::state::{
    AudioEngineConfig, DecoderCommand, EqFilterType, NativeDspSettings, OutputDevice,
    PlaybackOutputMode, SharedAudioState,
};

/// Shared volume control for real-time updates from UI
type SharedVolume = Arc<Mutex<f32>>;

const CHUNK_SIZE: usize = 1024; // Frames per callback
const CHANNEL_BUFFER_SIZE: usize = 64; // Number of chunks to buffer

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
    pub fn new(
        config: AudioEngineConfig,
        shared_state: SharedAudioState,
    ) -> Result<Self> {
        let (cmd_tx, cmd_rx) = bounded(32);
        let visualizer = Arc::new(VisualizerEngine::new(shared_state.clone()));
        visualizer.clone().spawn();

        let decoder_visualizer = visualizer.clone();
        let thread_handle = thread::spawn(move || {
            let mut decoder = AudioDecoder::new(config, shared_state, decoder_visualizer);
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

/// Audio sample buffer for inter-thread communication
type AudioChunk = Vec<f32>;

/// A small native DSP chain used by the Exclusive • DSP playback path.
/// It runs on decoded PCM before the samples are handed to the device.
struct NativeDspProcessor {
    settings: NativeDspSettings,
    filters: Vec<Vec<BiquadFilter>>,
    built_rate: u32,
    built_channels: u16,
    dirty: bool,
}

impl NativeDspProcessor {
    fn new() -> Self {
        Self {
            settings: NativeDspSettings::default(),
            filters: Vec::new(),
            built_rate: 0,
            built_channels: 0,
            dirty: true,
        }
    }

    fn set_settings(&mut self, settings: NativeDspSettings) {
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

    fn process(&mut self, chunk: &mut [f32], channels: usize, sample_rate: u32, volume: f32) {
        if chunk.is_empty() || channels == 0 {
            return;
        }

        self.ensure_filters(sample_rate, channels);
        let preamp_gain = 10.0_f32.powf(self.settings.preamp_db.clamp(-24.0, 24.0) / 20.0);
        let gain = volume.clamp(0.0, 1.0) * preamp_gain;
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
                if limiter_enabled {
                    value = soft_limit(value);
                }
                *sample = value.clamp(-1.0, 1.0);
            }
        }
    }
}

/// Soft-knee ceiling approximating Astra's native safety limiter.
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

/// Main audio decoder running on a dedicated thread
struct AudioDecoder {
    config: AudioEngineConfig,
    shared_state: SharedAudioState,
    visualizer: Arc<VisualizerEngine>,

    // CPAL stream
    stream: Option<cpal::Stream>,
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
    playing: Arc<Mutex<bool>>,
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
}

impl AudioDecoder {
    fn new(
        config: AudioEngineConfig,
        shared_state: SharedAudioState,
        visualizer: Arc<VisualizerEngine>,
    ) -> Self {
        let (audio_tx, audio_rx) = bounded(CHANNEL_BUFFER_SIZE);

        Self {
            config,
            shared_state,
            visualizer,
            stream: None,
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
            playing: Arc::new(Mutex::new(false)),
            position_frames: 0,
            total_frames: 0,
            volume: Arc::new(Mutex::new(1.0f32)),
            next_track_path: None,
            resampler: None,
            resample_ratio: 1.0,
            output_mode: PlaybackOutputMode::default(),
            dsp_processor: Arc::new(Mutex::new(NativeDspProcessor::new())),
        }
    }

    fn run(&mut self, cmd_rx: Receiver<DecoderCommand>) {
        debug_log!("[DECODER] run() started, initializing output device...");
        // Initialize default output device
        if let Err(e) = self.init_output_device(None) {
            debug_log!("[DECODER] Failed to initialize default audio device: {}", e);
        } else {
            debug_log!("[DECODER] Output device initialized successfully");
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
            if *self.playing.lock().unwrap() && self.position_frames >= self.total_frames && self.total_frames > 0 {
                self.handle_track_end();
            }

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
            DecoderCommand::SetDevice(device_id) => {
                self.init_output_device(Some(device_id))?;
            }
            DecoderCommand::SetOutputMode(mode, reply) => {
                let result = self.set_output_mode(mode).map_err(|error| error.to_string());
                let _ = reply.send(result);
            }
            DecoderCommand::SetNativeDspSettings(settings, reply) => {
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

        // Astra stops playback when the output path changes.
        if *self.playing.lock().unwrap() {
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
            if let Err(error) = self.init_output_device_with_format(
                device_id,
                if mode == PlaybackOutputMode::BitPerfect {
                    Some((source_rate, source_channels, source_bits))
                } else {
                    None
                },
            ) {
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

    /// A 32-bit float has a 24-bit significand, so it carries 16/24-bit integer
    /// samples exactly after the decoder's f32 conversion. Wider integer sources
    /// cannot be carried losslessly by this path.
    fn sample_format_can_carry_source(bits_per_sample: u16, format: cpal::SampleFormat) -> bool {
        match format {
            cpal::SampleFormat::I16 => bits_per_sample <= 16,
            cpal::SampleFormat::I32 | cpal::SampleFormat::F32 => bits_per_sample <= 24,
            _ => false,
        }
    }

    fn preferred_sample_formats(bits_per_sample: u16) -> &'static [cpal::SampleFormat] {
        if bits_per_sample <= 16 {
            &[
                cpal::SampleFormat::F32,
                cpal::SampleFormat::I16,
                cpal::SampleFormat::I32,
            ]
        } else if bits_per_sample <= 24 {
            &[cpal::SampleFormat::F32, cpal::SampleFormat::I32]
        } else {
            &[]
        }
    }

    fn init_output_device(&mut self, device_id: Option<String>) -> Result<()> {
        self.init_output_device_with_format(device_id, None)
    }

    fn init_output_device_with_format(
        &mut self,
        device_id: Option<String>,
        desired: Option<(u32, u16, u16)>,
    ) -> Result<()> {
        let host = cpal::default_host();

        let device = if let Some(id) = &device_id {
            host.output_devices()?
                .find(|d| d.name().map(|n| n == *id).unwrap_or(false))
                .ok_or_else(|| anyhow!("Output device not found: {}", id))?
        } else {
            host.default_output_device()
                .ok_or_else(|| anyhow!("No default output device found"))?
        };

        let device_name = device.name().unwrap_or_else(|_| "Unknown".to_string());
        let supported_config = if let Some((rate, channels, source_bits)) = desired {
            let candidates: Vec<_> = device
                .supported_output_configs()?
                .filter(|config| {
                    config.channels() == channels
                        && config.min_sample_rate().0 <= rate
                        && rate <= config.max_sample_rate().0
                        && Self::sample_format_can_carry_source(source_bits, config.sample_format())
                })
                .collect();

            let selected = Self::preferred_sample_formats(source_bits)
                .iter()
                .find_map(|format| {
                    candidates
                        .iter()
                        .find(|config| config.sample_format() == *format)
                })
                .or_else(|| candidates.first())
                .ok_or_else(|| anyhow!(
                    "Bit-perfect playback needs a lossless wire format for {}-bit audio at {}Hz / {}ch, but this device does not offer one",
                    source_bits,
                    rate,
                    channels
                ))?
                .clone();

            selected.with_sample_rate(cpal::SampleRate(rate))
        } else {
            device.default_output_config()?
        };
        let sample_rate = supported_config.sample_rate().0;
        let channels = supported_config.channels();
        let sample_format = supported_config.sample_format();

        debug_log!("[AUDIO] Output device: {} @ {}Hz {}ch {:?}", device_name, sample_rate, channels, sample_format);

        if let Some((desired_rate, desired_channels, source_bits)) = desired {
            if sample_rate != desired_rate
                || channels != desired_channels
                || !Self::sample_format_can_carry_source(source_bits, sample_format)
            {
                return Err(anyhow!(
                    "Bit-perfect playback could not open a lossless {}Hz / {}ch / {}-bit wire format; device selected {}Hz / {}ch / {:?}",
                    desired_rate,
                    desired_channels,
                    source_bits,
                    sample_rate,
                    channels,
                    sample_format
                ));
            }
        }

        // Close existing stream
        if let Some(stream) = self.stream.take() {
            drop(stream);
        }

        // Create new audio channel - blocking send will pace the decoder
        let (audio_tx, audio_rx) = bounded(CHANNEL_BUFFER_SIZE);
        self.audio_tx = audio_tx;
        self.audio_rx = audio_rx;

        // Build output stream with explicit config
        let stream_config: cpal::StreamConfig = supported_config.into();
        debug_log!("[AUDIO] Building stream with config: {:?}", stream_config);

        let bypass_volume = self.output_mode != PlaybackOutputMode::Standard;
        let stream = match sample_format {
            cpal::SampleFormat::F32 => self.build_stream::<f32>(&device, &stream_config, channels, bypass_volume),
            cpal::SampleFormat::I16 => self.build_stream::<i16>(&device, &stream_config, channels, bypass_volume),
            cpal::SampleFormat::U16 => self.build_stream::<u16>(&device, &stream_config, channels, bypass_volume),
            cpal::SampleFormat::I32 => self.build_stream::<i32>(&device, &stream_config, channels, bypass_volume),
            cpal::SampleFormat::I64 => self.build_stream::<i64>(&device, &stream_config, channels, bypass_volume),
            cpal::SampleFormat::U32 => self.build_stream::<u32>(&device, &stream_config, channels, bypass_volume),
            cpal::SampleFormat::U64 => self.build_stream::<u64>(&device, &stream_config, channels, bypass_volume),
            _ => return Err(anyhow!("Unsupported sample format")),
        }?;

        debug_log!("[AUDIO] Stream created, calling play()...");
        if let Err(e) = stream.play() {
            debug_log!("[AUDIO] Stream play error: {:?}", e);
            return Err(anyhow!("Failed to start audio stream: {}", e));
        }
        debug_log!("[AUDIO] Stream playing!");

        self.stream = Some(stream);
        self.current_device_id = Some(device_name.clone());
        self.config.sample_rate = sample_rate;
        self.config.channels = channels;
        self.visualizer.set_sample_rate(sample_rate);

        // Update shared state
        self.shared_state.update_state(|state| {
            state.device_id = self.current_device_id.clone();
            state.sample_rate = sample_rate;
        });

        self.shared_state.emit_event(crate::audio::state::PlaybackEvent::DeviceChanged {
            device_id: self.current_device_id.clone().unwrap_or_default(),
        });

        Ok(())
    }

    fn build_stream<T: cpal::Sample + cpal::SizedSample + cpal::FromSample<f32> + Send + 'static>(
        &self,
        device: &cpal::Device,
        config: &cpal::StreamConfig,
        channels: u16,
        bypass_volume: bool,
    ) -> Result<cpal::Stream> {
        let audio_rx = self.audio_rx.clone();
        let channels_usize = channels as usize;
        let volume = self.volume.clone();
        let visualizer = self.visualizer.clone();
        // Ring buffer to handle mismatch between decoder chunk size and CPAL buffer size
        let ring_buffer = Arc::new(Mutex::new(Vec::<f32>::new()));

        let err_fn = |err| eprintln!("[CPAL ERROR] Audio stream error: {:?}", err);

        let ring_buffer_cb = ring_buffer.clone();
        let callback_count = Arc::new(Mutex::new(0u64));
        let callback_count_cb = callback_count.clone();
        let stream = device.build_output_stream(
            config,
            move |data: &mut [T], _: &cpal::OutputCallbackInfo| {
                let frames = data.len() / channels_usize;
                let needed = frames * channels_usize;
                let vol = *volume.lock().unwrap();

                // Fill ring buffer from channel until we have enough
                let rb_len_before = {
                    let mut rb = ring_buffer_cb.lock().unwrap();
                    while rb.len() < needed {
                        match audio_rx.try_recv() {
                            Ok(audio_data) => {
                                // Bit-perfect mode bypasses app volume; samples go to the device unchanged.
                                if bypass_volume {
                                    rb.extend(audio_data);
                                } else {
                                    for sample in audio_data {
                                        rb.push(sample * vol);
                                    }
                                }
                            }
                            Err(_) => break, // No more data available
                        }
                    }
                    rb.len()
                };

                let count = {
                    let mut c = callback_count_cb.lock().unwrap();
                    *c += 1;
                    *c
                };
                // Log volume and ring buffer status
                if rb_len_before > 0 && count % 100 == 0 {
                    eprintln!("[CPAL-CB] callback #{}, frames={}, needed={}, rb_before={}, vol={}", count, frames, needed, rb_len_before, vol);
                }

                // Consume from ring buffer
                let mut chunk = vec![0.0f32; needed];
                {
                    let mut rb = ring_buffer_cb.lock().unwrap();
                    if rb.len() >= needed {
                        chunk.copy_from_slice(&rb[..needed]);
                        rb.drain(..needed);
                    } else if !rb.is_empty() {
                        // Partial data - copy what we have, rest stays silence
                        chunk[..rb.len()].copy_from_slice(&rb);
                        rb.clear();
                    }
                    // If rb is empty, chunk stays zeros (silence)
                }

                // Debug: log first few samples
                if rb_len_before > 0 && count % 100 == 0 && chunk.len() >= 4 {
                    eprintln!("[CPAL-CB] samples: {:?}", &chunk[..4]);
                }

                // Tap the exact post-volume PCM sent to the device. The analyser
                // owns its own buffers, so this stays cheap on the audio thread.
                visualizer.push_samples(&chunk);

                // Write to output buffer - convert f32 to target sample type
                for frame in 0..frames {
                    for ch in 0..channels_usize {
                        let sample_val = chunk[frame * channels_usize + ch];
                        let converted = <T as FromSample<f32>>::from_sample_(sample_val);
                        data[frame * channels_usize + ch] = converted;
                    }
                }
            },
            err_fn,
            None,
        )?;

        Ok(stream)
    }

    fn play_track(&mut self, path: String, start_pos: Option<f64>) -> Result<()> {
        self.visualizer.reset();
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

        // Calculate duration by decoding all packets
        eprintln!("[DECODER] Starting duration calculation...");
        let mut total_frames: u64 = 0;
        loop {
            match format.next_packet() {
                Ok(Some(pkt)) if pkt.track_id == track_id => {
                    if let Ok(decoded) = decoder.decode(&pkt) {
                        total_frames += decoded.frames() as u64;
                    }
                }
                Ok(Some(_)) => continue,
                Ok(None) => break,
                Err(_) => break,
            }
        }

        let duration_sec = if in_rate > 0 && in_channels > 0 {
            total_frames as f64 / in_rate as f64 / in_channels as f64
        } else {
            0.0
        };
        eprintln!("[DECODER] Duration calculation done: {} frames = {:.2}s", total_frames, duration_sec);

        // Re-open file for actual playback (the first format reader was consumed during duration calculation)
        // FormatReader::reset() is not object-safe, so we re-open the file
        eprintln!("[DECODER] Re-opening file for playback...");
        let file = File::open(&path)
            .with_context(|| format!("Failed to re-open audio file for playback: {}", path))?;
        let mss = MediaSourceStream::new(Box::new(file), MediaSourceStreamOptions::default());
        let probed = get_probe()
            .probe(&hint, mss, FormatOptions::default(), MetadataOptions::default())
            .context("Failed to probe audio format (re-open for playback)")?;
        format = probed;

        // Re-create decoder for the new format reader
        let params = format.tracks()[0]
            .codec_params
            .as_ref()
            .and_then(|c| c.audio())
            .ok_or_else(|| anyhow!("No audio codec parameters after re-open"))?;
        let decoder_reg = get_codecs().get_audio_decoder(params.codec)
            .ok_or_else(|| anyhow!("No decoder for codec after re-open: {}", codec_name))?;
        decoder = (decoder_reg.factory)(params, &AudioDecoderOptions::default())
            .context("Failed to create decoder after re-open")?;
        eprintln!("[DECODER] Decoder recreated for playback, resample_ratio={}, resampler={:?}", self.resample_ratio, self.resampler.is_some());

        // Bit-perfect path: the output stream must match the source exactly.
        // Fail closed (like Astra) instead of silently resampling or changing format.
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
            // Ensure the stream was built with DSP volume bypass even if the mode
            // was changed before any track was loaded.
            let device_id = self.current_device_id.clone();
            self.init_output_device(device_id)?;
        }

        // Setup resampler if needed
        let out_rate = self.config.sample_rate;
        let out_channels = self.config.channels;

        self.resample_ratio = out_rate as f64 / in_rate as f64;
        eprintln!("[DECODER] Sample rate: in={}, out={}, ratio={}, channels: in={}, out={}", in_rate, out_rate, self.resample_ratio, in_channels, out_channels);
        if in_rate != out_rate || in_channels != out_channels {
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
                in_channels as usize,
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
        self.position_frames = 0;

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
        let native_dsp = self.output_mode == PlaybackOutputMode::Exclusive;

        // Apply start position if provided
        if let Some(pos) = start_pos {
            self.seek_internal(pos, &mut *format, track_id, &mut decoder)?;
        }

        // Start new track (for main thread's track-end detection)
        *self.playing.lock().unwrap() = true;

        // Start decoding thread using shared playing flag and generation
        let audio_tx = self.audio_tx.clone();
        let playing_clone = self.playing.clone();
        let _path_for_thread = path.clone(); // Clone for the thread
        let _duration = duration_sec;
        let _sample_rate = in_rate;
        let _channels = in_channels;
        let _bit_depth = self.current_bit_depth;
        let _codec = codec_name.clone();
        let next_track_path = Arc::new(Mutex::new(self.next_track_path.take()));
        let shared_state = self.shared_state.clone();
        let position_frames = Arc::new(Mutex::new(0u64));
        let _total_frames = total_frames;
        let mut resampler = self.resampler.take();
        let _resample_ratio = self.resample_ratio;
        let out_channels = out_channels as usize;
        let in_channels_usize = in_channels as usize;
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

            loop {
                // Check if we should stop - use generation check only (playing flag is shared and causes races)
                let current_gen = *track_generation.lock().unwrap();
                if my_generation != current_gen {
                    eprintln!("[DECODER-THREAD] Generation mismatch: my_gen={}, current_gen={}, stopping decoder thread", my_generation, current_gen);
                    break;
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
                        let input_refs: Vec<&[f32]> = input_channels.iter()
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
                        if native_dsp {
                            let volume = *dsp_volume.lock().unwrap();
                            dsp_processor
                                .lock()
                                .unwrap()
                                .process(&mut chunk, out_channels, out_rate, volume);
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
                                let src_ch = ch.min(channels_decoded - 1);
                                output_buffer[frame * out_channels + ch] = input_channels[src_ch][frames_processed + frame];
                            }
                        }

                        // Push to audio channel (blocking - paces decoder to output rate)
                        let send_len = chunk_frames * out_channels;
                        let mut chunk = output_buffer[..send_len].to_vec();
                        if native_dsp {
                            let volume = *dsp_volume.lock().unwrap();
                            dsp_processor
                                .lock()
                                .unwrap()
                                .process(&mut chunk, out_channels, out_rate, volume);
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
                                let src_ch = ch.min(channels_decoded - 1);
                                output_buffer[frame * out_channels + ch] = input_channels[src_ch][frames_processed + frame];
                            }
                        }

                        // Push to audio channel (blocking - paces decoder to output rate)
                        let send_len = chunk_frames * out_channels;
                        let mut chunk = output_buffer[..send_len].to_vec();
                        if native_dsp {
                            let volume = *dsp_volume.lock().unwrap();
                            dsp_processor
                                .lock()
                                .unwrap()
                                .process(&mut chunk, out_channels, out_rate, volume);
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

                // Update position
                *position_frames.lock().unwrap() += frames as u64;

                // Emit position update periodically
                let pos_frames = *position_frames.lock().unwrap();
                if pos_frames % (in_rate as u64) == 0 {
                    let pos_sec = pos_frames as f64 / in_rate as f64 / channels_decoded as f64;
                    shared_state.update_state(|state| {
                        state.position_sec = pos_sec;
                    });
                }
            }

            // Track ended
            *playing_clone.lock().unwrap() = false;

            // Check if there's a next track queued
            let next_queued = next_path.is_some();

            shared_state.update_state(|state| {
                state.playing = false;
                state.track_ended = true;
            });
            shared_state.emit_event(crate::audio::state::PlaybackEvent::TrackEnded { next_queued });
        });

        // Update shared state
        self.shared_state.update_state(|state| {
            state.playing = true;
            state.position_sec = start_pos.unwrap_or(0.0);
            state.duration_sec = duration_sec;
            state.track_path = Some(path);
            state.track_sample_rate = in_rate;
            state.track_channels = in_channels;
            state.track_bit_depth = self.current_bit_depth;
            state.track_codec = codec_name;
            state.track_ended = false;
        });

        Ok(())
    }

    fn seek_internal(&mut self, pos: f64, format: &mut dyn FormatReader, track_id: u32, decoder: &mut Box<dyn symphonia::core::codecs::audio::AudioDecoder>) -> Result<()> {
        // Symphonia doesn't have easy seeking, so we decode from start
        // For production, implement proper seeking with index
        let target_frames = (pos * self.current_sample_rate as f64 * self.current_channels as f64) as u64;
        let mut decoded_frames: u64 = 0;

        while decoded_frames < target_frames {
            match format.next_packet() {
                Ok(Some(pkt)) if pkt.track_id == track_id => {
                    if let Ok(decoded) = decoder.decode(&pkt) {
                        decoded_frames += decoded.frames() as u64;
                    }
                }
                Ok(Some(_)) => continue,
                Ok(None) => break,
                Err(_) => break,
            }
        }
        self.position_frames = decoded_frames;
        Ok(())
    }

    fn seek(&mut self, pos: f64) -> Result<()> {
        // For now, just update position - real seeking would require decoder restart
        self.shared_state.update_state(|state| {
            state.position_sec = pos.clamp(0.0, state.duration_sec);
        });
        Ok(())
    }

    fn pause(&mut self) -> Result<()> {
        *self.playing.lock().unwrap() = false;
        self.shared_state.update_state(|state| {
            state.playing = false;
        });
        Ok(())
    }

    fn resume(&mut self) -> Result<()> {
        *self.playing.lock().unwrap() = true;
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

    fn handle_track_end(&mut self) {
        if let Some(next_path) = self.next_track_path.take() {
            // Start next track seamlessly
            let _ = self.play_track(next_path, None);
        } else {
            *self.playing.lock().unwrap() = false;
            self.shared_state.update_state(|state| {
                state.playing = false;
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