import type { EqBand, EQPreset, FilterType } from "@/types/audio";

export const EQ_MIN_GAIN_DB = -12;
export const EQ_MAX_GAIN_DB = 12;
export const EQ_MAX_BANDS = 20;
export const EQ_MIN_FREQUENCY = 20;
export const EQ_MAX_FREQUENCY = 20000;
export const EQ_MIN_Q = 0.1;
export const EQ_MAX_Q = 18;
export const EQ_PASS_FILTER_DEFAULT_Q = 0.707;
export const EQ_PRESET_VERSION = 1;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function finite(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function clampEQGain(value: number): number {
  return clamp(value, EQ_MIN_GAIN_DB, EQ_MAX_GAIN_DB);
}

export function clampEQFrequency(value: number): number {
  return clamp(value, EQ_MIN_FREQUENCY, EQ_MAX_FREQUENCY);
}

export function clampEQQ(value: number): number {
  return clamp(value, EQ_MIN_Q, EQ_MAX_Q);
}

export function normalizeFilterType(value: unknown): FilterType {
  switch (value) {
    case "lowshelf":
    case "lowShelf":
      return "lowShelf";
    case "highshelf":
    case "highShelf":
      return "highShelf";
    case "highpass":
      return "highpass";
    case "lowpass":
      return "lowpass";
    default:
      return "peaking";
  }
}

export function isPassFilter(type: FilterType): boolean {
  return type === "highpass" || type === "lowpass";
}

type RawEqBand = Partial<Omit<EqBand, "filterType">> & { filterType?: unknown };

export function normalizeEqBand(raw: RawEqBand, index: number): EqBand {
  const filterType = normalizeFilterType(raw.filterType);
  return {
    index,
    enabled: raw.enabled ?? true,
    filterType,
    frequency: clampEQFrequency(finite(raw.frequency, 1000)),
    gainDb: isPassFilter(filterType) ? 0 : clampEQGain(finite(raw.gainDb, 0)),
    q: clampEQQ(
      finite(
        raw.q,
        filterType === "lowShelf" || filterType === "highShelf"
          ? EQ_PASS_FILTER_DEFAULT_Q
          : 1,
      ),
    ),
  };
}

export function createDefaultEqBands(): EqBand[] {
  return [
    {
      index: 0,
      enabled: true,
      filterType: "lowShelf",
      frequency: 60,
      gainDb: 0,
      q: EQ_PASS_FILTER_DEFAULT_Q,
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
      q: EQ_PASS_FILTER_DEFAULT_Q,
    },
  ].map((band) => normalizeEqBand(band, band.index));
}

export function copyPresetBands(preset: EQPreset): EqBand[] {
  return preset.bands
    .slice(0, EQ_MAX_BANDS)
    .map((band, index) => normalizeEqBand(band, index));
}

export const BUILTIN_EQ_PRESETS: EQPreset[] = [
  { id: "flat", name: "Flat", preampDb: 0, bands: createDefaultEqBands() },
  {
    id: "bass-boost",
    name: "Bass Boost",
    preampDb: -2,
    bands: [
      {
        index: 0,
        enabled: true,
        filterType: "lowShelf",
        frequency: 60,
        gainDb: 6,
        q: EQ_PASS_FILTER_DEFAULT_Q,
      },
      {
        index: 1,
        enabled: true,
        filterType: "peaking",
        frequency: 150,
        gainDb: 4,
        q: 1,
      },
      {
        index: 2,
        enabled: true,
        filterType: "peaking",
        frequency: 400,
        gainDb: 1,
        q: 1,
      },
      {
        index: 3,
        enabled: true,
        filterType: "peaking",
        frequency: 1000,
        gainDb: 0,
        q: 1,
      },
      {
        index: 4,
        enabled: true,
        filterType: "highShelf",
        frequency: 12000,
        gainDb: 0,
        q: EQ_PASS_FILTER_DEFAULT_Q,
      },
    ].map((band) => normalizeEqBand(band, band.index)),
  },
  {
    id: "treble-boost",
    name: "Treble Boost",
    preampDb: -2,
    bands: [
      {
        index: 0,
        enabled: true,
        filterType: "lowShelf",
        frequency: 60,
        gainDb: 0,
        q: EQ_PASS_FILTER_DEFAULT_Q,
      },
      {
        index: 1,
        enabled: true,
        filterType: "peaking",
        frequency: 1000,
        gainDb: 0,
        q: 1,
      },
      {
        index: 2,
        enabled: true,
        filterType: "peaking",
        frequency: 4000,
        gainDb: 3,
        q: 1,
      },
      {
        index: 3,
        enabled: true,
        filterType: "peaking",
        frequency: 8000,
        gainDb: 5,
        q: 1,
      },
      {
        index: 4,
        enabled: true,
        filterType: "highShelf",
        frequency: 12000,
        gainDb: 6,
        q: EQ_PASS_FILTER_DEFAULT_Q,
      },
    ].map((band) => normalizeEqBand(band, band.index)),
  },
  {
    id: "vocal",
    name: "Vocal",
    preampDb: -1,
    bands: [
      {
        index: 0,
        enabled: true,
        filterType: "lowShelf",
        frequency: 80,
        gainDb: -2,
        q: EQ_PASS_FILTER_DEFAULT_Q,
      },
      {
        index: 1,
        enabled: true,
        filterType: "peaking",
        frequency: 250,
        gainDb: 1,
        q: 1,
      },
      {
        index: 2,
        enabled: true,
        filterType: "peaking",
        frequency: 1500,
        gainDb: 4,
        q: 1.2,
      },
      {
        index: 3,
        enabled: true,
        filterType: "peaking",
        frequency: 4000,
        gainDb: 3,
        q: 1,
      },
      {
        index: 4,
        enabled: true,
        filterType: "highShelf",
        frequency: 12000,
        gainDb: 1,
        q: EQ_PASS_FILTER_DEFAULT_Q,
      },
    ].map((band) => normalizeEqBand(band, band.index)),
  },
  {
    id: "loudness",
    name: "Loudness",
    preampDb: -3,
    bands: [
      {
        index: 0,
        enabled: true,
        filterType: "lowShelf",
        frequency: 60,
        gainDb: 5,
        q: EQ_PASS_FILTER_DEFAULT_Q,
      },
      {
        index: 1,
        enabled: true,
        filterType: "peaking",
        frequency: 400,
        gainDb: 2,
        q: 1,
      },
      {
        index: 2,
        enabled: true,
        filterType: "peaking",
        frequency: 1000,
        gainDb: -1,
        q: 1,
      },
      {
        index: 3,
        enabled: true,
        filterType: "peaking",
        frequency: 4000,
        gainDb: 2,
        q: 1,
      },
      {
        index: 4,
        enabled: true,
        filterType: "highShelf",
        frequency: 12000,
        gainDb: 5,
        q: EQ_PASS_FILTER_DEFAULT_Q,
      },
    ].map((band) => normalizeEqBand(band, band.index)),
  },
];

const AUTOEQ_TYPE_MAP: Record<string, FilterType> = {
  PK: "peaking",
  LS: "lowShelf",
  HS: "highShelf",
};

/** Parse an AutoEQ ParametricEQ.txt file. Disabled and unsupported filters are ignored. */
export function parseAutoEQ(content: string, filename?: string): EQPreset {
  let preampDb = 0;
  const bands: EqBand[] = [];

  for (const line of content
    .split("\n")
    .map((entry) => entry.trim())
    .filter(Boolean)) {
    const preampMatch = line.match(/^Preamp:\s*([-\d.]+)\s*dB/i);
    if (preampMatch) {
      preampDb = clampEQGain(Number(preampMatch[1]));
      continue;
    }

    const filterMatch = line.match(
      /^Filter\s+\d+:\s*(ON|OFF)\s+(PK|LS|HS)\s+Fc\s+([\d.]+)\s*Hz\s+Gain\s+([-\d.]+)\s*dB\s+Q\s+([\d.]+)/i,
    );
    if (!filterMatch || filterMatch[1].toUpperCase() === "OFF") continue;

    bands.push(
      normalizeEqBand(
        {
          enabled: true,
          filterType:
            AUTOEQ_TYPE_MAP[filterMatch[2].toUpperCase()] ?? "peaking",
          frequency: Number(filterMatch[3]),
          gainDb: Number(filterMatch[4]),
          q: Number(filterMatch[5]),
        },
        bands.length,
      ),
    );
  }

  bands.sort((a, b) => a.frequency - b.frequency);
  const name = filename
    ? filename.replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, "")
    : "Imported AutoEQ";

  return {
    id: `autoeq-${Date.now()}`,
    name: name || "Imported AutoEQ",
    preampDb,
    bands: bands
      .slice(0, EQ_MAX_BANDS)
      .map((band, index) => ({ ...band, index })),
  };
}

