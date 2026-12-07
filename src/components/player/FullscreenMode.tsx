"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  Heart,
  Music2,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useAudioControls } from "@/hooks/useAudioEvents";
import {
  getVisualizerFrame,
  startVisualizerFrames,
  subscribeVisualizerFrames,
} from "@/hooks/useVisualizerFrames";
import { libraryTrack } from "@/lib/api";
import { selectLyrics } from "@/lib/lyrics";
import { accentAlpha } from "@/lib/visualizerTheme";
import { useAudioStore } from "@/stores/useAudioStore";
import { useFullscreenStore } from "@/stores/useFullscreenStore";
import { useStore } from "@/store";

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

/** Live analyser spectrum painted behind the glass player card. */
function AmbientSpectrum() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frameRef = useRef(getVisualizerFrame());

  useEffect(() => {
    const release = startVisualizerFrames();
    const unsubscribe = subscribeVisualizerFrames(() => {
      frameRef.current = getVisualizerFrame();
    });
    let animation = 0;

    const draw = () => {
      const canvas = canvasRef.current;
      const frame = frameRef.current;
      if (canvas && frame) {
        const rect = canvas.getBoundingClientRect();
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const width = Math.max(1, Math.round(rect.width * dpr));
        const height = Math.max(1, Math.round(rect.height * dpr));
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
        }
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.clearRect(0, 0, width, height);
          const count = Math.min(96, frame.spectrum.length);
          const step = frame.spectrum.length / Math.max(1, count);
          const barWidth = width / count;
          const gradient = ctx.createLinearGradient(
            0,
            height,
            0,
            height * 0.32,
          );
          gradient.addColorStop(0, accentAlpha(0.55));
          gradient.addColorStop(1, accentAlpha(0));
          ctx.fillStyle = gradient;
          for (let index = 0; index < count; index += 1) {
            const value = frame.spectrum[Math.floor(index * step)] ?? 0;
            const barHeight = Math.max(2 * dpr, value * height * 0.72);
            ctx.fillRect(
              index * barWidth + barWidth * 0.16,
              height - barHeight,
              barWidth * 0.68,
              barHeight,
            );
          }
        }
      }
      animation = window.requestAnimationFrame(draw);
    };

    animation = window.requestAnimationFrame(draw);
    return () => {
      window.cancelAnimationFrame(animation);
      unsubscribe();
      release();
    };
  }, []);

  return (
    <div className="fullscreen-ambient-spectrum" aria-hidden="true">
      <canvas ref={canvasRef} className="fullscreen-ambient-canvas" />
    </div>
  );
}

