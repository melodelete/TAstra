import { invoke } from "@tauri-apps/api/core";
import { useAudioStore } from "@/stores/useAudioStore";

export async function playTrackPath(path: string): Promise<void> {
  await invoke("audio_play_track", { path, startPos: 0 });
  useAudioStore.getState().setPlaying(true);
}

export async function playOrResumePlayback(): Promise<void> {
  const audio = useAudioStore.getState();
  const track = audio.state.track;
  if (!track) return;

  const canResume =
    audio.state.position > 0.1 &&
    (audio.state.duration <= 0 ||
      audio.state.position < audio.state.duration - 0.25);
  if (canResume) {
    await invoke("audio_resume");
    useAudioStore.getState().setPlaying(true);
    return;
  }

  await playTrackPath(track.path);
}

export async function pausePlayback(): Promise<void> {
  await invoke("audio_pause");
  useAudioStore.getState().setPlaying(false);
}

export async function togglePlayback(): Promise<void> {
  if (useAudioStore.getState().state.playing) {
    await pausePlayback();
  } else {
    await playOrResumePlayback();
  }
}

export async function stopPlayback(): Promise<void> {
  await pausePlayback();
  useAudioStore.getState().setPosition(0);
}

export async function seekPlayback(position: number): Promise<void> {
  await invoke("audio_seek", { position: Math.max(0, position) });
}

export async function setPlaybackVolume(volume: number): Promise<void> {
  if (useAudioStore.getState().outputMode === "bitperfect") return;
  const clamped = Math.min(1, Math.max(0, volume));
  await invoke("audio_set_volume", { volume: clamped });
  useAudioStore.getState().setVolume(clamped);
}

export async function playNextQueueTrack(): Promise<void> {
  const next = useAudioStore.getState().nextTrack();
  if (next) await playTrackPath(next.path);
}

export async function playPreviousQueueTrack(): Promise<void> {
  const previous = useAudioStore.getState().previousTrack();
  if (previous) await playTrackPath(previous.path);
}
