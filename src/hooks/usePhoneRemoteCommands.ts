import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useAudioStore } from "@/stores/useAudioStore";

interface PhoneRemoteCommand {
  action: string;
  value?: unknown;
}

async function execute(command: PhoneRemoteCommand) {
  const audio = useAudioStore.getState();
  const track = audio.state.track;
  const action = command.action;
  const value = Number(command.value);

  try {
    if (action === "toggle") {
      if (audio.state.playing) await invoke("audio_pause");
      else if (track) await invoke("audio_resume");
    } else if (action === "play") {
      if (track) await invoke("audio_resume");
    } else if (action === "pause") {
      await invoke("audio_pause");
    } else if (action === "next") {
      const next = audio.nextTrack();
      if (next)
        await invoke("audio_play_track", { path: next.path, startPos: 0 });
    } else if (action === "previous") {
      const previous = audio.previousTrack();
      if (previous)
        await invoke("audio_play_track", { path: previous.path, startPos: 0 });
    } else if (action === "seek" && Number.isFinite(value)) {
      await invoke("audio_seek", { position: Math.max(0, value) });
    } else if (
      action === "volume" &&
      Number.isFinite(value) &&
      audio.outputMode !== "bitperfect"
    ) {
      const volume = Math.max(0, Math.min(1, value));
      await invoke("audio_set_volume", { volume });
      audio.setVolume(volume);
    }
  } catch (error) {
    console.error("Phone remote command failed", error);
  }
}

export function usePhoneRemoteCommands() {
  useEffect(() => {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window))
      return;
    let disposed = false;
    const unlisten = listen<PhoneRemoteCommand>(
      "phone-remote:command",
      (event) => {
        if (!disposed) void execute(event.payload);
      },
    );
    return () => {
      disposed = true;
      void unlisten.then((off) => off());
    };
  }, []);
}
