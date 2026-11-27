// Audio store - stub (audio engine removed)
import { create } from 'zustand';
import type { AudioDevice, TrackInfo, PlaybackState, EqBand, FilterType, TelemetryPayload, AutoEqProfile, PlaybackOutputMode, NowPlayingSubtitleMode } from '@/types/audio';
import {
  EXCLUSIVE_LIMITER_STORAGE_KEY,
  EXCLUSIVE_PREAMP_STORAGE_KEY,
  NOW_PLAYING_SUBTITLE_STORAGE_KEY,
  PLAYBACK_OUTPUT_MODE_STORAGE_KEY,
  normalizeNowPlayingSubtitleMode,
  normalizePlaybackOutputMode,
} from '@/types/audio';

interface PlaybackSlice {
  state: PlaybackState;
  setState: (state: Partial<PlaybackState>) => void;
  setPlaying: (playing: boolean) => void;
  setPosition: (position: number) => void;
  setVolume: (volume: number) => void;
  setTrack: (track: TrackInfo | null) => void;
  setDevice: (deviceId: string | null) => void;
  setSampleRate: (sampleRate: number) => void;
}

interface QueueSlice {
  queue: TrackInfo[];
  currentIndex: number;
  addToQueue: (tracks: TrackInfo[]) => void;
  removeFromQueue: (index: number) => void;
  clearQueue: () => void;
  setQueue: (tracks: TrackInfo[], startIndex?: number) => void;
  nextTrack: () => TrackInfo | null;
  previousTrack: () => TrackInfo | null;
}

interface EqSlice {
  bands: EqBand[];
  enabled: boolean;
  setBands: (bands: EqBand[]) => void;
  setBand: (index: number, band: Partial<EqBand>) => void;
  setEnabled: (enabled: boolean) => void;
  resetEq: () => void;
  loadAutoEqProfile: (profile: AutoEqProfile) => void;
}

interface DeviceSlice {
  devices: AudioDevice[];
  selectedDeviceId: string | null;
  setDevices: (devices: AudioDevice[]) => void;
  setSelectedDevice: (deviceId: string | null) => void;
}

interface TelemetrySlice {
  latestTelemetry: TelemetryPayload | null;
  setLatestTelemetry: (telemetry: TelemetryPayload) => void;
}

interface PlaybackModeSlice {
  outputMode: PlaybackOutputMode;
  outputModeStatus: string | null;
  dspLimiterEnabled: boolean;
  dspPreampDb: number;
  setOutputMode: (mode: PlaybackOutputMode) => void;
  setOutputModeStatus: (status: string | null) => void;
  setDspLimiterEnabled: (enabled: boolean) => void;
  setDspPreampDb: (db: number) => void;
}

interface PlayerDisplaySlice {
  nowPlayingSubtitle: NowPlayingSubtitleMode;
  setNowPlayingSubtitle: (mode: NowPlayingSubtitleMode) => void;
}

function loadOutputMode(): PlaybackOutputMode {
  if (typeof localStorage === 'undefined') return 'standard';
  return normalizePlaybackOutputMode(localStorage.getItem(PLAYBACK_OUTPUT_MODE_STORAGE_KEY));
}

function loadDspLimiterEnabled(): boolean {
  if (typeof localStorage === 'undefined') return true;
  return localStorage.getItem(EXCLUSIVE_LIMITER_STORAGE_KEY) !== 'false';
}

function loadDspPreampDb(): number {
  if (typeof localStorage === 'undefined') return 0;
  const value = Number(localStorage.getItem(EXCLUSIVE_PREAMP_STORAGE_KEY));
  return Number.isFinite(value) ? Math.max(-12, Math.min(12, value)) : 0;
}

function loadNowPlayingSubtitle(): NowPlayingSubtitleMode {
  if (typeof localStorage === 'undefined') return 'album';
  return normalizeNowPlayingSubtitleMode(localStorage.getItem(NOW_PLAYING_SUBTITLE_STORAGE_KEY));
}

const defaultPlaybackState: PlaybackState = {
  playing: false,
  position: 0,
  duration: 0,
  volume: 1,
  track: null,
  deviceId: null,
  sampleRate: 48000,
  nativeStatus: null,
};

const defaultEqBands: EqBand[] = Array.from({ length: 20 }, (_, i) => ({
  index: i,
  enabled: false,
  filterType: 'peaking' as FilterType,
  frequency: [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000, 32, 64, 128, 256, 512, 1024, 2048, 4096, 8192, 16384][i],
  gainDb: 0,
  q: 1.0,
}));

const createPlaybackSlice = (set: any) => ({
  state: defaultPlaybackState,
  setState: (partial: Partial<PlaybackState>) =>
    set((state: any) => ({ state: { ...state.state, ...partial } })),
  setPlaying: (playing: boolean) =>
    set((state: any) => ({ state: { ...state.state, playing } })),
  setPosition: (position: number) =>
    set((state: any) => ({ state: { ...state.state, position } })),
  setVolume: (volume: number) =>
    set((state: any) => ({ state: { ...state.state, volume } })),
  setTrack: (track: TrackInfo | null) =>
    set((state: any) => ({ state: { ...state.state, track } })),
  setDevice: (deviceId: string | null) =>
    set((state: any) => ({ state: { ...state.state, deviceId } })),
  setSampleRate: (sampleRate: number) =>
    set((state: any) => ({ state: { ...state.state, sampleRate } })),
});

