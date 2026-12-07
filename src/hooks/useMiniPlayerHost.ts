import { useEffect, useRef } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { libraryTrack } from "@/lib/api";
import { visualizerTheme } from "@/lib/visualizerTheme";
import {
  playNextQueueTrack,
  playPreviousQueueTrack,
  seekPlayback,
  togglePlayback,
} from "@/lib/playbackTransport";
import { useThemeStore } from "@/stores/themeStore";
import { useVisualizerStore } from "@/stores/visualizerStore";
import { useAudioStore } from "@/stores/useAudioStore";
import { useStore } from "@/store";
import {
  MINI_PLAYER_CLOSED_EVENT,
  MINI_PLAYER_COMMAND_EVENT,
  MINI_PLAYER_READY_EVENT,
  MINI_PLAYER_SNAPSHOT_EVENT,
  nextMiniPlayerVisualizerMode,
  type MiniPlayerCommand,
  type MiniPlayerSnapshot,
} from "@/types/miniPlayer";

const MINI_PLAYER_READY_TIMEOUT_MS = 8_000;

interface FavoriteMeta {
  path: string | null;
  trackId: number | null;
  favorite: boolean;
}

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function buildSnapshot(favorite: FavoriteMeta): MiniPlayerSnapshot {
  const audio = useAudioStore.getState();
  const track = audio.state.track;
  const queueEntry =
    audio.currentIndex >= 0 ? audio.queue[audio.currentIndex] : null;
  const visibleQueueEntry =
    queueEntry?.path === track?.path ? queueEntry : null;
  const path = track?.path ?? null;
  const duration =
    audio.state.duration > 0
      ? audio.state.duration
      : visibleQueueEntry?.duration || track?.duration || 0;
  const queueLength = audio.queue.length;
  const canPrevious =
    queueLength > 0 &&
    audio.currentIndex >= 0 &&
    (audio.state.position > 3 ||
      audio.currentIndex > 0 ||
      (audio.repeat === "all" && queueLength > 1));
  const canNext =
    queueLength > 0 &&
    audio.currentIndex >= 0 &&
    (audio.currentIndex < queueLength - 1 || audio.repeat === "all");
  const artUrl = path ? (useStore.getState().artCache[path] ?? null) : null;
  const theme = visualizerTheme();

  return {
    playing: audio.state.playing,
    position: audio.state.position,
    duration,
    track: track
      ? {
          path: track.path,
          title:
            track.title?.trim() ||
            visibleQueueEntry?.title?.trim() ||
            fileName(track.path),
          artist:
            track.artist?.trim() || visibleQueueEntry?.artist?.trim() || "",
          album: track.album?.trim() || visibleQueueEntry?.album?.trim() || "",
          artUrl,
          favorite: favorite.path === track.path ? favorite.favorite : false,
        }
      : null,
    canPrevious,
    canNext,
    visualizerMode: useVisualizerStore.getState().miniVisualizer,
    accent: useThemeStore.getState().accent,
    accentRgb: theme.accentRgb.join(", "),
  };
}

async function handleCommand(
  command: MiniPlayerCommand,
  favorite: FavoriteMeta,
): Promise<void> {
  const audio = useAudioStore.getState();
  const library = useStore.getState();

  switch (command.type) {
    case "togglePlay":
      await togglePlayback();
      break;
    case "next":
      await playNextQueueTrack();
      break;
    case "previous":
      await playPreviousQueueTrack();
      break;
    case "seek":
      await seekPlayback(command.position);
      break;
    case "toggleFavorite": {
      const track = audio.state.track;
      if (!track || favorite.path !== track.path || favorite.trackId === null)
        return;
      await library.setTrackFavorite(favorite.trackId, !favorite.favorite);
      break;
    }
    case "cycleVisualizer": {
      const visualizer = useVisualizerStore.getState();
      visualizer.setMiniVisualizer(
        nextMiniPlayerVisualizerMode(visualizer.miniVisualizer),
      );
      break;
    }
    default:
      break;
  }
}

/**
 * Runs only in the main window. The mini window receives snapshots and sends
 * commands here so queue state and playback handlers never exist twice.
 */
