import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";

export const DISCORD_RPC_ENABLED_STORAGE_KEY = "astra-discord-rpc-enabled-v1";

export interface DiscordRpcStatus {
  enabled: boolean;
  connected: boolean;
  message: string;
}

interface DiscordState {
  enabled: boolean;
  status: DiscordRpcStatus | null;
  busy: boolean;
  initialize: () => Promise<void>;
  setEnabled: (enabled: boolean) => Promise<void>;
  refreshStatus: () => Promise<void>;
}

function readEnabled(): boolean {
  if (typeof localStorage === "undefined") return false;
  return localStorage.getItem(DISCORD_RPC_ENABLED_STORAGE_KEY) === "1";
}

function persistEnabled(enabled: boolean) {
  if (typeof localStorage === "undefined") return;
  localStorage.setItem(DISCORD_RPC_ENABLED_STORAGE_KEY, enabled ? "1" : "0");
}

export const useDiscordStore = create<DiscordState>((set, get) => ({
  enabled: readEnabled(),
  status: null,
  busy: false,
  initialize: async () => {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window))
      return;
    const enabled = get().enabled;
    set({ busy: true });
    try {
      const status = await invoke<DiscordRpcStatus>("discord_set_enabled", {
        enabled,
      });
      set({ status, busy: false });
    } catch (error) {
      set({
        busy: false,
        status: {
          enabled,
          connected: false,
          message: error instanceof Error ? error.message : String(error),
        },
      });
    }
  },
  setEnabled: async (enabled) => {
    persistEnabled(enabled);
    set({ enabled, busy: true });
    try {
      const status = await invoke<DiscordRpcStatus>("discord_set_enabled", {
        enabled,
      });
      set({ status, busy: false });
    } catch (error) {
      set({
        busy: false,
        status: {
          enabled,
          connected: false,
          message: error instanceof Error ? error.message : String(error),
        },
      });
    }
  },
  refreshStatus: async () => {
    set({ busy: true });
    try {
      const status = await invoke<DiscordRpcStatus>("discord_get_status");
      set({ status, busy: false });
    } catch (error) {
      set({
        busy: false,
        status: {
          enabled: get().enabled,
          connected: false,
          message: error instanceof Error ? error.message : String(error),
        },
      });
    }
  },
}));
