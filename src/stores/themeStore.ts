import { create } from "zustand";

export type ThemePresetId =
  | "default"
  | "graphite"
  | "editor"
  | "midnight"
  | "studio"
  | "crimson"
  | "light";

export interface ThemePreset {
  id: ThemePresetId;
  label: string;
  description: string;
  isLight?: boolean;
  accent: string;
  accentHover: string;
  bg: string;
  bgSecondary: string;
  surface: string;
  surfaceHover: string;
  border: string;
  text: string;
  textSecondary: string;
  textMuted: string;
  textStrong: string;
}

export const THEME_STORAGE_KEY = "astra-theme-settings-v1";
export const UI_SCALE_STORAGE_KEY = "astra-ui-scale-percent-v1";
export const MIN_UI_SCALE_PERCENT = 80;
export const MAX_UI_SCALE_PERCENT = 125;
export const UI_SCALE_STEP_PERCENT = 5;
export const DEFAULT_UI_SCALE_PERCENT = 100;
export type AccentSource = "theme" | "cover-art";
export type CoverArtAccentMethod = "dominant" | "vibrant" | "average";

export const THEME_PRESETS: ThemePreset[] = [
  {
    id: "default",
    label: "Default",
    description: "Black surfaces and Astra blue",
    accent: "#38bdf8",
    accentHover: "#7dd3fc",
    bg: "#050607",
    bgSecondary: "#08090b",
    surface: "#0a0c0f",
    surfaceHover: "#111519",
    border: "#1a1d21",
    text: "#d7d9dc",
    textSecondary: "#858b92",
    textMuted: "#797d83",
    textStrong: "#ffffff",
  },
  {
    id: "graphite",
    label: "Graphite",
    description: "Neutral slate surfaces",
    accent: "#4fc3f7",
    accentHover: "#8bdaf9",
    bg: "#07080b",
    bgSecondary: "#0d1016",
    surface: "#141923",
    surfaceHover: "#1b2230",
    border: "#252f3d",
    text: "#f1f5fb",
    textSecondary: "#aab6c7",
    textMuted: "#7d8a9b",
    textStrong: "#ffffff",
  },
  {
    id: "editor",
    label: "Editor",
    description: "High-clarity neutral dark",
    accent: "#38bdf8",
    accentHover: "#70d3ff",
    bg: "#0f0f0f",
    bgSecondary: "#171717",
    surface: "#1c1c1c",
    surfaceHover: "#262626",
    border: "#2a2a2a",
    text: "#f0f0f0",
    textSecondary: "#bdbdbd",
    textMuted: "#9a9a9a",
    textStrong: "#ffffff",
  },
  {
    id: "midnight",
    label: "Midnight",
    description: "Deep blue-black contrast",
    accent: "#4f9bff",
    accentHover: "#89b8ff",
    bg: "#03050b",
    bgSecondary: "#060b14",
    surface: "#0b1220",
    surfaceHover: "#111b2d",
    border: "#18243a",
    text: "#ecf4ff",
    textSecondary: "#a9bddc",
    textMuted: "#7d92b3",
    textStrong: "#ffffff",
  },
  {
    id: "studio",
    label: "Studio",
    description: "Low-glare warm dark",
    accent: "#ff9f5b",
    accentHover: "#ffbf8f",
    bg: "#0a0908",
    bgSecondary: "#12100e",
    surface: "#1b1714",
    surfaceHover: "#241e19",
    border: "#332a22",
    text: "#fff7f0",
    textSecondary: "#d8bca3",
    textMuted: "#a98f79",
    textStrong: "#ffffff",
  },
  {
    id: "crimson",
    label: "Crimson",
    description: "Default surfaces, red accent",
    accent: "#ef4444",
    accentHover: "#f87171",
    bg: "#050607",
    bgSecondary: "#08090b",
    surface: "#0a0c0f",
    surfaceHover: "#111519",
    border: "#1a1d21",
    text: "#d7d9dc",
    textSecondary: "#858b92",
    textMuted: "#797d83",
    textStrong: "#ffffff",
  },
  {
    id: "light",
    label: "Light",
    description: "Bright daylight surfaces",
    isLight: true,
    accent: "#0369a1",
    accentHover: "#075985",
    bg: "#f6f7f9",
    bgSecondary: "#eceef2",
    surface: "#ffffff",
    surfaceHover: "#e7ebf0",
    border: "#d5dbe3",
    text: "#111827",
    textSecondary: "#4b5563",
    textMuted: "#6b7280",
    textStrong: "#0b0d12",
  },
];