export function useMiniPlayerHost(): void {
  const favoriteRef = useRef<FavoriteMeta>({
    path: null,
    trackId: null,
    favorite: false,
  });
  const publishRef = useRef<() => void>(() => {});
  const artAttemptRef = useRef<string | null>(null);
  const trackPath = useAudioStore((state) => state.state.track?.path ?? null);
  const trackPreferences = useStore((state) => state.trackPreferences);

  useEffect(() => {
    let cancelled = false;
    if (!trackPath) {
      favoriteRef.current = { path: null, trackId: null, favorite: false };
      publishRef.current();
      return;
    }

    void libraryTrack(trackPath)
      .then((track) => {
        if (cancelled) return;
        favoriteRef.current = {
          path: trackPath,
          trackId: track?.id ?? null,
          favorite: track
            ? (useStore.getState().trackPreferences[track.id]?.favorite ??
              false)
            : false,
        };
        publishRef.current();
      })
      .catch((error: unknown) => {
        console.error("Could not load mini player track metadata", error);
      });

    return () => {
      cancelled = true;
    };
  }, [trackPath, trackPreferences]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let lastSnapshot = "";
    let miniActive = false;
    let lastReadyAt = 0;
    let unlistenCommand: (() => void) | undefined;
    let unlistenReady: (() => void) | undefined;
    let unlistenClosed: (() => void) | undefined;

    const publish = (force = false) => {
      if (!miniActive) return;
      if (Date.now() - lastReadyAt > MINI_PLAYER_READY_TIMEOUT_MS) {
        miniActive = false;
        return;
      }

      const snapshot = buildSnapshot(favoriteRef.current);
      const serialized = JSON.stringify(snapshot);
      if (!force && serialized === lastSnapshot) return;
      lastSnapshot = serialized;

      const trackPathNow = snapshot.track?.path ?? null;
      if (
        trackPathNow &&
        !snapshot.track?.artUrl &&
        artAttemptRef.current !== trackPathNow
      ) {
        artAttemptRef.current = trackPathNow;
        void useStore
          .getState()
          .preloadTrackArt(trackPathNow)
          .catch((error: unknown) =>
            console.error("Could not load mini player artwork", error),
          );
      }

      void emit(MINI_PLAYER_SNAPSHOT_EVENT, snapshot).catch((error: unknown) =>
        console.error("Could not publish mini player snapshot", error),
      );
    };
    publishRef.current = () => publish();

    const unsubscribeAudio = useAudioStore.subscribe(() => publish());
    const unsubscribeLibrary = useStore.subscribe((state, previous) => {
      if (state.artCache !== previous.artCache) publish();
    });
    const unsubscribeVisualizer = useVisualizerStore.subscribe(() => publish());
    const unsubscribeTheme = useThemeStore.subscribe((state, previous) => {
      if (state.accent !== previous.accent) publish();
    });

    void listen<MiniPlayerCommand>(MINI_PLAYER_COMMAND_EVENT, (event) => {
      void handleCommand(event.payload, favoriteRef.current).catch(
        (error: unknown) => {
          console.error(
            "Could not handle mini player command",
            event.payload.type,
            error,
          );
        },
      );
    })
      .then((release) => {
        if (disposed) release();
        else unlistenCommand = release;
      })
      .catch((error: unknown) => {
        console.error("Could not listen for mini player commands", error);
      });

    void listen(MINI_PLAYER_READY_EVENT, () => {
      miniActive = true;
      lastReadyAt = Date.now();
      publish(true);
    })
      .then((release) => {
        if (disposed) release();
        else unlistenReady = release;
      })
      .catch((error: unknown) => {
        console.error("Could not listen for mini player readiness", error);
      });

    void listen(MINI_PLAYER_CLOSED_EVENT, () => {
      miniActive = false;
      lastSnapshot = "";
    })
      .then((release) => {
        if (disposed) release();
        else unlistenClosed = release;
      })
      .catch((error: unknown) => {
        console.error("Could not listen for mini player close", error);
      });

    return () => {
      disposed = true;
      publishRef.current = () => {};
      unsubscribeAudio();
      unsubscribeLibrary();
      unsubscribeVisualizer();
      unsubscribeTheme();
      unlistenCommand?.();
      unlistenReady?.();
      unlistenClosed?.();
    };
  }, []);
}
