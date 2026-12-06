use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::Result;
use tauri::{AppHandle, Emitter, State, async_runtime};

use crate::audio::decoder::DecoderThread;
use crate::audio::dsp::VisualizerSettings;
use crate::audio::state::{
    AudioEngineConfig, CrossfadeTrack, DecoderCommand, NativeDspSettings, OutputDevice,
    PlaybackEvent, PlaybackOutputMode, PlaybackState, SharedAudioState,
};

/// Audio engine managed by Tauri state
pub struct AudioEngine {
    decoder_thread: Arc<Mutex<Option<DecoderThread>>>,
    shared_state: Arc<SharedAudioState>,
    event_tx: tokio::sync::broadcast::Sender<PlaybackEvent>,
    config: AudioEngineConfig,
}

impl AudioEngine {
    pub fn new(config: AudioEngineConfig) -> Self {
        let (event_tx, _event_rx) = tokio::sync::broadcast::channel(32);
        let shared_state = SharedAudioState::new();
        shared_state.set_event_sender(event_tx.clone());

        Self {
            decoder_thread: Arc::new(Mutex::new(None)),
            shared_state: Arc::new(shared_state),
            event_tx,
            config,
        }
    }

    pub fn initialize(&self) -> Result<()> {
        let decoder = DecoderThread::new(self.config.clone(), (*self.shared_state).clone())?;
        *self.decoder_thread.lock().unwrap() = Some(decoder);
        Ok(())
    }

    /// Send a command to the decoder thread
    fn send_command(&self, cmd: DecoderCommand) -> Result<()> {
        if let Some(decoder) = self.decoder_thread.lock().unwrap().as_ref() {
            decoder.send_command(cmd)
        } else {
            Err(anyhow::anyhow!("Audio engine not initialized"))
        }
    }

    /// Get current playback state
    pub fn get_state(&self) -> PlaybackState {
        self.shared_state.get_state()
    }

    /// Shared state handle for read-only observers such as Now Playing.
    pub fn shared_state(&self) -> Arc<SharedAudioState> {
        self.shared_state.clone()
    }

    fn subscribe(&self) -> tokio::sync::broadcast::Receiver<PlaybackEvent> {
        self.event_tx.subscribe()
    }

    // Tauri command handlers
    pub async fn play_track(&self, path: String, start_pos: Option<f64>) -> Result<(), String> {
        self.send_command(DecoderCommand::Play { path, start_pos })
            .map_err(|e| e.to_string())
    }

    pub async fn queue_next_track(&self, path: String) -> Result<(), String> {
        self.send_command(DecoderCommand::QueueNext { path })
            .map_err(|e| e.to_string())
    }

    pub async fn prepare_crossfade(
        &self,
        track: CrossfadeTrack,
        duration_sec: f64,
    ) -> Result<(), String> {
        self.send_command(DecoderCommand::PrepareCrossfade {
            track,
            duration_sec,
        })
        .map_err(|e| e.to_string())
    }

    pub async fn clear_crossfade(&self) -> Result<(), String> {
        self.send_command(DecoderCommand::ClearCrossfade)
            .map_err(|e| e.to_string())
    }

    pub async fn toggle_playback(&self) -> Result<(), String> {
        let state = self.get_state();
        if state.playing {
            self.send_command(DecoderCommand::Pause)
        } else if state.track_path.is_some() {
            self.send_command(DecoderCommand::Resume)
        } else {
            Ok(())
        }
        .map_err(|e| e.to_string())
    }

    pub async fn pause(&self) -> Result<(), String> {
        self.send_command(DecoderCommand::Pause)
            .map_err(|e| e.to_string())
    }

    pub async fn resume(&self) -> Result<(), String> {
        self.send_command(DecoderCommand::Resume)
            .map_err(|e| e.to_string())
    }

    pub async fn seek(&self, position: f64) -> Result<(), String> {
        self.send_command(DecoderCommand::Seek(position))
            .map_err(|e| e.to_string())
    }

