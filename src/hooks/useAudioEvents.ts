"use client";

import { useEffect, useRef, useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useAudioStore } from "@/stores/useAudioStore";
import { useStore } from "../store";
import type { Track } from "../lib/api";
import { toQueueTracks } from "../lib/queue";
import { finalizeListeningSession } from "./useListeningHistory";
import {
  getVisualizerFrame,
  startVisualizerFrames,
  subscribeVisualizerFrames,
} from "./useVisualizerFrames";
import type {
  NativeOutputStatus,
  TelemetryPayload,
  EqBand,
  EQPreset,
  AudioDevice,
  PlaybackOutputMode,
  TrackInfo,
  CrossfadeTrack,
} from "@/types/audio";
import { BUILTIN_EQ_PRESETS, parseAutoEQ } from "@/lib/eq";

// Tauri command types
interface PlaybackState {
  playing: boolean;
  position_sec: number;
  duration_sec: number;
  volume: number;
  track_path: string | null;
  track_title: string | null;
  track_artist: string | null;
  track_album: string | null;
  track_sample_rate: number;
  track_channels: number;
  track_bit_depth: number;
  track_codec: string;
  device_id: string | null;
  sample_rate: number;
  track_ended: boolean;
  native_status: NativeOutputStatus | null;
}

interface PlaybackEvent {
  type: string;
  data: any;
}

// Shared across every useAudioEvents consumer (including visualizer scopes) so
// one outgoing track can arm exactly one incoming decoder.
let crossfadeFromPath: string | null = null;

