import { create } from "zustand";
import * as api from "../lib/api";
import type { FlacIntegrityProgress, FlacIntegrityReport } from "../lib/api";

interface IntegrityState {
  running: boolean;
  progress: FlacIntegrityProgress | null;
  report: FlacIntegrityReport | null;
  error: string | null;
  start: () => Promise<void>;
  clear: () => void;
  setProgress: (progress: FlacIntegrityProgress) => void;
  setReport: (report: FlacIntegrityReport) => void;
}

export const useIntegrityStore = create<IntegrityState>((set, get) => ({
  running: false,
  progress: null,
  report: null,
  error: null,
  start: async () => {
    if (get().running) return;
    set({
      running: true,
      progress: { total: 0, done: 0, current: null, finished: false },
      report: null,
      error: null,
    });
    try {
      await api.libraryStartFlacIntegrity();
    } catch (error) {
      set({
        running: false,
        progress: null,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  },
  clear: () => {
    if (get().running) return;
    set({ progress: null, report: null, error: null });
  },
  setProgress: (progress) => set({ progress, running: !progress.finished }),
  setReport: (report) =>
    set({
      report,
      running: false,
      progress: {
        total: report.total,
        done: report.total,
        current: null,
        finished: true,
      },
    }),
}));
