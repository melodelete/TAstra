import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { useNavigate } from "react-router-dom";
import { ScopeCanvas } from "./ScopeCanvas";
import {
  stashedScopes,
  useVisualizerStore,
  visibleScopes,
} from "@/stores/visualizerStore";
import {
  SCOPE_KINDS,
  SCOPE_LABELS,
  type AnalyzerProfile,
  type ScopeKind,
  type ScopeLayout,
  type ScopeSettingsMap,
  type SpectrumSettings,
  type SpectrogramSettings,
  type VectorscopeMode,
  type WaveformSettings,
} from "@/types/visualizer";

type FFTSize = 1024 | 2048 | 4096 | 8192 | 16384;
const FFT_OPTIONS: FFTSize[] = [1024, 2048, 4096, 8192, 16384];
const VECTOR_MODES: { value: VectorscopeMode; label: string }[] = [
  { value: "lissajous", label: "Lissajous" },
  { value: "polar-uni", label: "Polar Uni" },
  { value: "polar-bi", label: "Polar Bi" },
  { value: "linear-uni", label: "Linear Uni" },
  { value: "linear-bi", label: "Linear Bi" },
];

const POPOUT_SIZES: Record<ScopeKind, { width: number; height: number }> = {
  spectrum: { width: 760, height: 320 },
  oscilloscope: { width: 760, height: 320 },
  vectorscope: { width: 440, height: 440 },
  spectrogram: { width: 760, height: 320 },
  vu: { width: 480, height: 240 },
  lufs: { width: 480, height: 320 },
  waveform: { width: 760, height: 320 },
};

function itemClass(scope: ScopeKind): string {
  switch (scope) {
    case "spectrum":
      return "visualizer-item-spectrum";
    case "oscilloscope":
      return "visualizer-item-scope";
    case "vectorscope":
      return "visualizer-item-vector";
    case "spectrogram":
      return "visualizer-item-spectrogram";
    case "vu":
      return "visualizer-item-vumeter";
    case "lufs":
      return "visualizer-item-lufsmeter";
    case "waveform":
      return "visualizer-item-waveform";
  }
}

function buildGridTemplate(
  scopes: ScopeKind[],
  layout: ScopeLayout[],
  vectorMode: VectorscopeMode,
): string | undefined {
  if (scopes.length === 0) return undefined;
  const single = scopes.length === 1;
  return scopes
    .map((scope) => {
      const width = layout.find((item) => item.kind === scope)?.width ?? 1;
      if (scope === "vectorscope") {
        const min = vectorMode === "lissajous" ? "152px" : "96px";
        const collapsed = `clamp(${min}, 18vw, calc(var(--analyzer-height) - 8px))`;
        if (width <= 0) return `minmax(${min}, ${collapsed})`;
        return single ? `minmax(${min}, 1fr)` : `minmax(${min}, ${width}fr)`;
      }
      if (single) return "minmax(0, 1fr)";
      if (width <= 0) return "minmax(0, 1fr)";
      return `minmax(0, ${width}fr)`;
    })
    .join(" ");
}

function captionFor(scope: ScopeKind, settings: ScopeSettingsMap): string {
  switch (scope) {
    case "spectrum":
      return `${settings.spectrum.display.toUpperCase()} · FFT ${settings.spectrum.fftSize}`;
    case "oscilloscope":
      return `PITCH ${settings.oscilloscope.pitch ? "ON" : "OFF"} · FILL ${settings.oscilloscope.fill ? "ON" : "OFF"}`;
    case "vectorscope":
      return (
        VECTOR_MODES.find(
          (mode) => mode.value === settings.vectorscope.mode,
        )?.label.toUpperCase() ?? ""
      );
    case "spectrogram":
      return `FFT ${settings.spectrogram.fftSize} · ${settings.spectrogram.scale.toUpperCase()}`;
    case "vu":
      return `${settings.vu.mode.toUpperCase()} · ${settings.vu.orientation.toUpperCase()}`;
    case "lufs":
      return "SHORT TERM";
    case "waveform":
      return `${settings.waveform.channels.toUpperCase()} · ${settings.waveform.rgb ? "RGB" : "MONO"}`;
  }
}

