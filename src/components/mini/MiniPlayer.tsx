import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { emit, listen } from "@tauri-apps/api/event";
import {
  Activity,
  AudioLines,
  BarChart3,
  Heart,
  Pause,
  Pin,
  PinOff,
  Play,
  SkipBack,
  SkipForward,
  X,
} from "lucide-react";
import { visualizerTheme } from "@/lib/visualizerTheme";
import { MiniPlayerBackdropVisualizer } from "./MiniPlayerBackdropVisualizer";
import {
  MINI_PLAYER_CLOSED_EVENT,
  MINI_PLAYER_COMMAND_EVENT,
  MINI_PLAYER_READY_EVENT,
  MINI_PLAYER_SNAPSHOT_EVENT,
  MINI_PLAYER_VISUALIZER_LABELS,
  nextMiniPlayerVisualizerMode,
  resolveMiniPlayerLayout,
  type MiniPlayerCommand,
  type MiniPlayerLayoutMode,
  type MiniPlayerSnapshot,
  type MiniPlayerTimeDisplayMode,
} from "@/types/miniPlayer";

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

function trackContext(artist: string, album: string): string {
  const cleanArtist = artist.trim();
  const cleanAlbum = album.trim();
  if (cleanArtist && cleanAlbum) return `${cleanArtist} · ${cleanAlbum}`;
  return cleanArtist || cleanAlbum || "Unknown artist";
}

function sendCommand(command: MiniPlayerCommand): void {
  if (!isTauriRuntime()) return;
  void emit(MINI_PLAYER_COMMAND_EVENT, command).catch((error: unknown) =>
    console.error("Could not send mini player command", error),
  );
}

function visualizerIcon(mode: MiniPlayerSnapshot["visualizerMode"]) {
  if (mode === "spectrum") return <BarChart3 size={13} />;
  if (mode === "oscilloscope") return <Activity size={13} />;
  return <AudioLines size={13} />;
}

