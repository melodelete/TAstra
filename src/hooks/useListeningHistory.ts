import { useEffect } from 'react';

import {
  libraryRecordListenedSeconds,
  libraryRecordTrackPlay,
  libraryTrack,
} from '@/lib/api';
import { useAudioStore } from '@/stores/useAudioStore';
import { useStore } from '@/store';

const trackIdCache = new Map<string, number>();

async function resolveLibraryTrackId(path: string): Promise<number | null> {
  const cached = trackIdCache.get(path);
  if (cached !== undefined) return cached;

  const track = await libraryTrack(path);
  const id = track?.id ?? null;
  if (id !== null) trackIdCache.set(path, id);
  return id;
}

export async function recordTrackPlayByPath(path: string): Promise<void> {
  if (!path) return;
  const trackId = await resolveLibraryTrackId(path);
  if (trackId === null) return;

  await libraryRecordTrackPlay(trackId);
  await useStore.getState().loadRecentTracks(10);
}

export async function recordListenedSecondsByPath(path: string, seconds: number): Promise<void> {
  if (!path || !Number.isFinite(seconds)) return;
  const trackId = await resolveLibraryTrackId(path);
  if (trackId === null) return;

  await libraryRecordListenedSeconds(trackId, Math.min(60, Math.max(0, seconds)));
}

export function useListeningHistory(): void {
  const trackPath = useAudioStore((state) => state.state.track?.path ?? null);
  const playing = useAudioStore((state) => state.state.playing);

  useEffect(() => {
    if (!playing || !trackPath) return;

    let startedAt = Date.now();
    let disposed = false;

    const flush = () => {
      if (disposed) return;
      const elapsed = (Date.now() - startedAt) / 1000;
      startedAt = Date.now();
      if (elapsed < 1) return;
      void recordListenedSecondsByPath(trackPath, elapsed).catch((error: unknown) =>
        console.error('Could not record listening time', error),
      );
    };

    const timer = window.setInterval(flush, 10_000);
    const handleVisibility = () => {
      if (document.hidden) flush();
      else startedAt = Date.now();
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
      flush();
      disposed = true;
    };
  }, [playing, trackPath]);
}