export const DEFAULT_THEME_PRESET_ID: ThemePresetId = "default";
export const DEFAULT_THEME_ACCENT = "#38bdf8";

function presetById(id: ThemePresetId): ThemePreset {
  return THEME_PRESETS.find((preset) => preset.id === id) ?? THEME_PRESETS[0];
}

export function normalizeHexColor(value: string): string | null {
  const trimmed = value.trim();
  const short = /^#([0-9a-fA-F]{3})$/.exec(trimmed);
  if (short) {
    const [r, g, b] = short[1].split("");
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  const full = /^#([0-9a-fA-F]{6})$/.exec(trimmed);
  return full ? `#${full[1].toLowerCase()}` : null;
}

function accentRgb(hex: string): string {
  const normalized = normalizeHexColor(hex) ?? DEFAULT_THEME_ACCENT;
  return `${parseInt(normalized.slice(1, 3), 16)}, ${parseInt(normalized.slice(3, 5), 16)}, ${parseInt(normalized.slice(5, 7), 16)}`;
}

function deriveHover(hex: string, light: boolean): string {
  const normalized = normalizeHexColor(hex);
  if (!normalized) return hex;
  const channels = [1, 3, 5].map((start) =>
    parseInt(normalized.slice(start, start + 2), 16),
  );
  const adjusted = channels.map((channel) => {
    const next = light ? channel * 0.85 : channel + (255 - channel) * 0.35;
    return Math.max(0, Math.min(255, Math.round(next)))
      .toString(16)
      .padStart(2, "0");
  });
  return `#${adjusted.join("")}`;
}

function applyTheme(
  presetId: ThemePresetId,
  customAccent: string | null,
  accentSource: AccentSource,
  coverArtAccent: string | null,
): string {
  const preset = presetById(presetId);
  const fallbackAccent = normalizeHexColor(customAccent ?? "") ?? preset.accent;
  const coverAccent = normalizeHexColor(coverArtAccent ?? "");
  const accent =
    accentSource === "cover-art" && coverAccent ? coverAccent : fallbackAccent;
  const hover =
    accent === preset.accent
      ? preset.accentHover
      : deriveHover(accent, Boolean(preset.isLight));
  if (typeof document === "undefined") return accent;

  const root = document.documentElement;
  const rgb = accentRgb(accent);
  const set = (name: string, value: string) =>
    root.style.setProperty(name, value);

  set("--bg", preset.bg);
  set("--bg-secondary", preset.bgSecondary);
  set("--surface", preset.surface);
  set("--surface-hover", preset.surfaceHover);
  set("--text", preset.text);
  set("--text-secondary", preset.textSecondary);
  set("--text-muted", preset.textMuted);
  set("--text-strong", preset.textStrong);
  set("--accent", accent);
  set("--accent-hover", hover);
  set("--accent-rgb", rgb);
  set("--tint", rgb);
  set("--ring", `rgba(${rgb}, 0.3)`);
  set("--theme-border", preset.border);
  set("--theme-panel", preset.surface);
  set("--theme-panel-strong", preset.bgSecondary);
  set("--theme-input", preset.isLight ? "#ffffff" : "#070809");
  set(
    "--theme-shadow",
    preset.isLight ? "rgba(15, 23, 42, 0.12)" : "rgba(0, 0, 0, 0.4)",
  );
  set(
    "--theme-scrim",
    preset.isLight ? "rgba(15, 23, 42, 0.12)" : "rgba(0, 0, 0, 0.6)",
  );
  set("--stage-bg", preset.isLight ? "#f1f4f8" : preset.bg);
  set(
    "--stage-surface",
    preset.isLight ? "rgba(255, 255, 255, 0.92)" : preset.surface,
  );
  set("--stage-border", preset.border);
  set(
    "--stage-grid",
    preset.isLight ? "rgba(15, 23, 42, 0.13)" : "rgba(255, 255, 255, 0.1)",
  );
  set(
    "--stage-text",
    preset.isLight ? "rgba(15, 23, 42, 0.82)" : "rgba(255, 255, 255, 0.88)",
  );
  set(
    "--stage-text-muted",
    preset.isLight ? "rgba(15, 23, 42, 0.48)" : "rgba(255, 255, 255, 0.46)",
  );
  root.dataset.themePreset = preset.id;
  root.dataset.themeTone = preset.isLight ? "light" : "dark";
  return accent;
}

function normalizeUiScale(value: unknown): number {
  if (value == null || (typeof value === "string" && value.trim() === "")) {
    return DEFAULT_UI_SCALE_PERCENT;
  }
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return DEFAULT_UI_SCALE_PERCENT;
  const snapped =
    Math.round(numeric / UI_SCALE_STEP_PERCENT) * UI_SCALE_STEP_PERCENT;
  return Math.max(
    MIN_UI_SCALE_PERCENT,
    Math.min(MAX_UI_SCALE_PERCENT, snapped),
  );
}

function applyUiScale(percent: number): number {
  const normalized = normalizeUiScale(percent);
  if (typeof document !== "undefined") {
    const scale = normalized / 100;
    document.documentElement.style.setProperty("--ui-scale", String(scale));
    document.documentElement.style.setProperty(
      "--ui-scale-size",
      `${100 / scale}%`,
    );
  }
  return normalized;
}

function readSavedTheme(): {
  presetId: ThemePresetId;
  customAccent: string | null;
  accentSource: AccentSource;
  coverArtAccentMethod: CoverArtAccentMethod;
  uiScalePercent: number;
} {
  if (typeof localStorage === "undefined") {
    return {
      presetId: DEFAULT_THEME_PRESET_ID,
      customAccent: null,
      accentSource: "theme",
      coverArtAccentMethod: "dominant",
      uiScalePercent: DEFAULT_UI_SCALE_PERCENT,
    };
  }
  try {
    const parsed = JSON.parse(
      localStorage.getItem(THEME_STORAGE_KEY) ?? "{}",
    ) as {
      presetId?: unknown;
      customAccent?: unknown;
      accentSource?: unknown;
      coverArtAccentMethod?: unknown;
    };
    const presetId = THEME_PRESETS.some(
      (preset) => preset.id === parsed.presetId,
    )
      ? (parsed.presetId as ThemePresetId)
      : DEFAULT_THEME_PRESET_ID;
    const customAccent =
      typeof parsed.customAccent === "string"
        ? normalizeHexColor(parsed.customAccent)
        : null;
    return {
      presetId,
      customAccent,
      accentSource: parsed.accentSource === "cover-art" ? "cover-art" : "theme",
      coverArtAccentMethod:
        parsed.coverArtAccentMethod === "vibrant" ||
        parsed.coverArtAccentMethod === "average"
          ? parsed.coverArtAccentMethod
          : "dominant",
      uiScalePercent: normalizeUiScale(
        localStorage.getItem(UI_SCALE_STORAGE_KEY),
      ),
    };
  } catch {
    return {
      presetId: DEFAULT_THEME_PRESET_ID,
      customAccent: null,
      accentSource: "theme",
      coverArtAccentMethod: "dominant",
      uiScalePercent: DEFAULT_UI_SCALE_PERCENT,
    };
  }
}

const saved = readSavedTheme();
const initialAccent = applyTheme(
  saved.presetId,
  saved.customAccent,
  saved.accentSource,
  null,
);
applyUiScale(saved.uiScalePercent);

interface ThemeState {
  presetId: ThemePresetId;
  customAccent: string | null;
  accent: string;
  accentSource: AccentSource;
  coverArtAccentMethod: CoverArtAccentMethod;
  coverArtAccent: string | null;
  uiScalePercent: number;
  setPreset: (presetId: ThemePresetId) => void;
  setCustomAccent: (accent: string) => void;
  usePresetAccent: () => void;
  setAccentSource: (source: AccentSource) => void;
  setCoverArtAccentMethod: (method: CoverArtAccentMethod) => void;
  setCoverArtAccent: (accent: string | null) => void;
  setUiScalePercent: (percent: number) => void;
  resetUiScale: () => void;
  resetTheme: () => void;
}

function persist(
  presetId: ThemePresetId,
  customAccent: string | null,
  accentSource: AccentSource,
  coverArtAccentMethod: CoverArtAccentMethod,
) {
  if (typeof localStorage === "undefined") return;
  localStorage.setItem(
    THEME_STORAGE_KEY,
    JSON.stringify({
      presetId,
      customAccent,
      accentSource,
      coverArtAccentMethod,
    }),
  );
}

export const useThemeStore = create<ThemeState>((set, get) => ({
  presetId: saved.presetId,
  customAccent: saved.customAccent,
  accent: initialAccent,
  accentSource: saved.accentSource,
  coverArtAccentMethod: saved.coverArtAccentMethod,
  coverArtAccent: null,
  uiScalePercent: saved.uiScalePercent,
  setPreset: (presetId) => {
    const state = get();
    const accent = applyTheme(
      presetId,
      state.customAccent,
      state.accentSource,
      state.coverArtAccent,
    );
    persist(
      presetId,
      state.customAccent,
      state.accentSource,
      state.coverArtAccentMethod,
    );
    set({ presetId, accent });
  },
  setCustomAccent: (accent) => {
    const normalized = normalizeHexColor(accent);
    if (!normalized) return;
    const state = get();
    const resolved = applyTheme(
      state.presetId,
      normalized,
      state.accentSource,
      state.coverArtAccent,
    );
    persist(
      state.presetId,
      normalized,
      state.accentSource,
      state.coverArtAccentMethod,
    );
    set({ customAccent: normalized, accent: resolved });
  },
  usePresetAccent: () => {
    const state = get();
    const accent = applyTheme(
      state.presetId,
      null,
      state.accentSource,
      state.coverArtAccent,
    );
    persist(
      state.presetId,
      null,
      state.accentSource,
      state.coverArtAccentMethod,
    );
    set({ customAccent: null, accent });
  },
  setAccentSource: (accentSource) => {
    const state = get();
    const accent = applyTheme(
      state.presetId,
      state.customAccent,
      accentSource,
      state.coverArtAccent,
    );
    persist(
      state.presetId,
      state.customAccent,
      accentSource,
      state.coverArtAccentMethod,
    );
    set({ accentSource, accent });
  },
  setCoverArtAccentMethod: (coverArtAccentMethod) => {
    const state = get();
    persist(
      state.presetId,
      state.customAccent,
      state.accentSource,
      coverArtAccentMethod,
    );
    set({ coverArtAccentMethod });
  },
  setCoverArtAccent: (coverArtAccent) => {
    const state = get();
    const normalized = coverArtAccent
      ? normalizeHexColor(coverArtAccent)
      : null;
    if (state.coverArtAccent === normalized) return;
    const accent =
      state.accentSource === "cover-art"
        ? applyTheme(
            state.presetId,
            state.customAccent,
            state.accentSource,
            normalized,
          )
        : state.accent;
    set({ coverArtAccent: normalized, accent });
  },
  setUiScalePercent: (percent) => {
    const uiScalePercent = applyUiScale(percent);
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(UI_SCALE_STORAGE_KEY, String(uiScalePercent));
    }
    set({ uiScalePercent });
  },
  resetUiScale: () => {
    const uiScalePercent = applyUiScale(DEFAULT_UI_SCALE_PERCENT);
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(UI_SCALE_STORAGE_KEY, String(uiScalePercent));
    }
    set({ uiScalePercent });
  },
  resetTheme: () => {
    const accent = applyTheme(DEFAULT_THEME_PRESET_ID, null, "theme", null);
    persist(DEFAULT_THEME_PRESET_ID, null, "theme", "dominant");
    set({
      presetId: DEFAULT_THEME_PRESET_ID,
      customAccent: null,
      accent,
      accentSource: "theme",
      coverArtAccentMethod: "dominant",
      coverArtAccent: null,
    });
  },
}));
