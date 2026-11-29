'use client';

import { useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { useAudioStore } from '@/stores/useAudioStore';
import {
  normalizeRepeatMode,
  type MediaCommand,
  type MediaContext,
  type MediaQueueEntry,
} from '@/types/audio';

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
    title: track.title || '',
    artist: track.artist || '',
    album: track.album || '',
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
    context.shuffle ? '1' : '0',
    context.repeat,
    queue.map((track) => `${track.id}:${track.path}:${track.title}:${track.artist}:${track.album}:${track.duration_sec}`).join('|'),
  ].join('~');
  return { context, signature };
}

async function playPath(path: string): Promise<void> {
  await invoke('audio_play_track', { path, startPos: 0 });
  useAudioStore.getState().setPlaying(true);
}

async function playOrResume(): Promise<void> {
  const audio = useAudioStore.getState();
  const track = audio.state.track;
  if (!track) return;
  const canResume = audio.state.position > 0.1
    && (audio.state.duration <= 0 || audio.state.position < audio.state.duration - 0.25);
  if (canResume) {
    await invoke('audio_resume');
    useAudioStore.getState().setPlaying(true);
    return;
  }
  await playPath(track.path);
}

function numberValue(value: MediaCommand['value']): number | null {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

async function handleCommand(command: MediaCommand): Promise<void> {
  const audio = useAudioStore.getState();
  switch (command.action) {
    case 'play':
      await playOrResume();
      break;
    case 'pause':
      await invoke('audio_pause');
      useAudioStore.getState().setPlaying(false);
      break;
    case 'toggle':
      if (audio.state.playing) {
        await invoke('audio_pause');
        useAudioStore.getState().setPlaying(false);
      } else {
        await playOrResume();
      }
      break;
    case 'stop':
      await invoke('audio_pause');
      useAudioStore.getState().setPlaying(false);
      useAudioStore.getState().setPosition(0);
      break;
    case 'next': {
      const next = audio.nextTrack();
      if (next) await playPath(next.path);
      break;
    }
    case 'previous': {
      const previous = audio.previousTrack();
      if (previous) await playPath(previous.path);
      break;
    }
    case 'seek': {
      const position = numberValue(command.value);
      if (position !== null) await invoke('audio_seek', { position: Math.max(0, position) });
      break;
    }
    case 'seek_by': {
      const delta = numberValue(command.value);
      if (delta !== null) {
        const position = Math.max(0, audio.state.position + delta);
        await invoke('audio_seek', { position });
      }
      break;
    }
    case 'volume': {
      const volume = numberValue(command.value);
      if (volume !== null && useAudioStore.getState().outputMode !== 'bitperfect') {
        const clamped = Math.min(1, Math.max(0, volume));
        await invoke('audio_set_volume', { volume: clamped });
        useAudioStore.getState().setVolume(clamped);
      }
      break;
    }
    case 'shuffle':
      audio.setShuffle(Boolean(command.value));
      break;
    case 'repeat':
      if (typeof command.value === 'string') {
        audio.setRepeat(normalizeRepeatMode(command.value));
      }
      break;
    case 'goto': {
      if (typeof command.value !== 'string') break;
      const index = audio.queue.findIndex((track, i) => mediaTrackId(track.path, i) === command.value);
      if (index < 0) break;
      const selected = audio.setCurrentIndex(index);
      if (selected) await playPath(selected.path);
      break;
    }
    case 'raise':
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
    let lastSignature = '';

    const publish = () => {
      const { context, signature } = buildContext();
      if (signature === lastSignature) return;
      lastSignature = signature;
      void invoke('media_update_context', { context }).catch((error: unknown) => {
        if (!cancelled) console.error('Could not publish media queue context', error);
      });
    };

    publish();
    const unsubscribe = useAudioStore.subscribe(publish);

    let unlisten: (() => void) | undefined;
    void listen<MediaCommand>('media:command', (event) => {
      void handleCommand(event.payload).catch((error: unknown) => {
        console.error('Could not handle media command', event.payload.action, error);
      });
    }).then((release) => {
      if (cancelled) release();
      else unlisten = release;
    }).catch((error: unknown) => {
      console.error('Could not listen for media commands', error);
    });

    void invoke<{ attached: boolean; error: string | null }>('media_status')
      .then((status) => {
        if (!cancelled && !status.attached) {
          console.warn('System media controls are unavailable', status.error ?? 'unknown reason');
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) console.error('Could not read media control status', error);
      });

    return () => {
      cancelled = true;
      unsubscribe();
      unlisten?.();
    };
  }, []);
}
