import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import type { VisualizerFrame } from "@/types/visualizer";

interface VisualizerEventPayload {
  type: string;
  data: VisualizerFrame;
}

let currentFrame: VisualizerFrame | null = null;
const listeners = new Set<() => void>();
let startCount = 0;
let stopListening: (() => void) | null = null;
let demoFrame = 0;
let demoTimer: number | null = null;

function publish(frame: VisualizerFrame) {
  currentFrame = frame;
  listeners.forEach((listener) => listener());
}

function makeDemoFrame(): VisualizerFrame {
  const time = demoFrame++ / 60;
  const spectrum = Array.from({ length: 256 }, (_, index) => {
    const normalized = index / 255;
    const tilt = 0.72 - normalized * 0.56;
    const wave = 0.5 + 0.5 * Math.sin(time * 2.2 + normalized * 18);
    const pulse = Math.exp(
      -Math.pow((normalized - 0.08 - 0.05 * Math.sin(time)) * 9, 2),
    );
    return Math.max(0, Math.min(1, tilt * (0.28 + wave * 0.22) + pulse * 0.5));
  });
  const waveform: number[] = [];
  const vectorscope: number[] = [];
  for (let i = 0; i < 2048; i += 1) {
    const phase = (i / 2048) * Math.PI * 2 * 8 + time * 4;
    waveform.push(Math.sin(phase) * 0.55, Math.sin(phase + 0.7) * 0.45);
  }
  for (let i = 0; i < 256; i += 1) {
    const phase = (i / 256) * Math.PI * 2;
    vectorscope.push(
      Math.sin(phase + time) * 0.7,
      Math.sin(phase * 2 + time * 0.7) * 0.6,
    );
  }
  return {
    sample_rate: 48000,
    timestamp_ms: Date.now(),
    spectrum,
    spectrum_peaks: spectrum.map((v) => Math.min(1, v + 0.07)),
    waveform,
    vectorscope,
    vu: {
      rms_l_db: -14 + Math.sin(time * 1.3) * 3,
      rms_r_db: -15 + Math.sin(time * 1.1 + 1) * 3,
      peak_l_db: -6 + Math.sin(time * 1.7) * 2,
      peak_r_db: -7 + Math.sin(time * 1.5) * 2,
      rms_db: -14,
      peak_db: -6,
    },
    lufs: {
      momentary: -14 + Math.sin(time * 0.6) * 1.5,
      short_term: -14.5,
      integrated: -15,
      range: 6,
    },
    pitch_hz: 220,
    trigger: 0.1,
  };
}

function startDemo() {
  if (demoTimer !== null) return;
  const tick = () => {
    publish(makeDemoFrame());
    demoTimer = window.setTimeout(tick, 16);
  };
  tick();
}

function stopDemo() {
  if (demoTimer !== null) {
    window.clearTimeout(demoTimer);
    demoTimer = null;
  }
}

export function startVisualizerFrames(): () => void {
  startCount += 1;
  if (startCount === 1) {
    const isTauri =
      typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

    if (isTauri) {
      void listen<VisualizerEventPayload>("audio:visualizer", (event) => {
        if (event.payload?.type === "VisualizerData" && event.payload.data) {
          publish(event.payload.data);
        }
      }).then((unlisten) => {
        stopListening = unlisten;
      });
    } else {
      startDemo();
    }
  }

  return () => {
    startCount = Math.max(0, startCount - 1);
    if (startCount === 0) {
      stopListening?.();
      stopListening = null;
      stopDemo();
      currentFrame = null;
    }
  };
}

export function getVisualizerFrame(): VisualizerFrame | null {
  return currentFrame;
}

export function subscribeVisualizerFrames(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Mount once near the app root to open the analyser event listener. */
export function useVisualizerFrames() {
  useEffect(() => startVisualizerFrames(), []);
}