function isScope(value: unknown): value is ScopeKind {
  return typeof value === "string" && (SCOPE_KINDS as string[]).includes(value);
}

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function openPopout(scope: ScopeKind) {
  if (!isTauriRuntime()) return;
  try {
    const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    const label = `scope-popout-${scope}`;
    const existing = await WebviewWindow.getByLabel(label);
    if (existing) {
      await existing.setFocus();
      return;
    }
    const size = POPOUT_SIZES[scope];
    new WebviewWindow(label, {
      url: `?scope=${scope}`,
      title: `TAstra · ${SCOPE_LABELS[scope]}`,
      width: size.width,
      height: size.height,
      minWidth: 300,
      minHeight: 180,
      resizable: true,
      maximizable: false,
      decorations: true,
      transparent: false,
    });
  } catch (error) {
    console.error("Could not open scope window", error);
  }
}

async function recallPopout(scope: ScopeKind) {
  if (!isTauriRuntime()) return;
  try {
    const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    const window = await WebviewWindow.getByLabel(`scope-popout-${scope}`);
    await window?.close();
    await emit("visualizer:recall", scope);
  } catch (error) {
    console.error("Could not recall scope window", error);
  }
}

export function AnalyzerRack() {
  const navigate = useNavigate();
  const state = useVisualizerStore();
  const {
    editing,
    rackHeight,
    layout,
    settingsByScope,
    hoveredScope,
    pinnedScope,
    popout,
    profiles,
    activeProfileId,
    dirty,
  } = state;

  const scopes = useMemo(() => visibleScopes(layout), [layout]);
  const hidden = useMemo(() => stashedScopes(layout), [layout]);
  const activeScope =
    (pinnedScope && scopes.includes(pinnedScope) ? pinnedScope : null) ??
    (hoveredScope && scopes.includes(hoveredScope) ? hoveredScope : null) ??
    scopes[0] ??
    null;

  const gridRef = useRef<HTMLDivElement>(null);
  const [handleOffsets, setHandleOffsets] = useState<number[]>([]);
  const [dragging, setDragging] = useState<{
    scope: ScopeKind;
    fromHidden: boolean;
  } | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const [saveAsOpen, setSaveAsOpen] = useState(false);
  const [profileName, setProfileName] = useState("");

  const activeProfile = profiles.find(
    (profile) => profile.id === activeProfileId,
  );
  const gridTemplate = buildGridTemplate(
    scopes,
    layout,
    settingsByScope.vectorscope.mode,
  );

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | undefined;
    void listen<string>("visualizer:recall", (event) => {
      if (isScope(event.payload)) state.setPopout(null);
    }).then((fn) => {
      unlisten = fn;
    });
    return () => unlisten?.();
  }, [state]);

  useEffect(() => {
    if (!editing || scopes.length < 2) {
      setHandleOffsets([]);
      return;
    }
    const update = () => {
      const items = Array.from(
        gridRef.current?.querySelectorAll<HTMLElement>(".visualizer-item") ??
          [],
      );
      setHandleOffsets(
        items.slice(0, -1).map((item) => item.offsetLeft + item.offsetWidth),
      );
    };
    const frame = requestAnimationFrame(update);
    const observer = new ResizeObserver(update);
    if (gridRef.current) observer.observe(gridRef.current);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [editing, scopes, rackHeight]);

  useEffect(() => {
    if (!editing) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") state.setEditing(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editing, state]);

  const resetDrag = () => {
    setDragging(null);
    setDropIndex(null);
  };

  const dropVisibleScope = () => {
    if (!dragging || dropIndex === null) return;
    const remaining = scopes.filter((scope) => scope !== dragging.scope);
    const index = Math.max(0, Math.min(dropIndex, remaining.length));
    if (dragging.fromHidden) {
      state.restoreScope(dragging.scope, index);
    } else if (remaining.length > 0) {
      if (index >= remaining.length)
        state.reorderScope(
          dragging.scope,
          remaining[remaining.length - 1],
          false,
        );
      else state.reorderScope(dragging.scope, remaining[index], true);
    }
    resetDrag();
  };

  const startResize = (
    index: number,
    event: ReactPointerEvent<HTMLButtonElement>,
  ) => {
    event.preventDefault();
    const items = Array.from(
      gridRef.current?.querySelectorAll<HTMLElement>(".visualizer-item") ?? [],
    );
    const leftElement = items[index];
    const rightElement = items[index + 1];
    const leftScope = scopes[index];
    const rightScope = scopes[index + 1];
    if (!leftElement || !rightElement || !leftScope || !rightScope) return;
    const startX = event.clientX;
    const startLeftWidth = leftElement.offsetWidth;
    const pairWidth = startLeftWidth + rightElement.offsetWidth;
    const leftWeight =
      layout.find((item) => item.kind === leftScope)?.width || 1;
    const rightWeight =
      layout.find((item) => item.kind === rightScope)?.width || 1;
    const pairWeight = Math.max(0.8, leftWeight + rightWeight);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    const move = (moveEvent: PointerEvent) => {
      const ratio =
        (startLeftWidth + moveEvent.clientX - startX) / Math.max(1, pairWidth);
      state.resizePair(leftScope, rightScope, pairWeight * ratio);
    };
    const end = () => {
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };

  const startHeightResize = (event: ReactPointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = rackHeight;
    document.body.style.cursor = "row-resize";
    document.body.style.userSelect = "none";
    const move = (moveEvent: PointerEvent) => {
      state.setRackHeight(startHeight + moveEvent.clientY - startY);
    };
    const end = () => {
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };

  const handleTileDragOver = (
    index: number,
    event: DragEvent<HTMLDivElement>,
  ) => {
    if (!dragging) return;
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    setDropIndex(
      event.clientX < rect.left + rect.width / 2 ? index : index + 1,
    );
  };

  const handlePopout = (scope: ScopeKind) => {
    state.setPopout(scope);
    void openPopout(scope);
  };

  const handleRecall = (scope: ScopeKind) => {
    state.setPopout(null);
    void recallPopout(scope);
  };

  const saveProfileChanges = () => {
    if (!activeProfile?.builtIn) {
      state.saveProfile();
      return;
    }
    setProfileName(`${activeProfile?.name ?? "My"} Copy`);
    setSaveAsOpen(true);
  };

  return (
    <>
      <header
        className={`analyzer-deck${editing ? " is-editing" : ""}`}
        style={{ "--analyzer-height": `${rackHeight}px` } as CSSProperties}
      >
        <div className="analyzer-visualizers">
          <div className="visualizer-panel">
            <div
              ref={gridRef}
              className={`visualizer-grid${editing ? " is-edit-mode" : ""}${scopes.length === 0 ? " is-empty" : ""}`}
              style={
                gridTemplate ? { gridTemplateColumns: gridTemplate } : undefined
              }
              onDragOver={(event) => {
                if (dragging && scopes.length === 0) {
                  event.preventDefault();
                  setDropIndex(0);
                }
              }}
              onDrop={(event) => {
                if (scopes.length === 0) {
                  event.preventDefault();
                  dropVisibleScope();
                }
              }}
            >
              {scopes.map((scope, index) => {
                const isPopped = popout === scope;
                const isDragging = dragging?.scope === scope;
                return (
                  <div
                    key={scope}
                    className={[
                      "visualizer-item",
                      itemClass(scope),
                      editing ? "is-edit-mode" : "",
                      pinnedScope === scope ? "is-linked-highlight" : "",
                      isDragging ? "is-dragging" : "",
                      dropIndex === index ? "is-drop-before" : "",
                      dropIndex === index + 1 ? "is-drop-after" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    draggable={editing}
                    onMouseEnter={() => state.setHoveredScope(scope)}
                    onClick={() => {
                      if (editing) state.togglePinnedScope(scope);
                    }}
                    onDragStart={(event) => {
                      if (!editing) return;
                      event.dataTransfer.effectAllowed = "move";
                      setDragging({ scope, fromHidden: false });
                      state.setHoveredScope(scope);
                    }}
                    onDragOver={(event) => handleTileDragOver(index, event)}
                    onDrop={(event) => {
                      if (!dragging) return;
                      event.preventDefault();
                      event.stopPropagation();
                      dropVisibleScope();
                    }}
                    onDragEnd={resetDrag}
                  >
                    <div className="visualizer-caption-left">
                      {SCOPE_LABELS[scope]}
                    </div>
                    <div className="visualizer-caption-right-group">
                      <div className="visualizer-caption-right">
                        {captionFor(scope, settingsByScope)}
                      </div>
                      {isPopped && (
                        <div className="visualizer-popped-label">
                          POPPED OUT
                        </div>
                      )}
                      {!editing && !isPopped && (
                        <button
                          type="button"
                          className="visualizer-popout-btn"
                          onClick={(event) => {
                            event.stopPropagation();
                            handlePopout(scope);
                          }}
                        >
                          Pop
                        </button>
                      )}
                      {isPopped && (
                        <button
                          type="button"
                          className="visualizer-popout-btn"
                          onClick={(event) => {
                            event.stopPropagation();
                            handleRecall(scope);
                          }}
                        >
                          Recall
                        </button>
                      )}
                    </div>
                    {isPopped ? (
                      <div className="visualizer-popout-placeholder">
                        <div className="visualizer-popout-placeholder-label">
                          THERE'S NOTHING HERE
                        </div>
                        <button
                          type="button"
                          className="visualizer-popout-placeholder-btn"
                          onClick={(event) => {
                            event.stopPropagation();
                            handleRecall(scope);
                          }}
                        >
                          Recall scope
                        </button>
                      </div>
                    ) : (
                      <div className="visualizer-surface">
                        <ScopeCanvas scope={scope} settings={settingsByScope} />
                      </div>
                    )}
                  </div>
                );
              })}
              {scopes.length === 0 && (
                <div className="visualizer-empty-state">
                  <div className="visualizer-empty-state-title">
                    No scopes docked
                  </div>
                  <div className="visualizer-empty-state-copy">
                    Open the scope editor to add one.
                  </div>
                  <button
                    type="button"
                    className="visualizer-empty-state-btn"
                    onClick={() => state.setEditing(true)}
                  >
                    Open Scope Editor
                  </button>
                </div>
              )}
              {editing &&
                !dragging &&
                scopes.length > 1 &&
                handleOffsets.map((offset, index) => (
                  <button
                    key={`${scopes[index]}-${scopes[index + 1]}`}
                    type="button"
                    className="visualizer-resize-handle"
                    style={{ left: `${offset}px` }}
                    onPointerDown={(event) => startResize(index, event)}
                    aria-label={`Resize ${SCOPE_LABELS[scopes[index]]} and ${SCOPE_LABELS[scopes[index + 1]]}`}
                  >
                    <span
                      className="visualizer-resize-handle-grip"
                      aria-hidden="true"
                    />
                  </button>
                ))}
            </div>
          </div>
        </div>

        {editing && (
          <button
            type="button"
            className="analyzer-deck-height-seam"
            onPointerDown={startHeightResize}
            onDoubleClick={state.resetRackHeight}
            aria-label="Resize analyzer rack"
          >
            <span
              className="analyzer-deck-height-seam-line"
              aria-hidden="true"
            />
            <span
              className="analyzer-deck-height-seam-grip"
              aria-hidden="true"
            />
          </button>
        )}
      </header>
      {editing && (
        <div
          className="analyzer-edit-overlay-backdrop"
          style={{ "--analyzer-height": `${rackHeight}px` } as CSSProperties}
        >
          <div
            className={`analyzer-edit-stash-dropfield${dragging && !dragging.fromHidden ? " is-active" : ""}`}
            onDragOver={(event) => {
              if (!dragging || dragging.fromHidden) return;
              event.preventDefault();
            }}
            onDrop={(event) => {
              if (!dragging || dragging.fromHidden) return;
              event.preventDefault();
              state.stashScope(dragging.scope);
              resetDrag();
            }}
          >
            <div className="analyzer-edit-stash-dropfield-label">
              Drop here to stash the scope
            </div>
          </div>

          <div className="analyzer-edit-corner analyzer-edit-corner-top-left">
            <div className="analyzer-edit-profile-toolbar">
              <div className="analyzer-edit-corner-label">Profile</div>
              <select
                className="analyzer-edit-select"
                value={activeProfileId}
                onChange={(event) => {
                  state.loadProfile(event.target.value);
                  setSaveAsOpen(false);
                }}
                aria-label="Analyzer profile"
              >
                <optgroup label="Built-in">
                  {profiles
                    .filter((profile) => profile.builtIn)
                    .map(renderProfileOption)}
                </optgroup>
                {profiles.some((profile) => !profile.builtIn) && (
                  <optgroup label="My Profiles">
                    {profiles
                      .filter((profile) => !profile.builtIn)
                      .map(renderProfileOption)}
                  </optgroup>
                )}
              </select>
              <div className="analyzer-edit-profile-status">
                <span className="analyzer-edit-badge">
                  {activeProfile?.builtIn ? "Built-in" : "Saved"}
                </span>
                {dirty && (
                  <span className="analyzer-edit-badge analyzer-edit-badge-accent">
                    Edited
                  </span>
                )}
              </div>
              <div className="analyzer-edit-profile-actions">
                <button
                  type="button"
                  className="analyzer-edit-button"
                  onClick={saveProfileChanges}
                  disabled={!dirty}
                >
                  Save
                </button>
                {saveAsOpen ? (
                  <span className="analyzer-edit-saveas">
                    <input
                      className="analyzer-edit-input"
                      value={profileName}
                      onChange={(event) => setProfileName(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          state.saveProfileAs(profileName);
                          setSaveAsOpen(false);
                        } else if (event.key === "Escape") setSaveAsOpen(false);
                      }}
                      autoFocus
                      aria-label="Profile name"
                    />
                    <button
                      type="button"
                      className="analyzer-edit-button analyzer-edit-button-primary"
                      onClick={() => {
                        state.saveProfileAs(profileName);
                        setSaveAsOpen(false);
                      }}
                    >
                      Create
                    </button>
                    <button
                      type="button"
                      className="analyzer-edit-button"
                      onClick={() => setSaveAsOpen(false)}
                    >
                      Cancel
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    className="analyzer-edit-button"
                    onClick={() => {
                      setProfileName(`${activeProfile?.name ?? "My"} Copy`);
                      setSaveAsOpen(true);
                    }}
                  >
                    Save As
                  </button>
                )}
                <button
                  type="button"
                  className="analyzer-edit-button"
                  onClick={state.revertProfile}
                  disabled={!dirty}
                >
                  Revert
                </button>
                <button
                  type="button"
                  className="analyzer-edit-button"
                  onClick={() => state.deleteProfile(activeProfileId)}
                  disabled={activeProfile?.builtIn}
                >
                  Delete
                </button>
              </div>
            </div>
          </div>

          <div className="analyzer-edit-corner analyzer-edit-corner-top-right">
            <button
              type="button"
              className="analyzer-edit-button"
              onClick={() => {
                state.setEditing(false);
                navigate("/settings");
              }}
            >
              Settings
            </button>
            <button
              type="button"
              className="analyzer-edit-button analyzer-edit-button-primary"
              onClick={() => state.setEditing(false)}
            >
              Done
            </button>
          </div>

          {activeScope && (
            <div className="analyzer-edit-active-track">
              <div className="analyzer-edit-active-slot">
                <div
                  className="analyzer-edit-active-strip"
                  onMouseEnter={() => state.setHoveredScope(activeScope)}
                >
                  <div className="analyzer-edit-active-headline">
                    <div className="analyzer-edit-active-title">
                      {SCOPE_LABELS[activeScope]}
                    </div>
                    <div className="analyzer-edit-active-meta">
                      {captionFor(activeScope, settingsByScope)}
                    </div>
                    {pinnedScope === activeScope && (
                      <div className="analyzer-edit-active-pin-note">
                        Pinned
                      </div>
                    )}
                  </div>
                  <ActiveControls
                    scope={activeScope}
                    settings={settingsByScope}
                    update={state.updateScopeSettings}
                  />
                </div>
              </div>
            </div>
          )}

          <div className="analyzer-edit-corner analyzer-edit-corner-bottom-left">
            <div className="analyzer-edit-help">
              <div className="analyzer-edit-corner-label">Edit Mode</div>
              <div className="analyzer-edit-help-copy">
                Hover a scope to edit it.
                <br />
                Click a scope to pin its controls.
                <br />
                Drag scopes to reorder or stash them.
              </div>
            </div>
          </div>

          {hidden.length === 0 ? (
            <div className="analyzer-edit-empty-hint">
              Nothing is stashed right now.
            </div>
          ) : (
            <div className="analyzer-edit-stash-grid">
              {hidden.map((scope) => (
                <div
                  key={scope}
                  className={`analyzer-edit-stash-scope${dragging?.scope === scope ? " is-dragging" : ""}`}
                  draggable
                  onDragStart={(event) => {
                    event.dataTransfer.effectAllowed = "move";
                    setDragging({ scope, fromHidden: true });
                  }}
                  onDragEnd={resetDrag}
                  onDoubleClick={() => state.restoreScope(scope)}
                  title="Drag into the rack to restore"
                >
                  <div className="analyzer-edit-stash-header">
                    <span>{SCOPE_LABELS[scope]}</span>
                    <span>Stashed</span>
                  </div>
                  <div className="analyzer-edit-stash-preview">
                    <ScopeGhost scope={scope} />
                  </div>
                  <div className="analyzer-edit-stash-meta">
                    {captionFor(scope, settingsByScope)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </>
  );
}

function renderProfileOption(profile: AnalyzerProfile) {
  return (
    <option key={profile.id} value={profile.id}>
      {profile.name}
    </option>
  );
}

interface ControlProps {
  label: string;
  value: string | number;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
  disabled?: boolean;
}

function MiniSelect({
  label,
  value,
  onChange,
  options,
  disabled,
}: ControlProps) {
  return (
    <label className="analyzer-edit-mini-control">
      <span className="analyzer-edit-corner-label">{label}</span>
      <select
        className="analyzer-edit-select"
        value={String(value)}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function MiniToggle({
  label,
  value,
  onChange,
}: {
  label: string;
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div className="analyzer-edit-mini-control">
      <span className="analyzer-edit-corner-label">{label}</span>
      <button
        type="button"
        className={`analyzer-edit-button${value ? " is-active" : ""}`}
        onClick={() => onChange(!value)}
      >
        {value ? "On" : "Off"}
      </button>
    </div>
  );
}

function MiniRange({
  label,
  value,
  min,
  max,
  step,
  defaultValue,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="analyzer-edit-mini-control">
      <span className="analyzer-edit-corner-label">{label}</span>
      <input
        className="analyzer-edit-range"
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        onDoubleClick={() => onChange(defaultValue)}
        title="Double-click to reset"
      />
      <span className="analyzer-edit-range-value">{value}</span>
    </label>
  );
}

interface ActiveControlsProps {
  scope: ScopeKind;
  settings: ScopeSettingsMap;
  update: <K extends ScopeKind>(
    kind: K,
    patch: Partial<ScopeSettingsMap[K]>,
  ) => void;
}

function ActiveControls({ scope, settings, update }: ActiveControlsProps) {
  const fftOptions = FFT_OPTIONS.map((size) => ({
    value: String(size),
    label: `FFT ${size}`,
  }));

  switch (scope) {
    case "spectrum": {
      const spectrum = settings.spectrum;
      const patch = (value: Partial<SpectrumSettings>) =>
        update("spectrum", value);
      return (
        <div className="analyzer-edit-active-controls-inline analyzer-edit-active-controls-spectrum">
          <div className="analyzer-edit-spectrum-control-grid">
            <MiniSelect
              label="Display"
              value={spectrum.display}
              options={[
                { value: "curve", label: "Curve" },
                { value: "bars", label: "Bars" },
              ]}
              onChange={(value) =>
                patch({ display: value as SpectrumSettings["display"] })
              }
            />
            <MiniSelect
              label="FFT"
              value={String(spectrum.fftSize)}
              options={fftOptions}
              onChange={(value) => patch({ fftSize: Number(value) as FFTSize })}
            />
            <MiniToggle
              label="Heat"
              value={spectrum.heat}
              onChange={(value) => patch({ heat: value })}
            />
            <MiniToggle
              label="Side"
              value={spectrum.side}
              onChange={(value) => patch({ side: value })}
            />
            <MiniSelect
              label="Heat Palette"
              value={spectrum.heatPalette}
              options={[
                { value: "classic", label: "Classic" },
                { value: "accent", label: "Accent" },
              ]}
              onChange={(value) =>
                patch({ heatPalette: value as SpectrumSettings["heatPalette"] })
              }
            />
            <MiniToggle
              label="Peaks"
              value={spectrum.peaks}
              onChange={(value) => patch({ peaks: value })}
            />
            <MiniRange
              label="Density"
              value={spectrum.density}
              min={4}
              max={24}
              step={1}
              defaultValue={10}
              onChange={(value) => patch({ density: value })}
            />
            <MiniRange
              label="Gap"
              value={spectrum.gap}
              min={0}
              max={70}
              step={1}
              defaultValue={25}
              onChange={(value) => patch({ gap: value })}
            />
            <MiniRange
              label="Radius"
              value={spectrum.radius}
              min={0}
              max={12}
              step={1}
              defaultValue={2}
              onChange={(value) => patch({ radius: value })}
            />
            <MiniRange
              label="Tilt"
              value={spectrum.tilt}
              min={-2}
              max={8}
              step={0.1}
              defaultValue={2}
              onChange={(value) => patch({ tilt: value })}
            />
            <MiniRange
              label="Heat Tilt"
              value={spectrum.heatTilt}
              min={-2}
              max={8}
              step={0.1}
              defaultValue={2}
              onChange={(value) => patch({ heatTilt: value })}
            />
            <MiniRange
              label="Smoothing"
              value={spectrum.smoothing}
              min={0}
              max={0.99}
              step={0.01}
              defaultValue={0.9}
              onChange={(value) => patch({ smoothing: value })}
            />
            <MiniRange
              label="Heat Smoothing"
              value={spectrum.heatSmoothing}
              min={0}
              max={0.99}
              step={0.01}
              defaultValue={0.5}
              onChange={(value) => patch({ heatSmoothing: value })}
            />
          </div>
        </div>
      );
    }
    case "oscilloscope":
      return (
        <div className="analyzer-edit-active-controls-inline">
          <MiniToggle
            label="Pitch"
            value={settings.oscilloscope.pitch}
            onChange={(pitch) => update("oscilloscope", { pitch })}
          />
          <MiniToggle
            label="Fill"
            value={settings.oscilloscope.fill}
            onChange={(fill) => update("oscilloscope", { fill })}
          />
        </div>
      );
    case "vectorscope":
      return (
        <div className="analyzer-edit-active-controls-inline">
          <MiniSelect
            label="Scope"
            value={settings.vectorscope.mode}
            options={VECTOR_MODES}
            onChange={(value) =>
              update("vectorscope", { mode: value as VectorscopeMode })
            }
          />
          <MiniRange
            label="Zoom"
            value={settings.vectorscope.zoom}
            min={-12}
            max={24}
            step={1}
            defaultValue={0}
            onChange={(zoom) => update("vectorscope", { zoom })}
          />
          <MiniToggle
            label="RGB"
            value={settings.vectorscope.rgb}
            onChange={(rgb) => update("vectorscope", { rgb })}
          />
        </div>
      );
    case "spectrogram": {
      const spectrogram = settings.spectrogram;
      const patch = (value: Partial<SpectrogramSettings>) =>
        update("spectrogram", value);
      return (
        <div className="analyzer-edit-active-controls-inline">
          <MiniSelect
            label="FFT"
            value={String(spectrogram.fftSize)}
            options={fftOptions}
            onChange={(value) => patch({ fftSize: Number(value) as FFTSize })}
          />
          <MiniSelect
            label="Scale"
            value={spectrogram.scale}
            options={[
              { value: "log", label: "Log" },
              { value: "mel", label: "Mel" },
              { value: "linear", label: "Linear" },
            ]}
            onChange={(value) =>
              patch({ scale: value as SpectrogramSettings["scale"] })
            }
          />
          <MiniSelect
            label="Mode"
            value={spectrogram.mode}
            options={[
              { value: "classic", label: "Classic" },
              { value: "sharp", label: "Sharp" },
              { value: "sharper", label: "Sharper" },
            ]}
            onChange={(value) =>
              patch({ mode: value as SpectrogramSettings["mode"] })
            }
          />
          <MiniSelect
            label="Orient"
            value={spectrogram.orient}
            options={[
              { value: "horizontal", label: "Horizontal" },
              { value: "vertical", label: "Vertical" },
            ]}
            onChange={(value) =>
              patch({ orient: value as SpectrogramSettings["orient"] })
            }
          />
          <MiniRange
            label="Speed"
            value={spectrogram.speed}
            min={0.5}
            max={4}
            step={0.5}
            defaultValue={2}
            onChange={(speed) => patch({ speed })}
          />
          <MiniRange
            label="Tilt"
            value={spectrogram.tilt}
            min={-2}
            max={8}
            step={0.1}
            defaultValue={4}
            onChange={(tilt) => patch({ tilt })}
          />
          <MiniRange
            label="Contrast"
            value={spectrogram.contrast}
            min={0.5}
            max={2}
            step={0.1}
            defaultValue={1}
            onChange={(contrast) => patch({ contrast })}
          />
        </div>
      );
    }
    case "vu":
      return (
        <div className="analyzer-edit-active-controls-inline">
          <MiniSelect
            label="VU"
            value={settings.vu.mode}
            options={[
              { value: "bar", label: "Bar" },
              { value: "needle", label: "Needle" },
            ]}
            onChange={(value) =>
              update("vu", { mode: value as "bar" | "needle" })
            }
          />
          <MiniSelect
            label="Orientation"
            value={settings.vu.orientation}
            options={[
              { value: "horizontal", label: "Horizontal" },
              { value: "vertical", label: "Vertical" },
            ]}
            disabled={settings.vu.mode !== "bar"}
            onChange={(value) =>
              update("vu", { orientation: value as "horizontal" | "vertical" })
            }
          />
        </div>
      );
    case "lufs":
      return (
        <div className="analyzer-edit-active-note">No extra controls here.</div>
      );
    case "waveform": {
      const waveform = settings.waveform;
      const patch = (value: Partial<WaveformSettings>) =>
        update("waveform", value);
      return (
        <div className="analyzer-edit-active-controls-inline analyzer-edit-active-controls-waveform">
          <MiniToggle
            label="Stereo"
            value={waveform.channels === "stereo"}
            onChange={(stereo) =>
              patch({ channels: stereo ? "stereo" : "mono" })
            }
          />
          <MiniToggle
            label="RGB"
            value={waveform.rgb}
            onChange={(rgb) => patch({ rgb })}
          />
          <MiniRange
            label="Gain"
            value={waveform.gain}
            min={-12}
            max={18}
            step={0.5}
            defaultValue={0}
            onChange={(gain) => patch({ gain })}
          />
          <MiniRange
            label="Speed"
            value={waveform.speed}
            min={0.5}
            max={8}
            step={0.5}
            defaultValue={1}
            onChange={(speed) => patch({ speed })}
          />
        </div>
      );
    }
  }
}

function ScopeGhost({ scope }: { scope: ScopeKind }) {
  const path = (() => {
    switch (scope) {
      case "spectrum":
        return "M2 68 L16 64 L28 42 L40 55 L52 30 L66 48 L80 18 L94 38 L108 26 L122 52 L142 44";
      case "oscilloscope":
        return "M2 40 C18 8 26 72 40 40 C54 8 62 72 76 40 C90 8 98 72 112 40 C126 8 134 72 142 40";
      case "vectorscope":
        return "M72 8 C104 8 126 30 126 44 C126 62 100 74 72 74 C44 74 18 62 18 44 C18 30 40 8 72 8 Z";
      case "spectrogram":
        return "M4 12 H140 M4 28 H140 M4 44 H140 M4 60 H140 M4 76 H140";
      case "vu":
        return "M12 68 H132 M20 56 H124 M28 44 H116 M36 32 H108 M44 20 H100";
      case "lufs":
        return "M12 46 H132 M24 38 H120 M42 30 H102 M12 62 H84";
      case "waveform":
        return "M2 40 L14 18 L14 62 L26 28 L26 54 L38 12 L38 68 L50 34 L50 48 L62 22 L62 58 L74 30 L74 52 L86 16 L86 64 L98 26 L98 56 L110 20 L110 60 L122 34 L122 48 L142 40";
    }
  })();
  return (
    <svg viewBox="0 0 144 80" aria-hidden="true">
      <path className="ghost-muted" d="M0 40H144 M0 20H144 M0 60H144" />
      <path d={path} />
    </svg>
  );
}
