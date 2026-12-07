import type { MouseEventHandler, ReactNode } from "react";
import { memo, useMemo, useCallback } from "react";
import {
  HomeArtwork,
  HomePlaybackControl,
  HomePlaybackGlyph,
  homePlaybackLabel,
} from "./HomeArtwork";
import { useHoverRevealCard } from "../../hooks/useHoverRevealCard";

interface HomeMediaProps {
  title: string;
  subtitle: ReactNode;
  artworkHash: string | null;
  playback: {
    playing: boolean;
    pending: boolean;
    disabled: boolean;
  };
  onPlay: () => void;
}

function HomeCollectionCardInner({
  title,
  subtitle,
  artworkHash,
  playback,
  onPlay,
  onOpen,
  playlist,
  favorites,
  onContextMenu,
  hoverPlayback = false,
  revealTitle = false,
  revealSubtitle,
  subtitleDetail,
}: HomeMediaProps & {
  onOpen: () => void;
  playlist?: boolean;
  favorites?: boolean;
  onContextMenu?: MouseEventHandler<HTMLElement>;
  hoverPlayback?: boolean;
  revealTitle?: boolean;
  revealSubtitle?: string;
  subtitleDetail?: string;
}) {
  const revealEnabled = revealTitle || revealSubtitle !== undefined;
  const reveal = useHoverRevealCard(
    `${title}:${revealSubtitle ?? ""}`,
    revealEnabled,
  );

  // Memoize className to avoid recalculation
  const className = useMemo(
    () =>
      `home-collection-card${hoverPlayback ? " home-hover-playback" : ""}${playback.playing || playback.pending ? " has-playback-indicator" : ""}`,
    [hoverPlayback, playback.playing, playback.pending],
  );

  // Memoize title element
  const titleElement = useMemo(
    () =>
      revealTitle ? (
        <span className="home-media-title">{title}</span>
      ) : (
        <strong className="home-media-title">{title}</strong>
      ),
    [revealTitle, title],
  );

  // Memoize subtitle element
  const subtitleElement = useMemo(() => {
    if (revealSubtitle !== undefined || subtitleDetail !== undefined) {
      return (
        <span className="home-media-subtitle home-media-subtitle--with-detail">
          {revealSubtitle !== undefined ? (
            <span className="home-media-subtitle-label">{subtitle}</span>
          ) : (
            <span className="home-media-subtitle-label">{subtitle}</span>
          )}
          {subtitleDetail && (
            <span className="home-media-subtitle-detail">
              · {subtitleDetail}
            </span>
          )}
        </span>
      );
    }
    return <span className="home-media-subtitle">{subtitle}</span>;
  }, [revealSubtitle, subtitleDetail, subtitle]);

  // Memoize callbacks to prevent child re-renders
  const handleOpen = useCallback(() => onOpen(), [onOpen]);
  const handlePlay = useCallback(() => onPlay(), [onPlay]);

  return (
    <article
      {...reveal.cardProps}
      className={className}
      onContextMenu={onContextMenu}
    >
      <button
        type="button"
        className="home-media-open"
        onClick={handleOpen}
        aria-label={`Open ${title}${revealSubtitle ? ` by ${revealSubtitle}` : ""}`}
        title={
          !revealEnabled || reveal.reducedMotion
            ? `${title}${revealSubtitle ? ` — ${revealSubtitle}` : ""}`
            : undefined
        }
        data-controller-focusable="true"
        data-controller-context="true"
      >
        <HomeArtwork
          hash={artworkHash}
          playlist={playlist}
          favorites={favorites}
        />
        <span className="home-media-copy">
          {titleElement}
          {subtitleElement}
        </span>
      </button>
      {hoverPlayback ? (
        <span className="home-floating-playback">
          <HomePlaybackControl
            title={title}
            state={playback}
            onPlay={handlePlay}
          />
        </span>
      ) : (
        <HomePlaybackControl
          title={title}
          state={playback}
          onPlay={handlePlay}
        />
      )}
    </article>
  );
}

