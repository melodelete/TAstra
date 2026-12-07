"use client";

import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useAudioStore } from "@/stores/useAudioStore";

function isTextEntry(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return ["INPUT", "TEXTAREA", "SELECT", "BUTTON", "A"].includes(
    target.tagName,
  );
}

/// Default playback keybindings. Fullscreen keeps its own L/Esc handling.
export function usePlaybackShortcuts(): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        isTextEntry(event.target)
      )
        return;

      const audio = useAudioStore.getState();
      const key = event.key;
      const lower = key.toLowerCase();
      const track = audio.state.track;
      const play = async (path: string) => {
        await invoke("audio_play_track", { path, startPos: 0 });
        useAudioStore.getState().setPlaying(true);
      };

      switch (key) {
        case " ":
          event.preventDefault();
          if (audio.state.playing) {
            void invoke("audio_pause").then(() =>
              useAudioStore.getState().setPlaying(false),
            );
          } else if (track) {
            const canResume =
              audio.state.position > 0.1 &&
              (audio.state.duration <= 0 ||
                audio.state.position < audio.state.duration - 0.25);
            if (canResume) {
              void invoke("audio_resume").then(() =>
                useAudioStore.getState().setPlaying(true),
              );
            } else {
              void play(track.path);
            }
          }
          return;
        case "ArrowLeft":
          event.preventDefault();
          if (event.shiftKey) {
            const previous = audio.previousTrack();
            if (previous) void play(previous.path);
          } else {
            const position = Math.max(0, audio.state.position - 5);
            audio.setPosition(position);
            void invoke("audio_seek", { position });
          }
          return;
        case "ArrowRight":
          event.preventDefault();
          if (event.shiftKey) {
            const next = audio.nextTrack();
            if (next) void play(next.path);
          } else {
            const position = audio.state.position + 5;
            audio.setPosition(position);
            void invoke("audio_seek", { position });
          }
          return;
        case "ArrowDown": {
          event.preventDefault();
          if (audio.outputMode === "bitperfect") return;
          const volume = Math.max(0, audio.state.volume - 0.05);
          audio.setVolume(volume);
          void invoke("audio_set_volume", { volume });
          return;
        }
        case "ArrowUp": {
          event.preventDefault();
          if (audio.outputMode === "bitperfect") return;
          const volume = Math.min(1, audio.state.volume + 0.05);
          audio.setVolume(volume);
          void invoke("audio_set_volume", { volume });
          return;
        }
        default:
          break;
      }

      if (event.shiftKey) return;
      switch (lower) {
        case "p": {
          const previous = audio.previousTrack();
          if (previous) void play(previous.path);
          break;
        }
        case "n": {
          const next = audio.nextTrack();
          if (next) void play(next.path);
          break;
        }
        case "m":
          if (audio.outputMode !== "bitperfect") {
            const volume = audio.state.volume > 0 ? 0 : 1;
            audio.setVolume(volume);
            void invoke("audio_set_volume", { volume });
          }
          break;
        case "s":
          audio.toggleShuffle();
          break;
        case "r":
          audio.cycleRepeat();
          break;
        default:
          break;
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
