import { useEffect } from "react";

import {
  libraryCheckpointListeningSession,
  libraryRecordListenedSeconds,
  libraryRecordTrackPlay,
  libraryTrack,
  type ListeningSessionCheckpoint,
} from "@/lib/api";
import { useAudioStore } from "@/stores/useAudioStore";
import { useStore } from "@/store";

const trackIdCache = new Map<string, number>();
const CHECKPOINT_INTERVAL_MS = 10_000;

interface ListeningSession {
  key: string;
  segmentKey: string;
  path: string;
  title: string | null;
  artist: string | null;
  album: string | null;
  durationSeconds: number | null;
  generation: number;
  startedAt: number;
  segmentStartedAt: number | null;
  listenedSeconds: number;
  eligible: boolean;
}

let activeSession: ListeningSession | null = null;
let historyGeneration = 1;
let lastPosition: { path: string; position: number } | null = null;

function randomKey(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

async function resolveLibraryTrackId(path: string): Promise<number | null> {
  const cached = trackIdCache.get(path);
  if (cached !== undefined) return cached;

  const track = await libraryTrack(path);
  const id = track?.id ?? null;
  if (id !== null) trackIdCache.set(path, id);
  return id;
}

/** Kept for callers that explicitly want to record a compact play. */
export async function recordTrackPlayByPath(path: string): Promise<void> {
  if (!path) return;
  const trackId = await resolveLibraryTrackId(path);
  if (trackId === null) return;
  await libraryRecordTrackPlay(trackId);
  await useStore.getState().loadRecentTracks(10);
}

export async function recordListenedSecondsByPath(
  path: string,
  seconds: number,
): Promise<void> {
  if (!path || !Number.isFinite(seconds)) return;
  const trackId = await resolveLibraryTrackId(path);
  if (trackId === null) return;
  await libraryRecordListenedSeconds(
    trackId,
    Math.min(60, Math.max(0, seconds)),
  );
}

async function sendCheckpoint(
  finalizeSegment: boolean,
  finalizeSession: boolean,
  completedNaturally: boolean,
): Promise<void> {
  const session = activeSession;
  if (!session) return;
  // Clear immediately so a new track cannot finalize the same session twice.
  if (finalizeSession && activeSession?.key === session.key)
    activeSession = null;

  const observedAt = Date.now();
  const segmentSeconds =
    session.segmentStartedAt === null
      ? 0
      : Math.max(0, (observedAt - session.segmentStartedAt) / 1000);
  const payload: ListeningSessionCheckpoint = {
    generation: session.generation,
    session_key: session.key,
    segment_key: session.segmentKey,
    track_path: session.path,
    track_title: session.title,
    track_artist: session.artist,
    track_album: session.album,
    session_started_at: session.startedAt,
    segment_started_at: session.segmentStartedAt ?? observedAt,
    observed_at: observedAt,
    session_listened_seconds: session.listenedSeconds,
    segment_listened_seconds: segmentSeconds,
    track_duration_seconds: session.durationSeconds,
    qualification_eligible: session.eligible,
    finalize_segment: finalizeSegment,
    finalize_session: finalizeSession,
    completed_naturally: completedNaturally,
  };

  try {
    const result = await libraryCheckpointListeningSession(payload);
    if (result.generation !== session.generation) {
      activeSession = null;
      void useStore
        .getState()
        .loadListeningHistoryStatus()
        .catch(() => undefined);
      return;
    }
    window.dispatchEvent(new CustomEvent("astra:listening-history-checkpoint"));
    if (result.qualified_now) {
      session.eligible = false;
      void useStore
        .getState()
        .loadRecentTracks(10)
        .catch(() => undefined);
      void useStore
        .getState()
        .loadListeningStats()
        .catch(() => undefined);
    }
  } catch (error) {
    console.error("Could not checkpoint listening session", error);
    void useStore
      .getState()
      .loadListeningHistoryStatus()
      .catch(() => undefined);
    activeSession = null;
  }

  if (finalizeSession) {
    if (activeSession?.key === session.key) activeSession = null;
  } else if (finalizeSegment && activeSession?.key === session.key) {
    activeSession.segmentStartedAt = null;
    activeSession.segmentKey = randomKey();
  }
}

/** Called by the audio TrackEnded event before the next track starts. */
export async function finalizeListeningSession(
  completedNaturally: boolean,
): Promise<void> {
  if (!activeSession) return;
  await sendCheckpoint(true, true, completedNaturally);
}

export function useListeningHistory(): void {
  const trackPath = useAudioStore((state) => state.state.track?.path ?? null);
  const playing = useAudioStore((state) => state.state.playing);
  const position = useAudioStore((state) => state.state.position);
  const duration = useAudioStore((state) => state.state.duration);

  useEffect(() => {
    void useStore
      .getState()
      .loadListeningHistoryStatus()
      .then((status) => {
        historyGeneration = status.generation;
        if (activeSession && activeSession.generation !== status.generation)
          activeSession = null;
      })
      .catch((error: unknown) =>
        console.error("Could not load listening history status", error),
      );
  }, []);

  // Seeking near the end or backward invalidates qualification for this session.
  useEffect(() => {
    if (!trackPath || !activeSession || activeSession.path !== trackPath) {
      lastPosition = trackPath ? { path: trackPath, position } : null;
      return;
    }
    const previous = lastPosition;
    lastPosition = { path: trackPath, position };
    if (!previous || previous.path !== trackPath) return;
    // Normal progress advances by ~0.1s. Anything larger is a seek, which
    // invalidates qualification for the current session.
    if (position < previous.position - 1 || position > previous.position + 2) {
      activeSession.eligible = false;
    }
  }, [position, trackPath, duration]);

  useEffect(() => {
    if (!trackPath) return;

    if (!playing) {
      // Pause was finalized by the previous effect cleanup; the session stays
      // alive so resuming continues the same qualified play.
      return;
    }

    const store = useAudioStore.getState();
    const track = store.state.track;
    if (!activeSession || activeSession.path !== trackPath) {
      if (activeSession) void finalizeListeningSession(false);
      activeSession = {
        key: randomKey(),
        segmentKey: randomKey(),
        path: trackPath,
        title: track?.title ?? null,
        artist: track?.artist ?? null,
        album: track?.album ?? null,
        durationSeconds: store.state.duration > 0 ? store.state.duration : null,
        generation: historyGeneration,
        startedAt: Date.now(),
        segmentStartedAt: Date.now(),
        listenedSeconds: 0,
        eligible: true,
      };
    } else if (activeSession.segmentStartedAt === null) {
      activeSession.segmentStartedAt = Date.now();
      activeSession.segmentKey = randomKey();
    }

    let lastTick = Date.now();
    let disposed = false;

    const flush = (finalizeSegment: boolean) => {
      const session = activeSession;
      if (disposed || !session || session.path !== trackPath) return;
      const now = Date.now();
      const elapsed = (now - lastTick) / 1000;
      lastTick = now;
      if (elapsed > 0 && elapsed < 60) session.listenedSeconds += elapsed;
      void sendCheckpoint(finalizeSegment, false, false);
    };

    const timer = window.setInterval(
      () => flush(false),
      CHECKPOINT_INTERVAL_MS,
    );
    const handleVisibility = () => {
      if (document.hidden) flush(true);
      else {
        lastTick = Date.now();
        if (activeSession) {
          activeSession.segmentStartedAt = Date.now();
          activeSession.segmentKey = randomKey();
        }
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      disposed = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", handleVisibility);
      const session = activeSession;
      const now = Date.now();
      const elapsed = (now - lastTick) / 1000;
      if (
        session &&
        session.path === trackPath &&
        elapsed > 0 &&
        elapsed < 60
      ) {
        session.listenedSeconds += elapsed;
      }
      const changedTrack = !!session && session.path !== trackPath;
      void sendCheckpoint(true, changedTrack, false);
    };
  }, [trackPath, playing]);

  useEffect(
    () => () => {
      void finalizeListeningSession(false);
    },
    [],
  );
}