export function useAudioEvents() {
  const setState = useAudioStore((state) => state.setState);
  const setDevices = useAudioStore((state) => state.setDevices);
  const setOutputModeStatus = useAudioStore(
    (state) => state.setOutputModeStatus,
  );

  const telemetryRef = useRef<TelemetryPayload | null>(null);
  const telemetryCallbacksRef = useRef<
    Set<(payload: TelemetryPayload) => void>
  >(new Set());
  const unlistenRef = useRef<(() => void) | null>(null);

  // Initialize: load devices and state, subscribe to events
  useEffect(() => {
    let mounted = true;

    const maybePrepareCrossfade = (s: PlaybackState) => {
      const audio = useAudioStore.getState();
      if (
        !audio.crossfadeEnabled ||
        audio.outputMode !== "standard" ||
        !s.playing ||
        !s.track_path ||
        s.duration_sec <= 1 ||
        audio.repeat === "one"
      ) {
        return;
      }

      // Never let a short track spend its whole duration fading out.
      const fadeSeconds = Math.min(
        audio.crossfadeDurationSec,
        s.duration_sec / 2,
      );
      if (fadeSeconds < 0.5) return;

      const remaining = s.duration_sec - s.position_sec;
      if (remaining > fadeSeconds) {
        // A seek or restart moved us back to the body of this track, so a later
        // approach to the end may arm another crossfade.
        if (crossfadeFromPath === s.track_path) crossfadeFromPath = null;
        return;
      }
      if (crossfadeFromPath === s.track_path) return;

      // Commit the queue advance together with the audio handoff. TrackEnded
      // will therefore advance once more only after the final incoming track.
      const next = audio.nextTrack("natural");
      if (!next || next.path === s.track_path) return;
      crossfadeFromPath = s.track_path;

      // The outgoing track is ending now; qualify it before the state switches.
      void finalizeListeningSession(true).catch((error: unknown) =>
        console.error("Could not finalize listening session", error),
      );

      const track: CrossfadeTrack = {
        path: next.path,
        title: next.title || null,
        artist: next.artist || null,
        album: next.album || null,
        duration_sec: next.duration,
        sample_rate: next.sampleRate,
        channels: next.channels,
        bit_depth: next.bitDepth,
        codec: next.codec,
      };
      void invoke("audio_prepare_crossfade", {
        track,
        durationSec: fadeSeconds,
      }).catch((error: unknown) => {
        crossfadeFromPath = null;
        console.error("Could not prepare crossfade", error);
      });
    };

    const init = async () => {
      try {
        // Load devices
        const devices = await invoke<AudioDevice[]>("audio_get_output_devices");
        if (mounted) setDevices(devices);

        // Restore the persisted playback path before loading state.
        const savedMode = useAudioStore.getState().outputMode;
        try {
          await invoke("audio_set_playback_output_mode", { mode: savedMode });
        } catch (error) {
          if (mounted) {
            setOutputModeStatus(
              error instanceof Error ? error.message : String(error),
            );
          }
        }

        // Load initial state
        const state = await invoke<PlaybackState>("audio_get_state");
        if (mounted) {
          setState({
            playing: state.playing,
            position: state.position_sec,
            duration: state.duration_sec,
            volume: state.volume,
            track: state.track_path
              ? {
                  path: state.track_path,
                  title: state.track_title || "",
                  artist: state.track_artist || "",
                  album: state.track_album || "",
                  duration: state.duration_sec,
                  sampleRate: state.track_sample_rate,
                  channels: state.track_channels,
                  bitDepth: state.track_bit_depth,
                  codec: state.track_codec,
                }
              : null,
            deviceId: state.device_id,
            sampleRate: state.sample_rate,
            nativeStatus: state.native_status,
          });
        }

        // Subscribe to audio events
        const unlistenState = await listen<PlaybackState>(
          "audio:state",
          (event: { payload: PlaybackState }) => {
            const s = event.payload;
            if (mounted) {
              setState({
                playing: s.playing,
                position: s.position_sec,
                duration: s.duration_sec,
                volume: s.volume,
                track: s.track_path
                  ? {
                      path: s.track_path,
                      title: s.track_title || "",
                      artist: s.track_artist || "",
                      album: s.track_album || "",
                      duration: s.duration_sec,
                      sampleRate: s.track_sample_rate,
                      channels: s.track_channels,
                      bitDepth: s.track_bit_depth,
                      codec: s.track_codec,
                    }
                  : null,
                deviceId: s.device_id,
                sampleRate: s.sample_rate,
                nativeStatus: s.native_status,
              });
              maybePrepareCrossfade(s);
            }
          },
        );

        const unlistenEvent = await listen<PlaybackEvent>(
          "audio:event",
          (event: { payload: PlaybackEvent }) => {
            const e = event.payload;
            if (e.type === "TrackEnded") {
              // Qualify short tracks only when they finish naturally, before the
              // next track starts its own listening session.
              void finalizeListeningSession(true).catch((error: unknown) =>
                console.error("Could not finalize listening session", error),
              );
              void invoke("audio_clear_crossfade").catch((error: unknown) =>
                console.error("Could not clear crossfade", error),
              );
              crossfadeFromPath = null;
              const { nextTrack } = useAudioStore.getState();
              const next = nextTrack("natural");
              if (next && mounted) {
                void invoke("audio_play_track", {
                  path: next.path,
                  startPos: 0,
                });
              }
            }
          },
        );

        unlistenRef.current = () => {
          unlistenState();
          unlistenEvent();
        };
      } catch (error) {
        console.error("Failed to initialize audio:", error);
      }
    };

    init();

    return () => {
      mounted = false;
      if (unlistenRef.current) {
        unlistenRef.current();
      }
    };
  }, [setDevices, setOutputModeStatus, setState]);

  useEffect(() => {
    const release = startVisualizerFrames();
    const unsubscribe = subscribeVisualizerFrames(() => {
      const frame = getVisualizerFrame();
      if (!frame) return;
      const payload: TelemetryPayload = {
        spectrum: frame.spectrum.map((value) => -100 + value * 100),
        rmsDb: frame.vu.rms_db,
        peakDb: frame.vu.peak_db,
        timestamp: frame.timestamp_ms,
      };
      telemetryRef.current = payload;
      telemetryCallbacksRef.current.forEach((callback) => callback(payload));
    });
    return () => {
      unsubscribe();
      release();
    };
  }, []);

  const subscribeToTelemetry = useCallback(
    (callback: (payload: TelemetryPayload) => void) => {
      telemetryCallbacksRef.current.add(callback);
      // Send initial empty telemetry
      callback({
        spectrum: [],
        rmsDb: -120,
        peakDb: -120,
        timestamp: Date.now(),
      });
      return () => {
        telemetryCallbacksRef.current.delete(callback);
      };
    },
    [],
  );

  const getTelemetrySnapshot = useCallback(() => telemetryRef.current, []);

  return {
    subscribeToTelemetry,
    getTelemetrySnapshot,
  };
}