// Custom comparison for memo - only re-render if props actually change
export const HomeCollectionCard = memo(
  HomeCollectionCardInner,
  (prev, next) => {
    return (
      prev.title === next.title &&
      prev.subtitle === next.subtitle &&
      prev.artworkHash === next.artworkHash &&
      prev.playback.playing === next.playback.playing &&
      prev.playback.pending === next.playback.pending &&
      prev.playback.disabled === next.playback.disabled &&
      prev.onPlay === next.onPlay &&
      prev.onOpen === next.onOpen &&
      prev.playlist === next.playlist &&
      prev.favorites === next.favorites &&
      prev.onContextMenu === next.onContextMenu &&
      prev.hoverPlayback === next.hoverPlayback &&
      prev.revealTitle === next.revealTitle &&
      prev.revealSubtitle === next.revealSubtitle &&
      prev.subtitleDetail === next.subtitleDetail
    );
  },
);

function HomeAlbumCardInner({
  title,
  subtitle,
  artworkHash,
  playback,
  onPlay,
  onOpen,
  reason,
}: Omit<HomeMediaProps, "subtitle"> & {
  subtitle: string;
  onOpen: () => void;
  reason: string;
}) {
  const reveal = useHoverRevealCard(`${title}:${subtitle}`);

  const handleOpen = useCallback(() => onOpen(), [onOpen]);
  const handlePlay = useCallback(() => onPlay(), [onPlay]);

  return (
    <article {...reveal.cardProps} className="home-media-album">
      <button
        type="button"
        className="home-media-open"
        onClick={handleOpen}
        aria-label={`Open ${title} by ${subtitle}`}
        title={reveal.reducedMotion ? `${title} — ${subtitle}` : undefined}
        data-controller-focusable="true"
        data-controller-context="true"
      >
        <div className="home-media-artwork">
          <HomeArtwork hash={artworkHash} isAlbumCard={true} />
        </div>
        <strong className="home-media-title">{title}</strong>
        <span className="home-media-subtitle">{subtitle}</span>
        <div className="home-album-footer">
          <span className="home-media-context">{reason}</span>
          <HomePlaybackControl
            title={title}
            state={playback}
            onPlay={handlePlay}
          />
        </div>
      </button>
    </article>
  );
}

export const HomeAlbumCard = memo(HomeAlbumCardInner, (prev, next) => {
  return (
    prev.title === next.title &&
    prev.subtitle === next.subtitle &&
    prev.artworkHash === next.artworkHash &&
    prev.playback.playing === next.playback.playing &&
    prev.playback.pending === next.playback.pending &&
    prev.playback.disabled === next.playback.disabled &&
    prev.onPlay === next.onPlay &&
    prev.onOpen === next.onOpen &&
    prev.reason === next.reason
  );
});

function HomeTrackRowInner({
  title,
  subtitle,
  artworkHash,
  playback,
  onPlay,
}: Omit<HomeMediaProps, "subtitle"> & { subtitle: string }) {
  const reveal = useHoverRevealCard(`${title}:${subtitle}`);
  const label = useMemo(
    () => homePlaybackLabel(`${title} by ${subtitle}`, playback),
    [title, subtitle, playback],
  );
  const handlePlay = useCallback(() => onPlay(), [onPlay]);

  return (
    <button
      {...reveal.cardProps}
      type="button"
      className={`home-track-row home-hover-playback${playback.playing || playback.pending ? " has-playback-indicator" : ""}`}
      onClick={handlePlay}
      disabled={playback.disabled}
      aria-label={label}
      aria-busy={playback.pending}
      title={reveal.reducedMotion ? `${title} — ${subtitle}` : undefined}
      data-controller-focusable={playback.disabled ? undefined : "true"}
    >
      <HomeArtwork hash={artworkHash} />
      <span className="home-media-copy">
        <strong className="home-media-title" title={title}>
          {title}
        </strong>
        <span className="home-media-subtitle">{subtitle}</span>
      </span>
      <span className="home-floating-playback">
        <HomePlaybackGlyph state={playback} />
      </span>
    </button>
  );
}

export const HomeTrackRow = memo(HomeTrackRowInner, (prev, next) => {
  return (
    prev.title === next.title &&
    prev.subtitle === next.subtitle &&
    prev.artworkHash === next.artworkHash &&
    prev.playback.playing === next.playback.playing &&
    prev.playback.pending === next.playback.pending &&
    prev.playback.disabled === next.playback.disabled &&
    prev.onPlay === next.onPlay
  );
});