/** Local sidecar / embedded lyrics, expanded into the hero card. */
function FullscreenLyrics({ show }: { show: boolean }) {
  const lyrics = useStore((store) => store.lyrics);
  const lyricsPath = useStore((store) => store.lyricsPath);
  const lyricsLoading = useStore((store) => store.lyricsLoading);
  const lyricsError = useStore((store) => store.lyricsError);
  const position = useAudioStore((store) => store.state.position);
  const trackPath = useAudioStore((store) => store.state.track?.path ?? null);
  const { seek } = useAudioControls();

  const selected = useMemo(() => selectLyrics(lyrics, "lrc"), [lyrics]);
  const listRef = useRef<HTMLDivElement>(null);
  const lineRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const activeIndex = useMemo(() => {
    if (!selected.parsed.synced) return -1;
    let active = -1;
    selected.parsed.lines.forEach((line, index) => {
      if (line.time !== null && line.time <= position + 0.12) active = index;
    });
    return active;
  }, [position, selected.parsed]);

  useEffect(() => {
    if (activeIndex < 0) return;
    const container = listRef.current;
    const line = lineRefs.current[activeIndex];
    if (!container || !line) return;
    const top =
      line.offsetTop - container.clientHeight / 2 + line.offsetHeight / 2;
    container.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
  }, [activeIndex]);

  const isCurrent = !!trackPath && trackPath === lyricsPath;

  let body: ReactNode;
  if (lyricsLoading) {
    body = <p className="fullscreen-lyrics-focus-state">Loading lyrics…</p>;
  } else if (lyricsError) {
    body = (
      <p className="fullscreen-lyrics-focus-state fullscreen-lyrics-focus-state-error">
        {lyricsError}
      </p>
    );
  } else if (!lyricsPath) {
    body = (
      <p className="fullscreen-lyrics-focus-state">
        Play a track to see its lyrics.
      </p>
    );
  } else if (selected.raw) {
    if (selected.parsed.synced) {
      body = (
        <div className="fullscreen-lyrics-expanded-list" ref={listRef}>
          {selected.parsed.lines.map((line, index) => {
            const distance = activeIndex < 0 ? 99 : index - activeIndex;
            const tier =
              index === activeIndex
                ? "is-active"
                : Math.abs(distance) <= 1
                  ? "is-near"
                  : Math.abs(distance) === 2
                    ? "is-far"
                    : "is-distant";
            return (
              <button
                key={`${index}-${line.time ?? "plain"}-${line.text.slice(0, 8)}`}
                ref={(node) => {
                  lineRefs.current[index] = node;
                }}
                type="button"
                className={`fullscreen-lyrics-focus-line ${tier}`}
                disabled={!isCurrent || line.time === null}
                onClick={() => {
                  if (line.time === null || !isCurrent) return;
                  void seek(line.time);
                }}
                title={
                  isCurrent && line.time !== null
                    ? "Seek to this line"
                    : undefined
                }
              >
                {line.text || "\u00A0"}
              </button>
            );
          })}
        </div>
      );
    } else {
      body = (
        <pre className="fullscreen-lyrics-focus-plain">{selected.raw}</pre>
      );
    }
  } else {
    body = (
      <p className="fullscreen-lyrics-focus-state">
        No local lyrics for this track. Add an .lrc file beside the audio file,
        or embed a lyrics tag.
      </p>
    );
  }

  return (
    <section
      className="fullscreen-lyrics-focus-band"
      aria-hidden={!show}
      aria-label="Lyrics"
    >
      {show && (
        <>
          <span className="fullscreen-lyrics-focus-meta">
            {selected.label ?? "Local lyrics"}
          </span>
          {body}
        </>
      )}
    </section>
  );
}

/** Upcoming-track card shown during the final ten seconds. */
function NextCue() {
  const queue = useAudioStore((store) => store.queue);
  const currentIndex = useAudioStore((store) => store.currentIndex);
  const repeat = useAudioStore((store) => store.repeat);
  const playing = useAudioStore((store) => store.state.playing);
  const position = useAudioStore((store) => store.state.position);
  const duration = useAudioStore((store) => store.state.duration);
  const artCache = useStore((store) => store.artCache);

  const next = useMemo(() => {
    if (repeat === "one" || currentIndex < 0 || queue.length < 2) return null;
    if (currentIndex + 1 < queue.length) return queue[currentIndex + 1];
    return repeat === "all" ? queue[0] : null;
  }, [currentIndex, queue, repeat]);

  if (!next) return null;

  const remaining = duration > 0 ? Math.max(0, duration - position) : 0;
  const visible = playing && duration > 0 && remaining > 0 && remaining <= 10;
  const art = artCache[next.path];
  const progress = Math.max(
    0,
    Math.min(1, (10 - Math.min(10, remaining)) / 10),
  );
  const countdown = Math.max(0, Math.ceil(Math.min(10, remaining)));

  return (
    <aside
      className={`fullscreen-next-cue${visible ? " fullscreen-next-cue-visible" : ""}`}
      aria-hidden={!visible}
    >
      <div className="fullscreen-next-cue-card">
        <div className="fullscreen-next-cue-artwork">
          {art ? (
            <img src={art} alt="" />
          ) : (
            <div className="fullscreen-next-cue-placeholder">&#9835;</div>
          )}
        </div>
        <div className="fullscreen-next-cue-meta">
          <span className="fullscreen-next-cue-label">Up Next</span>
          <div className="fullscreen-next-cue-title">
            {next.title || fileName(next.path)}
          </div>
          <div className="fullscreen-next-cue-artist">
            {next.artist || "Unknown artist"}
          </div>
        </div>
        <div className="fullscreen-next-cue-countdown">{countdown}s</div>
      </div>
      <div className="fullscreen-next-cue-progress">
        <div
          className="fullscreen-next-cue-fill"
          style={{ transform: `scaleX(${progress})` } as CSSProperties}
        />
      </div>
    </aside>
  );
}