export function serializeEqPreset(
  preset: Pick<EQPreset, "name" | "preampDb" | "bands">,
) {
  return {
    version: EQ_PRESET_VERSION,
    name: preset.name,
    preamp: clampEQGain(preset.preampDb),
    bands: preset.bands.slice(0, EQ_MAX_BANDS).map((band) => {
      const normalized = normalizeEqBand(band, band.index);
      return {
        type: normalized.filterType,
        frequency: normalized.frequency,
        gain: normalized.gainDb,
        Q: normalized.q,
      };
    }),
  };
}

interface RawEQPreset {
  name?: unknown;
  preamp?: unknown;
  bands?: unknown;
}

export function parseEqPresetJSON(content: string, id: string): EQPreset {
  const raw = JSON.parse(content) as RawEQPreset;
  if (
    !raw ||
    typeof raw !== "object" ||
    typeof raw.name !== "string" ||
    !Array.isArray(raw.bands)
  ) {
    throw new Error("Invalid EQ preset file");
  }
  const bands = raw.bands.slice(0, EQ_MAX_BANDS).map((entry, index) => {
    const band = (entry && typeof entry === "object" ? entry : {}) as Record<
      string,
      unknown
    >;
    return normalizeEqBand(
      {
        enabled: true,
        filterType: String(band.type ?? "peaking"),
        frequency: finite(band.frequency, 1000),
        gainDb: finite(band.gain, 0),
        q: finite(band.Q ?? band.q, 1),
      },
      index,
    );
  });
  return {
    id,
    name: raw.name.trim() || "Imported preset",
    preampDb: clampEQGain(finite(raw.preamp, 0)),
    bands,
  };
}

