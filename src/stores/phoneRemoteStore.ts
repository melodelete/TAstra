import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";

export const PHONE_REMOTE_ENABLED_STORAGE_KEY = "astra-phone-remote-enabled-v1";
export const PHONE_REMOTE_DEFAULT_PORT = 38402;

export interface PhoneRemoteDevice {
  id: string;
  name: string;
  created_at: string;
  last_seen_at: string;
}

export interface PhoneRemoteRequest {
  id: string;
  name: string;
  created_at: string;
}

export interface PhoneRemoteStatus {
  enabled: boolean;
  port: number;
  url: string;
  pairing_url: string;
  qr_svg: string;
  message: string;
  pending_requests: PhoneRemoteRequest[];
  devices: PhoneRemoteDevice[];
}

interface PhoneRemoteState {
  enabled: boolean;
  status: PhoneRemoteStatus | null;
  busy: boolean;
  initialize: () => Promise<void>;
  setEnabled: (enabled: boolean) => Promise<void>;
  refresh: () => Promise<void>;
  approve: (requestId: string) => Promise<void>;
  deny: (requestId: string) => Promise<void>;
  revoke: (deviceId: string) => Promise<void>;
}

function readEnabled(): boolean {
  if (typeof localStorage === "undefined") return false;
  return localStorage.getItem(PHONE_REMOTE_ENABLED_STORAGE_KEY) === "1";
}

function persistEnabled(enabled: boolean) {
  if (typeof localStorage === "undefined") return;
  localStorage.setItem(PHONE_REMOTE_ENABLED_STORAGE_KEY, enabled ? "1" : "0");
}

export const usePhoneRemoteStore = create<PhoneRemoteState>((set, get) => ({
  enabled: readEnabled(),
  status: null,
  busy: false,
  initialize: async () => {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window))
      return;
    if (!get().enabled) {
      set({
        status: {
          enabled: false,
          port: 0,
          url: "",
          pairing_url: "",
          qr_svg: "",
          message: "Phone Remote is disabled.",
          pending_requests: [],
          devices: [],
        },
      });
      return;
    }
    set({ busy: true });
    try {
      const status = await invoke<PhoneRemoteStatus>("phone_remote_start", {
        port: PHONE_REMOTE_DEFAULT_PORT,
      });
      set({ status, busy: false });
    } catch (error) {
      set({
        busy: false,
        status: {
          enabled: true,
          port: 0,
          url: "",
          pairing_url: "",
          qr_svg: "",
          message: error instanceof Error ? error.message : String(error),
          pending_requests: [],
          devices: [],
        },
      });
    }
  },
  setEnabled: async (enabled) => {
    persistEnabled(enabled);
    set({ enabled, busy: true });
    try {
      const status = await invoke<PhoneRemoteStatus>(
        enabled ? "phone_remote_start" : "phone_remote_stop",
        enabled ? { port: PHONE_REMOTE_DEFAULT_PORT } : {},
      );
      set({ status, busy: false });
    } catch (error) {
      set({
        busy: false,
        status: {
          enabled,
          port: 0,
          url: "",
          pairing_url: "",
          qr_svg: "",
          message: error instanceof Error ? error.message : String(error),
          pending_requests: [],
          devices: [],
        },
      });
    }
  },
  refresh: async () => {
    try {
      const status = await invoke<PhoneRemoteStatus>("phone_remote_status");
      set({ status });
    } catch {
      // Keep the last known state.
    }
  },
  approve: async (requestId) => {
    set({ busy: true });
    try {
      const status = await invoke<PhoneRemoteStatus>("phone_remote_approve", {
        requestId,
      });
      set({ status, busy: false });
    } catch {
      set({ busy: false });
    }
  },
  deny: async (requestId) => {
    set({ busy: true });
    try {
      const status = await invoke<PhoneRemoteStatus>("phone_remote_deny", {
        requestId,
      });
      set({ status, busy: false });
    } catch {
      set({ busy: false });
    }
  },
  revoke: async (deviceId) => {
    set({ busy: true });
    try {
      const status = await invoke<PhoneRemoteStatus>("phone_remote_revoke", {
        deviceId,
      });
      set({ status, busy: false });
    } catch {
      set({ busy: false });
    }
  },
}));
