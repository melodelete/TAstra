// Audio types - removed (audio engine removed)
export type PlaybackOutputMode = "standard" | "exclusive" | "bitperfect";
export type NowPlayingSubtitleMode = "album" | "file" | "device";
export type RepeatMode = "none" | "all" | "one";

export const PLAYBACK_OUTPUT_MODE_STORAGE_KEY = "astra-playback-output-mode-v1";
export const NOW_PLAYING_SUBTITLE_STORAGE_KEY = "astra-now-playing-subtitle-v1";
export const SHUFFLE_STORAGE_KEY = "astra-shuffle-enabled-v1";
export const REPEAT_MODE_STORAGE_KEY = "astra-repeat-mode-v1";
export const BIT_PERFECT_WARNING_STORAGE_KEY =
  "astra-bitperfect-warning-dismissed-v1";
export const EXCLUSIVE_LIMITER_STORAGE_KEY =
  "astra-exclusive-limiter-enabled-v1";
export const EXCLUSIVE_PREAMP_STORAGE_KEY = "astra-exclusive-preamp-v1";
export const EQ_CUSTOM_PRESETS_STORAGE_KEY = "astra-eq-custom-presets";
export const EQ_DEVICE_PROFILES_STORAGE_KEY = "astra-eq-device-profiles-v1";
export const SPATIAL_ENABLED_STORAGE_KEY = "astra-spatial-enabled-v1";
export const SPATIAL_WIDTH_STORAGE_KEY = "astra-spatial-width-v1";
export const SPATIAL_CROSSFEED_STORAGE_KEY = "astra-spatial-crossfeed-v1";
export const CROSSFADE_ENABLED_STORAGE_KEY = "astra-crossfade-enabled-v1";
export const CROSSFADE_DURATION_STORAGE_KEY = "astra-crossfade-duration-v1";
export const NORMALIZATION_ENABLED_STORAGE_KEY =
  "astra-normalization-enabled-v1";
export const NORMALIZATION_MODE_STORAGE_KEY = "astra-normalization-mode-v1";
export const STEREO_UPMIX_STORAGE_KEY = "astra-stereo-upmix-enabled-v1";
export const LISTENING_STATS_ENABLED_STORAGE_KEY =
  "astra-experimental-listening-stats-enabled-v1";

export function normalizePlaybackOutputMode(
  value: unknown,
): PlaybackOutputMode {
  return value === "bitperfect" || value === "exclusive" ? value : "standard";
}

export function normalizeNowPlayingSubtitleMode(
  value: unknown,
): NowPlayingSubtitleMode {
  return value === "file" || value === "device" ? value : "album";
}

export function normalizeRepeatMode(value: unknown): RepeatMode {
  return value === "all" || value === "one" ? value : "none";
}

export function normalizeNormalizationMode(value: unknown): NormalizationMode {
  return value === "album" ? "album" : "track";
}

export interface NativeEqBand {
  index: number;
  enabled: boolean;
  filter_type: "peaking" | "lowshelf" | "highshelf" | "highpass" | "lowpass";
  frequency: number;
  gain_db: number;
  q: number;
}

export interface NativeSpatialSettings {
  enabled: boolean;
  width: number;
  crossfeed: number;
}

export type NormalizationMode = "track" | "album";

export interface NativeNormalizationSettings {
  enabled: boolean;
  mode: NormalizationMode;
}

export interface NativeDspSettings {
  eq_enabled: boolean;
  preamp_db: number;
  limiter_enabled: boolean;
  bands: NativeEqBand[];
  spatial: NativeSpatialSettings;
  normalization: NativeNormalizationSettings;
  stereo_upmix: boolean;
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

export interface CrossfadeTrack {
  path: string;
  title: string | null;
  artist: string | null;
  album: string | null;
  duration_sec: number;
  sample_rate: number;
  channels: number;
  bit_depth: number;
  codec: string;
}

export type NativeBackend = "cpal" | "coreaudio" | "wasapi" | "alsa";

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

export interface MediaQueueEntry {
  id: string;
  path: string;
  title: string;
  artist: string;
  album: string;
  duration_sec: number;
}

export interface MediaContext {
  queue: MediaQueueEntry[];
  current_index: number;
  shuffle: boolean;
  repeat: RepeatMode;
}

export interface MediaCommand {
  action: string;
  value?: number | string | boolean | null;
}

export type FilterType =
  "peaking" | "lowShelf" | "highShelf" | "highpass" | "lowpass";

export interface EqBand {
  index: number;
  enabled: boolean;
  filterType: FilterType;
  frequency: number;
  gainDb: number;
  q: number;
}

export interface EQPreset {
  id: string;
  name: string;
  preampDb: number;
  bands: EqBand[];
}

export interface EQDeviceProfile {
  presetId: string | null;
  enabled: boolean;
  preampDb: number;
  bands: EqBand[];
  updatedAt: number;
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

export function nativeEqFilterType(
  filterType: FilterType,
): NativeEqBand["filter_type"] {
  switch (filterType) {
    case "lowShelf":
      return "lowshelf";
    case "highShelf":
      return "highshelf";
    case "highpass":
      return "highpass";
    case "lowpass":
      return "lowpass";
    default:
      return "peaking";
  }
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

export function createDefaultEqBands(): EqBand[] {
  return [
    {
      index: 0,
      enabled: true,
      filterType: "lowShelf",
      frequency: 60,
      gainDb: 0,
      q: 0.707,
    },
    {
      index: 1,
      enabled: true,
      filterType: "peaking",
      frequency: 250,
      gainDb: 0,
      q: 1,
    },
    {
      index: 2,
      enabled: true,
      filterType: "peaking",
      frequency: 1000,
      gainDb: 0,
      q: 1,
    },
    {
      index: 3,
      enabled: true,
      filterType: "peaking",
      frequency: 4000,
      gainDb: 0,
      q: 1,
    },
    {
      index: 4,
      enabled: true,
      filterType: "highShelf",
      frequency: 12000,
      gainDb: 0,
      q: 0.707,
    },
  ];
}