export function computeEQFilterMagnitude(
  band: EqBand,
  testFreq: number,
  sampleRate: number,
): number {
  if (sampleRate <= 0 || testFreq <= 0) return 0;

  const w0 = (2 * Math.PI * band.frequency) / sampleRate;
  const w = (2 * Math.PI * testFreq) / sampleRate;
  const a = Math.pow(10, band.gainDb / 40);
  const sinW0 = Math.sin(w0);
  const cosW0 = Math.cos(w0);
  const alpha = sinW0 / (2 * Math.max(band.q, 0.0001));
  const sqrtA = Math.sqrt(a);

  let b0 = 1;
  let b1 = 0;
  let b2 = 0;
  let a0 = 1;
  let a1 = 0;
  let a2 = 0;

  switch (band.filterType) {
    case "peaking":
      b0 = 1 + alpha * a;
      b1 = -2 * cosW0;
      b2 = 1 - alpha * a;
      a0 = 1 + alpha / a;
      a1 = -2 * cosW0;
      a2 = 1 - alpha / a;
      break;
    case "lowShelf":
      b0 = a * (a + 1 - (a - 1) * cosW0 + 2 * sqrtA * alpha);
      b1 = 2 * a * (a - 1 - (a + 1) * cosW0);
      b2 = a * (a + 1 - (a - 1) * cosW0 - 2 * sqrtA * alpha);
      a0 = a + 1 + (a - 1) * cosW0 + 2 * sqrtA * alpha;
      a1 = -2 * (a - 1 + (a + 1) * cosW0);
      a2 = a + 1 + (a - 1) * cosW0 - 2 * sqrtA * alpha;
      break;
    case "highShelf":
      b0 = a * (a + 1 + (a - 1) * cosW0 + 2 * sqrtA * alpha);
      b1 = -2 * a * (a - 1 + (a + 1) * cosW0);
      b2 = a * (a + 1 + (a - 1) * cosW0 - 2 * sqrtA * alpha);
      a0 = a + 1 - (a - 1) * cosW0 + 2 * sqrtA * alpha;
      a1 = 2 * (a - 1 - (a + 1) * cosW0);
      a2 = a + 1 - (a - 1) * cosW0 - 2 * sqrtA * alpha;
      break;
    case "lowpass":
      b0 = (1 - cosW0) / 2;
      b1 = 1 - cosW0;
      b2 = (1 - cosW0) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
      break;
    case "highpass":
      b0 = (1 + cosW0) / 2;
      b1 = -(1 + cosW0);
      b2 = (1 + cosW0) / 2;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
      break;
  }

  const cosW = Math.cos(w);
  const sinW = Math.sin(w);
  const cos2W = Math.cos(2 * w);
  const sin2W = Math.sin(2 * w);
  const numReal = b0 / a0 + (b1 / a0) * cosW + (b2 / a0) * cos2W;
  const numImag = -(b1 / a0) * sinW - (b2 / a0) * sin2W;
  const denReal = 1 + (a1 / a0) * cosW + (a2 / a0) * cos2W;
  const denImag = -(a1 / a0) * sinW - (a2 / a0) * sin2W;
  const numMag = Math.sqrt(numReal * numReal + numImag * numImag);
  const denMag = Math.sqrt(denReal * denReal + denImag * denImag);
  return 20 * Math.log10(numMag / (denMag + 1e-20));
}

export function computeCombinedEQMagnitude(
  bands: EqBand[],
  testFreq: number,
  sampleRate: number,
): number {
  return bands
    .filter((band) => band.enabled)
    .reduce(
      (total, band) =>
        total + computeEQFilterMagnitude(band, testFreq, sampleRate),
      0,
    );
}
