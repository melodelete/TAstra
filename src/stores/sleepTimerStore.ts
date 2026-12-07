import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { useAudioStore } from "@/stores/useAudioStore";

export const SLEEP_TIMER_PRESET_MINUTES = [15, 30, 45, 60] as const;
export const SLEEP_TIMER_MIN_MINUTES = 1;
export const SLEEP_TIMER_MAX_MINUTES = 720;
const TICK_MS = 1000;

interface SleepTimerState {
  isActive: boolean;
  durationMinutes: number | null;
  expiresAtMs: number | null;
  remainingMs: number;
  startTimer: (minutes: number) => boolean;
  cancelTimer: () => void;
}

let tickTimer: number | null = null;

function stopTicking() {
  if (tickTimer !== null) {
    window.clearInterval(tickTimer);
    tickTimer = null;
  }
}

function validMinutes(minutes: number): boolean {
  return (
    Number.isInteger(minutes) &&
    minutes >= SLEEP_TIMER_MIN_MINUTES &&
    minutes <= SLEEP_TIMER_MAX_MINUTES
  );
}

export const useSleepTimerStore = create<SleepTimerState>((set, get) => ({
  isActive: false,
  durationMinutes: null,
  expiresAtMs: null,
  remainingMs: 0,
  startTimer: (minutes) => {
    if (!validMinutes(minutes)) return false;
    if (!useAudioStore.getState().state.track) return false;

    stopTicking();
    const expiresAtMs = Date.now() + minutes * 60_000;
    set({
      isActive: true,
      durationMinutes: minutes,
      expiresAtMs,
      remainingMs: expiresAtMs - Date.now(),
    });

    tickTimer = window.setInterval(() => {
      const state = get();
      if (!state.isActive || state.expiresAtMs === null) {
        stopTicking();
        return;
      }
      const remainingMs = Math.max(0, state.expiresAtMs - Date.now());
      if (remainingMs > 0) {
        set({ remainingMs });
        return;
      }

      stopTicking();
      set({
        isActive: false,
        durationMinutes: null,
        expiresAtMs: null,
        remainingMs: 0,
      });
      useAudioStore.getState().setPlaying(false);
      if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
        void invoke("audio_pause").catch((error) =>
          console.error("Sleep timer could not pause playback", error),
        );
      }
    }, TICK_MS);

    return true;
  },
  cancelTimer: () => {
    stopTicking();
    set({
      isActive: false,
      durationMinutes: null,
      expiresAtMs: null,
      remainingMs: 0,
    });
  },
}));

export function formatSleepTimerRemaining(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, "0")}m`;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}
