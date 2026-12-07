export interface VisualizerTheme {
  accent: string;
  accentRgb: [number, number, number];
  stage: string;
  stageRgb: [number, number, number];
  stageSurface: string;
  textRgb: [number, number, number];
  grid: string;
  gridStrong: string;
  muted: string;
  text: string;
}

const FALLBACK: VisualizerTheme = {
  accent: "#24baf0",
  accentRgb: [36, 186, 240],
  stage: "#0a0e14",
  stageRgb: [10, 14, 20],
  stageSurface: "#10161d",
  textRgb: [232, 246, 252],
  grid: "rgba(255, 255, 255, 0.08)",
  gridStrong: "rgba(255, 255, 255, 0.16)",
  muted: "rgba(220, 232, 240, 0.44)",
  text: "#e8f6fc",
};

let cached: VisualizerTheme | null = null;

function readVar(name: string, fallback: string): string {
  if (typeof document === "undefined") return fallback;
  const value = getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim();
  return value || fallback;
}

function parseTriplet(value: string): [number, number, number] | null {
  const parts = value
    .split(/[,\s/]+/)
    .filter(Boolean)
    .slice(0, 3)
    .map((part) => Number(part));
  if (parts.length !== 3 || parts.some((part) => !Number.isFinite(part)))
    return null;
  return [
    Math.max(0, Math.min(255, Math.round(parts[0]))),
    Math.max(0, Math.min(255, Math.round(parts[1]))),
    Math.max(0, Math.min(255, Math.round(parts[2]))),
  ];
}

function parseColor(value: string): [number, number, number] | null {
  const trimmed = value.trim();
  if (trimmed.startsWith("#")) {
    const hex = trimmed.slice(1);
    const normalized =
      hex.length === 3
        ? hex
            .split("")
            .map((part) => part + part)
            .join("")
        : hex;
    if (normalized.length !== 6) return null;
    return [
      parseInt(normalized.slice(0, 2), 16),
      parseInt(normalized.slice(2, 4), 16),
      parseInt(normalized.slice(4, 6), 16),
    ];
  }
  const rgb = /^rgba?\(([^)]+)\)$/i.exec(trimmed);
  if (rgb) return parseTriplet(rgb[1].replace("/", ","));
  return parseTriplet(trimmed);
}

export function invalidateVisualizerTheme(): void {
  cached = null;
}

export function visualizerTheme(): VisualizerTheme {
  if (cached) return cached;
  const accent = readVar("--accent", FALLBACK.accent);
  const accentRgb =
    parseTriplet(readVar("--accent-rgb", "")) ??
    parseColor(accent) ??
    FALLBACK.accentRgb;
  const stage = readVar("--stage-bg", FALLBACK.stage);
  const text = readVar("--stage-text", FALLBACK.text);
  cached = {
    accent,
    accentRgb,
    stage,
    stageRgb: parseColor(stage) ?? FALLBACK.stageRgb,
    stageSurface: readVar("--stage-surface", FALLBACK.stageSurface),
    textRgb: parseColor(text) ?? FALLBACK.textRgb,
    grid: readVar("--stage-grid", FALLBACK.grid),
    gridStrong: readVar("--stage-border", FALLBACK.gridStrong),
    muted: readVar("--stage-text-muted", FALLBACK.muted),
    text: readVar("--stage-text", FALLBACK.text),
  };
  return cached;
}

export function accentAlpha(alpha: number): string {
  const [red, green, blue] = visualizerTheme().accentRgb;
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
}

if (
  typeof document !== "undefined" &&
  typeof MutationObserver !== "undefined"
) {
  const observer = new MutationObserver(() => invalidateVisualizerTheme());
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["style", "data-theme-preset", "data-theme-tone"],
  });
}
