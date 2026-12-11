import {
  BookOpen,
  MoreHorizontal,
  Heart,
  Star,
  ListPlus,
  Play,
} from "lucide-react";
import { useState, useEffect } from "react";
import { formatTime } from "../components/ui";
import { useStore } from "../store";
import { useAudioControls } from "@/hooks/useAudioEvents";
import { useNearViewport } from "@/hooks/useNearViewport";
import { useAudioStore } from "@/stores/useAudioStore";
import { trackSourceKind, trackSourceLabel, type Track } from "../lib/api";

type TrackRowProps = {
  track: Track;
  index: number;
  isSelected?: boolean;
  isPlaying?: boolean;
  compact?: boolean;
  showIndex?: boolean;
  visibleColumns?: { artist: boolean; album: boolean; codec: boolean };
  onPlay?: (track: Track) => void;
};

export function TrackRow({
  track,
  index,
  isSelected = false,
  isPlaying = false,
  compact,
  showIndex = true,
  visibleColumns,
  onPlay,
}: TrackRowProps) {
  const setSelectedTrack = useStore((s) => s.setSelectedTrack);
  const { play, addToQueue } = useAudioControls();
  const playlists = useStore((s) => s.playlists);
  const preference = useStore((s) => s.trackPreferences[track.id]);
  const artUrl = useStore((s) => s.artCache[track.path] ?? null);
  const preloadTrackArt = useStore((s) => s.preloadTrackArt);
  const setTrackRating = useStore((s) => s.setTrackRating);
  const setTrackFavorite = useStore((s) => s.setTrackFavorite);
  const addTrackToPlaylist = useStore((s) => s.addTrackToPlaylist);
  const fetchLyrics = useStore((s) => s.fetchLyrics);
  const setLyricsOpen = useStore((s) => s.setLyricsOpen);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [actionMessage, setActionMessage] = useState("");
  const [isHovered, setIsHovered] = useState(false);
  const { ref: rowRef, near: nearViewport } = useNearViewport<HTMLDivElement>();

  // Long, non-virtualized lists such as a large playlist should not fetch every
  // cover at once. Fetch once the row is near the viewport, and refetch if a
  // cached cover was evicted.
  useEffect(() => {
    if (nearViewport && !artUrl) void preloadTrackArt(track.path);
  }, [artUrl, nearViewport, preloadTrackArt, track.path]);

  const title = track.title || track.path.split("/").pop() || "Unknown";
  const artist = track.artist || "Unknown Artist";
  const album = track.album || "—";
  const duration = track.duration_sec ? formatTime(track.duration_sec) : "";
  const sourceKind = trackSourceKind(track.path);
  const codec = sourceKind
    ? "STREAM"
    : track.path.split(".").pop()?.toUpperCase() || "—";

  return (
    <div
      ref={rowRef}
      className={`group track-row ${isSelected ? "selected" : ""} ${isPlaying ? "active" : ""} ${compact ? "compact" : ""}`}
      onClick={(e) => {
        if (e.detail === 2) {
          // Double-click to play. Playlist views pass a handler so the whole
          // playlist becomes the queue and the playlist is marked as played.
          if (onPlay) onPlay(track);
          else void play(track.path);
        } else {
          setSelectedTrack(track);
        }
      }}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
    >
      <div className="track-title-cell">
        {showIndex && (
          <span className="track-index">
            {isPlaying ? (
              <span className="playing-bars" aria-label="Now playing">
                <span></span>
                <span></span>
                <span></span>
                <span></span>
              </span>
            ) : isHovered || isSelected ? (
              <Play size={12} className="playing-bars" />
            ) : (
              index + 1
            )}
          </span>
        )}
        <span className="track-art-frame">
          <span className="track-art track-art-empty" aria-hidden="true">
            {title.charAt(0).toUpperCase()}
          </span>
          {artUrl && (
            <img
              src={artUrl}
              alt=""
              className="track-art track-art-image"
              loading="lazy"
              decoding="async"
            />
          )}
        </span>
        <div className="track-title-copy">
          <div className="track-title-text">
            {title}
            {sourceKind && (
              <span
                className={`track-source-badge is-${sourceKind}`}
                title={`Streamed from ${trackSourceLabel(track.path)}`}
              >
                {trackSourceLabel(track.path)}
              </span>
            )}
          </div>
          <div className="track-artist-mobile">{artist}</div>
        </div>
      </div>
      {visibleColumns?.artist !== false && (
        <span className="track-artist-cell">{artist}</span>
      )}
      {visibleColumns?.album !== false && (
        <span className="track-album-cell">{album}</span>
      )}
      {visibleColumns?.codec !== false && (
        <span className="track-codec-cell">{codec}</span>
      )}
      <span className="track-duration-cell">
        <span className="track-duration-value">{duration}</span>
        <button
          onClick={(event) => {
            event.stopPropagation();
            setActionsOpen(!actionsOpen);
            setActionMessage("");
          }}
          className="track-actions-toggle"
          aria-label={`Track options for ${title}`}
          aria-expanded={actionsOpen}
        >
          <MoreHorizontal size={15} />
        </button>
      </span>
      {actionsOpen && (
        <div
          className="track-actions-menu"
          onClick={(event) => event.stopPropagation()}
        >
          <span className="track-actions-label">RATING</span>
          <div className="track-rating-buttons">
            {[1, 2, 3, 4, 5].map((rating) => (
              <button
                key={rating}
                aria-label={`Rate ${title} ${rating} star${rating === 1 ? "" : "s"}`}
                title={`${rating} star${rating === 1 ? "" : "s"}`}
                onClick={async () => {
                  try {
                    await setTrackRating(
                      track.id,
                      preference?.rating === rating ? 0 : rating,
                    );
                    setActionMessage(
                      preference?.rating === rating
                        ? "Rating cleared"
                        : "Rating saved",
                    );
                  } catch (error) {
                    setActionMessage(
                      error instanceof Error ? error.message : String(error),
                    );
                  }
                }}
              >
                <Star
                  size={13}
                  fill={
                    rating <= (preference?.rating ?? 0)
                      ? "currentColor"
                      : "none"
                  }
                />
              </button>
            ))}
          </div>
          <button
            className="track-action-menu-item"
            onClick={() => {
              void fetchLyrics(track.path).catch((error: unknown) =>
                setActionMessage(
                  error instanceof Error ? error.message : String(error),
                ),
              );
              setLyricsOpen(true);
              setActionMessage(`Viewing lyrics for ${title}`);
            }}
          >
            <BookOpen size={13} /> View lyrics
          </button>
          <button
            className="track-action-menu-item"
            onClick={() => {
              const { queue } = useAudioStore.getState();
              const queuedTrack = {
                path: track.path,
                title: title,
                artist: track.artist || "",
                album: track.album || "",
                duration: track.duration_sec || 0,
                sampleRate: 0,
                channels: 0,
                bitDepth: 0,
                codec: codec,
              };
              // Always append without moving currentIndex. A queued track is
              // upcoming, not the current one, so TrackEnded can pick it up.
              addToQueue([queuedTrack]);
              setActionMessage(`Added to queue (${queue.length + 1} tracks)`);
            }}
          >
            <ListPlus size={13} /> Add to queue
          </button>
          <button
            className="track-action-menu-item"
            onClick={async () => {
              try {
                await setTrackFavorite(track.id, !preference?.favorite);
                setActionMessage(
                  preference?.favorite
                    ? "Removed from favorites"
                    : "Added to favorites",
                );
              } catch (error) {
                setActionMessage(
                  error instanceof Error ? error.message : String(error),
                );
              }
            }}
          >
            <Heart
              size={13}
              fill={preference?.favorite ? "currentColor" : "none"}
            />
            {preference?.favorite ? "Unfavorite" : "Add to favorites"}
          </button>
          <span className="track-actions-label">ADD TO PLAYLIST</span>
          {playlists.some((playlist) => playlist.kind !== "dynamic") ? (
            playlists
              .filter((playlist) => playlist.kind !== "dynamic")
              .map((playlist) => (
              <button
                className="track-action-menu-item"
                key={playlist.id}
                onClick={async () => {
                  try {
                    await addTrackToPlaylist(playlist.id, track.id);
                    setActionMessage(`Added to ${playlist.name}`);
                  } catch (error) {
                    setActionMessage(
                      error instanceof Error ? error.message : String(error),
                    );
                  }
                }}
              >
                {playlist.name}
              </button>
            ))
          ) : (
            <span className="track-actions-empty">Create a playlist first</span>
          )}
          {actionMessage && (
            <span className="track-actions-message" role="status">
              {actionMessage}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
