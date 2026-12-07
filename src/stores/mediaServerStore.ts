import { create } from "zustand";
import * as api from "../lib/api";

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error);
}

interface MediaServerState {
  servers: api.MediaServer[];
  loading: boolean;
  busy: boolean;
  syncingId: number | null;
  progress: api.MediaServerSyncProgress | null;
  error: string | null;
  message: string | null;
  load: () => Promise<void>;
  add: (input: api.MediaServerInput) => Promise<void>;
  update: (id: number, input: api.MediaServerUpdateInput) => Promise<void>;
  remove: (id: number) => Promise<void>;
  test: (id: number) => Promise<void>;
  sync: (id: number) => Promise<void>;
  setProgress: (progress: api.MediaServerSyncProgress) => void;
  clearMessages: () => void;
}

export const useMediaServerStore = create<MediaServerState>((set, get) => ({
  servers: [],
  loading: false,
  busy: false,
  syncingId: null,
  progress: null,
  error: null,
  message: null,
  load: async () => {
    set({ loading: true });
    try {
      const servers = await api.mediaServersList();
      set({ servers });
    } catch (error) {
      set({ error: errorMessage(error) });
    } finally {
      set({ loading: false });
    }
  },
  add: async (input) => {
    set({ busy: true, error: null, message: null });
    try {
      const server = await api.mediaServerAdd(input);
      const servers = await api.mediaServersList();
      set({ servers, message: `Added ${server.name}. Syncing its library…` });
      void get()
        .sync(server.id)
        .catch(() => {
          // The server was added successfully; the sync error is shown in the UI.
        });
    } catch (error) {
      set({ error: errorMessage(error) });
      throw error;
    } finally {
      set({ busy: false });
    }
  },
  update: async (id, input) => {
    set({ busy: true, error: null, message: null });
    try {
      const server = await api.mediaServerUpdate(id, input);
      const servers = await api.mediaServersList();
      set({ servers, message: `Updated ${server.name}.` });
    } catch (error) {
      set({ error: errorMessage(error) });
      throw error;
    } finally {
      set({ busy: false });
    }
  },
  remove: async (id) => {
    set({ busy: true, error: null, message: null });
    try {
      await api.mediaServerRemove(id);
      const servers = await api.mediaServersList();
      set({ servers, message: "Media server removed." });
    } catch (error) {
      set({ error: errorMessage(error) });
      throw error;
    } finally {
      set({ busy: false });
    }
  },
  test: async (id) => {
    set({ busy: true, error: null, message: null });
    try {
      await api.mediaServerTest(id);
      set({ message: "Connection successful." });
    } catch (error) {
      set({ error: errorMessage(error) });
      throw error;
    } finally {
      set({ busy: false });
    }
  },
  sync: async (id) => {
    set({ syncingId: id, error: null, message: null });
    try {
      const result = await api.mediaServerSync(id);
      const servers = await api.mediaServersList();
      const removed =
        result.removed > 0
          ? ` Removed ${result.removed} stale track${result.removed === 1 ? "" : "s"}.`
          : "";
      set({
        servers,
        progress: null,
        message: `Synced ${result.total} track${result.total === 1 ? "" : "s"}.${removed}`,
      });
    } catch (error) {
      const servers = await api.mediaServersList().catch(() => get().servers);
      set({ servers, progress: null, error: errorMessage(error) });
      throw error;
    } finally {
      set({ syncingId: null });
    }
  },
  setProgress: (progress) => set({ progress }),
  clearMessages: () => set({ error: null, message: null }),
}));
