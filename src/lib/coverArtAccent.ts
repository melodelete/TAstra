import type { CoverArtAccentMethod } from "@/stores/themeStore";

const SAMPLE_SIZE = 96;
const MIN_ALPHA = 24;

type Rgb = { r: number; g: number; b: number };

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function rgbToHsl({ r, g, b }: Rgb) {
  const nr = r / 255;
  const ng = g / 255;
  const nb = b / 255;
  const max = Math.max(nr, ng, nb);
  const min = Math.min(nr, ng, nb);
  const delta = max - min;
  let h = 0;
  if (delta > 0) {
    if (max === nr) h = ((ng - nb) / delta) % 6;
    else if (max === ng) h = (nb - nr) / delta + 2;
    else h = (nr - ng) / delta + 4;
    h /= 6;
    if (h < 0) h += 1;
  }
  const l = (max + min) / 2;
  const s = delta === 0 ? 0 : delta / (1 - Math.abs(2 * l - 1));
  return { h, s, l };
}

function hueToRgb(p: number, q: number, t: number): number {
  let value = t;
  if (value < 0) value += 1;
  if (value > 1) value -= 1;
  if (value < 1 / 6) return p + (q - p) * 6 * value;
  if (value < 1 / 2) return q;
  if (value < 2 / 3) return p + (q - p) * (2 / 3 - value) * 6;
  return p;
}

function hslToHex(h: number, s: number, l: number): string {
  const sat = clamp(s, 0, 1);
  const light = clamp(l, 0, 1);
  let r: number;
  let g: number;
  let b: number;
  if (sat === 0) {
    r = g = b = light;
  } else {
    const q = light < 0.5 ? light * (1 + sat) : light + sat - light * sat;
    const p = 2 * light - q;
    r = hueToRgb(p, q, h + 1 / 3);
    g = hueToRgb(p, q, h);
    b = hueToRgb(p, q, h - 1 / 3);
  }
  return `#${[r, g, b]
    .map((value) =>
      Math.round(clamp(value, 0, 1) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

function normalizeAccent(rgb: Rgb, isLight: boolean): string {
  const hsl = rgbToHsl(rgb);
  const saturation = clamp(Math.max(hsl.s, 0.42), 0, 0.9);
  const lightness = clamp(hsl.l, isLight ? 0.3 : 0.4, isLight ? 0.5 : 0.66);
  return hslToHex(hsl.h, saturation, lightness);
}

function loadImage(source: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = "async";
    image.crossOrigin = "anonymous";
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Could not decode cover artwork"));
    image.src = source;
    if (image.complete && image.naturalWidth > 0) resolve(image);
  });
}

function samplePixels(image: HTMLImageElement): Uint8ClampedArray | null {
  const canvas = document.createElement("canvas");
  canvas.width = SAMPLE_SIZE;
  canvas.height = SAMPLE_SIZE;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  try {
    context.drawImage(image, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
    return context.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data;
  } catch {
    return null;
  }
}

export async function extractCoverArtAccent(
  source: string,
  method: CoverArtAccentMethod,
  isLight: boolean,
): Promise<string | null> {
  try {
    const pixels = samplePixels(await loadImage(source));
    if (!pixels) return null;

    if (method === "average") {
      let r = 0;
      let g = 0;
      let b = 0;
      let weight = 0;
      for (let index = 0; index < pixels.length; index += 4) {
        const alpha = pixels[index + 3];
        if (alpha < MIN_ALPHA) continue;
        const w = alpha / 255;
        r += pixels[index] * w;
        g += pixels[index + 1] * w;
        b += pixels[index + 2] * w;
        weight += w;
      }
      return weight > 0
        ? normalizeAccent(
            { r: r / weight, g: g / weight, b: b / weight },
            isLight,
          )
        : null;
    }

    const buckets = new Map<
      string,
      { count: number; r: number; g: number; b: number; score: number }
    >();
    for (let index = 0; index < pixels.length; index += 4) {
      const alpha = pixels[index + 3];
      if (alpha < MIN_ALPHA) continue;
      const r = pixels[index];
      const g = pixels[index + 1];
      const b = pixels[index + 2];
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      if (max < 24 || min > 244) continue;
      const saturation = max === 0 ? 0 : (max - min) / max;
      const luminance = (max + min) / 510;
      const key = `${r >> 4}-${g >> 4}-${b >> 4}`;
      const weight =
        method === "vibrant"
          ? 0.45 + saturation * 1.8 + ((max - min) / 255) * 0.8
          : 1 + saturation * 0.9;
      const midtone = 1 - Math.min(1, Math.abs(luminance - 0.52) / 0.52);
      const entry = buckets.get(key) ?? {
        count: 0,
        r: 0,
        g: 0,
        b: 0,
        score: 0,
      };
      entry.count += 1;
      entry.r += r;
      entry.g += g;
      entry.b += b;
      entry.score += weight * (0.65 + midtone * 0.35);
      buckets.set(key, entry);
    }

    let best: { r: number; g: number; b: number; score: number } | null = null;
    for (const entry of buckets.values()) {
      if (entry.count < 4) continue;
      if (!best || entry.score > best.score) {
        best = {
          r: entry.r / entry.count,
          g: entry.g / entry.count,
          b: entry.b / entry.count,
          score: entry.score,
        };
      }
    }
    return best ? normalizeAccent(best, isLight) : null;
  } catch {
    return null;
  }
}
