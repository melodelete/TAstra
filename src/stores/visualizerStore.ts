import { create } from "zustand";
import { persist } from "zustand/middleware";
import {
  cloneLayout,
  cloneScopeSettings,
  DEFAULT_RACK_HEIGHT,
  DEFAULT_SCOPE_LAYOUT,
  DEFAULT_SCOPE_SETTINGS,
  SCOPE_KINDS,
  type AnalyzerProfile,
  type ScopeKind,
  type ScopeLayout,
  type ScopeSettingsMap,
} from "@/types/visualizer";
import {
  normalizeMiniPlayerVisualizerMode,
  type MiniPlayerVisualizerMode,
} from "@/types/miniPlayer";

const BUILT_IN_PROFILES: AnalyzerProfile[] = [
  {
    id: "builtin-default",
    name: "Default",
    builtIn: true,
    layout: cloneLayout(DEFAULT_SCOPE_LAYOUT),
    settings: cloneScopeSettings(DEFAULT_SCOPE_SETTINGS),
    rackHeight: DEFAULT_RACK_HEIGHT,
  },
];

function normalizeHeight(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_RACK_HEIGHT;
  return Math.min(340, Math.max(144, Math.round(value / 4) * 4));
}

function normalizeWidth(kind: ScopeKind, value: number): number {
  if (!Number.isFinite(value)) return 1;
  const rounded = Math.round(value * 100) / 100;
  const allowCollapsed = kind !== "spectrum" && kind !== "oscilloscope";
  if (allowCollapsed && rounded <= 0) return 0;
  return Math.min(2.6, Math.max(0.4, rounded));
}

interface VisualizerState {
  masterEnabled: boolean;
  rackHeight: number;
  layout: ScopeLayout[];
  settingsByScope: ScopeSettingsMap;
  profiles: AnalyzerProfile[];
  activeProfileId: string;
  dirty: boolean;
  miniVisualizer: MiniPlayerVisualizerMode;

  editing: boolean;
  hoveredScope: ScopeKind | null;
  pinnedScope: ScopeKind | null;
  popout: ScopeKind | null;

  setMasterEnabled: (enabled: boolean) => void;
  setRackHeight: (height: number) => void;
  resetRackHeight: () => void;
  setEditing: (editing: boolean) => void;
  toggleEditing: () => void;
  setHoveredScope: (scope: ScopeKind | null) => void;
  togglePinnedScope: (scope: ScopeKind) => void;
  setPopout: (scope: ScopeKind | null) => void;
  setMiniVisualizer: (mode: MiniPlayerVisualizerMode) => void;

  updateScopeSettings: <K extends ScopeKind>(
    kind: K,
    patch: Partial<ScopeSettingsMap[K]>,
  ) => void;
  setScopeVisible: (kind: ScopeKind, visible: boolean) => void;
  setScopeWidth: (kind: ScopeKind, width: number) => void;
  resizePair: (left: ScopeKind, right: ScopeKind, leftWidth: number) => void;
  reorderScope: (source: ScopeKind, target: ScopeKind, before: boolean) => void;
  stashScope: (kind: ScopeKind) => void;
  restoreScope: (kind: ScopeKind, index?: number) => void;

  loadProfile: (id: string) => void;
  saveProfile: () => void;
  saveProfileAs: (name: string) => void;
  revertProfile: () => void;
  deleteProfile: (id: string) => void;
}

function snapshot(state: VisualizerState): AnalyzerProfile {
  return {
    id: `user-${Date.now()}`,
    name: "Custom",
    builtIn: false,
    layout: cloneLayout(state.layout),
    settings: cloneScopeSettings(state.settingsByScope),
    rackHeight: state.rackHeight,
  };
}