export function useAudioControls() {
  const {
    state,
    queue,
    currentIndex,
    bands,
    enabled: eqEnabled,
    devices,
    selectedDeviceId,
    setPlaying,
    setPosition,
    setVolume,
    addToQueue,
    removeFromQueue,
    clearQueue,
    setQueue,
    setCurrentIndex,
    reorderQueue,
    nextTrack,
    previousTrack,
    toggleShuffle,
    setShuffle,
    cycleRepeat,
    setRepeat,
    shuffle,
    repeat,
    setBand,
    setEnabled: setEqEnabled,
    setPreampDb,
    addBand,
    removeBand,
    applyPreset,
    saveCustomPreset,
    deleteCustomPreset,
    importPresetFile,
    importAutoEq,
    customPresets,
    activePresetId,
    resetEq,
    setDevices,
    setOutputMode,
    setOutputModeStatus,
  } = useAudioStore();

  const play = async (path: string) => {
    try {
      await invoke("audio_play_track", { path, startPos: 0 });
      setPlaying(true);
      // Qualified listening is committed by useListeningHistory, not on start.
      // Track info will be updated via event
    } catch (error) {
      console.error("Failed to play track:", error);
    }
  };

  /// Replace the queue with a whole list (album, playlist, search result, etc.)
  /// without starting playback.
  const queueCollection = (
    tracks: Track[],
    startIndex = 0,
    options?: { shuffleStart?: boolean; shuffle?: boolean },
  ): TrackInfo[] => {
    const playable = tracks.filter((track) => !!track.path);
    if (!playable.length) return [];

    const requestedPath = tracks[startIndex]?.path;
    const start = Math.max(
      0,
      requestedPath
        ? playable.findIndex((track) => track.path === requestedPath)
        : 0,
    );
    const queue = toQueueTracks(playable);
    setQueue(queue, start, options);
    useStore.getState().setSelectedTrack(playable[start]);
    return queue;
  };

  /// Queue an entire list and start at the requested item. A collection Play
  /// (no explicit index) starts at a random track when shuffle is enabled.
  const playCollection = async (
    tracks: Track[],
    startIndex?: number,
    options?: { shuffleStart?: boolean; shuffle?: boolean },
  ) => {
    const queue = queueCollection(tracks, startIndex ?? 0, {
      shuffleStart: options?.shuffleStart ?? startIndex === undefined,
      shuffle: options?.shuffle,
    });
    if (!queue.length) return;
    const audio = useAudioStore.getState();
    const current = audio.queue[audio.currentIndex];
    if (current) await play(current.path);
  };

  const playNext = async (path: string) => {
    try {
      await invoke("audio_queue_next_track", { path });
    } catch (error) {
      console.error("Failed to queue next track:", error);
    }
  };

  const pause = async () => {
    try {
      await invoke("audio_pause");
      setPlaying(false);
    } catch (error) {
      console.error("Failed to pause:", error);
    }
  };

  const resume = async () => {
    try {
      await invoke("audio_resume");
      setPlaying(true);
    } catch (error) {
      console.error("Failed to resume:", error);
    }
  };

  const stop = async () => {
    try {
      await invoke("audio_pause");
      setPlaying(false);
      setPosition(0);
    } catch (error) {
      console.error("Failed to stop:", error);
    }
  };

  const seek = async (position: number) => {
    // Optimistically move the bar so it cannot snap back while the backend
    // reopens the reader at the requested offset.
    const previousPosition = useAudioStore.getState().state.position;
    setPosition(position);
    try {
      await invoke("audio_seek", { position });
    } catch (error) {
      setPosition(previousPosition);
      console.error("Failed to seek:", error);
    }
  };

  const setVolumeLevel = async (volume: number) => {
    if (useAudioStore.getState().outputMode === "bitperfect") return;
    try {
      await invoke("audio_set_volume", { volume });
      setVolume(volume);
    } catch (error) {
      console.error("Failed to set volume:", error);
    }
  };

  const loadDevices = async () => {
    try {
      const devices = await invoke<AudioDevice[]>("audio_get_output_devices");
      setDevices(devices);
    } catch (error) {
      console.error("Failed to load devices:", error);
    }
  };

  const changeDevice = async (deviceId: string) => {
    try {
      await invoke("audio_set_output_device", { deviceId });
      useAudioStore.getState().setSelectedDevice(deviceId);
    } catch (error) {
      console.error("Failed to change device:", error);
    }
  };

  const changeOutputMode = async (
    mode: PlaybackOutputMode,
  ): Promise<boolean> => {
    try {
      await invoke("audio_set_playback_output_mode", { mode });
      setOutputMode(mode);
      setOutputModeStatus(null);
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setOutputModeStatus(message);
      console.error("Failed to change playback output mode:", error);
      return false;
    }
  };

  const updateEqBand = async (index: number, band: Partial<EqBand>) => {
    setBand(index, band);
  };

  const toggleEq = async (enabled: boolean) => {
    setEqEnabled(enabled);
  };

  const setEqPreamp = async (db: number) => {
    setPreampDb(db);
  };

  const addEqBand = async () => {
    addBand();
  };

  const removeEqBand = async (index: number) => {
    removeBand(index);
  };

  const applyEqPreset = async (preset: EQPreset) => {
    applyPreset(preset);
  };

  const saveEqPreset = async (name: string) => {
    saveCustomPreset(name);
  };

  const deleteEqPreset = async (id: string) => {
    deleteCustomPreset(id);
  };

  const importEqPreset = async (content: string) => {
    importPresetFile(content);
  };

  const resetEqualizer = async () => {
    resetEq();
  };

  const loadAutoEq = async (profileText: string, filename?: string) => {
    importAutoEq(profileText, filename);
  };

  const getBuiltinProfiles = async (): Promise<EQPreset[]> =>
    BUILTIN_EQ_PRESETS;
  const parseAutoEqPreset = async (text: string, filename?: string) =>
    parseAutoEQ(text, filename);

  const loadState = async () => {
    try {
      const state = await invoke<PlaybackState>("audio_get_state");
      const storeSetState = useAudioStore.getState().setState;
      storeSetState({
        playing: state.playing,
        position: state.position_sec,
        duration: state.duration_sec,
        volume: state.volume,
        track: state.track_path
          ? {
              path: state.track_path,
              title: state.track_title || "",
              artist: state.track_artist || "",
              album: state.track_album || "",
              duration: state.duration_sec,
              sampleRate: state.track_sample_rate,
              channels: state.track_channels,
              bitDepth: state.track_bit_depth,
              codec: state.track_codec,
            }
          : null,
        deviceId: state.device_id,
        sampleRate: state.sample_rate,
        nativeStatus: state.native_status,
      });
    } catch (error) {
      console.error("Failed to load state:", error);
    }
  };

  return {
    state,
    queue,
    currentIndex,
    bands,
    eqEnabled,
    customPresets,
    activePresetId,
    devices,
    selectedDeviceId,
    shuffle,
    repeat,
    play,
    queueCollection,
    playCollection,
    playNext,
    pause,
    resume,
    stop,
    seek,
    setVolume: setVolumeLevel,
    addToQueue,
    removeFromQueue,
    clearQueue,
    setQueue,
    setCurrentIndex,
    reorderQueue,
    nextTrack,
    previousTrack,
    toggleShuffle,
    setShuffle,
    cycleRepeat,
    setRepeat,
    updateEqBand,
    toggleEq,
    setEqPreamp,
    addEqBand,
    removeEqBand,
    applyEqPreset,
    saveEqPreset,
    deleteEqPreset,
    importEqPreset,
    resetEqualizer,
    loadAutoEq,
    parseAutoEqPreset,
    getBuiltinProfiles,
    loadDevices,
    changeDevice,
    changeOutputMode,
    loadState,
  };
}

