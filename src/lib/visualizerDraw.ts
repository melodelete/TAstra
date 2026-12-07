import type {
  LufsSettings,
  OscilloscopeSettings,
  ScopeKind,
  ScopeSettingsMap,
  SpectrogramSettings,
  SpectrumSettings,
  VectorscopeSettings,
  VisualizerFrame,
  VuSettings,
  WaveformSettings,
} from "@/types/visualizer";
import { accentAlpha, visualizerTheme } from "@/lib/visualizerTheme";

export const IDLE_FRAME: VisualizerFrame = {
  sample_rate: 48000,
  timestamp_ms: 0,
  spectrum: new Array<number>(256).fill(0),
  spectrum_peaks: new Array<number>(256).fill(0),
  waveform: new Array<number>(2048).fill(0),
  vectorscope: new Array<number>(512).fill(0),
  vu: {
    rms_l_db: -70,
    rms_r_db: -70,
    peak_l_db: -70,
    peak_r_db: -70,
    rms_db: -70,
    peak_db: -70,
  },
  lufs: {
    momentary: -70,
    short_term: -70,
    integrated: -70,
    range: 0,
  },
  pitch_hz: 0,
  trigger: 0,
};

export interface CanvasSurface {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  dpr: number;
}

export interface WaveformColumn {
  leftMin: Float32Array;
  leftMax: Float32Array;
  rightMin: Float32Array;
  rightMax: Float32Array;
}

export interface ScopeRenderState {
  heat: Float32Array;
  spectrogram: Float32Array[];
  waveform: WaveformColumn[];
  lastTimestamp: number;
}

export function createScopeRenderState(): ScopeRenderState {
  return {
    heat: new Float32Array(256),
    spectrogram: [],
    waveform: [],
    lastTimestamp: 0,
  };
}

