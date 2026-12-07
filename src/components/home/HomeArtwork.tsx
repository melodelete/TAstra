import { useStore } from "../../store";

export function HomeArtwork({
  hash,
  playlist,
  favorites,
  isAlbumCard,
}: {
  hash: string | null;
  playlist?: boolean;
  favorites?: boolean;
  isAlbumCard?: boolean;
}) {
  const artCache = useStore((s) => s.artCache);

  if (hash && artCache[hash]) {
    return (
      <img
        className="home-media-artwork"
        src={artCache[hash]}
        alt=""
        loading="lazy"
        decoding="async"
      />
    );
  }
  return (
    <div
      className={`home-media-artwork-placeholder${playlist ? " is-playlist" : ""}${favorites ? " is-favorites" : ""}${isAlbumCard ? " is-album-card" : ""}`}
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="10" />
        <path d="M10 8v8M14 8v8" />
      </svg>
    </div>
  );
}

export interface HomePlaybackControlState {
  playing: boolean;
  pending: boolean;
  disabled: boolean;
}

export function homePlaybackLabel(
  title: string,
  state: HomePlaybackControlState,
): string {
  if (state.disabled) return `${title} (unavailable)`;
  if (state.playing) return `Playing ${title}`;
  if (state.pending) return `Loading ${title}`;
  return `Play ${title}`;
}

export function HomePlaybackGlyph({
  state,
}: {
  state: HomePlaybackControlState;
}) {
  if (state.playing) {
    return (
      <span
        className="home-playback-glyph home-playback-glyph--playing"
        aria-hidden="true"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
          <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" />
        </svg>
      </span>
    );
  }
  if (state.pending) {
    return (
      <span
        className="home-playback-glyph home-playback-glyph--pending"
        aria-hidden="true"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
          <circle
            cx="12"
            cy="12"
            r="10"
            stroke="currentColor"
            strokeWidth="3"
            fill="none"
            strokeDasharray="60"
            strokeDashoffset="15"
          />
        </svg>
      </span>
    );
  }
  return (
    <span className="home-playback-glyph" aria-hidden="true">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
        <path d="M8 5v14l11-7z" />
      </svg>
    </span>
  );
}

export function HomePlaybackControl({
  title,
  state,
  onPlay,
}: {
  title: string;
  state: HomePlaybackControlState;
  onPlay: () => void;
}) {
  const label = homePlaybackLabel(title, state);
  return (
    <button
      type="button"
      className={`home-playback-control${state.playing || state.pending ? " has-indicator" : ""}`}
      onClick={onPlay}
      disabled={state.disabled}
      aria-label={label}
      aria-busy={state.pending}
      data-controller-focusable={state.disabled ? undefined : "true"}
    >
      <HomePlaybackGlyph state={state} />
    </button>
  );
}