export function useVisualizer() {
  const { getTelemetrySnapshot } = useAudioEvents();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const spectrumRef = useRef<Float32Array>(new Float32Array(256));
  const rmsDbRef = useRef(-120);
  const peakDbRef = useRef(-120);

  const applyFrame = useCallback(() => {
    const frame = getVisualizerFrame();
    if (!frame) return;
    if (spectrumRef.current.length !== frame.spectrum.length) {
      spectrumRef.current = new Float32Array(frame.spectrum.length);
    }
    for (let index = 0; index < frame.spectrum.length; index += 1) {
      spectrumRef.current[index] = -100 + frame.spectrum[index] * 100;
    }
    rmsDbRef.current = frame.vu.rms_db;
    peakDbRef.current = frame.vu.peak_db;
  }, []);

  const start = useCallback(() => {
    const release = startVisualizerFrames();
    const unsubscribe = subscribeVisualizerFrames(applyFrame);
    applyFrame();
    return () => {
      unsubscribe();
      release();
    };
  }, [applyFrame]);

  const stop = useCallback(() => {
    // Components unsubscribe with the function returned by start().
  }, []);

  const getSpectrum = useCallback(() => spectrumRef.current, []);
  const getRmsDb = useCallback(() => rmsDbRef.current, []);
  const getPeakDb = useCallback(() => peakDbRef.current, []);

  return {
    canvasRef,
    start,
    stop,
    getSpectrum,
    getRmsDb,
    getPeakDb,
    getTelemetrySnapshot,
  };
}
