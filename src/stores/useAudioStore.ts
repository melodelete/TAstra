// Audio playback + parametric EQ state.
import { create } from "zustand";
import type {
  AudioDevice,
  TrackInfo,
  PlaybackState,
  EqBand,
  EQPreset,
  EQDeviceProfile,
  TelemetryPayload,
  AutoEqProfile,
  PlaybackOutputMode,
  NowPlayingSubtitleMode,
  RepeatMode,
  NormalizationMode,
} from "@/types/audio";
import {
  EQ_CUSTOM_PRESETS_STORAGE_KEY,
  EQ_DEVICE_PROFILES_STORAGE_KEY,
  EXCLUSIVE_LIMITER_STORAGE_KEY,
  EXCLUSIVE_PREAMP_STORAGE_KEY,
  NOW_PLAYING_SUBTITLE_STORAGE_KEY,
  PLAYBACK_OUTPUT_MODE_STORAGE_KEY,
  REPEAT_MODE_STORAGE_KEY,
  SHUFFLE_STORAGE_KEY,
  SPATIAL_CROSSFEED_STORAGE_KEY,
  SPATIAL_ENABLED_STORAGE_KEY,
  SPATIAL_WIDTH_STORAGE_KEY,
  CROSSFADE_DURATION_STORAGE_KEY,
  CROSSFADE_ENABLED_STORAGE_KEY,
  NORMALIZATION_ENABLED_STORAGE_KEY,
  NORMALIZATION_MODE_STORAGE_KEY,
  STEREO_UPMIX_STORAGE_KEY,
  normalizeNormalizationMode,
  normalizeNowPlayingSubtitleMode,
  normalizePlaybackOutputMode,
  normalizeRepeatMode,
} from "@/types/audio";
import {
  EQ_MAX_BANDS,
  copyPresetBands,
  createDefaultEqBands,
  normalizeEqBand,
  parseAutoEQ,
  parseEqPresetJSON,
  serializeEqPreset,
} from "@/lib/eq";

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

export interface QueueEntry extends TrackInfo {
  queueId: string;
  /** Added explicitly from a row/collection Queue action. */
  manual: boolean;
  /** Moved by the user in Up Next, so shuffle must not reorder it. */
  orderLocked: boolean;
}

export type QueueAdvanceReason = "manual" | "natural";

interface QueueSlice {
  queue: QueueEntry[];
  /** Underlying collection order, before shuffle or manual reordering. */
  baseQueue: QueueEntry[];
  currentIndex: number;
  addToQueue: (tracks: TrackInfo[]) => void;
  removeFromQueue: (index: number) => void;
  clearQueue: () => void;
  setQueue: (
    tracks: TrackInfo[],
    startIndex?: number,
    options?: { shuffleStart?: boolean; shuffle?: boolean },
  ) => void;
  setCurrentIndex: (index: number) => TrackInfo | null;
  reorderQueue: (from: number, to: number) => void;
  nextTrack: (reason?: QueueAdvanceReason) => TrackInfo | null;
  previousTrack: () => TrackInfo | null;
}

interface QueuePreferencesSlice {
  shuffle: boolean;
  repeat: RepeatMode;
  toggleShuffle: () => void;
  setShuffle: (enabled: boolean) => void;
  cycleRepeat: () => void;
  setRepeat: (mode: RepeatMode) => void;
}

