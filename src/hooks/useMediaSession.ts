"use client";

import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useAudioStore } from "@/stores/useAudioStore";
import {
  pausePlayback,
  playNextQueueTrack,
  playOrResumePlayback,
  playPreviousQueueTrack,
  playTrackPath,
  seekPlayback,
  setPlaybackVolume,
  stopPlayback,
  togglePlayback,
} from "@/lib/playbackTransport";
import {
  normalizeRepeatMode,
  type MediaCommand,
  type MediaContext,
  type MediaQueueEntry,
} from "@/types/audio";

function mediaTrackId(path: string, index: number): string {
  let hash = 2166136261;
  for (let i = 0; i < path.length; i += 1) {
    hash ^= path.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `q${index}-${(hash >>> 0).toString(16)}`;
}

function buildContext(): { context: MediaContext; signature: string } {
  const audio = useAudioStore.getState();
  const queue: MediaQueueEntry[] = audio.queue.map((track, index) => ({
    id: mediaTrackId(track.path, index),
    path: track.path,
    title: track.title || "",
    artist: track.artist || "",
    album: track.album || "",
    duration_sec: track.duration || 0,
  }));
  const context: MediaContext = {
    queue,
    current_index: audio.currentIndex,
    shuffle: audio.shuffle,
    repeat: audio.repeat,
  };
  const signature = [
    context.current_index,
    context.shuffle ? "1" : "0",
    context.repeat,
    queue
      .map(
        (track) =>
          `${track.id}:${track.path}:${track.title}:${track.artist}:${track.album}:${track.duration_sec}`,
      )
      .join("|"),
  ].join("~");
  return { context, signature };
}

function numberValue(value: MediaCommand["value"]): number | null {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

async function handleCommand(command: MediaCommand): Promise<void> {
  const audio = useAudioStore.getState();
  switch (command.action) {
    case "play":
      await playOrResumePlayback();
      break;
    case "pause":
      await pausePlayback();
      break;
    case "toggle":
      await togglePlayback();
      break;
    case "stop":
      await stopPlayback();
      break;
    case "next":
      await playNextQueueTrack();
      break;
    case "previous":
      await playPreviousQueueTrack();
      break;
    case "seek": {
      const position = numberValue(command.value);
      if (position !== null) await seekPlayback(Math.max(0, position));
      break;
    }
    case "seek_by": {
      const delta = numberValue(command.value);
      if (delta !== null) {
        await seekPlayback(Math.max(0, audio.state.position + delta));
      }
      break;
    }
    case "volume": {
      const volume = numberValue(command.value);
      if (volume !== null) await setPlaybackVolume(volume);
      break;
    }
    case "shuffle":
      audio.setShuffle(Boolean(command.value));
      break;
    case "repeat":
      if (typeof command.value === "string") {
        audio.setRepeat(normalizeRepeatMode(command.value));
      }
      break;
    case "goto": {
      if (typeof command.value !== "string") break;
      const index = audio.queue.findIndex(
        (track, i) => mediaTrackId(track.path, i) === command.value,
      );
      if (index < 0) break;
      const selected = audio.setCurrentIndex(index);
      if (selected) await playTrackPath(selected.path);
      break;
    }
    case "raise":
      await getCurrentWindow().setFocus();
      break;
    default:
      break;
  }
}

/// Connect the native media surface to the existing playback/queue paths.
/// Mounted once from App so media keys never trigger duplicate skips.
export function useMediaSession(): void {
  useEffect(() => {
    let cancelled = false;
    let lastSignature = "";

    const publish = () => {
      const { context, signature } = buildContext();
      if (signature === lastSignature) return;
      lastSignature = signature;
      void invoke("media_update_context", { context }).catch(
        (error: unknown) => {
          if (!cancelled)
            console.error("Could not publish media queue context", error);
        },
      );
    };

    publish();
    const unsubscribe = useAudioStore.subscribe(publish);

    let unlisten: (() => void) | undefined;
    void listen<MediaCommand>("media:command", (event) => {
      void handleCommand(event.payload).catch((error: unknown) => {
        console.error(
          "Could not handle media command",
          event.payload.action,
          error,
        );
      });
    })
      .then((release) => {
        if (cancelled) release();
        else unlisten = release;
      })
      .catch((error: unknown) => {
        console.error("Could not listen for media commands", error);
      });

    void invoke<{ attached: boolean; error: string | null }>("media_status")
      .then((status) => {
        if (!cancelled && !status.attached) {
          console.warn(
            "System media controls are unavailable",
            status.error ?? "unknown reason",
          );
        }
      })
      .catch((error: unknown) => {
        if (!cancelled)
          console.error("Could not read media control status", error);
      });

    return () => {
      cancelled = true;
      unsubscribe();
      unlisten?.();
    };
  }, []);
}
