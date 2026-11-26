use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

use crate::audio::dsp::VisualizerFrame;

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
    pub track_sample_rate: u32,
    pub track_channels: u16,
    pub track_bit_depth: u16,
    pub track_codec: String,
    pub device_id: Option<String>,
    pub sample_rate: u32,
    pub track_ended: bool,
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
            track_sample_rate: 48000,
            track_channels: 2,
            track_bit_depth: 16,
            track_codec: String::new(),
            device_id: None,
            sample_rate: 48000,
            track_ended: false,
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
}

impl SharedAudioState {
    pub fn new() -> Self {
        Self {
            state: Arc::new(Mutex::new(PlaybackState::default())),
            event_tx: Arc::new(Mutex::new(None)),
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
        if let Some(tx) = &*self.event_tx.lock().unwrap() {
            let _ = tx.send(PlaybackEvent::StateChanged(state.clone()));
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
}

impl Default for AudioEngineConfig {
    fn default() -> Self {
        Self {
            channels: 2,
            sample_rate: 48000,
        }
    }
}

/// Internal command sent to the decoder thread
#[derive(Debug)]
pub enum DecoderCommand {
    Play { path: String, start_pos: Option<f64> },
    Pause,
    Resume,
    Seek(f64),
    SetVolume(f32),
    QueueNext { path: String },
    SetDevice(String),
}