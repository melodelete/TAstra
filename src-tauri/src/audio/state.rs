use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

use crate::audio::dsp::VisualizerFrame;
use crate::audio::output::NativeOutputStatus;

/// TAstra-style playback paths supported by this recreation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PlaybackOutputMode {
    Standard,
    Exclusive,
    BitPerfect,
}

impl Default for PlaybackOutputMode {
    fn default() -> Self {
        Self::Standard
    }
}

impl std::fmt::Display for PlaybackOutputMode {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Standard => write!(f, "standard"),
            Self::Exclusive => write!(f, "exclusive"),
            Self::BitPerfect => write!(f, "bitperfect"),
        }
    }
}

impl std::str::FromStr for PlaybackOutputMode {
    type Err = ();

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.to_lowercase().as_str() {
            "bitperfect" => Ok(Self::BitPerfect),
            "exclusive" => Ok(Self::Exclusive),
            "standard" => Ok(Self::Standard),
            _ => Err(()),
        }
    }
}

/// EQ filter shapes used by the native DSP playback path.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EqFilterType {
    Peaking,
    LowShelf,
    HighShelf,
    HighPass,
    LowPass,
}

impl Default for EqFilterType {
    fn default() -> Self {
        Self::Peaking
    }
}

/// One 20-band EQ band for the native DSP playback path.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NativeEqBand {
    pub index: u8,
    pub enabled: bool,
    pub filter_type: EqFilterType,
    pub frequency: f32,
    pub gain_db: f32,
    pub q: f32,
}

/// Spatial processing settings for the processed native playback path.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NativeSpatialSettings {
    pub enabled: bool,
    /// Stereo width multiplier: 0 collapses to mono, 1 keeps the source image.
    pub width: f32,
    /// Low-frequency crossfeed amount from 0 to 1.
    pub crossfeed: f32,
}

impl Default for NativeSpatialSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            width: 1.0,
            crossfeed: 0.0,
        }
    }
}

/// ReplayGain selection: per-track or per-album gain.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NormalizationMode {
    #[default]
    Track,
    Album,
}

/// ReplayGain normalization settings for the processed playback paths.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct NativeNormalizationSettings {
    pub enabled: bool,
    pub mode: NormalizationMode,
}

/// Settings for the processed native playback path.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NativeDspSettings {
    pub eq_enabled: bool,
    pub preamp_db: f32,
    pub limiter_enabled: bool,
    pub bands: Vec<NativeEqBand>,
    #[serde(default)]
    pub spatial: NativeSpatialSettings,
    #[serde(default)]
    pub normalization: NativeNormalizationSettings,
    /// Spread stereo sources across the available surround layout.
    #[serde(default)]
    pub stereo_upmix: bool,
}

impl Default for NativeDspSettings {
    fn default() -> Self {
        Self {
            eq_enabled: true,
            preamp_db: 0.0,
            limiter_enabled: true,
            bands: Vec::new(),
            spatial: NativeSpatialSettings::default(),
            normalization: NativeNormalizationSettings::default(),
            stereo_upmix: false,
        }
    }
}

/// Output device information
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OutputDevice {
    pub id: String,
    pub name: String,
    pub is_default: bool,
    pub sample_rates: Vec<u32>,
    pub max_channels: u16,
}

/// Playback state shared between threads
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlaybackState {
    pub playing: bool,
    pub position_sec: f64,
    pub duration_sec: f64,
    pub volume: f32,
    pub track_path: Option<String>,
    pub track_title: Option<String>,
    pub track_artist: Option<String>,
    pub track_album: Option<String>,
    pub track_sample_rate: u32,
    pub track_channels: u16,
    pub track_bit_depth: u16,
    pub track_codec: String,
    pub device_id: Option<String>,
    pub sample_rate: u32,
    pub track_ended: bool,
    pub output_mode: PlaybackOutputMode,
    pub bit_perfect_requested: bool,
    pub exclusive_dsp_requested: bool,
    pub native_status: Option<NativeOutputStatus>,
}