    pub async fn set_volume(&self, volume: f32) -> Result<(), String> {
        self.send_command(DecoderCommand::SetVolume(volume.clamp(0.0, 1.0)))
            .map_err(|e| e.to_string())
    }

    pub async fn get_output_devices(&self) -> Result<Vec<OutputDevice>, String> {
        crate::audio::decoder::list_output_devices().map_err(|e| e.to_string())
    }

    pub async fn set_output_device(&self, device_id: String) -> Result<(), String> {
        self.send_command(DecoderCommand::SetDevice(device_id))
            .map_err(|e| e.to_string())
    }

    pub async fn set_playback_output_mode(&self, mode: PlaybackOutputMode) -> Result<(), String> {
        let (reply_tx, reply_rx) = tokio::sync::oneshot::channel();
        self.send_command(DecoderCommand::SetOutputMode(mode, reply_tx))
            .map_err(|e| e.to_string())?;
        reply_rx.await.map_err(|_| {
            "Audio decoder stopped before the playback path could change".to_string()
        })?
    }

    pub async fn set_native_dsp_settings(&self, settings: NativeDspSettings) -> Result<(), String> {
        let (reply_tx, reply_rx) = tokio::sync::oneshot::channel();
        self.send_command(DecoderCommand::SetNativeDspSettings(settings, reply_tx))
            .map_err(|e| e.to_string())?;
        reply_rx.await.map_err(|_| {
            "Audio decoder stopped before native DSP could be configured".to_string()
        })?
    }

    pub fn set_visualizer_enabled(&self, enabled: bool) -> Result<(), String> {
        let decoder = self.decoder_thread.lock().unwrap();
        let decoder = decoder
            .as_ref()
            .ok_or_else(|| "Audio engine not initialized".to_string())?;
        decoder.visualizer().set_enabled(enabled);
        Ok(())
    }

    pub fn set_visualizer_settings(&self, settings: VisualizerSettings) -> Result<(), String> {
        let decoder = self.decoder_thread.lock().unwrap();
        let decoder = decoder
            .as_ref()
            .ok_or_else(|| "Audio engine not initialized".to_string())?;
        let visualizer = decoder.visualizer();
        visualizer.set_enabled(settings.enabled);
        visualizer.set_fft_size(settings.fft_size);
        visualizer.set_spectrum_smoothing(settings.spectrum_smoothing);
        Ok(())
    }

    pub fn get_visualizer_settings(&self) -> Result<VisualizerSettings, String> {
        let decoder = self.decoder_thread.lock().unwrap();
        let decoder = decoder
            .as_ref()
            .ok_or_else(|| "Audio engine not initialized".to_string())?;
        Ok(decoder.visualizer().get_settings())
    }

    /// Start the event emitter task
    pub fn start_event_emitter(&self, app_handle: AppHandle) {
        let mut rx = self.subscribe();
        let shared_state = self.shared_state.clone();

        async_runtime::spawn(async move {
            // Emit state updates at ~10Hz
            let mut interval = tokio::time::interval(Duration::from_millis(100));
            loop {
                tokio::select! {
                    _ = interval.tick() => {
                        let state = shared_state.get_state();
                        let _ = app_handle.emit("audio:state", &state);
                    }
                    Ok(event) = rx.recv() => {
                        match &event {
                            PlaybackEvent::VisualizerData(_) => {
                                let _ = app_handle.emit("audio:visualizer", &event);
                            }
                            _ => {
                                let _ = app_handle.emit("audio:event", &event);
                                // Also emit state on non-analyser events
                                let state = shared_state.get_state();
                                let _ = app_handle.emit("audio:state", &state);
                            }
                        }
                    }
                }
            }
        });
    }
}

/// Tauri command: Play a track
#[tauri::command]
pub async fn audio_play_track(
    engine: State<'_, AudioEngine>,
    path: String,
    start_pos: Option<f64>,
) -> Result<(), String> {
    engine.play_track(path, start_pos).await
}

