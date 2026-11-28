'use client';

import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import {
  BookOpen,
  Headphones,
  Heart,
  Maximize2,
  Music2,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useAudioControls } from '@/hooks/useAudioEvents';
import { libraryTrack } from '@/lib/api';
import { useAudioStore } from '@/stores/useAudioStore';
import { useFullscreenStore } from '@/stores/useFullscreenStore';
import { useStore } from '@/store';

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

export function PlayerBar() {
  const state = useAudioStore((store) => store.state);
  const queue = useAudioStore((store) => store.queue);
  const currentIndex = useAudioStore((store) => store.currentIndex);
  const outputMode = useAudioStore((store) => store.outputMode);
  const shuffle = useAudioStore((store) => store.shuffle);
  const repeat = useAudioStore((store) => store.repeat);
  const nowPlayingSubtitle = useAudioStore((store) => store.nowPlayingSubtitle);
  const openFullscreen = useFullscreenStore((store) => store.setOpen);
  const devices = useAudioStore((store) => store.devices);
  const selectedDeviceId = useAudioStore((store) => store.selectedDeviceId);

  const artCache = useStore((store) => store.artCache);
  const fetchTrackArt = useStore((store) => store.fetchTrackArt);
  const trackPreferences = useStore((store) => store.trackPreferences);
  const setTrackFavorite = useStore((store) => store.setTrackFavorite);
  const fetchLyrics = useStore((store) => store.fetchLyrics);
  const lyricsOpen = useStore((store) => store.lyricsOpen);
  const toggleLyrics = useStore((store) => store.toggleLyrics);

  const {
    play,
    pause,
    resume,
    seek,
    setVolume: setVolumeLevel,
    nextTrack,
    previousTrack,
  } = useAudioControls();

  const [libraryMeta, setLibraryMeta] = useState<{
    id: number | null;
    title: string | null;
    album: string | null;
    duration: number | null;
  } | null>(null);
  const [scrubPosition, setScrubPosition] = useState<number | null>(null);
  const scrubPositionRef = useRef<number | null>(null);
  const scrubbingRef = useRef(false);
  const lastVolumeRef = useRef(state.volume || 1);
  const track = state.track;
  const trackPath = track?.path ?? null;
  const artUrl = trackPath ? artCache[trackPath] : undefined;
  const volumeBypassed = outputMode === 'bitperfect';
  const queueTrack = trackPath ? queue.find((item) => item.path === trackPath) ?? null : null;
  const duration = state.duration > 0
    ? state.duration
    : queueTrack?.duration || track?.duration || libraryMeta?.duration || 0;

  useEffect(() => {
    if (!trackPath || artUrl) return;
    void fetchTrackArt(trackPath).catch((error: unknown) =>
      console.error('Could not load now playing artwork', error),
    );
  }, [artUrl, fetchTrackArt, trackPath]);

  useEffect(() => {
    if (!trackPath) {
      setLibraryMeta(null);
      return;
    }

    let cancelled = false;
    setLibraryMeta(null);
    void libraryTrack(trackPath)
      .then((result) => {
        if (!cancelled && result) {
          setLibraryMeta({
            id: result.id,
            title: result.title,
            album: result.album,
            duration: result.duration_sec,
          });
        }
      })
      .catch((error: unknown) => console.error('Could not load now playing metadata', error));
    return () => { cancelled = true; };
  }, [trackPath]);

  // Keep local lyrics available for the current track so the panel opens instantly.
  useEffect(() => {
    if (!trackPath) {
      void fetchLyrics('');
      return;
    }
    void fetchLyrics(trackPath).catch((error: unknown) =>
      console.error('Could not load lyrics', error),
    );
  }, [fetchLyrics, trackPath]);

  useEffect(() => {
    setScrubPosition(null);
    scrubPositionRef.current = null;
    scrubbingRef.current = false;
  }, [trackPath]);

  useEffect(() => {
    if (state.volume > 0) lastVolumeRef.current = state.volume;
  }, [state.volume]);

  const handlePlayPause = useCallback(() => {
    if (state.playing) {
      void pause();
      return;
    }
    if (!track) return;

    const canResume = state.position > 0.1 &&
      (duration <= 0 || state.position < duration - 0.25);
    if (canResume) {
      void resume();
    } else {
      void play(track.path);
    }
  }, [duration, pause, play, resume, state.playing, state.position, track]);

  const handlePrevious = useCallback(() => {
    const previous = previousTrack();
    if (previous) void play(previous.path);
  }, [play, previousTrack]);

  const handleNext = useCallback(() => {
    const next = nextTrack();
    if (next) void play(next.path);
  }, [nextTrack, play]);

  const updateScrub = useCallback((value: number) => {
    scrubPositionRef.current = value;
    setScrubPosition(value);
  }, []);

  const commitSeek = useCallback((value?: number) => {
    const target = value ?? scrubPositionRef.current;
    scrubPositionRef.current = null;
    scrubbingRef.current = false;
    setScrubPosition(null);
    if (target === null || !Number.isFinite(target) || duration <= 0) return;
    void seek(Math.min(Math.max(target, 0), duration));
  }, [duration, seek]);

  const handleScrubChange = useCallback((value: number) => {
    updateScrub(value);
    if (!scrubbingRef.current) commitSeek(value);
  }, [commitSeek, updateScrub]);

  const handleVolume = useCallback((value: number) => {
    if (volumeBypassed) return;
    if (value > 0) lastVolumeRef.current = value;
    void setVolumeLevel(value);
  }, [setVolumeLevel, volumeBypassed]);

  const handleMute = useCallback(() => {
    if (volumeBypassed) return;
    void setVolumeLevel(state.volume > 0 ? 0 : lastVolumeRef.current);
  }, [setVolumeLevel, state.volume, volumeBypassed]);

  const libraryTrackId = libraryMeta?.id ?? null;
  const favorite = libraryTrackId !== null && (trackPreferences[libraryTrackId]?.favorite ?? false);

  const handleToggleFavorite = useCallback(() => {
    if (libraryTrackId === null) return;
    void setTrackFavorite(libraryTrackId, !favorite).catch((error: unknown) =>
      console.error('Could not update favorite', error),
    );
  }, [favorite, libraryTrackId, setTrackFavorite]);

  const displayTitle = track?.title?.trim()
    || queueTrack?.title?.trim()
    || libraryMeta?.title?.trim()
    || (trackPath ? fileName(trackPath) : 'Nothing playing');

  const deviceName = devices.find((device) => device.id === selectedDeviceId)?.name
    || devices.find((device) => device.isDefault)?.name
    || selectedDeviceId
    || 'System default output';

  let subtitle = 'Choose a track from your library';
  if (trackPath) {
    if (nowPlayingSubtitle === 'file') {
      subtitle = fileName(trackPath);
    } else if (nowPlayingSubtitle === 'device') {
      subtitle = deviceName;
    } else {
      subtitle = track?.album?.trim()
        || queueTrack?.album?.trim()
        || libraryMeta?.album?.trim()
        || 'Unknown album';
    }
  }

  const shownPosition = scrubPosition ?? state.position;
  const progress = duration > 0
    ? Math.min(100, Math.max(0, (shownPosition / duration) * 100))
    : 0;
  const volumePercent = Math.round(state.volume * 100);
  const formatLabel = track
    ? `${track.sampleRate / 1000}kHz / ${track.bitDepth}-bit / ${track.channels}ch`
    : '—';

  return (
    <footer className="player-dock" data-empty={track ? undefined : ''}>
      <div className="dock-track">
        <button
          type="button"
          className="dock-art-wrapper"
          onClick={() => openFullscreen(true)}
          aria-label="Open fullscreen player"
          title="Open fullscreen player"
        >
          {artUrl ? (
            <img className="dock-art" src={artUrl} alt="" loading="lazy" />
          ) : (
            <div className="dock-art-empty"><Music2 size={22} /></div>
          )}
          <span className="dock-art-expand" aria-hidden="true"><Maximize2 size={14} /></span>
        </button>
        <div className="dock-track-copy">
          <div className="dock-track-title" title={displayTitle}>{displayTitle}</div>
          <div className="dock-track-artist" title={subtitle}>{subtitle}</div>
        </div>
        <button
          type="button"
          className={`dock-favorite${favorite ? ' active' : ''}`}
          onClick={handleToggleFavorite}
          disabled={!track || libraryTrackId === null}
          aria-pressed={favorite}
          aria-label={favorite ? 'Remove from favorites' : 'Add to favorites'}
          title={libraryTrackId === null ? 'Track must be in your library' : favorite ? 'Remove from favorites' : 'Add to favorites'}
        >
          <Heart size={15} fill={favorite ? 'currentColor' : 'none'} />
        </button>
      </div>

      <div className="dock-controls">
        <div className="transport-controls">
          <button
            type="button"
            className="transport-btn transport-prev"
            onClick={handlePrevious}
            disabled={queue.length === 0 || (currentIndex <= 0 && repeat !== 'all')}
            aria-label="Previous track"
            title="Previous track"
          >
            <SkipBack size={18} />
          </button>
          <button
            type="button"
            className="transport-btn transport-play"
            onClick={handlePlayPause}
            disabled={!track}
            aria-label={state.playing ? 'Pause' : 'Play'}
            title={state.playing ? 'Pause' : 'Play'}
          >
            {state.playing ? <Pause size={20} /> : <Play size={20} className="play-icon" />}
          </button>
          <button
            type="button"
            className="transport-btn transport-next"
            onClick={handleNext}
            disabled={queue.length === 0 || (currentIndex >= queue.length - 1 && !shuffle && repeat === 'none')}
            aria-label="Next track"
            title="Next track"
          >
            <SkipForward size={18} />
          </button>
        </div>

        <div className="dock-seek">
          <span className="time-display">{formatTime(shownPosition)}</span>
          <div
            className="seek-wrapper"
            style={{ '--seek-progress': `${progress}%` } as CSSProperties}
          >
            <input
              type="range"
              min={0}
              max={duration || 0}
              step={0.1}
              value={Math.min(shownPosition, duration || 0)}
              onChange={(event) => handleScrubChange(Number(event.currentTarget.value))}
              onPointerDown={() => { scrubbingRef.current = true; }}
              onPointerUp={(event) => commitSeek(Number(event.currentTarget.value))}
              onPointerCancel={(event) => commitSeek(Number(event.currentTarget.value))}
              onMouseUp={(event) => commitSeek(Number(event.currentTarget.value))}
              onTouchEnd={(event) => commitSeek(Number(event.currentTarget.value))}
              onBlur={(event) => commitSeek(Number(event.currentTarget.value))}
              disabled={!track || duration <= 0}
              aria-label="Playback position"
            />
            <span className="seek-preview" aria-hidden="true" />
          </div>
          <span className="time-display">{formatTime(duration)}</span>
        </div>
      </div>

      <nav className="dock-tools" aria-label="Player tools">
        <div className="dock-volume">
          <button
            type="button"
            className="volume-btn"
            onClick={handleMute}
            disabled={volumeBypassed}
            aria-label={volumeBypassed
              ? 'Volume unavailable in bit-perfect mode'
              : state.volume > 0 ? 'Mute' : 'Unmute'}
            title={volumeBypassed ? 'Bit-perfect mode bypasses app volume' : undefined}
          >
            {state.volume === 0 ? <VolumeX size={17} /> : <Volume2 size={17} />}
          </button>
          <div
            className="volume-track"
            style={{ '--seek-progress': `${volumePercent}%` } as CSSProperties}
          >
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={state.volume}
              onChange={(event) => handleVolume(Number(event.target.value))}
              disabled={volumeBypassed}
              aria-label="Volume"
            />
          </div>
          <span className="volume-percent">{volumePercent}%</span>
        </div>

        <Link to="/settings" className="dock-tool-link dock-device" title="Audio output settings" aria-label="Audio output settings">
          <Headphones size={17} />
        </Link>
        <Link to="/eq" className="dock-tool-link" title="Equalizer" aria-label="Equalizer">
          <SlidersHorizontal size={17} />
        </Link>
        <button
          type="button"
          className={`dock-tool-link${lyricsOpen ? ' active' : ''}`}
          onClick={toggleLyrics}
          aria-pressed={lyricsOpen}
          title={lyricsOpen ? 'Hide lyrics' : 'Show lyrics'}
          aria-label={lyricsOpen ? 'Hide lyrics' : 'Show lyrics'}
        >
          <BookOpen size={17} />
        </button>
      </nav>

      <div className="dock-format">
        <span className="dock-format-label">Format</span>
        <span className="dock-format-value">{formatLabel}</span>
      </div>
    </footer>
  );
}