export const useVisualizerStore = create<VisualizerState>()(
  persist(
    (set, get) => ({
      masterEnabled: true,
      rackHeight: DEFAULT_RACK_HEIGHT,
      layout: cloneLayout(DEFAULT_SCOPE_LAYOUT),
      settingsByScope: cloneScopeSettings(DEFAULT_SCOPE_SETTINGS),
      profiles: BUILT_IN_PROFILES,
      activeProfileId: BUILT_IN_PROFILES[0].id,
      dirty: false,
      miniVisualizer: "off",

      editing: false,
      hoveredScope: null,
      pinnedScope: null,
      popout: null,

      setMasterEnabled: (enabled) => set({ masterEnabled: enabled }),
      setRackHeight: (height) =>
        set({ rackHeight: normalizeHeight(height), dirty: true }),
      resetRackHeight: () =>
        set({ rackHeight: DEFAULT_RACK_HEIGHT, dirty: true }),
      setEditing: (editing) =>
        set({ editing, hoveredScope: null, pinnedScope: null }),
      toggleEditing: () =>
        set((state) => ({
          editing: !state.editing,
          hoveredScope: null,
          pinnedScope: null,
        })),
      setHoveredScope: (scope) => set({ hoveredScope: scope }),
      togglePinnedScope: (scope) =>
        set((state) => ({
          pinnedScope: state.pinnedScope === scope ? null : scope,
          hoveredScope: scope,
        })),
      setPopout: (scope) => set({ popout: scope }),
      setMiniVisualizer: (mode) =>
        set({
          miniVisualizer: normalizeMiniPlayerVisualizerMode(mode),
        }),

      updateScopeSettings: (kind, patch) =>
        set((state) => ({
          settingsByScope: {
            ...state.settingsByScope,
            [kind]: { ...state.settingsByScope[kind], ...patch },
          } as ScopeSettingsMap,
          dirty: true,
        })),

      setScopeVisible: (kind, visible) =>
        set((state) => ({
          layout: state.layout.map((scope) =>
            scope.kind === kind ? { ...scope, visible } : scope,
          ),
          pinnedScope:
            !visible && state.pinnedScope === kind ? null : state.pinnedScope,
          dirty: true,
        })),

      setScopeWidth: (kind, width) =>
        set((state) => ({
          layout: state.layout.map((scope) =>
            scope.kind === kind
              ? { ...scope, width: normalizeWidth(kind, width) }
              : scope,
          ),
          dirty: true,
        })),

      resizePair: (left, right, leftWidth) =>
        set((state) => {
          const leftScope = state.layout.find((s) => s.kind === left);
          const rightScope = state.layout.find((s) => s.kind === right);
          if (!leftScope || !rightScope) return state;
          const total = Math.max(0.8, leftScope.width + rightScope.width);
          const nextLeft = normalizeWidth(
            left,
            Math.min(total - 0.4, Math.max(0.4, leftWidth)),
          );
          const nextRight = normalizeWidth(right, total - nextLeft);
          return {
            layout: state.layout.map((scope) => {
              if (scope.kind === left) return { ...scope, width: nextLeft };
              if (scope.kind === right) return { ...scope, width: nextRight };
              return scope;
            }),
            dirty: true,
          };
        }),

      reorderScope: (source, target, before) =>
        set((state) => {
          if (source === target) return state;
          const ordered = [...state.layout];
          const sourceIndex = ordered.findIndex((s) => s.kind === source);
          if (sourceIndex < 0) return state;
          const [moved] = ordered.splice(sourceIndex, 1);
          const targetIndex = ordered.findIndex((s) => s.kind === target);
          if (targetIndex < 0) return state;
          ordered.splice(before ? targetIndex : targetIndex + 1, 0, moved);
          return { layout: ordered, dirty: true };
        }),

      stashScope: (kind) =>
        set((state) => {
          const ordered = [...state.layout];
          const index = ordered.findIndex((s) => s.kind === kind);
          if (index < 0) return state;
          const [scope] = ordered.splice(index, 1);
          ordered.push({ ...scope, visible: false });
          return {
            layout: ordered,
            hoveredScope:
              state.hoveredScope === kind ? null : state.hoveredScope,
            pinnedScope: state.pinnedScope === kind ? null : state.pinnedScope,
            dirty: true,
          };
        }),

      restoreScope: (kind, index) =>
        set((state) => {
          const ordered = state.layout.map((scope) =>
            scope.kind === kind ? { ...scope, visible: true } : scope,
          );
          const target = Math.max(
            0,
            Math.min(index ?? ordered.length - 1, ordered.length - 1),
          );
          const [scope] = ordered.splice(
            ordered.findIndex((s) => s.kind === kind),
            1,
          );
          ordered.splice(target, 0, scope);
          return { layout: ordered, dirty: true };
        }),

      loadProfile: (id) =>
        set((state) => {
          const profile = state.profiles.find((p) => p.id === id);
          if (!profile) return state;
          return {
            activeProfileId: profile.id,
            layout: cloneLayout(profile.layout),
            settingsByScope: cloneScopeSettings(profile.settings),
            rackHeight: profile.rackHeight,
            hoveredScope: null,
            pinnedScope: null,
            dirty: false,
          };
        }),

      saveProfile: () =>
        set((state) => {
          const profile = state.profiles.find(
            (p) => p.id === state.activeProfileId,
          );
          if (!profile || profile.builtIn) return state;
          return {
            profiles: state.profiles.map((p) =>
              p.id === profile.id
                ? { ...p, ...snapshot(state), id: p.id, name: p.name }
                : p,
            ),
            dirty: false,
          };
        }),

      saveProfileAs: (name) =>
        set((state) => {
          const profile = snapshot(state);
          profile.id = `user-${Date.now()}`;
          profile.name = name.trim() || "My Profile";
          return {
            profiles: [...state.profiles, profile],
            activeProfileId: profile.id,
            dirty: false,
          };
        }),

      revertProfile: () => {
        const state = get();
        const profile = state.profiles.find(
          (p) => p.id === state.activeProfileId,
        );
        if (!profile) return;
        set({
          layout: cloneLayout(profile.layout),
          settingsByScope: cloneScopeSettings(profile.settings),
          rackHeight: profile.rackHeight,
          dirty: false,
        });
      },

      deleteProfile: (id) =>
        set((state) => {
          const profile = state.profiles.find((p) => p.id === id);
          if (!profile || profile.builtIn) return state;
          const profiles = state.profiles.filter((p) => p.id !== id);
          const activeProfileId =
            state.activeProfileId === id
              ? (profiles[0]?.id ?? BUILT_IN_PROFILES[0].id)
              : state.activeProfileId;
          return { profiles, activeProfileId, dirty: true };
        }),
    }),
    {
      name: "astra-analyzer-v1",
      partialize: (state) => ({
        masterEnabled: state.masterEnabled,
        rackHeight: state.rackHeight,
        layout: state.layout,
        settingsByScope: state.settingsByScope,
        profiles: state.profiles,
        activeProfileId: state.activeProfileId,
        dirty: state.dirty,
        miniVisualizer: state.miniVisualizer,
      }),
    },
  ),
);

export function visibleScopes(layout: ScopeLayout[]): ScopeKind[] {
  return layout.filter((scope) => scope.visible).map((scope) => scope.kind);
}

export function stashedScopes(layout: ScopeLayout[]): ScopeKind[] {
  return layout
    .filter((scope) => !scope.visible)
    .map((scope) => scope.kind)
    .sort((a, b) => SCOPE_KINDS.indexOf(a) - SCOPE_KINDS.indexOf(b));
}
