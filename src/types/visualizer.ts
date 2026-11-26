export type ScopeKind =
  | "spectrum"
  | "oscilloscope"
  | "vectorscope"
  | "spectrogram"
  | "vu"
  | "lufs"
  | "waveform";

export const SCOPE_KINDS: ScopeKind[] = [
  "spectrum",
  "oscilloscope",
  "vectorscope",
  "spectrogram",
  "vu",
  "lufs",
  "waveform",
];

export const SCOPE_LABELS: Record<ScopeKind, string> = {
  spectrum: "SPECTRUM",
  oscilloscope: "OSCILLOSCOPE",
  vectorscope: "VECTORSCOPE",
  spectrogram: "SPECTROGRAM",
  vu: "VU METER",
  lufs: "LUFS METER",
  waveform: "WAVEFORM",
};

export interface VuData {
  rms_l_db: number;
  rms_r_db: number;
  peak_l_db: number;
  peak_r_db: number;
  rms_db: number;
  peak_db: number;
}

export interface LufsData {
  momentary: number;
  short_term: number;
  integrated: number;
  range: number;
}

export interface VisualizerFrame {
  sample_rate: number;
  timestamp_ms: number;
  spectrum: number[];
  spectrum_peaks: number[];
  waveform: number[];
  vectorscope: number[];
  vu: VuData;
  lufs: LufsData;
  pitch_hz: number;
  trigger: number;
}

export type SpectrumDisplay = "curve" | "bars";
export type HeatPalette = "classic" | "accent";
export type VectorscopeMode =
  | "lissajous"
  | "polar-uni"
  | "polar-bi"
  | "linear-uni"
  | "linear-bi";
export type SpectrogramScale = "log" | "mel" | "linear";
export type SpectrogramMode = "classic" | "sharp" | "sharper";
export type SpectrogramOrientation = "horizontal" | "vertical";
export type VuMode = "bar" | "needle";
export type VuOrientation = "horizontal" | "vertical";
export type WaveformChannels = "mono" | "stereo";

export interface SpectrumSettings {
  display: SpectrumDisplay;
  fftSize: 1024 | 2048 | 4096 | 8192 | 16384;
  heat: boolean;
  side: boolean;
  heatPalette: HeatPalette;
  density: number;
  gap: number;
  radius: number;
  peaks: boolean;
  tilt: number;
  heatTilt: number;
  smoothing: number;
  heatSmoothing: number;
}

export interface OscilloscopeSettings {
  pitch: boolean;
  fill: boolean;
}

export interface VectorscopeSettings {
  mode: VectorscopeMode;
  rgb: boolean;
  zoom: number;
}

export interface SpectrogramSettings {
  fftSize: 1024 | 2048 | 4096 | 8192 | 16384;
  scale: SpectrogramScale;
  mode: SpectrogramMode;
  orient: SpectrogramOrientation;
  speed: number;
  tilt: number;
  contrast: number;
}

export interface VuSettings {
  mode: VuMode;
  orientation: VuOrientation;
}

export interface LufsSettings {
  // The LUFS scope intentionally has no editable controls.
}

export interface WaveformSettings {
  channels: WaveformChannels;
  rgb: boolean;
  gain: number;
  speed: number;
}

export interface ScopeSettingsMap {
  spectrum: SpectrumSettings;
  oscilloscope: OscilloscopeSettings;
  vectorscope: VectorscopeSettings;
  spectrogram: SpectrogramSettings;
  vu: VuSettings;
  lufs: LufsSettings;
  waveform: WaveformSettings;
}

export interface ScopeLayout {
  kind: ScopeKind;
  visible: boolean;
  width: number;
}

export interface AnalyzerProfile {
  id: string;
  name: string;
  builtIn: boolean;
  layout: ScopeLayout[];
  settings: ScopeSettingsMap;
  rackHeight: number;
}

export const DEFAULT_SCOPE_SETTINGS: ScopeSettingsMap = {
  spectrum: {
    display: "curve",
    fftSize: 4096,
    heat: false,
    side: false,
    heatPalette: "classic",
    density: 10,
    gap: 25,
    radius: 2,
    peaks: false,
    tilt: 2,
    heatTilt: 2,
    smoothing: 0.9,
    heatSmoothing: 0.5,
  },
  oscilloscope: { pitch: true, fill: false },
  vectorscope: { mode: "lissajous", rgb: false, zoom: 0 },
  spectrogram: {
    fftSize: 2048,
    scale: "log",
    mode: "sharper",
    orient: "horizontal",
    speed: 2,
    tilt: 4,
    contrast: 1,
  },
  vu: { mode: "bar", orientation: "horizontal" },
  lufs: {},
  waveform: { channels: "mono", rgb: false, gain: 0, speed: 1 },
};

export const DEFAULT_SCOPE_LAYOUT: ScopeLayout[] = [
  { kind: "spectrum", visible: true, width: 1 },
  { kind: "oscilloscope", visible: true, width: 1.4 },
  { kind: "vectorscope", visible: true, width: 0 },
  { kind: "spectrogram", visible: false, width: 0 },
  { kind: "waveform", visible: false, width: 0 },
  { kind: "vu", visible: false, width: 0 },
  { kind: "lufs", visible: false, width: 0 },
];

export const DEFAULT_RACK_HEIGHT = 196;

export function cloneScopeSettings(settings: ScopeSettingsMap): ScopeSettingsMap {
  return {
    spectrum: { ...settings.spectrum },
    oscilloscope: { ...settings.oscilloscope },
    vectorscope: { ...settings.vectorscope },
    spectrogram: { ...settings.spectrogram },
    vu: { ...settings.vu },
    lufs: { ...settings.lufs },
    waveform: { ...settings.waveform },
  };
}

export function cloneLayout(layout: ScopeLayout[]): ScopeLayout[] {
  return layout.map((scope) => ({ ...scope }));
}