const createQueueSlice = (set: any, get: any) => ({
  queue: [] as TrackInfo[],
  currentIndex: -1,
  addToQueue: (tracks: TrackInfo[]) =>
    set((state: any) => ({ queue: [...state.queue, ...tracks] })),
  removeFromQueue: (index: number) =>
    set((state: any) => ({
      queue: state.queue.filter((_: any, i: number) => i !== index),
      currentIndex: index <= state.currentIndex ? state.currentIndex - 1 : state.currentIndex,
    })),
  clearQueue: () => set({ queue: [], currentIndex: -1 }),
  setQueue: (tracks: TrackInfo[], startIndex = 0) =>
    set({ queue: tracks, currentIndex: startIndex }),
  nextTrack: () => {
    const { queue, currentIndex } = get();
    if (currentIndex + 1 < queue.length) {
      set({ currentIndex: currentIndex + 1 });
      return queue[currentIndex + 1];
    }
    return null;
  },
  previousTrack: () => {
    const { queue, currentIndex } = get();
    if (currentIndex > 0) {
      set({ currentIndex: currentIndex - 1 });
      return queue[currentIndex - 1];
    }
    return null;
  },
});

const createEqSlice = (set: any) => ({
  bands: defaultEqBands,
  enabled: true,
  setBands: (bands: EqBand[]) => set({ bands }),
  setBand: (index: number, band: Partial<EqBand>) =>
    set((state: any) => ({
      bands: state.bands.map((b: EqBand, i: number) =>
        i === index ? { ...b, ...band } : b
      ),
    })),
  setEnabled: (enabled: boolean) => set({ enabled }),
  resetEq: () => set({ bands: defaultEqBands, enabled: true }),
  loadAutoEqProfile: (profile: AutoEqProfile) =>
    set((state: any) => ({
      bands: state.bands.map((b: EqBand, i: number) => {
        const profileBand = profile.bands[i];
        if (!profileBand) return b;
        return {
          ...b,
          enabled: true,
          filterType: profileBand.filterType,
          frequency: profileBand.frequency,
          gainDb: profileBand.gainDb,
          q: profileBand.q,
        };
      }),
    })),
});

const createDeviceSlice = (set: any) => ({
  devices: [] as AudioDevice[],
  selectedDeviceId: null as string | null,
  setDevices: (devices: AudioDevice[]) => set({ devices }),
  setSelectedDevice: (deviceId: string | null) => set({ selectedDeviceId: deviceId }),
});

const createTelemetrySlice = (set: any) => ({
  latestTelemetry: null as TelemetryPayload | null,
  setLatestTelemetry: (telemetry: TelemetryPayload) => set({ latestTelemetry: telemetry }),
});

const createPlaybackModeSlice = (set: any) => ({
  outputMode: loadOutputMode(),
  outputModeStatus: null as string | null,
  dspLimiterEnabled: loadDspLimiterEnabled(),
  dspPreampDb: loadDspPreampDb(),
  setOutputMode: (mode: PlaybackOutputMode) => {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(PLAYBACK_OUTPUT_MODE_STORAGE_KEY, mode);
    }
    set({ outputMode: mode });
  },
  setOutputModeStatus: (status: string | null) => set({ outputModeStatus: status }),
  setDspLimiterEnabled: (enabled: boolean) => {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(EXCLUSIVE_LIMITER_STORAGE_KEY, String(enabled));
    }
    set({ dspLimiterEnabled: enabled });
  },
  setDspPreampDb: (db: number) => {
    const clamped = Math.max(-12, Math.min(12, db));
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(EXCLUSIVE_PREAMP_STORAGE_KEY, String(clamped));
    }
    set({ dspPreampDb: clamped });
  },
});

const createPlayerDisplaySlice = (set: any) => ({
  nowPlayingSubtitle: loadNowPlayingSubtitle(),
  setNowPlayingSubtitle: (mode: NowPlayingSubtitleMode) => {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(NOW_PLAYING_SUBTITLE_STORAGE_KEY, mode);
    }
    set({ nowPlayingSubtitle: mode });
  },
});

export const useAudioStore = create<
  PlaybackSlice & QueueSlice & EqSlice & DeviceSlice & TelemetrySlice & PlaybackModeSlice & PlayerDisplaySlice
>()(
  (set, get) => ({
    ...createPlaybackSlice(set),
    ...createQueueSlice(set, get),
    ...createEqSlice(set),
    ...createDeviceSlice(set),
    ...createTelemetrySlice(set),
    ...createPlaybackModeSlice(set),
    ...createPlayerDisplaySlice(set),
  })
);

export const usePlayback = () => useAudioStore((state) => state.state);
export const useQueue = () => useAudioStore((state) => ({ queue: state.queue, currentIndex: state.currentIndex }));
export const useEq = () => useAudioStore((state) => ({ bands: state.bands, enabled: state.enabled }));
export const useDevices = () => useAudioStore((state) => ({ devices: state.devices, selectedDeviceId: state.selectedDeviceId }));
export const useTelemetry = () => useAudioStore((state) => state.latestTelemetry);
export const usePlaybackOutputMode = () => useAudioStore((state) => state.outputMode);

export const useAudioActions = () => useAudioStore((state) => ({
  play: state.setPlaying,
  pause: () => state.setPlaying(false),
  seek: state.setPosition,
  setVolume: state.setVolume,
  addToQueue: state.addToQueue,
  removeFromQueue: state.removeFromQueue,
  clearQueue: state.clearQueue,
  setQueue: state.setQueue,
  nextTrack: state.nextTrack,
  previousTrack: state.previousTrack,
  setEqBand: state.setBand,
  setEqEnabled: state.setEnabled,
  resetEq: state.resetEq,
  loadAutoEqProfile: state.loadAutoEqProfile,
  setDevices: state.setDevices,
  selectDevice: state.setSelectedDevice,
}));