export function FullscreenMode() {
  const open = useFullscreenStore((store) => store.open);
  if (!open) return null;
  return <FullscreenContent />;
}

function FullscreenContent() {
  const setOpen = useFullscreenStore((store) => store.setOpen);
  const showLyrics = useFullscreenStore((store) => store.lyricsVisible);
  const toggleLyrics = useFullscreenStore((store) => store.toggleLyricsVisible);

  const state = useAudioStore((store) => store.state);
  const queue = useAudioStore((store) => store.queue);
  const currentIndex = useAudioStore((store) => store.currentIndex);
  const shuffle = useAudioStore((store) => store.shuffle);
  const repeat = useAudioStore((store) => store.repeat);
  const toggleShuffle = useAudioStore((store) => store.toggleShuffle);
  const cycleRepeat = useAudioStore((store) => store.cycleRepeat);
  const outputMode = useAudioStore((store) => store.outputMode);

  const artCache = useStore((store) => store.artCache);
  const trackPreferences = useStore((store) => store.trackPreferences);
  const setTrackFavorite = useStore((store) => store.setTrackFavorite);

  const {
    play,
    pause,
    resume,
    seek,
    nextTrack,
    previousTrack,
    setVolume: setVolumeLevel,
  } = useAudioControls();

  const track = state.track;
  const trackPath = track?.path ?? null;
  const art = trackPath ? artCache[trackPath] : undefined;
  const queueTrack = trackPath
    ? (queue.find((item) => item.path === trackPath) ?? null)
    : null;
  const duration =
    state.duration > 0
      ? state.duration
      : queueTrack?.duration || track?.duration || 0;

  const [libraryId, setLibraryId] = useState<number | null>(null);
  const [scrub, setScrub] = useState<number | null>(null);
  const [backdrop, setBackdrop] = useState<{
    current: string | null;
    previous: string | null;
    fading: boolean;
  }>({ current: null, previous: null, fading: false });
  const [heroPhase, setHeroPhase] = useState<"steady" | "enter">("steady");

  const scrubRef = useRef<number | null>(null);
  const scrubbingRef = useRef(false);
  const lastVolumeRef = useRef(state.volume || 1);
  const previousTrackRef = useRef(trackPath);

  const volumeBypassed = outputMode === "bitperfect";
  const favorite =
    libraryId !== null && (trackPreferences[libraryId]?.favorite ?? false);

  useEffect(() => {
    if (!trackPath) {
      setLibraryId(null);
      return;
    }
    let cancelled = false;
    setLibraryId(null);
    void libraryTrack(trackPath)
      .then((result) => {
        if (!cancelled) setLibraryId(result?.id ?? null);
      })
      .catch(() => {
        /* favorites stay disabled until the library knows the track */
      });
    return () => {
      cancelled = true;
    };
  }, [trackPath]);

  useEffect(() => {
    setScrub(null);
    scrubRef.current = null;
    scrubbingRef.current = false;
  }, [trackPath]);

  useEffect(() => {
    if (state.volume > 0) lastVolumeRef.current = state.volume;
  }, [state.volume]);

  useEffect(() => {
    const nextArt = art ?? null;
    setBackdrop((current) =>
      current.current === nextArt
        ? current
        : { current: nextArt, previous: current.current, fading: true },
    );
    const timer = window.setTimeout(
      () =>
        setBackdrop((current) => ({
          ...current,
          previous: null,
          fading: false,
        })),
      680,
    );
    return () => window.clearTimeout(timer);
  }, [art]);

  useEffect(() => {
    if (previousTrackRef.current === trackPath) return;
    previousTrackRef.current = trackPath;
    setHeroPhase("enter");
    const timer = window.setTimeout(() => setHeroPhase("steady"), 420);
    return () => window.clearTimeout(timer);
  }, [trackPath]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT")
      )
        return;

      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        return;
      }
      if (
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        event.key.toLowerCase() === "l"
      ) {
        event.preventDefault();
        toggleLyrics();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [setOpen, toggleLyrics]);

  const handlePlayPause = useCallback(() => {
    if (state.playing) {
      void pause();
      return;
    }
    if (!track) return;
    const canResume =
      state.position > 0.1 &&
      (duration <= 0 || state.position < duration - 0.25);
    if (canResume) void resume();
    else void play(track.path);
  }, [duration, pause, play, resume, state.playing, state.position, track]);

  const handleNext = useCallback(() => {
    const next = nextTrack();
    if (next) void play(next.path);
  }, [nextTrack, play]);

  const handlePrevious = useCallback(() => {
    const previous = previousTrack();
    if (previous) void play(previous.path);
  }, [play, previousTrack]);

  const commitSeek = useCallback(
    (value?: number) => {
      const target = value ?? scrubRef.current;
      scrubRef.current = null;
      scrubbingRef.current = false;
      setScrub(null);
      if (target === null || !Number.isFinite(target) || duration <= 0) return;
      void seek(Math.min(Math.max(target, 0), duration));
    },
    [duration, seek],
  );

  const handleVolume = (value: number) => {
    if (volumeBypassed) return;
    if (value > 0) lastVolumeRef.current = value;
    void setVolumeLevel(value);
  };

  const handleMute = () => {
    if (volumeBypassed) return;
    void setVolumeLevel(state.volume > 0 ? 0 : lastVolumeRef.current);
  };

  const handleToggleFavorite = () => {
    if (libraryId === null) return;
    void setTrackFavorite(libraryId, !favorite);
  };

  const shownPosition = scrub ?? state.position;
  const progress =
    duration > 0
      ? Math.min(100, Math.max(0, (shownPosition / duration) * 100))
      : 0;
  const volumePercent = Math.round(state.volume * 100);
  const displayTitle =
    track?.title?.trim() ||
    queueTrack?.title?.trim() ||
    (trackPath ? fileName(trackPath) : "No track playing");
  const artist = track?.artist?.trim() || queueTrack?.artist?.trim() || "—";
  const album = track?.album?.trim() || queueTrack?.album?.trim() || "—";
  const formatLabel = track ? track.codec?.toUpperCase() || "—" : "—";
  const statusLabel = state.playing
    ? "Now Playing"
    : track
      ? "Paused"
      : "Ready";
  const hasNext =
    queue.length > 0 &&
    (shuffle || repeat !== "none" || currentIndex < queue.length - 1);
  const hasPrevious =
    queue.length > 0 &&
    (state.position > 3 || currentIndex > 0 || repeat === "all");

  return (
    <div
      className="fullscreen-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Fullscreen player"
    >
      <div className="fullscreen-backdrop" aria-hidden="true">
        {backdrop.previous && (
          <div
            className={`fullscreen-backdrop-layer fullscreen-backdrop-layer-previous${backdrop.fading ? " is-fading" : ""}`}
          >
            <img
              className="fullscreen-backdrop-image"
              src={backdrop.previous}
              alt=""
            />
          </div>
        )}
        <div
          className={`fullscreen-backdrop-layer fullscreen-backdrop-layer-current${backdrop.fading ? " is-entering" : ""}`}
        >
          {backdrop.current ? (
            <img
              className="fullscreen-backdrop-image"
              src={backdrop.current}
              alt=""
            />
          ) : (
            <div className="fullscreen-backdrop-fallback" />
          )}
        </div>
        <div className="fullscreen-backdrop-colorwash" />
        <div className="fullscreen-backdrop-scrim" />
      </div>

      <AmbientSpectrum />

      <button
        type="button"
        className="fullscreen-close"
        onClick={() => setOpen(false)}
        title="Exit fullscreen (Esc)"
        aria-label="Exit fullscreen"
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
          <path d="M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-11V5h-2v5h5V8h-3z" />
        </svg>
      </button>

      <div className="fullscreen-content">
        <div className={`fullscreen-stage${showLyrics ? " lyrics-open" : ""}`}>
          <div
            className={`fullscreen-hero fullscreen-hero-${heroPhase}${showLyrics ? " lyrics-active" : ""}`}
          >
            <div className="fullscreen-hero-topbar">
              <span className="fullscreen-status-label">{statusLabel}</span>
              <button
                type="button"
                className={`fullscreen-lyrics-toggle${showLyrics ? " active" : ""}`}
                onClick={toggleLyrics}
                aria-pressed={showLyrics}
                title={showLyrics ? "Hide lyrics (L)" : "Show lyrics (L)"}
              >
                Lyrics
              </button>
            </div>

            <div className="fullscreen-main-row">
              <div className="fullscreen-artwork">
                {art ? (
                  <img src={art} alt="Album art" />
                ) : (
                  <div className="fullscreen-artwork-placeholder">
                    <Music2 size={42} />
                  </div>
                )}
              </div>
              <div className="fullscreen-track-info">
                <h1 className="fullscreen-title" title={displayTitle}>
                  {displayTitle}
                </h1>
                <p className="fullscreen-artist">{artist}</p>
                <p className="fullscreen-album">{album}</p>
                <div className="fullscreen-audio-badges">
                  {outputMode !== "standard" && (
                    <span className="fullscreen-audio-badge">
                      {outputMode === "exclusive" ? "Exclusive" : "Bit-perfect"}
                    </span>
                  )}
                  {(track?.channels ?? 0) > 2 && (
                    <span className="fullscreen-audio-badge">
                      {track?.channels}CH
                    </span>
                  )}
                </div>
              </div>
            </div>

            <FullscreenLyrics show={showLyrics} />

            <div className="fullscreen-console">
              <div className="fullscreen-controls">
                <button
                  type="button"
                  className={`fullscreen-control-btn${shuffle ? " active" : ""}`}
                  onClick={toggleShuffle}
                  disabled={queue.length === 0}
                  aria-label={shuffle ? "Shuffle on" : "Shuffle off"}
                  aria-pressed={shuffle}
                  title={shuffle ? "Shuffle on" : "Shuffle off"}
                >
                  <Shuffle size={16} />
                </button>
                <button
                  type="button"
                  className="fullscreen-control-btn"
                  onClick={handlePrevious}
                  disabled={!hasPrevious}
                  aria-label="Previous track"
                  title="Previous track"
                >
                  <SkipBack size={18} />
                </button>
                <button
                  type="button"
                  className="fullscreen-control-btn fullscreen-control-btn-play"
                  onClick={handlePlayPause}
                  disabled={!track}
                  aria-label={state.playing ? "Pause" : "Play"}
                  title={state.playing ? "Pause" : "Play"}
                >
                  {state.playing ? (
                    <Pause size={20} />
                  ) : (
                    <Play size={20} className="play-icon" />
                  )}
                </button>
                <button
                  type="button"
                  className="fullscreen-control-btn"
                  onClick={handleNext}
                  disabled={!hasNext}
                  aria-label="Next track"
                  title="Next track"
                >
                  <SkipForward size={18} />
                </button>
                <button
                  type="button"
                  className={`fullscreen-control-btn${repeat !== "none" ? " active" : ""}`}
                  onClick={cycleRepeat}
                  disabled={queue.length === 0}
                  aria-pressed={repeat !== "none"}
                  aria-label={
                    repeat === "none" ? "Repeat off" : `Repeat ${repeat}`
                  }
                  title={repeat === "none" ? "Repeat off" : `Repeat ${repeat}`}
                >
                  {repeat === "one" ? (
                    <Repeat1 size={16} />
                  ) : (
                    <Repeat size={16} />
                  )}
                </button>
              </div>

              <div className="fullscreen-waveform-wrap">
                <span className="fullscreen-time fullscreen-time-current">
                  {formatTime(shownPosition)}
                </span>
                <div
                  className="fullscreen-seek"
                  style={{ "--seek-progress": `${progress}%` } as CSSProperties}
                >
                  <div className="fullscreen-seek-rail" aria-hidden="true" />
                  <input
                    type="range"
                    min={0}
                    max={duration || 0}
                    step={0.1}
                    value={Math.min(shownPosition, duration || 0)}
                    onChange={(event) => {
                      const value = Number(event.currentTarget.value);
                      scrubRef.current = value;
                      setScrub(value);
                      if (!scrubbingRef.current) commitSeek(value);
                    }}
                    onPointerDown={() => {
                      scrubbingRef.current = true;
                    }}
                    onPointerUp={(event) =>
                      commitSeek(Number(event.currentTarget.value))
                    }
                    onPointerCancel={(event) =>
                      commitSeek(Number(event.currentTarget.value))
                    }
                    onMouseUp={(event) =>
                      commitSeek(Number(event.currentTarget.value))
                    }
                    onTouchEnd={(event) =>
                      commitSeek(Number(event.currentTarget.value))
                    }
                    onBlur={(event) =>
                      commitSeek(Number(event.currentTarget.value))
                    }
                    disabled={!track || duration <= 0}
                    aria-label="Playback position"
                  />
                </div>
                <span className="fullscreen-time fullscreen-time-remaining">
                  -{formatTime(Math.max(0, duration - shownPosition))}
                </span>
              </div>

              <div className="fullscreen-footer">
                <div className="fullscreen-footer-primary">
                  <button
                    type="button"
                    className={`fullscreen-favorite-btn${favorite ? " active" : ""}`}
                    onClick={handleToggleFavorite}
                    disabled={libraryId === null}
                    aria-pressed={favorite}
                    title={
                      libraryId === null
                        ? "Track must be in your library"
                        : undefined
                    }
                  >
                    <Heart
                      size={14}
                      fill={favorite ? "currentColor" : "none"}
                    />
                    <span>{favorite ? "Favorited" : "Favorite"}</span>
                  </button>
                  <div className="fullscreen-volume">
                    <button
                      type="button"
                      className="fs-volume-btn"
                      onClick={handleMute}
                      disabled={volumeBypassed}
                      aria-label={state.volume > 0 ? "Mute" : "Unmute"}
                      title={
                        volumeBypassed
                          ? "Bit-perfect mode bypasses app volume"
                          : undefined
                      }
                    >
                      {state.volume === 0 ? (
                        <VolumeX size={17} />
                      ) : (
                        <Volume2 size={17} />
                      )}
                    </button>
                    <div
                      className="fs-volume-track"
                      style={
                        {
                          "--seek-progress": `${volumePercent}%`,
                        } as CSSProperties
                      }
                    >
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.01}
                        value={state.volume}
                        onChange={(event) =>
                          handleVolume(Number(event.currentTarget.value))
                        }
                        disabled={volumeBypassed}
                        aria-label="Volume"
                      />
                    </div>
                    <span className="fs-volume-percent">{volumePercent}%</span>
                  </div>
                </div>
                <div className="fullscreen-file-readout" aria-hidden={!track}>
                  <span>{formatLabel}</span>
                  <span>{track ? `${track.bitDepth}-bit` : "—"}</span>
                  <span>
                    {track
                      ? `${(track.sampleRate / 1000).toFixed(1)} kHz`
                      : "—"}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <NextCue />
    </div>
  );
}