export function MiniPlayer() {
  const rootRef = useRef<HTMLDivElement>(null);
  const [snapshot, setSnapshot] = useState<MiniPlayerSnapshot | null>(null);
  const [layout, setLayout] = useState<MiniPlayerLayoutMode>("strip");
  const [layoutWidth, setLayoutWidth] = useState(440);
  const [scrub, setScrub] = useState<number | null>(null);
  const [timeMode, setTimeMode] =
    useState<MiniPlayerTimeDisplayMode>("remaining");
  const [pinned, setPinned] = useState(true);
  const scrubReleaseRef = useRef<number | null>(null);

  useEffect(() => {
    document.documentElement.dataset.windowMode = "mini";
    document.title = "TAstra Mini";

    let disposed = false;
    let heartbeat: number | undefined;
    let unlisten: (() => void) | undefined;

    const announce = () => {
      void emit(MINI_PLAYER_READY_EVENT).catch((error: unknown) =>
        console.error("Could not request mini player snapshot", error),
      );
    };

    const setup = async () => {
      try {
        const release = await listen<MiniPlayerSnapshot>(
          MINI_PLAYER_SNAPSHOT_EVENT,
          (event) => {
            setSnapshot(event.payload);
          },
        );
        if (disposed) {
          release();
          return;
        }
        unlisten = release;
      } catch (error) {
        console.error("Could not listen for mini player snapshots", error);
        return;
      }

      if (!isTauriRuntime()) return;
      announce();
      heartbeat = window.setInterval(announce, 3_000);

      try {
        const { getCurrentWebviewWindow } =
          await import("@tauri-apps/api/webviewWindow");
        if (!disposed)
          setPinned(await getCurrentWebviewWindow().isAlwaysOnTop());
      } catch {
        // The window is created pinned by default; keep that state.
      }
    };
    void setup();

    return () => {
      disposed = true;
      if (heartbeat !== undefined) window.clearInterval(heartbeat);
      unlisten?.();
      if (isTauriRuntime()) {
        void emit(MINI_PLAYER_CLOSED_EVENT).catch(() => {});
      }
      delete document.documentElement.dataset.windowMode;
    };
  }, []);

  useEffect(() => {
    const target = rootRef.current;
    if (!target) return;

    const update = (width: number, height: number) => {
      setLayoutWidth(width);
      setLayout(resolveMiniPlayerLayout(width, height));
    };
    const rect = target.getBoundingClientRect();
    update(rect.width, rect.height);

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) update(entry.contentRect.width, entry.contentRect.height);
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, []);

  const track = snapshot?.track ?? null;
  const hasTrack = Boolean(track);
  const isPlaying = snapshot?.playing ?? false;
  const duration = Math.max(0, snapshot?.duration ?? 0);
  const shownPosition = Math.max(
    0,
    Math.min(scrub ?? snapshot?.position ?? 0, duration || 0),
  );
  const remaining = Math.max(0, duration - shownPosition);
  const progress = duration > 0 ? (shownPosition / duration) * 100 : 0;
  const showTimeLabels = layout !== "strip";
  const showFavorite = layout !== "strip" || layoutWidth >= 520;
  const visualizerMode = snapshot?.visualizerMode ?? "off";
  const nextVisualizerMode = nextMiniPlayerVisualizerMode(visualizerMode);

  useEffect(() => {
    if (scrubReleaseRef.current !== null) {
      window.clearTimeout(scrubReleaseRef.current);
      scrubReleaseRef.current = null;
    }
    setScrub(null);
  }, [track?.path, duration]);

  useEffect(
    () => () => {
      if (scrubReleaseRef.current !== null) {
        window.clearTimeout(scrubReleaseRef.current);
      }
    },
    [],
  );

  const commitSeek = useCallback(
    (value: number) => {
      if (duration <= 0) return;
      const target = Math.max(0, Math.min(value, duration));
      setScrub(target);
      sendCommand({ type: "seek", position: target });
      if (scrubReleaseRef.current !== null) {
        window.clearTimeout(scrubReleaseRef.current);
      }
      scrubReleaseRef.current = window.setTimeout(() => {
        scrubReleaseRef.current = null;
        setScrub(null);
      }, 450);
    },
    [duration],
  );

  const closeWindow = async () => {
    if (!isTauriRuntime()) {
      window.close();
      return;
    }
    try {
      await emit(MINI_PLAYER_CLOSED_EVENT);
      const { getCurrentWebviewWindow } =
        await import("@tauri-apps/api/webviewWindow");
      await getCurrentWebviewWindow().close();
    } catch {
      window.close();
    }
  };

  const togglePin = async () => {
    const next = !pinned;
    setPinned(next);
    if (!isTauriRuntime()) return;
    try {
      const { getCurrentWebviewWindow } =
        await import("@tauri-apps/api/webviewWindow");
      await getCurrentWebviewWindow().setAlwaysOnTop(next);
    } catch (error) {
      setPinned(!next);
      console.error("Could not change mini player pin state", error);
    }
  };

  const theme = visualizerTheme();
  const accent = snapshot?.accent?.trim() || theme.accent;
  const accentRgb = snapshot?.accentRgb?.trim() || theme.accentRgb.join(", ");

  return (
    <div
      ref={rootRef}
      className={`mini-player-root mini-player-mode-${layout}`}
      data-tauri-drag-region="deep"
      style={
        {
          "--mini-accent": accent,
          "--mini-accent-rgb": accentRgb,
          "--mini-accent-hover": "var(--accent-hover)",
        } as CSSProperties
      }
    >
      <div className="mini-player-backdrop" aria-hidden="true">
        <div className="mini-player-backdrop-layer mini-player-backdrop-layer-current">
          {track?.artUrl ? (
            <img
              className="mini-player-backdrop-image"
              src={track.artUrl}
              alt=""
            />
          ) : (
            <div className="mini-player-backdrop-fallback" />
          )}
        </div>
        {visualizerMode !== "off" && (
          <MiniPlayerBackdropVisualizer
            mode={visualizerMode}
            lineColor={accent}
            isIdle={!hasTrack || !isPlaying}
          />
        )}
        <div className="mini-player-backdrop-colorwash" />
        <div className="mini-player-backdrop-scrim" />
      </div>

      <div className="mini-player-chrome">
        <header className="mini-player-header" data-tauri-drag-region>
          <div className="mini-player-drag" data-tauri-drag-region>
            <span className="mini-player-brand" data-tauri-drag-region>
              TAstra Mini
            </span>
          </div>
          <div className="mini-player-header-controls">
            <button
              type="button"
              className={`mini-header-btn${pinned ? " active" : ""}`}
              onClick={() => void togglePin()}
              title={pinned ? "Unpin mini player" : "Pin mini player"}
              aria-label={pinned ? "Unpin mini player" : "Pin mini player"}
              aria-pressed={pinned}
            >
              {pinned ? <Pin size={13} /> : <PinOff size={13} />}
            </button>
            <button
              type="button"
              className={`mini-header-btn${visualizerMode !== "off" ? " active" : ""}`}
              onClick={() => sendCommand({ type: "cycleVisualizer" })}
              title={`Mini visualizer: ${MINI_PLAYER_VISUALIZER_LABELS[visualizerMode]}. Switch to ${MINI_PLAYER_VISUALIZER_LABELS[nextVisualizerMode]}`}
              aria-label={`Mini visualizer: ${MINI_PLAYER_VISUALIZER_LABELS[visualizerMode]}. Switch to ${MINI_PLAYER_VISUALIZER_LABELS[nextVisualizerMode]}`}
            >
              {visualizerIcon(visualizerMode)}
            </button>
            <button
              type="button"
              className="mini-header-btn"
              onClick={() => void closeWindow()}
              title="Close mini player"
              aria-label="Close mini player"
            >
              <X size={13} />
            </button>
          </div>
        </header>
      </div>

      <div className="mini-player-shell">
        <main className="mini-player-body">
          <div className="mini-player-art-panel">
            <div className="mini-player-artwork">
              {track?.artUrl ? (
                <img src={track.artUrl} alt="" />
              ) : (
                <div className="mini-player-artwork-placeholder">
                  <AudioLines size={22} />
                </div>
              )}
            </div>
          </div>

          <div className="mini-player-main">
            <div className="mini-player-meta">
              <div
                className="mini-player-title"
                title={track?.title ?? "No track playing"}
              >
                {track?.title ?? "No track playing"}
              </div>
              <div className="mini-player-secondary-line">
                {track
                  ? trackContext(track.artist, track.album)
                  : "Choose a track in TAstra"}
              </div>
            </div>

            <div className="mini-player-controls">
              <button
                type="button"
                className="mini-control-btn"
                onClick={() => sendCommand({ type: "previous" })}
                disabled={!snapshot?.canPrevious}
                aria-label="Previous track"
                title="Previous track"
              >
                <SkipBack size={15} />
              </button>
              <button
                type="button"
                className="mini-control-btn mini-control-btn-play"
                onClick={() => sendCommand({ type: "togglePlay" })}
                disabled={!hasTrack}
                aria-label={isPlaying ? "Pause" : "Play"}
                title={isPlaying ? "Pause" : "Play"}
              >
                {isPlaying ? (
                  <Pause size={15} fill="currentColor" />
                ) : (
                  <Play size={15} fill="currentColor" />
                )}
              </button>
              <button
                type="button"
                className="mini-control-btn"
                onClick={() => sendCommand({ type: "next" })}
                disabled={!snapshot?.canNext}
                aria-label="Next track"
                title="Next track"
              >
                <SkipForward size={15} />
              </button>
              {showFavorite && (
                <button
                  type="button"
                  className={`mini-favorite-btn${track?.favorite ? " active" : ""}`}
                  onClick={() => sendCommand({ type: "toggleFavorite" })}
                  disabled={!track}
                  aria-label={
                    track?.favorite
                      ? "Remove from favorites"
                      : "Add to favorites"
                  }
                  title={
                    track?.favorite
                      ? "Remove from favorites"
                      : "Add to favorites"
                  }
                  aria-pressed={Boolean(track?.favorite)}
                >
                  <Heart
                    size={15}
                    fill={track?.favorite ? "currentColor" : "none"}
                  />
                </button>
              )}
            </div>

            <div className="mini-player-seek-wrap">
              {showTimeLabels && (
                <div className="mini-player-time-row">
                  <span>{formatTime(shownPosition)}</span>
                  <button
                    type="button"
                    className="mini-player-time-toggle"
                    onClick={() =>
                      setTimeMode((mode) =>
                        mode === "remaining" ? "duration" : "remaining",
                      )
                    }
                    aria-label={
                      timeMode === "remaining"
                        ? "Show total duration"
                        : "Show remaining time"
                    }
                    title={
                      timeMode === "remaining"
                        ? "Show total duration"
                        : "Show remaining time"
                    }
                  >
                    {timeMode === "remaining"
                      ? `-${formatTime(remaining)}`
                      : formatTime(duration)}
                  </button>
                </div>
              )}
              <input
                className="mini-player-seek"
                style={
                  {
                    "--seek-progress": `${Math.max(0, Math.min(100, progress))}%`,
                  } as CSSProperties
                }
                type="range"
                min={0}
                max={duration > 0 ? duration : 1}
                step={0.01}
                value={duration > 0 ? shownPosition : 0}
                onChange={(event) => setScrub(Number(event.target.value))}
                onPointerUp={(event) =>
                  commitSeek(Number(event.currentTarget.value))
                }
                onPointerCancel={() => setScrub(null)}
                onKeyUp={(event) => {
                  if (
                    ["ArrowLeft", "ArrowRight", "Home", "End"].includes(
                      event.key,
                    )
                  ) {
                    commitSeek(Number(event.currentTarget.value));
                  }
                }}
                onBlur={(event) =>
                  commitSeek(Number(event.currentTarget.value))
                }
                disabled={!hasTrack || duration <= 0}
                aria-label="Playback position"
              />
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
