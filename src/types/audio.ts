// Audio types - removed (audio engine removed)
export type PlaybackOutputMode = 'standard' | 'exclusive' | 'bitperfect';
export type NowPlayingSubtitleMode = 'album' | 'file' | 'device';

export const PLAYBACK_OUTPUT_MODE_STORAGE_KEY = 'astra-playback-output-mode-v1';
export const NOW_PLAYING_SUBTITLE_STORAGE_KEY = 'astra-now-playing-subtitle-v1';
export const BIT_PERFECT_WARNING_STORAGE_KEY = 'astra-bitperfect-warning-dismissed-v1';
export const EXCLUSIVE_LIMITER_STORAGE_KEY = 'astra-exclusive-limiter-enabled-v1';
export const EXCLUSIVE_PREAMP_STORAGE_KEY = 'astra-exclusive-preamp-v1';

export function normalizePlaybackOutputMode(value: unknown): PlaybackOutputMode {
  return value === 'bitperfect' || value === 'exclusive' ? value : 'standard';
}

export function normalizeNowPlayingSubtitleMode(value: unknown): NowPlayingSubtitleMode {
  return value === 'file' || value === 'device' ? value : 'album';
}

export interface NativeEqBand {
  index: number;
  enabled: boolean;
  filter_type: 'peaking' | 'lowshelf' | 'highshelf';
  frequency: number;
  gain_db: number;
  q: number;
}

export interface NativeDspSettings {
  eq_enabled: boolean;
  preamp_db: number;
  limiter_enabled: boolean;
  bands: NativeEqBand[];
}

export interface AudioDevice {
  id: string;
  name: string;
  isDefault: boolean;
  sampleRates: number[];
  maxChannels: number;
}

export interface TrackInfo {
  path: string;
  title: string;
  artist: string;
  album: string;
  duration: number;
  sampleRate: number;
  channels: number;
  bitDepth: number;
  codec: string;
  bitrate?: number;
  replayGain?: number;
  replayGainPeak?: number;
}

export type NativeBackend = 'cpal' | 'coreaudio' | 'wasapi' | 'alsa';

export interface NativeOutputStatus {
  backend: NativeBackend;
  device_id: string | null;
  requested_format: string | null;
  wire_format: string | null;
  exclusive_requested: boolean;
  exclusive_reserved: boolean;
  stream_initialized: boolean;
  bit_perfect_active: boolean;
  error: string | null;
}

export interface PlaybackState {
  playing: boolean;
  position: number;
  duration: number;
  volume: number;
  track: TrackInfo | null;
  deviceId: string | null;
  sampleRate: number;
  nativeStatus: NativeOutputStatus | null;
}

export type FilterType = 'peaking' | 'lowShelf' | 'highShelf';

export interface EqBand {
  index: number;
  enabled: boolean;
  filterType: FilterType;
  frequency: number;
  gainDb: number;
  q: number;
}

export interface TelemetryPayload {
  spectrum: number[];
  rmsDb: number;
  peakDb: number;
  timestamp: number;
}

export interface AutoEqProfile {
  name: string;
  bands: AutoEqBand[];
  preampDb: number;
}

export interface AutoEqBand {
  filterType: FilterType;
  frequency: number;
  gainDb: number;
  q: number;
}

export interface AudioSampleRateChangedEvent {
  sampleRate: number;
  device: string;
}

export interface AudioErrorEvent {
  message: string;
}

export interface SetEqBandArgs {
  index: number;
  enabled: boolean;
  filterType: FilterType;
  frequency: number;
  gainDb: number;
  q: number;
}

export const DEFAULT_EQ_FREQUENCIES = [
  31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000,
  32, 64, 128, 256, 512, 1024, 2048, 4096, 8192, 16384,
];

export function createDefaultEqBands(): EqBand[] {
  return DEFAULT_EQ_FREQUENCIES.map((freq, index) => ({
    index,
    enabled: false,
    filterType: 'peaking' as FilterType,
    frequency: freq,
    gainDb: 0,
    q: 1.0,
  }));
}