export function prepareCanvas(canvas: HTMLCanvasElement): CanvasSurface | null {
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(1, Math.floor(rect.width));
  const height = Math.max(1, Math.floor(rect.height));
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const bitmapWidth = Math.floor(width * dpr);
  const bitmapHeight = Math.floor(height * dpr);
  if (canvas.width !== bitmapWidth || canvas.height !== bitmapHeight) {
    canvas.width = bitmapWidth;
    canvas.height = bitmapHeight;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = visualizerTheme().stage;
  ctx.fillRect(0, 0, width, height);
  return { ctx, width, height, dpr };
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function roundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
) {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function drawGrid(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  columns = 8,
  rows = 4,
) {
  ctx.save();
  ctx.strokeStyle = visualizerTheme().grid;
  ctx.lineWidth = 1;
  for (let i = 1; i < columns; i += 1) {
    const x = Math.round((i / columns) * width) + 0.5;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }
  for (let i = 1; i < rows; i += 1) {
    const y = Math.round((i / rows) * height) + 0.5;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }
  ctx.restore();
}

function accentRgb(): [number, number, number] {
  return visualizerTheme().accentRgb;
}

function mix(a: number[], b: number[], t: number): [number, number, number] {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ];
}

function heatColor(
  value: number,
  palette: SpectrumSettings["heatPalette"],
): string {
  const v = clamp01(value);
  if (palette === "accent") {
    const theme = visualizerTheme();
    const [r, g, b] = theme.accentRgb;
    const color =
      v < 0.55
        ? mix(theme.stageRgb, [r, g, b], v / 0.55)
        : mix([r, g, b], theme.textRgb, (v - 0.55) / 0.45);
    return `rgba(${color[0]},${color[1]},${color[2]},${0.18 + v * 0.7})`;
  }
  const stops: [number, number[]][] = [
    [0, [7, 12, 22]],
    [0.3, [24, 84, 150]],
    [0.58, [36, 186, 240]],
    [0.82, [244, 190, 70]],
    [1, [232, 80, 68]],
  ];
  let lower = stops[0];
  let upper = stops[stops.length - 1];
  for (let i = 0; i < stops.length - 1; i += 1) {
    if (v >= stops[i][0] && v <= stops[i + 1][0]) {
      lower = stops[i];
      upper = stops[i + 1];
      break;
    }
  }
  const span = upper[0] - lower[0] || 1;
  const color = mix(lower[1], upper[1], (v - lower[0]) / span);
  return `rgba(${color[0]},${color[1]},${color[2]},${0.18 + v * 0.72})`;
}

function drawSpectrum(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  frame: VisualizerFrame,
  settings: SpectrumSettings,
  state: ScopeRenderState,
  isIdle: boolean,
) {
  const theme = visualizerTheme();
  const bands = frame.spectrum.length;
  if (state.heat.length !== bands) state.heat = new Float32Array(bands);
  if (isIdle) state.heat.fill(0);
  drawGrid(ctx, width, height, 8, 4);

  const tiltAt = (index: number) =>
    (isIdle ? 0 : settings.tilt) * (index / Math.max(1, bands - 1)) * 0.055;
  const heatTiltAt = (index: number) =>
    (isIdle ? 0 : settings.heatTilt) * (index / Math.max(1, bands - 1)) * 0.055;
  const valueAt = (index: number) =>
    clamp01(frame.spectrum[index] + tiltAt(index));
  const peakAt = (index: number) =>
    clamp01(frame.spectrum_peaks[index] + tiltAt(index));

  for (let i = 0; i < bands; i += 1) {
    const target = valueAt(i);
    state.heat[i] =
      state.heat[i] * settings.heatSmoothing +
      target * (1 - settings.heatSmoothing);
  }

  if (settings.heat) {
    for (let i = 0; i < bands; i += 1) {
      const x = Math.floor((i / bands) * width);
      const nextX = Math.floor(((i + 1) / bands) * width);
      const value = clamp01(state.heat[i] + heatTiltAt(i));
      ctx.fillStyle = heatColor(value, settings.heatPalette);
      ctx.fillRect(
        x,
        Math.floor((1 - value) * height),
        Math.max(1, nextX - x),
        Math.ceil(value * height),
      );
    }
  }

  if (settings.display === "bars") {
    const count = Math.max(12, Math.round(settings.density));
    const gap = settings.gap / 100;
    const slot = width / count;
    const barWidth = Math.max(1, slot * (1 - gap));
    for (let i = 0; i < count; i += 1) {
      const bandIndex = Math.min(bands - 1, Math.round((i / count) * bands));
      const value = valueAt(bandIndex);
      const barHeight = value * height;
      const x = i * slot + (slot - barWidth) / 2;
      const y = height - barHeight;
      ctx.fillStyle = heatColor(Math.max(0.42, value), settings.heatPalette);
      roundedRect(ctx, x, y, barWidth, barHeight, settings.radius);
      ctx.fill();
      if (settings.peaks) {
        const peakY = height - peakAt(bandIndex) * height;
        ctx.fillStyle = theme.accent;
        ctx.fillRect(x, Math.max(0, peakY - 2), barWidth, 2);
      }
    }
  } else {
    const gradient = ctx.createLinearGradient(0, height, 0, 0);
    gradient.addColorStop(0, accentAlpha(0.03));
    gradient.addColorStop(1, accentAlpha(0.34));
    ctx.beginPath();
    ctx.moveTo(0, height);
    for (let i = 0; i < bands; i += 1) {
      const x = (i / (bands - 1)) * width;
      ctx.lineTo(x, height - valueAt(i) * height);
    }
    ctx.lineTo(width, height);
    ctx.closePath();
    ctx.fillStyle = gradient;
    ctx.fill();

    ctx.beginPath();
    for (let i = 0; i < bands; i += 1) {
      const x = (i / (bands - 1)) * width;
      const y = height - valueAt(i) * height;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = theme.accent;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    if (settings.side) {
      ctx.beginPath();
      for (let i = 0; i < bands; i += 1) {
        const x = (i / (bands - 1)) * width;
        const side = clamp01(
          Math.abs(frame.spectrum_peaks[i] - frame.spectrum[i]) * 2.6,
        );
        ctx.lineTo(x, height - side * height * 0.72);
      }
      ctx.strokeStyle = theme.text;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }

  ctx.font = "9px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.fillStyle = theme.muted;
  ctx.textBaseline = "bottom";
  const labels = ["20", "100", "500", "1k", "5k", "20k"];
  labels.forEach((label, index) => {
    ctx.fillText(
      label,
      (index / (labels.length - 1)) * (width - 22) + 2,
      height - 3,
    );
  });
}

function drawOscilloscope(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  frame: VisualizerFrame,
  settings: OscilloscopeSettings,
) {
  const theme = visualizerTheme();
  ctx.strokeStyle = theme.grid;
  ctx.lineWidth = 1;
  for (let i = 1; i < 8; i += 1) {
    const x = Math.round((i / 8) * width) + 0.5;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }
  ctx.strokeStyle = theme.gridStrong;
  ctx.beginPath();
  ctx.moveTo(0, height / 2 + 0.5);
  ctx.lineTo(width, height / 2 + 0.5);
  ctx.stroke();

  const pairs = Math.floor(frame.waveform.length / 2);
  if (pairs === 0) return;
  const visible = Math.min(pairs, Math.max(256, Math.floor(width * 2)));
  const offset = settings.pitch
    ? Math.floor(clamp01(frame.trigger) * Math.max(0, pairs - visible))
    : Math.max(0, pairs - visible);
  const points: [number, number][] = [];
  for (let i = 0; i < visible; i += 1) {
    const index = (offset + i) % pairs;
    const left = frame.waveform[index * 2] ?? 0;
    const right = frame.waveform[index * 2 + 1] ?? 0;
    const sample = (left + right) * 0.5;
    points.push([
      (i / Math.max(1, visible - 1)) * width,
      height / 2 - sample * height * 0.42,
    ]);
  }

  if (settings.fill) {
    ctx.beginPath();
    ctx.moveTo(points[0][0], height / 2);
    points.forEach(([x, y]) => ctx.lineTo(x, y));
    ctx.lineTo(width, height / 2);
    ctx.closePath();
    ctx.fillStyle = accentAlpha(0.18);
    ctx.fill();
  }

  ctx.beginPath();
  points.forEach(([x, y], index) => {
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.strokeStyle = theme.accent;
  ctx.lineWidth = 1.2;
  ctx.stroke();

  if (frame.pitch_hz > 0 && settings.pitch) {
    ctx.font = "9px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillStyle = theme.muted;
    ctx.fillText(`${frame.pitch_hz.toFixed(1)} Hz`, 9, height - 7);
  }
}

function drawVectorscope(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  frame: VisualizerFrame,
  settings: VectorscopeSettings,
) {
  const theme = visualizerTheme();
  const cx = width / 2;
  const cy = height / 2;
  const radius = Math.min(width, height) * 0.42;
  drawGrid(ctx, width, height, 6, 4);

  ctx.strokeStyle = theme.gridStrong;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx, 0);
  ctx.lineTo(cx, height);
  ctx.moveTo(0, cy);
  ctx.lineTo(width, cy);
  ctx.stroke();

  if (settings.mode.startsWith("polar")) {
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 0.55, 0, Math.PI * 2);
    ctx.stroke();
  } else if (settings.mode.startsWith("linear")) {
    ctx.beginPath();
    ctx.moveTo(cx - radius, cy);
    ctx.lineTo(cx, cy - radius);
    ctx.lineTo(cx + radius, cy);
    ctx.lineTo(cx, cy + radius);
    ctx.closePath();
    ctx.stroke();
    if (settings.mode === "linear-uni") {
      ctx.beginPath();
      ctx.moveTo(cx - radius, cy);
      ctx.lineTo(cx, cy - radius);
      ctx.lineTo(cx + radius, cy);
      ctx.closePath();
      ctx.stroke();
    }
  } else {
    ctx.strokeRect(cx - radius, cy - radius, radius * 2, radius * 2);
  }

  const pairCount = Math.floor(frame.vectorscope.length / 2);
  const stride = Math.max(1, Math.floor(pairCount / 420));
  const colors: string[] = settings.rgb
    ? [
        "rgba(36,186,240,0.72)",
        "rgba(255,194,92,0.72)",
        "rgba(230,110,220,0.72)",
      ]
    : [accentAlpha(0.72)];
  const gain = Math.pow(10, (settings.zoom ?? 0) / 20);
  for (let i = 0; i < pairCount; i += stride) {
    const left = (frame.vectorscope[i * 2] ?? 0) * gain;
    const right = (frame.vectorscope[i * 2 + 1] ?? 0) * gain;
    let x: number;
    let y: number;
    if (settings.mode === "lissajous") {
      x = cx + left * radius;
      y = cy - right * radius;
    } else {
      const mid = (left + right) * 0.5;
      const side = (left - right) * 0.5;
      if (settings.mode.startsWith("linear")) {
        const s = settings.mode === "linear-uni" ? Math.abs(side) : side;
        x = cx + (mid + s) * radius * 0.72;
        y = cy - (mid - s) * radius * 0.72;
      } else {
        const s = settings.mode === "polar-uni" ? Math.abs(side) : side;
        const angle = Math.atan2(s, mid) + Math.PI / 4;
        const magnitude = Math.hypot(mid, s) * radius * 1.15;
        x = cx + Math.cos(angle) * magnitude;
        y = cy - Math.sin(angle) * magnitude;
      }
    }
    ctx.fillStyle = colors[settings.rgb ? Math.floor(i / stride) % 3 : 0];
    ctx.fillRect(x, y, 1.4, 1.4);
  }
}

function melToFrequency(mel: number): number {
  return 700 * (Math.pow(10, mel / 2595) - 1);
}

function frequencyToMel(frequency: number): number {
  return 2595 * Math.log10(1 + frequency / 700);
}

const SPECTROGRAM_FFT_BANDS: Record<SpectrogramSettings["fftSize"], number> = {
  1024: 64,
  2048: 128,
  4096: 192,
  8192: 256,
  16384: 256,
};

function resampleSpectrumRow(row: Float32Array, bands: number): Float32Array {
  if (row.length === bands) return row;
  const result = new Float32Array(bands);
  for (let index = 0; index < bands; index += 1) {
    const position = (index / Math.max(1, bands - 1)) * (row.length - 1);
    const lower = Math.floor(position);
    const upper = Math.min(row.length - 1, lower + 1);
    const blend = position - lower;
    result[index] = (row[lower] ?? 0) * (1 - blend) + (row[upper] ?? 0) * blend;
  }
  return result;
}

function spectrogramBand(
  normalized: number,
  scale: SpectrogramSettings["scale"],
  bands: number,
  nyquist: number,
): number {
  const position = clamp01(normalized);
  if (position <= 0) return 0;
  if (position >= 1) return bands - 1;
  const minHz = 20;
  const maxHz = Math.max(minHz * 2, nyquist);
  let frequency: number;
  if (scale === "linear") {
    frequency = minHz + position * (maxHz - minHz);
  } else if (scale === "mel") {
    frequency = Math.max(
      minHz,
      melToFrequency(position * frequencyToMel(maxHz)),
    );
  } else {
    frequency = minHz * Math.pow(maxHz / minHz, position);
  }
  const band =
    (Math.log(frequency / minHz) / Math.log(maxHz / minHz)) * (bands - 1);
  return Math.max(0, Math.min(bands - 1, Math.round(band)));
}

function drawSpectrogram(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  frame: VisualizerFrame,
  settings: SpectrogramSettings,
  state: ScopeRenderState,
  isIdle: boolean,
) {
  if (!isIdle && frame.timestamp_ms !== state.lastTimestamp) {
    state.lastTimestamp = frame.timestamp_ms;
    state.spectrogram.push(Float32Array.from(frame.spectrum));
    if (state.spectrogram.length > 512) state.spectrogram.shift();
  }
  if (state.spectrogram.length === 0) {
    drawGrid(ctx, width, height, 8, 4);
    return;
  }

  const bands = SPECTROGRAM_FFT_BANDS[settings.fftSize] ?? 128;
  const visibleHistory = Math.max(
    24,
    Math.min(512, Math.round(512 / Math.max(0.5, settings.speed))),
  );
  const history = state.spectrogram
    .slice(-visibleHistory)
    .map((row) => resampleSpectrumRow(row, bands));

  const offscreen = document.createElement("canvas");
  offscreen.width = Math.max(1, Math.floor(width));
  offscreen.height = Math.max(1, Math.floor(height));
  const offCtx = offscreen.getContext("2d");
  if (!offCtx) return;
  const image = offCtx.createImageData(offscreen.width, offscreen.height);
  const nyquist = (frame.sample_rate || 48000) / 2;
  const gamma =
    settings.mode === "sharper" ? 0.58 : settings.mode === "sharp" ? 0.78 : 1;
  const theme = visualizerTheme();
  const [ar, ag, ab] = theme.accentRgb;

  const colorFor = (value: number): [number, number, number] => {
    const v = clamp01(Math.pow(clamp01(value), gamma));
    if (v < 0.45) {
      const t = v / 0.45;
      return mix(theme.stageRgb, [ar * 0.45, ag * 0.45, ab * 0.45], t);
    }
    if (v < 0.78) {
      const t = (v - 0.45) / 0.33;
      return mix([ar * 0.45, ag * 0.45, ab * 0.45], [ar, ag, ab], t);
    }
    return mix([ar, ag, ab], theme.textRgb, (v - 0.78) / 0.22);
  };

  for (let x = 0; x < offscreen.width; x += 1) {
    const age = settings.orient === "horizontal" ? offscreen.width - 1 - x : x;
    const historyIndex =
      history.length - 1 - Math.floor((age / offscreen.width) * history.length);
    if (historyIndex < 0) continue;
    const row = history[historyIndex];
    for (let y = 0; y < offscreen.height; y += 1) {
      const normalized = 1 - y / offscreen.height;
      const band = spectrogramBand(normalized, settings.scale, bands, nyquist);
      const value = row[band] ?? 0;
      const tilted = clamp01(
        value + settings.tilt * (normalized - 0.5) * 0.035,
      );
      const contrasted = clamp01(
        Math.pow(tilted, 1 / Math.max(0.25, settings.contrast)),
      );
      const [r, g, b] = colorFor(contrasted);
      const index = (y * offscreen.width + x) * 4;
      image.data[index] = r;
      image.data[index + 1] = g;
      image.data[index + 2] = b;
      image.data[index + 3] = 255;
    }
  }
  offCtx.putImageData(image, 0, 0);
  ctx.drawImage(offscreen, 0, 0, width, height);
  drawGrid(ctx, width, height, 8, 4);
}

function dbToPosition(db: number): number {
  return clamp01((db + 40) / 43);
}

function drawVu(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  frame: VisualizerFrame,
  settings: VuSettings,
) {
  const theme = visualizerTheme();
  const ticks = [-40, -30, -20, -14, -10, -5, 0, 3];
  const barColor = (value: number) =>
    value > 0.88 ? "#e86a55" : value > 0.72 ? "#e5b856" : theme.accent;

  if (settings.mode === "needle") {
    drawGrid(ctx, width, height, 6, 3);
    const centerX = width / 2;
    const centerY = height * 0.86;
    const radius = Math.min(width * 0.42, height * 0.78);
    const drawNeedle = (db: number, offset: number) => {
      const angle = Math.PI - dbToPosition(db) * Math.PI;
      ctx.strokeStyle = barColor(dbToPosition(db));
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(centerX + offset, centerY);
      ctx.lineTo(
        centerX + offset + Math.cos(angle) * radius,
        centerY - Math.sin(angle) * radius,
      );
      ctx.stroke();
    };
    ctx.strokeStyle = theme.gridStrong;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(centerX, centerY, radius, Math.PI, 0);
    ctx.stroke();
    ticks.forEach((tick) => {
      const angle = Math.PI - dbToPosition(tick) * Math.PI;
      ctx.strokeStyle = tick === -14 ? theme.muted : theme.gridStrong;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(
        centerX + Math.cos(angle) * radius * 0.88,
        centerY - Math.sin(angle) * radius * 0.88,
      );
      ctx.lineTo(
        centerX + Math.cos(angle) * radius * 1.04,
        centerY - Math.sin(angle) * radius * 1.04,
      );
      ctx.stroke();
    });
    drawNeedle(frame.vu.rms_l_db, -4);
    drawNeedle(frame.vu.rms_r_db, 4);
    return;
  }

  const vertical = settings.orientation === "vertical";
  drawGrid(ctx, width, height, vertical ? 4 : 8, vertical ? 4 : 3);
  const levels = [frame.vu.rms_l_db, frame.vu.rms_r_db];
  const peaks = [frame.vu.peak_l_db, frame.vu.peak_r_db];

  levels.forEach((db, channel) => {
    const value = dbToPosition(db);
    const peak = dbToPosition(peaks[channel]);
    ctx.fillStyle = theme.grid;
    if (vertical) {
      const slot = width / 2;
      const barWidth = Math.max(8, slot * 0.44);
      const x = slot * channel + (slot - barWidth) / 2;
      ctx.fillRect(x, 12, barWidth, height - 20);
      const barHeight = value * (height - 20);
      ctx.fillStyle = barColor(value);
      ctx.fillRect(x, height - 8 - barHeight, barWidth, barHeight);
      ctx.fillStyle = theme.text;
      ctx.fillRect(x, height - 8 - peak * (height - 20), barWidth, 2);
    } else {
      const slot = height / 2;
      const barHeight = Math.max(8, slot * 0.4);
      const y = slot * channel + (slot - barHeight) / 2;
      ctx.fillRect(10, y, width - 20, barHeight);
      const barWidth = value * (width - 20);
      ctx.fillStyle = barColor(value);
      ctx.fillRect(10, y, barWidth, barHeight);
      ctx.fillStyle = theme.text;
      ctx.fillRect(10 + peak * (width - 20), y, 2, barHeight);
    }
  });

  ctx.font = "8px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.fillStyle = theme.muted;
  ticks.forEach((tick) => {
    const position = dbToPosition(tick);
    if (vertical)
      ctx.fillText(`${tick}`, 3, height - 8 - position * (height - 20) + 3);
    else ctx.fillText(`${tick}`, 10 + position * (width - 20), height - 3);
  });
}

function drawLufs(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  frame: VisualizerFrame,
  _settings: LufsSettings,
) {
  const theme = visualizerTheme();
  drawGrid(ctx, width, height, 10, 3);
  const left = 12;
  const right = width - 12;
  const barY = height * 0.46;
  const barHeight = Math.max(14, height * 0.13);
  const span = right - left;
  const positionFor = (lufs: number) => clamp01((lufs + 70) / 70);

  ctx.fillStyle = theme.grid;
  roundedRect(ctx, left, barY, span, barHeight, 3);
  ctx.fill();

  const shortTerm = positionFor(frame.lufs.short_term);
  const gradient = ctx.createLinearGradient(left, 0, right, 0);
  gradient.addColorStop(0, accentAlpha(0.42));
  gradient.addColorStop(1, theme.accent);
  ctx.fillStyle = gradient;
  roundedRect(ctx, left, barY, span * shortTerm, barHeight, 3);
  ctx.fill();

  const referenceX = left + positionFor(-14) * span;
  ctx.strokeStyle = theme.muted;
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(referenceX, barY - 12);
  ctx.lineTo(referenceX, barY + barHeight + 12);
  ctx.stroke();
  ctx.setLineDash([]);

  const integratedX = left + positionFor(frame.lufs.integrated) * span;
  ctx.fillStyle = theme.text;
  ctx.fillRect(integratedX - 1, barY - 6, 2, barHeight + 12);

  ctx.font = "600 22px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.fillStyle = theme.text;
  ctx.textAlign = "center";
  ctx.fillText(
    frame.lufs.short_term > -70 ? frame.lufs.short_term.toFixed(1) : "—",
    width / 2,
    barY - 14,
  );
  ctx.font = "8px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.fillStyle = theme.muted;
  ctx.fillText("LUFS · SHORT TERM", width / 2, barY - 26);

  const sideY = height - 20;
  [frame.vu.rms_l_db, frame.vu.rms_r_db].forEach((db, index) => {
    const value = dbToPosition(db);
    ctx.fillStyle = theme.grid;
    ctx.fillRect(left, sideY + index * 8, span * 0.55, 4);
    ctx.fillStyle = theme.accent;
    ctx.fillRect(left, sideY + index * 8, span * 0.55 * value, 4);
  });

  ctx.textAlign = "left";
  ctx.fillText("INT", left, height - 32);
  ctx.fillText(frame.lufs.integrated.toFixed(1), left + 24, height - 32);
  ctx.fillText("RANGE", left + 80, height - 32);
  ctx.fillText(`${frame.lufs.range.toFixed(1)} LU`, left + 122, height - 32);
}

function downsampleWaveform(frame: VisualizerFrame): WaveformColumn {
  const pairs = Math.floor(frame.waveform.length / 2);
  const columns = 256;
  const leftMin = new Float32Array(columns);
  const leftMax = new Float32Array(columns);
  const rightMin = new Float32Array(columns);
  const rightMax = new Float32Array(columns);
  for (let column = 0; column < columns; column += 1) {
    const start = Math.floor((column / columns) * pairs);
    const end = Math.max(
      start + 1,
      Math.floor(((column + 1) / columns) * pairs),
    );
    let lMin = 1;
    let lMax = -1;
    let rMin = 1;
    let rMax = -1;
    for (let i = start; i < end && i < pairs; i += 1) {
      const left = frame.waveform[i * 2] ?? 0;
      const right = frame.waveform[i * 2 + 1] ?? 0;
      lMin = Math.min(lMin, left);
      lMax = Math.max(lMax, left);
      rMin = Math.min(rMin, right);
      rMax = Math.max(rMax, right);
    }
    leftMin[column] = lMin;
    leftMax[column] = lMax;
    rightMin[column] = rMin;
    rightMax[column] = rMax;
  }
  return { leftMin, leftMax, rightMin, rightMax };
}

function drawWaveform(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  frame: VisualizerFrame,
  settings: WaveformSettings,
  state: ScopeRenderState,
  isIdle: boolean,
) {
  const theme = visualizerTheme();
  if (!isIdle && frame.timestamp_ms !== state.lastTimestamp) {
    state.lastTimestamp = frame.timestamp_ms;
    state.waveform.push(downsampleWaveform(frame));
    if (state.waveform.length > 512) state.waveform.shift();
  }
  drawGrid(ctx, width, height, 8, 4);
  ctx.strokeStyle = theme.gridStrong;
  ctx.beginPath();
  ctx.moveTo(0, height / 2 + 0.5);
  ctx.lineTo(width, height / 2 + 0.5);
  ctx.stroke();

  const history = state.waveform;
  if (history.length === 0) return;
  const gain = Math.pow(10, settings.gain / 20);
  const visibleColumns = Math.max(
    64,
    Math.floor(width / Math.max(0.35, settings.speed)),
  );
  const pairs = Math.min(history.length, visibleColumns);
  const stereo = settings.channels === "stereo";
  const [ar, ag, ab] = accentRgb();

  for (let x = 0; x < width; x += 1) {
    const age = width - 1 - x;
    const index = history.length - 1 - Math.floor((age / width) * pairs);
    if (index < 0) continue;
    const column = history[index];
    const bandIndex = Math.min(
      frame.spectrum.length - 1,
      Math.floor((x / width) * frame.spectrum.length),
    );
    const energy = frame.spectrum[bandIndex] ?? 0;
    const color = settings.rgb
      ? energy > 0.66
        ? `rgba(${Math.round(ar * 0.75)},${Math.round(ab)},255,0.85)`
        : energy > 0.35
          ? "rgba(255,194,92,0.85)"
          : `rgba(${ar},${ag},${ab},0.85)`
      : `rgba(${ar},${ag},${ab},0.86)`;
    const center = stereo ? height / 4 : height / 2;
    const scale = (stereo ? height / 4 : height / 2) * 0.9 * gain;
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.moveTo(x + 0.5, center - column.leftMax[0] * scale);
    ctx.lineTo(x + 0.5, center - column.leftMin[0] * scale);
    ctx.stroke();
    if (stereo) {
      ctx.strokeStyle = settings.rgb
        ? "rgba(230,110,220,0.82)"
        : `rgba(${ar},${ag},${ab},0.62)`;
      ctx.beginPath();
      ctx.moveTo(x + 0.5, height - center - column.rightMax[0] * scale);
      ctx.lineTo(x + 0.5, height - center - column.rightMin[0] * scale);
      ctx.stroke();
    }
  }
}

export function drawScope(
  surface: CanvasSurface,
  frame: VisualizerFrame,
  scope: ScopeKind,
  settings: ScopeSettingsMap,
  state: ScopeRenderState,
  isIdle = false,
) {
  const { ctx, width, height } = surface;
  switch (scope) {
    case "spectrum":
      drawSpectrum(ctx, width, height, frame, settings.spectrum, state, isIdle);
      break;
    case "oscilloscope":
      drawOscilloscope(ctx, width, height, frame, settings.oscilloscope);
      break;
    case "vectorscope":
      drawVectorscope(ctx, width, height, frame, settings.vectorscope);
      break;
    case "spectrogram":
      drawSpectrogram(
        ctx,
        width,
        height,
        frame,
        settings.spectrogram,
        state,
        isIdle,
      );
      break;
    case "vu":
      drawVu(ctx, width, height, frame, settings.vu);
      break;
    case "lufs":
      drawLufs(ctx, width, height, frame, settings.lufs);
      break;
    case "waveform":
      drawWaveform(ctx, width, height, frame, settings.waveform, state, isIdle);
      break;
  }
}