/// Tauri command: Queue next track for gapless playback
#[tauri::command]
pub async fn audio_queue_next_track(
    engine: State<'_, AudioEngine>,
    path: String,
) -> Result<(), String> {
    engine.queue_next_track(path).await
}

/// Tauri command: start the incoming half of a Standard-path crossfade.
#[tauri::command]
pub async fn audio_prepare_crossfade(
    engine: State<'_, AudioEngine>,
    track: CrossfadeTrack,
    duration_sec: f64,
) -> Result<(), String> {
    engine.prepare_crossfade(track, duration_sec).await
}

/// Tauri command: discard any in-progress crossfade and its source decoder.
#[tauri::command]
pub async fn audio_clear_crossfade(engine: State<'_, AudioEngine>) -> Result<(), String> {
    engine.clear_crossfade().await
}

/// Tauri command: Toggle play/pause
#[tauri::command]
pub async fn audio_toggle_playback(engine: State<'_, AudioEngine>) -> Result<(), String> {
    engine.toggle_playback().await
}

/// Tauri command: Pause playback
#[tauri::command]
pub async fn audio_pause(engine: State<'_, AudioEngine>) -> Result<(), String> {
    engine.pause().await
}

/// Tauri command: Resume playback
#[tauri::command]
pub async fn audio_resume(engine: State<'_, AudioEngine>) -> Result<(), String> {
    engine.resume().await
}

/// Tauri command: Seek to position
#[tauri::command]
pub async fn audio_seek(engine: State<'_, AudioEngine>, position: f64) -> Result<(), String> {
    engine.seek(position).await
}

/// Tauri command: Set volume
#[tauri::command]
pub async fn audio_set_volume(engine: State<'_, AudioEngine>, volume: f32) -> Result<(), String> {
    engine.set_volume(volume).await
}

/// Tauri command: Get available output devices
#[tauri::command]
pub async fn audio_get_output_devices(
    engine: State<'_, AudioEngine>,
) -> Result<Vec<OutputDevice>, String> {
    engine.get_output_devices().await
}

/// Tauri command: Set output device
#[tauri::command]
pub async fn audio_set_output_device(
    engine: State<'_, AudioEngine>,
    device_id: String,
) -> Result<(), String> {
    engine.set_output_device(device_id).await
}

/// Tauri command: Set the playback path (standard or bit-perfect).
#[tauri::command]
pub async fn audio_set_playback_output_mode(
    engine: State<'_, AudioEngine>,
    mode: PlaybackOutputMode,
) -> Result<(), String> {
    engine.set_playback_output_mode(mode).await
}

/// Tauri command: Configure the processed native DSP path.
#[tauri::command]
pub async fn audio_set_native_dsp_settings(
    engine: State<'_, AudioEngine>,
    settings: NativeDspSettings,
) -> Result<(), String> {
    engine.set_native_dsp_settings(settings).await
}

/// Tauri command: Get current playback state
#[tauri::command]
pub async fn audio_get_state(engine: State<'_, AudioEngine>) -> Result<PlaybackState, String> {
    Ok(engine.get_state())
}

/// Tauri command: Configure the visualizer analyser.
#[tauri::command]
pub fn audio_set_visualizer_settings(
    engine: State<'_, AudioEngine>,
    settings: VisualizerSettings,
) -> Result<(), String> {
    engine.set_visualizer_settings(settings)
}

#[tauri::command]
pub fn audio_get_visualizer_settings(
    engine: State<'_, AudioEngine>,
) -> Result<VisualizerSettings, String> {
    engine.get_visualizer_settings()
}

#[tauri::command]
pub fn audio_set_visualizer_enabled(
    engine: State<'_, AudioEngine>,
    enabled: bool,
) -> Result<(), String> {
    engine.set_visualizer_enabled(enabled)
}