impl Default for PlaybackState {
    fn default() -> Self {
        Self {
            playing: false,
            position_sec: 0.0,
            duration_sec: 0.0,
            volume: 1.0,
            track_path: None,
            track_title: None,
            track_artist: None,
            track_album: None,
            track_sample_rate: 48000,
            track_channels: 2,
            track_bit_depth: 16,
            track_codec: String::new(),
            device_id: None,
            sample_rate: 48000,
            track_ended: false,
            output_mode: PlaybackOutputMode::default(),
            bit_perfect_requested: false,
            exclusive_dsp_requested: false,
            native_status: None,
        }
    }
}

/// Events emitted from the audio engine
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", content = "data")]
pub enum PlaybackEvent {
    StateChanged(PlaybackState),
    TrackEnded { next_queued: bool },
    Error(String),
    DeviceChanged { device_id: String },
    VolumeChanged(f32),
    PositionChanged(f64),
    DurationChanged(f64),
    VisualizerData(VisualizerFrame),
}

/// Shared audio state accessible from multiple threads
#[derive(Clone)]
pub struct SharedAudioState {
    state: Arc<Mutex<PlaybackState>>,
    event_tx: Arc<Mutex<Option<tokio::sync::broadcast::Sender<PlaybackEvent>>>>,
    silent: bool,
}

impl SharedAudioState {
    pub fn new() -> Self {
        Self {
            state: Arc::new(Mutex::new(PlaybackState::default())),
            event_tx: Arc::new(Mutex::new(None)),
            silent: false,
        }
    }

    /// Fork with an isolated state but the same event bus. State changes from a
    /// crossfade source must not overwrite the main playback state; the source
    /// still shares the bus for non-state events.
    pub fn silent_fork(&self) -> Self {
        Self {
            state: Arc::new(Mutex::new(self.get_state())),
            event_tx: self.event_tx.clone(),
            silent: true,
        }
    }

    pub fn set_event_sender(&self, tx: tokio::sync::broadcast::Sender<PlaybackEvent>) {
        *self.event_tx.lock().unwrap() = Some(tx);
    }

    pub fn get_state(&self) -> PlaybackState {
        self.state.lock().unwrap().clone()
    }

    pub fn update_state<F>(&self, f: F)
    where
        F: FnOnce(&mut PlaybackState),
    {
        let mut state = self.state.lock().unwrap();
        f(&mut state);
        // Emit state changed event
        if !self.silent {
            if let Some(tx) = &*self.event_tx.lock().unwrap() {
                let _ = tx.send(PlaybackEvent::StateChanged(state.clone()));
            }
        }
    }

    pub fn emit_event(&self, event: PlaybackEvent) {
        if let Some(tx) = &*self.event_tx.lock().unwrap() {
            let _ = tx.send(event);
        }
    }
}

impl Default for SharedAudioState {
    fn default() -> Self {
        Self::new()
    }
}

/// Configuration for the audio engine
#[derive(Debug, Clone)]
pub struct AudioEngineConfig {
    pub channels: u16,
    pub sample_rate: u32,
    pub remote_playback:
        Option<Arc<crate::network::media_server::playback::RemotePlaybackResolver>>,
}

impl Default for AudioEngineConfig {
    fn default() -> Self {
        Self {
            channels: 2,
            sample_rate: 48000,
            remote_playback: None,
        }
    }
}

/// Track metadata published when a crossfade starts. The queue is owned by the
/// frontend, so it supplies the incoming track details alongside its path.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CrossfadeTrack {
    pub path: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub artist: Option<String>,
    #[serde(default)]
    pub album: Option<String>,
    pub duration_sec: f64,
    #[serde(default)]
    pub sample_rate: u32,
    #[serde(default)]
    pub channels: u16,
    #[serde(default)]
    pub bit_depth: u16,
    #[serde(default)]
    pub codec: String,
}

/// Internal command sent to the decoder thread
#[derive(Debug)]
pub enum DecoderCommand {
    Play {
        path: String,
        start_pos: Option<f64>,
    },
    Pause,
    Resume,
    Seek(f64),
    SetVolume(f32),
    QueueNext {
        path: String,
    },
    PrepareCrossfade {
        track: CrossfadeTrack,
        duration_sec: f64,
    },
    ClearCrossfade,
    SetDevice(String),
    SetOutputMode(
        PlaybackOutputMode,
        tokio::sync::oneshot::Sender<Result<(), String>>,
    ),
    SetNativeDspSettings(
        NativeDspSettings,
        tokio::sync::oneshot::Sender<Result<(), String>>,
    ),
}
