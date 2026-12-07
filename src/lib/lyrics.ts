import type { LocalLyricsPayload } from "./api";

export type LyricsSource = "lrc" | "tag";
export type LyricsPreference = LyricsSource;

export interface LyricsLine {
  /** Seconds from track start, or null for unsynced text. */
  time: number | null;
  text: string;
}

export interface ParsedLyrics {
  lines: LyricsLine[];
  synced: boolean;
}

export interface SelectedLyrics {
  raw: string | null;
  source: LyricsSource | null;
  label: string | null;
  parsed: ParsedLyrics;
}

const LRC_TIMESTAMP = /\[(\d{1,3}):([0-5]?\d)(?:[.:](\d{1,3}))?\]/g;
const ENHANCED_TIMESTAMP = /<(\d{1,3}):([0-5]?\d)(?:[.:](\d{1,3}))?>/g;
const METADATA_LINE = /^\[(?:ar|ti|al|by|length|re|ve|offset)\s*:/i;

function fractionToSeconds(value: string | undefined): number {
  if (!value) return 0;
  return Number(value) / 10 ** value.length;
}

function timestampToSeconds(
  minutes: string,
  seconds: string,
  fraction?: string,
): number {
  return Number(minutes) * 60 + Number(seconds) + fractionToSeconds(fraction);
}

/// Parse LRC / enhanced-LRC timestamps, falling back to plain unsynced text.
export function parseLyrics(raw: string | null | undefined): ParsedLyrics {
  if (!raw?.trim()) return { lines: [], synced: false };

  let offsetSeconds = 0;
  const timed: LyricsLine[] = [];
  const untimed: LyricsLine[] = [];
  const source = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");

  for (const rawLine of source.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;

    const offset = line.match(/^\[offset:\s*([+-]?\d+)\s*\]/i);
    if (offset) {
      offsetSeconds = Number(offset[1]) / 1000;
      continue;
    }
    if (METADATA_LINE.test(line)) continue;

    const stamps = Array.from(line.matchAll(LRC_TIMESTAMP));
    if (stamps.length) {
      let text = line;
      for (const stamp of stamps) text = text.replace(stamp[0], "");
      text = text.replace(ENHANCED_TIMESTAMP, "").trim();
      for (const stamp of stamps) {
        const time =
          timestampToSeconds(stamp[1], stamp[2], stamp[3]) - offsetSeconds;
        timed.push({ time: Math.max(0, time), text });
      }
      continue;
    }

    const inline = Array.from(line.matchAll(ENHANCED_TIMESTAMP));
    if (inline.length) {
      const first = inline[0];
      const time =
        timestampToSeconds(first[1], first[2], first[3]) - offsetSeconds;
      const text = line.replace(ENHANCED_TIMESTAMP, "").trim();
      timed.push({ time: Math.max(0, time), text });
      continue;
    }

    untimed.push({
      time: null,
      text: line.replace(ENHANCED_TIMESTAMP, "").trim(),
    });
  }

  timed.sort((a, b) => (a.time ?? 0) - (b.time ?? 0));
  const lines = [...timed, ...untimed.filter((line) => line.text)];
  return { lines, synced: timed.length > 0 };
}

export function sourceLabel(source: LyricsSource | null): string | null {
  switch (source) {
    case "lrc":
      return "LRC sidecar";
    case "tag":
      return "Embedded tag";
    default:
      return null;
  }
}

/// Pick between the local sidecar and embedded tag lyrics. Sidecars are the
/// default because they are usually timed; embedded tags remain one click away.
export function selectLyrics(
  payload: LocalLyricsPayload | null,
  preference: LyricsPreference,
): SelectedLyrics {
  const empty: SelectedLyrics = {
    raw: null,
    source: null,
    label: null,
    parsed: parseLyrics(null),
  };
  if (!payload) return empty;

  const sidecar = payload.sidecar?.trim() ? payload.sidecar : null;
  const embedded = payload.embedded?.trim() ? payload.embedded : null;
  const candidates: Array<{
    raw: string;
    kind: LyricsPreference;
    source: LyricsSource;
    label: string;
  }> = [];

  if (sidecar) {
    candidates.push({
      raw: sidecar,
      kind: "lrc",
      source: "lrc",
      label: "LRC sidecar",
    });
  }
  if (embedded) {
    candidates.push({
      raw: embedded,
      kind: "tag",
      source: "tag",
      label: "Embedded tag",
    });
  }

  const chosen =
    candidates.find((candidate) => candidate.kind === preference) ??
    candidates[0];
  if (!chosen) return empty;

  return {
    raw: chosen.raw,
    source: chosen.source,
    label: chosen.label,
    parsed: parseLyrics(chosen.raw),
  };
}
