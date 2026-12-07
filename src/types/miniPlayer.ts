export type MiniPlayerVisualizerMode = "off" | "oscilloscope" | "spectrum";
export type MiniPlayerLayoutMode = "strip" | "card" | "cover";
export type MiniPlayerTimeDisplayMode = "remaining" | "duration";

export const MINI_PLAYER_VISUALIZER_MODES: MiniPlayerVisualizerMode[] = [
  "off",
  "oscilloscope",
  "spectrum",
];

export const MINI_PLAYER_VISUALIZER_LABELS: Record<
  MiniPlayerVisualizerMode,
  string
> = {
  off: "Off",
  oscilloscope: "Oscilloscope",
  spectrum: "Spectrum",
};

export const MINI_PLAYER_SNAPSHOT_EVENT = "mini:snapshot";
export const MINI_PLAYER_COMMAND_EVENT = "mini:command";
export const MINI_PLAYER_READY_EVENT = "mini:ready";
export const MINI_PLAYER_CLOSED_EVENT = "mini:closed";

const MINI_PLAYER_COVER_MIN_WIDTH = 280;
const MINI_PLAYER_COVER_MIN_HEIGHT = 300;
const MINI_PLAYER_COVER_MAX_ASPECT_RATIO = 1.35;
const MINI_PLAYER_STRIP_MAX_HEIGHT = 179;
const MINI_PLAYER_STRIP_MAX_WIDTH = 399;

export function normalizeMiniPlayerVisualizerMode(
  value: unknown,
): MiniPlayerVisualizerMode {
  return value === "oscilloscope" || value === "spectrum" ? value : "off";
}

export function nextMiniPlayerVisualizerMode(
  value: unknown,
): MiniPlayerVisualizerMode {
  const current = normalizeMiniPlayerVisualizerMode(value);
  const index = MINI_PLAYER_VISUALIZER_MODES.indexOf(current);
  return MINI_PLAYER_VISUALIZER_MODES[
    (index + 1) % MINI_PLAYER_VISUALIZER_MODES.length
  ];
}

export function resolveMiniPlayerLayout(
  width: number,
  height: number,
): MiniPlayerLayoutMode {
  const safeWidth = Number.isFinite(width) ? Math.max(0, width) : 0;
  const safeHeight = Number.isFinite(height) ? Math.max(0, height) : 0;
  const aspectRatio =
    safeHeight > 0 ? safeWidth / safeHeight : Number.POSITIVE_INFINITY;

  if (
    safeWidth >= MINI_PLAYER_COVER_MIN_WIDTH &&
    safeHeight >= MINI_PLAYER_COVER_MIN_HEIGHT &&
    aspectRatio <= MINI_PLAYER_COVER_MAX_ASPECT_RATIO
  ) {
    return "cover";
  }

  if (
    safeHeight <= MINI_PLAYER_STRIP_MAX_HEIGHT ||
    safeWidth <= MINI_PLAYER_STRIP_MAX_WIDTH
  ) {
    return "strip";
  }

  return "card";
}

export interface MiniPlayerTrackSnapshot {
  path: string;
  title: string;
  artist: string;
  album: string;
  artUrl: string | null;
  favorite: boolean;
}

export interface MiniPlayerSnapshot {
  playing: boolean;
  position: number;
  duration: number;
  track: MiniPlayerTrackSnapshot | null;
  canPrevious: boolean;
  canNext: boolean;
  visualizerMode: MiniPlayerVisualizerMode;
  accent: string;
  accentRgb: string;
}

export type MiniPlayerCommand =
  | { type: "togglePlay" }
  | { type: "next" }
  | { type: "previous" }
  | { type: "seek"; position: number }
  | { type: "toggleFavorite" }
  | { type: "cycleVisualizer" };