interface EqSlice {
  bands: EqBand[];
  enabled: boolean;
  customPresets: EQPreset[];
  activePresetId: string | null;
  setBands: (bands: EqBand[]) => void;
  setBand: (index: number, band: Partial<EqBand>) => void;
  setEnabled: (enabled: boolean) => void;
  setPreampDb: (db: number) => void;
  addBand: () => void;
  removeBand: (index: number) => void;
  applyPreset: (preset: EQPreset) => void;
  resetEq: () => void;
  loadAutoEqProfile: (profile: AutoEqProfile) => void;
  importAutoEq: (text: string, filename?: string) => void;
  importPresetFile: (content: string) => void;
  saveCustomPreset: (name: string) => void;
  deleteCustomPreset: (id: string) => void;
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

interface SpatialSlice {
  spatialEnabled: boolean;
  spatialWidth: number;
  spatialCrossfeed: number;
  setSpatialEnabled: (enabled: boolean) => void;
  setSpatialWidth: (width: number) => void;
  setSpatialCrossfeed: (crossfeed: number) => void;
}

interface CrossfadeSlice {
  crossfadeEnabled: boolean;
  crossfadeDurationSec: number;
  setCrossfadeEnabled: (enabled: boolean) => void;
  setCrossfadeDurationSec: (duration: number) => void;
}

interface NormalizationSlice {
  normalizationEnabled: boolean;
  normalizationMode: NormalizationMode;
  setNormalizationEnabled: (enabled: boolean) => void;
  setNormalizationMode: (mode: NormalizationMode) => void;
}

interface StereoUpmixSlice {
  stereoUpmixEnabled: boolean;
  setStereoUpmixEnabled: (enabled: boolean) => void;
}

const EQ_DEVICE_PROFILE_VERSION = 1;

function localStorageAvailable(): boolean {
  return typeof localStorage !== "undefined";
}

function clampPreamp(value: number): number {
  return Math.max(-12, Math.min(12, Number.isFinite(value) ? value : 0));
}

const SPATIAL_WIDTH_DEFAULT = 1.15;
const SPATIAL_CROSSFEED_DEFAULT = 0.2;

function clampSpatialWidth(value: number): number {
  return Math.max(
    0,
    Math.min(2, Number.isFinite(value) ? value : SPATIAL_WIDTH_DEFAULT),
  );
}

function clampSpatialCrossfeed(value: number): number {
  return Math.max(
    0,
    Math.min(1, Number.isFinite(value) ? value : SPATIAL_CROSSFEED_DEFAULT),
  );
}

function loadSpatialEnabled(): boolean {
  if (!localStorageAvailable()) return false;
  return localStorage.getItem(SPATIAL_ENABLED_STORAGE_KEY) === "true";
}

function loadSpatialWidth(): number {
  if (!localStorageAvailable()) return SPATIAL_WIDTH_DEFAULT;
  const raw = localStorage.getItem(SPATIAL_WIDTH_STORAGE_KEY);
  return raw === null ? SPATIAL_WIDTH_DEFAULT : clampSpatialWidth(Number(raw));
}

function loadSpatialCrossfeed(): number {
  if (!localStorageAvailable()) return SPATIAL_CROSSFEED_DEFAULT;
  const raw = localStorage.getItem(SPATIAL_CROSSFEED_STORAGE_KEY);
  return raw === null
    ? SPATIAL_CROSSFEED_DEFAULT
    : clampSpatialCrossfeed(Number(raw));
}

const CROSSFADE_DURATION_DEFAULT = 6;

function clampCrossfadeDuration(value: number): number {
  return Math.max(
    1,
    Math.min(12, Number.isFinite(value) ? value : CROSSFADE_DURATION_DEFAULT),
  );
}

function loadCrossfadeEnabled(): boolean {
  if (!localStorageAvailable()) return false;
  return localStorage.getItem(CROSSFADE_ENABLED_STORAGE_KEY) === "true";
}

function loadCrossfadeDuration(): number {
  if (!localStorageAvailable()) return CROSSFADE_DURATION_DEFAULT;
  const raw = localStorage.getItem(CROSSFADE_DURATION_STORAGE_KEY);
  return raw === null
    ? CROSSFADE_DURATION_DEFAULT
    : clampCrossfadeDuration(Number(raw));
}

function loadNormalizationEnabled(): boolean {
  if (!localStorageAvailable()) return false;
  return localStorage.getItem(NORMALIZATION_ENABLED_STORAGE_KEY) === "true";
}

function loadNormalizationMode(): NormalizationMode {
  if (!localStorageAvailable()) return "track";
  return normalizeNormalizationMode(
    localStorage.getItem(NORMALIZATION_MODE_STORAGE_KEY),
  );
}

function loadStereoUpmixEnabled(): boolean {
  if (!localStorageAvailable()) return false;
  return localStorage.getItem(STEREO_UPMIX_STORAGE_KEY) === "true";
}

function loadOutputMode(): PlaybackOutputMode {
  if (!localStorageAvailable()) return "standard";
  return normalizePlaybackOutputMode(
    localStorage.getItem(PLAYBACK_OUTPUT_MODE_STORAGE_KEY),
  );
}

function loadDspLimiterEnabled(): boolean {
  if (!localStorageAvailable()) return true;
  return localStorage.getItem(EXCLUSIVE_LIMITER_STORAGE_KEY) !== "false";
}

function loadDspPreampDb(): number {
  if (!localStorageAvailable()) return 0;
  return clampPreamp(
    Number(localStorage.getItem(EXCLUSIVE_PREAMP_STORAGE_KEY)),
  );
}

function loadNowPlayingSubtitle(): NowPlayingSubtitleMode {
  if (!localStorageAvailable()) return "album";
  return normalizeNowPlayingSubtitleMode(
    localStorage.getItem(NOW_PLAYING_SUBTITLE_STORAGE_KEY),
  );
}

function loadShuffle(): boolean {
  if (!localStorageAvailable()) return false;
  return localStorage.getItem(SHUFFLE_STORAGE_KEY) === "true";
}

function loadRepeat(): RepeatMode {
  if (!localStorageAvailable()) return "none";
  return normalizeRepeatMode(localStorage.getItem(REPEAT_MODE_STORAGE_KEY));
}

function loadCustomPresets(): EQPreset[] {
  if (!localStorageAvailable()) return [];
  try {
    const raw = JSON.parse(
      localStorage.getItem(EQ_CUSTOM_PRESETS_STORAGE_KEY) ?? "[]",
    );
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((entry, index): EQPreset[] => {
      try {
        const preset = parseEqPresetJSON(
          JSON.stringify(entry),
          `custom-${index}-${Date.now()}`,
        );
        return [
          {
            ...preset,
            id: typeof entry?.id === "string" ? entry.id : preset.id,
          },
        ];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}

function persistCustomPresets(presets: EQPreset[]): void {
  if (!localStorageAvailable()) return;
  const payload = presets.map((preset) => ({
    id: preset.id,
    ...serializeEqPreset(preset),
  }));
  localStorage.setItem(EQ_CUSTOM_PRESETS_STORAGE_KEY, JSON.stringify(payload));
}

function loadDeviceProfiles(): Record<string, EQDeviceProfile> {
  if (!localStorageAvailable()) return {};
  try {
    const parsed = JSON.parse(
      localStorage.getItem(EQ_DEVICE_PROFILES_STORAGE_KEY) ?? "{}",
    );
    if (
      !parsed ||
      typeof parsed !== "object" ||
      parsed.version !== EQ_DEVICE_PROFILE_VERSION
    )
      return {};
    return typeof parsed.profiles === "object" && parsed.profiles
      ? parsed.profiles
      : {};
  } catch {
    return {};
  }
}

function persistDeviceProfiles(
  profiles: Record<string, EQDeviceProfile>,
): void {
  if (!localStorageAvailable()) return;
  localStorage.setItem(
    EQ_DEVICE_PROFILES_STORAGE_KEY,
    JSON.stringify({ version: EQ_DEVICE_PROFILE_VERSION, profiles }),
  );
}

function outputProfileKey(deviceId: string | null): string {
  return deviceId || "default";
}

let restoringDeviceProfile = false;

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

type StoreSetter = (
  partial: Record<string, unknown> | ((state: any) => Record<string, unknown>),
) => void;
type StoreGetter = () => any;

let queueIdCounter = 0;

function createQueueEntry(track: TrackInfo, manual = false): QueueEntry {
  queueIdCounter += 1;
  return {
    ...track,
    queueId: `q-${Date.now().toString(36)}-${queueIdCounter.toString(36)}`,
    manual,
    orderLocked: false,
  };
}

function shuffled<T>(items: T[]): T[] {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(Math.random() * (index + 1));
    [result[index], result[swap]] = [result[swap], result[index]];
  }
  return result;
}

function isPinned(entry: QueueEntry): boolean {
  return entry.manual || entry.orderLocked;
}

function buildPass(baseQueue: QueueEntry[], shuffle: boolean): QueueEntry[] {
  const pinned = baseQueue.filter(isPinned);
  const collection = baseQueue.filter((entry) => !isPinned(entry));
  if (!shuffle || collection.length < 2) return [...baseQueue];
  // A new shuffled pass may start anywhere, not always at the top.
  const randomOrder = shuffled(collection);
  return [...randomOrder, ...pinned];
}

function rebuildForShuffle(
  state: any,
  enabled: boolean,
): Record<string, unknown> {
  const queue = state.queue as QueueEntry[];
  const baseQueue = state.baseQueue as QueueEntry[];
  if (!queue.length || state.currentIndex < 0) {
    return {
      queue: enabled ? buildPass(baseQueue, true) : [...baseQueue],
      currentIndex: state.currentIndex,
    };
  }

  const currentIndex = state.currentIndex as number;
  const history = queue.slice(0, currentIndex + 1);
  const heard = new Set(history.map((entry) => entry.queueId));
  const remaining = baseQueue.filter((entry) => !heard.has(entry.queueId));
  // Keep entries that were introduced without going through setQueue.
  for (const entry of queue.slice(currentIndex + 1)) {
    if (!remaining.some((item) => item.queueId === entry.queueId))
      remaining.push(entry);
  }

  const tail = enabled
    ? [
        ...shuffled(remaining.filter((entry) => !isPinned(entry))),
        ...remaining.filter(isPinned),
      ]
    : remaining;

  return { queue: [...history, ...tail], currentIndex };
}

function saveProfile(set: StoreSetter, get: StoreGetter): void {
  if (restoringDeviceProfile) return;
  const state = get();
  const profiles = loadDeviceProfiles();
  const key = outputProfileKey(
    state.selectedDeviceId ?? state.state.deviceId ?? null,
  );
  profiles[key] = {
    presetId: state.activePresetId,
    enabled: state.enabled,
    preampDb: state.dspPreampDb,
    bands: state.bands.map((band: EqBand) => ({ ...band })),
    updatedAt: Date.now(),
  };
  persistDeviceProfiles(profiles);
  set({});
}

const createPlaybackSlice = (set: StoreSetter) => ({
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

const createQueueSlice = (set: StoreSetter, get: StoreGetter) => ({
  queue: [] as QueueEntry[],
  baseQueue: [] as QueueEntry[],
  currentIndex: -1,
  addToQueue: (tracks: TrackInfo[]) =>
    set((state: any) => {
      const additions = tracks
        .filter((track) => !!track.path)
        .map((track) => createQueueEntry(track, true));
      if (!additions.length) return {};
      return {
        queue: [...state.queue, ...additions],
        baseQueue: [...state.baseQueue, ...additions],
      };
    }),
  removeFromQueue: (index: number) =>
    set((state: any) => {
      const queue = state.queue as QueueEntry[];
      const removed = queue[index];
      if (!removed) return {};
      return {
        queue: queue.filter((_: QueueEntry, i: number) => i !== index),
        baseQueue: (state.baseQueue as QueueEntry[]).filter(
          (entry) => entry.queueId !== removed.queueId,
        ),
        currentIndex:
          index <= state.currentIndex
            ? state.currentIndex - 1
            : state.currentIndex,
      };
    }),
  clearQueue: () => set({ queue: [], baseQueue: [], currentIndex: -1 }),
  setQueue: (
    tracks: TrackInfo[],
    startIndex = 0,
    options?: { shuffleStart?: boolean; shuffle?: boolean },
  ) =>
    set((state: any) => {
      const collection = tracks
        .filter((track) => !!track.path)
        .map((track) => createQueueEntry(track));
      if (!collection.length) return {};

      // Explicitly queued tracks survive a new collection so they can interrupt
      // or follow it, as they do in the desktop player.
      const manual = (state.baseQueue as QueueEntry[]).filter(
        (entry) => entry.manual,
      );
      const baseQueue = [...collection, ...manual];
      // Callers can request a one-off ordered or shuffled pass without
      // changing the player's global shuffle preference.
      const shuffle = options?.shuffle ?? !!state.shuffle;

      if (!shuffle) {
        const start = Math.max(0, Math.min(startIndex, collection.length - 1));
        return { queue: baseQueue, baseQueue, currentIndex: start };
      }

      const shuffleStart = options?.shuffleStart ?? startIndex === 0;
      if (shuffleStart && collection.length > 1) {
        const randomOrder = shuffled(collection);
        return {
          queue: [...randomOrder, ...manual],
          baseQueue,
          currentIndex: 0,
        };
      }

      const start = Math.max(0, Math.min(startIndex, collection.length - 1));
      const first = collection[start];
      const rest = collection.filter(
        (entry) => entry.queueId !== first.queueId,
      );
      return {
        queue: [first, ...shuffled(rest), ...manual],
        baseQueue,
        currentIndex: 0,
      };
    }),
  setCurrentIndex: (index: number) => {
    const { queue } = get();
    if (index < 0 || index >= queue.length) return null;
    set({ currentIndex: index });
    return queue[index];
  },
  reorderQueue: (from: number, to: number) =>
    set((state: any) => {
      const queue = state.queue as QueueEntry[];
      const currentIndex = state.currentIndex as number;
      if (
        from <= currentIndex ||
        to <= currentIndex ||
        from < 0 ||
        to < 0 ||
        from >= queue.length ||
        to >= queue.length ||
        from === to
      )
        return {};

      const reordered = [...queue];
      const [moved] = reordered.splice(from, 1);
      reordered.splice(to, 0, moved);
      // A manual Up Next order wins even while shuffle is enabled.
      const nextQueue = [
        ...reordered.slice(0, currentIndex + 1),
        ...reordered
          .slice(currentIndex + 1)
          .map((entry) => ({ ...entry, orderLocked: true })),
      ];
      const ids = new Set(nextQueue.map((entry) => entry.queueId));
      return {
        queue: nextQueue,
        baseQueue: [
          ...nextQueue,
          ...(state.baseQueue as QueueEntry[]).filter(
            (entry) => !ids.has(entry.queueId),
          ),
        ],
      };
    }),
  nextTrack: (reason: QueueAdvanceReason = "manual") => {
    const state = get();
    const queue = state.queue as QueueEntry[];
    const currentIndex = state.currentIndex as number;
    if (!queue.length || currentIndex < 0) return null;

    // Repeat One repeats at the natural end; manual Next still advances.
    if (reason === "natural" && state.repeat === "one")
      return queue[currentIndex] ?? null;

    if (currentIndex + 1 < queue.length) {
      set({ currentIndex: currentIndex + 1 });
      return queue[currentIndex + 1];
    }

    if (state.repeat === "all") {
      const baseQueue = (
        state.baseQueue.length ? state.baseQueue : queue
      ) as QueueEntry[];
      const nextQueue = buildPass(baseQueue, !!state.shuffle);
      set({ queue: nextQueue, baseQueue, currentIndex: 0 });
      return nextQueue[0] ?? null;
    }

    return null;
  },
  previousTrack: () => {
    const state = get();
    const queue = state.queue as QueueEntry[];
    const currentIndex = state.currentIndex as number;
    if (!queue.length || currentIndex < 0) return null;

    if (state.state.position > 3) {
      set({ state: { ...state.state, position: 0 } });
      return queue[currentIndex] ?? null;
    }

    if (currentIndex > 0) {
      set({ currentIndex: currentIndex - 1 });
      return queue[currentIndex - 1];
    }
    if (state.repeat === "all" && queue.length > 1) {
      set({ currentIndex: queue.length - 1 });
      return queue[queue.length - 1];
    }
    return null;
  },
});

const createQueuePreferencesSlice = (set: StoreSetter) => ({
  shuffle: loadShuffle(),
  repeat: loadRepeat(),
  toggleShuffle: () =>
    set((state: any) => {
      const shuffle = !state.shuffle;
      if (localStorageAvailable())
        localStorage.setItem(SHUFFLE_STORAGE_KEY, String(shuffle));
      return { ...rebuildForShuffle(state, shuffle), shuffle };
    }),
  setShuffle: (enabled: boolean) =>
    set((state: any) => {
      const shuffle = !!enabled;
      if (localStorageAvailable())
        localStorage.setItem(SHUFFLE_STORAGE_KEY, String(shuffle));
      if (shuffle === state.shuffle) return { shuffle };
      return { ...rebuildForShuffle(state, shuffle), shuffle };
    }),
  cycleRepeat: () =>
    set((state: any) => {
      const order: RepeatMode[] = ["none", "all", "one"];
      const repeat = order[(order.indexOf(state.repeat) + 1) % order.length];
      if (localStorageAvailable())
        localStorage.setItem(REPEAT_MODE_STORAGE_KEY, repeat);
      return { repeat };
    }),
  setRepeat: (mode: RepeatMode) => {
    const repeat = normalizeRepeatMode(mode);
    if (localStorageAvailable())
      localStorage.setItem(REPEAT_MODE_STORAGE_KEY, repeat);
    set({ repeat });
  },
});

const createEqSlice = (set: StoreSetter, get: StoreGetter) => {
  const applyPreset = (preset: EQPreset) => {
    const preampDb = clampPreamp(preset.preampDb);
    if (localStorageAvailable()) {
      localStorage.setItem(EXCLUSIVE_PREAMP_STORAGE_KEY, String(preampDb));
    }
    set({
      bands: copyPresetBands(preset),
      enabled: true,
      activePresetId: preset.id,
      dspPreampDb: preampDb,
    });
    saveProfile(set, get);
  };

  return {
    bands: createDefaultEqBands(),
    enabled: false,
    customPresets: loadCustomPresets(),
    activePresetId: null,
    setBands: (bands: EqBand[]) => {
      set({
        bands: bands
          .slice(0, EQ_MAX_BANDS)
          .map((band, index) => normalizeEqBand(band, index)),
        activePresetId: null,
      });
      saveProfile(set, get);
    },
    setBand: (index: number, band: Partial<EqBand>) =>
      set((state: any) => {
        const current = state.bands[index] as EqBand | undefined;
        if (!current) return {};
        const bands = [...state.bands];
        bands[index] = normalizeEqBand({ ...current, ...band }, index);
        return { bands, activePresetId: null };
      }) ?? saveProfile(set, get),
    setEnabled: (enabled: boolean) => {
      set({ enabled });
      saveProfile(set, get);
    },
    setPreampDb: (db: number) => {
      const preampDb = clampPreamp(db);
      if (localStorageAvailable()) {
        localStorage.setItem(EXCLUSIVE_PREAMP_STORAGE_KEY, String(preampDb));
      }
      set({ dspPreampDb: preampDb, activePresetId: null });
      saveProfile(set, get);
    },
    addBand: () => {
      const state = get();
      if (state.bands.length >= EQ_MAX_BANDS) return;
      const index = state.bands.length;
      const band = normalizeEqBand(
        {
          enabled: true,
          filterType: "peaking",
          frequency: 1000,
          gainDb: 0,
          q: 1,
        },
        index,
      );
      set({ bands: [...state.bands, band], activePresetId: null });
      saveProfile(set, get);
    },
    removeBand: (index: number) => {
      const state = get();
      if (state.bands.length <= 1 || !state.bands[index]) return;
      const bands = state.bands
        .filter((_: EqBand, i: number) => i !== index)
        .map((band: EqBand, i: number) => ({ ...band, index: i }));
      set({ bands, activePresetId: null });
      saveProfile(set, get);
    },
    applyPreset,
    resetEq: () => {
      if (localStorageAvailable()) {
        localStorage.setItem(EXCLUSIVE_PREAMP_STORAGE_KEY, "0");
      }
      set({
        bands: createDefaultEqBands(),
        enabled: false,
        dspPreampDb: 0,
        activePresetId: null,
      });
      saveProfile(set, get);
    },
    loadAutoEqProfile: (profile: AutoEqProfile) => {
      applyPreset({
        id: "autoeq",
        name: profile.name || "Imported AutoEQ",
        preampDb: profile.preampDb,
        bands: profile.bands.map((band, index) => ({
          index,
          enabled: true,
          filterType: band.filterType,
          frequency: band.frequency,
          gainDb: band.gainDb,
          q: band.q,
        })),
      });
    },
    importAutoEq: (text: string, filename?: string) =>
      applyPreset(parseAutoEQ(text, filename)),
    importPresetFile: (content: string) => {
      const preset = parseEqPresetJSON(content, `custom-${Date.now()}`);
      const customPresets = [...get().customPresets, preset];
      persistCustomPresets(customPresets);
      set({ customPresets });
      applyPreset(preset);
    },
    saveCustomPreset: (name: string) => {
      const state = get();
      const trimmed = name.trim();
      if (!trimmed) return;
      const preset: EQPreset = {
        id: `custom-${Date.now()}`,
        name: trimmed,
        preampDb: state.dspPreampDb,
        bands: state.bands.map((band: EqBand) => ({ ...band })),
      };
      const customPresets = [
        ...state.customPresets.filter(
          (item: EQPreset) => item.name !== trimmed,
        ),
        preset,
      ];
      persistCustomPresets(customPresets);
      set({ customPresets, activePresetId: preset.id });
      saveProfile(set, get);
    },
    deleteCustomPreset: (id: string) => {
      const customPresets = get().customPresets.filter(
        (preset: EQPreset) => preset.id !== id,
      );
      persistCustomPresets(customPresets);
      set((state: any) => ({
        customPresets,
        activePresetId:
          state.activePresetId === id ? null : state.activePresetId,
      }));
      saveProfile(set, get);
    },
  };
};

const createDeviceSlice = (set: StoreSetter, get: StoreGetter) => ({
  devices: [] as AudioDevice[],
  selectedDeviceId: null as string | null,
  setDevices: (devices: AudioDevice[]) => set({ devices }),
  setSelectedDevice: (deviceId: string | null) => {
    const profiles = loadDeviceProfiles();
    const profile = profiles[outputProfileKey(deviceId)];
    if (profile) {
      restoringDeviceProfile = true;
      if (localStorageAvailable()) {
        localStorage.setItem(
          EXCLUSIVE_PREAMP_STORAGE_KEY,
          String(clampPreamp(profile.preampDb)),
        );
      }
      set({
        selectedDeviceId: deviceId,
        bands: Array.isArray(profile.bands)
          ? profile.bands.map((band, index) => normalizeEqBand(band, index))
          : createDefaultEqBands(),
        enabled: !!profile.enabled,
        dspPreampDb: clampPreamp(profile.preampDb),
        activePresetId: profile.presetId ?? null,
      });
      restoringDeviceProfile = false;
      return;
    }
    set({ selectedDeviceId: deviceId });
    saveProfile(set, get);
  },
});

const createTelemetrySlice = (set: StoreSetter) => ({
  latestTelemetry: null as TelemetryPayload | null,
  setLatestTelemetry: (telemetry: TelemetryPayload) =>
    set({ latestTelemetry: telemetry }),
});

const createPlaybackModeSlice = (set: StoreSetter) => ({
  outputMode: loadOutputMode(),
  outputModeStatus: null as string | null,
  dspLimiterEnabled: loadDspLimiterEnabled(),
  dspPreampDb: loadDspPreampDb(),
  setOutputMode: (mode: PlaybackOutputMode) => {
    if (localStorageAvailable()) {
      localStorage.setItem(PLAYBACK_OUTPUT_MODE_STORAGE_KEY, mode);
    }
    set({ outputMode: mode });
  },
  setOutputModeStatus: (status: string | null) =>
    set({ outputModeStatus: status }),
  setDspLimiterEnabled: (enabled: boolean) => {
    if (localStorageAvailable()) {
      localStorage.setItem(EXCLUSIVE_LIMITER_STORAGE_KEY, String(enabled));
    }
    set({ dspLimiterEnabled: enabled });
    saveProfile(set, () => ({
      ...useAudioStore.getState(),
      dspLimiterEnabled: enabled,
    }));
  },
  setDspPreampDb: (db: number) => {
    const clamped = clampPreamp(db);
    if (localStorageAvailable()) {
      localStorage.setItem(EXCLUSIVE_PREAMP_STORAGE_KEY, String(clamped));
    }
    set({ dspPreampDb: clamped, activePresetId: null });
  },
});

const createPlayerDisplaySlice = (set: StoreSetter) => ({
  nowPlayingSubtitle: loadNowPlayingSubtitle(),
  setNowPlayingSubtitle: (mode: NowPlayingSubtitleMode) => {
    if (localStorageAvailable()) {
      localStorage.setItem(NOW_PLAYING_SUBTITLE_STORAGE_KEY, mode);
    }
    set({ nowPlayingSubtitle: mode });
  },
});

const createCrossfadeSlice = (set: StoreSetter) => ({
  crossfadeEnabled: loadCrossfadeEnabled(),
  crossfadeDurationSec: loadCrossfadeDuration(),
  setCrossfadeEnabled: (enabled: boolean) => {
    if (localStorageAvailable()) {
      localStorage.setItem(CROSSFADE_ENABLED_STORAGE_KEY, String(enabled));
    }
    set({ crossfadeEnabled: enabled });
  },
  setCrossfadeDurationSec: (duration: number) => {
    const value = clampCrossfadeDuration(duration);
    if (localStorageAvailable()) {
      localStorage.setItem(CROSSFADE_DURATION_STORAGE_KEY, String(value));
    }
    set({ crossfadeDurationSec: value });
  },
});

const createNormalizationSlice = (set: StoreSetter) => ({
  normalizationEnabled: loadNormalizationEnabled(),
  normalizationMode: loadNormalizationMode(),
  setNormalizationEnabled: (enabled: boolean) => {
    if (localStorageAvailable()) {
      localStorage.setItem(NORMALIZATION_ENABLED_STORAGE_KEY, String(enabled));
    }
    set({ normalizationEnabled: enabled });
  },
  setNormalizationMode: (mode: NormalizationMode) => {
    const value = normalizeNormalizationMode(mode);
    if (localStorageAvailable()) {
      localStorage.setItem(NORMALIZATION_MODE_STORAGE_KEY, value);
    }
    set({ normalizationMode: value });
  },
});

const createStereoUpmixSlice = (set: StoreSetter) => ({
  stereoUpmixEnabled: loadStereoUpmixEnabled(),
  setStereoUpmixEnabled: (enabled: boolean) => {
    if (localStorageAvailable()) {
      localStorage.setItem(STEREO_UPMIX_STORAGE_KEY, String(enabled));
    }
    set({ stereoUpmixEnabled: enabled });
  },
});

const createSpatialSlice = (set: StoreSetter) => ({
  spatialEnabled: loadSpatialEnabled(),
  spatialWidth: loadSpatialWidth(),
  spatialCrossfeed: loadSpatialCrossfeed(),
  setSpatialEnabled: (enabled: boolean) => {
    if (localStorageAvailable()) {
      localStorage.setItem(SPATIAL_ENABLED_STORAGE_KEY, String(enabled));
    }
    set({ spatialEnabled: enabled });
  },
  setSpatialWidth: (width: number) => {
    const value = clampSpatialWidth(width);
    if (localStorageAvailable()) {
      localStorage.setItem(SPATIAL_WIDTH_STORAGE_KEY, String(value));
    }
    set({ spatialWidth: value });
  },
  setSpatialCrossfeed: (crossfeed: number) => {
    const value = clampSpatialCrossfeed(crossfeed);
    if (localStorageAvailable()) {
      localStorage.setItem(SPATIAL_CROSSFEED_STORAGE_KEY, String(value));
    }
    set({ spatialCrossfeed: value });
  },
});

export const useAudioStore = create<
  PlaybackSlice &
    QueueSlice &
    QueuePreferencesSlice &
    EqSlice &
    DeviceSlice &
    TelemetrySlice &
    PlaybackModeSlice &
    PlayerDisplaySlice &
    SpatialSlice &
    CrossfadeSlice &
    NormalizationSlice &
    StereoUpmixSlice
>()((set, get) => ({
  ...createPlaybackSlice(set),
  ...createQueueSlice(set, get),
  ...createQueuePreferencesSlice(set),
  ...createEqSlice(set, get),
  ...createDeviceSlice(set, get),
  ...createTelemetrySlice(set),
  ...createPlaybackModeSlice(set),
  ...createPlayerDisplaySlice(set),
  ...createSpatialSlice(set),
  ...createCrossfadeSlice(set),
  ...createNormalizationSlice(set),
  ...createStereoUpmixSlice(set),
}));

export const usePlayback = () => useAudioStore((state) => state.state);
export const useQueue = () =>
  useAudioStore((state) => ({
    queue: state.queue,
    currentIndex: state.currentIndex,
  }));
export const useEq = () =>
  useAudioStore((state) => ({ bands: state.bands, enabled: state.enabled }));
export const useDevices = () =>
  useAudioStore((state) => ({
    devices: state.devices,
    selectedDeviceId: state.selectedDeviceId,
  }));
export const useTelemetry = () =>
  useAudioStore((state) => state.latestTelemetry);
export const usePlaybackOutputMode = () =>
  useAudioStore((state) => state.outputMode);

export const useAudioActions = () =>
  useAudioStore((state) => ({
    play: state.setPlaying,
    pause: () => state.setPlaying(false),
    seek: state.setPosition,
    setVolume: state.setVolume,
    addToQueue: state.addToQueue,
    removeFromQueue: state.removeFromQueue,
    clearQueue: state.clearQueue,
    setQueue: state.setQueue,
    setCurrentIndex: state.setCurrentIndex,
    reorderQueue: state.reorderQueue,
    nextTrack: state.nextTrack,
    previousTrack: state.previousTrack,
    toggleShuffle: state.toggleShuffle,
    setShuffle: state.setShuffle,
    cycleRepeat: state.cycleRepeat,
    setRepeat: state.setRepeat,
    setEqBand: state.setBand,
    setEqEnabled: state.setEnabled,
    setEqPreamp: state.setPreampDb,
    addEqBand: state.addBand,
    removeEqBand: state.removeBand,
    applyEqPreset: state.applyPreset,
    saveEqPreset: state.saveCustomPreset,
    deleteEqPreset: state.deleteCustomPreset,
    importEqPreset: state.importPresetFile,
    resetEq: state.resetEq,
    loadAutoEqProfile: state.loadAutoEqProfile,
    setDevices: state.setDevices,
    selectDevice: state.setSelectedDevice,
  }));
