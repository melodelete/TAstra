import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, Music2, Share2 } from "lucide-react";
import { useStore } from "../store";
import { useAudioControls } from "../hooks/useAudioEvents";
import {
  libraryAlbumTracks,
  libraryArtistTracks,
  type ActivityBucket,
  type ListeningStatsDashboard,
  type RankedAlbum,
  type RankedArtist,
  type RankedTrack,
} from "../lib/api";

type StatsRange = ListeningStatsDashboard["range"];
type StatsMetric = ListeningStatsDashboard["ranking_metric"];

const RANGE_OPTIONS: ReadonlyArray<{ value: StatsRange; label: string }> = [
  { value: "7d", label: "7D" },
  { value: "30d", label: "30D" },
  { value: "1y", label: "1Y" },
  { value: "all", label: "All" },
];

function formatCount(value: number, noun: string): string {
  const rounded = Math.max(0, Math.round(value));
  return `${rounded.toLocaleString()} ${noun}${rounded === 1 ? "" : "s"}`;
}

function formatExactDuration(seconds: number): string {
  const totalMinutes = Math.floor(seconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  const secs = Math.floor(seconds % 60);
  if (hours > 0) return `${hours}h ${minutes}m ${secs}s`;
  if (minutes > 0) return `${minutes}m ${secs}s`;
  return `${secs}s`;
}

function formatBaseline(timestamp: number): string {
  return new Date(timestamp).toLocaleString([], {
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function ActivityChart({ buckets }: { buckets: ActivityBucket[] }) {
  const maxSeconds = useMemo(
    () =>
      buckets.reduce(
        (max, bucket) => Math.max(max, bucket.listened_seconds),
        0,
      ),
    [buckets],
  );

  return (
    <div
      className="stats-activity-chart"
      role="group"
      aria-label="Listening time activity chart"
    >
      {buckets.map((bucket, index) => {
        const exactTime = formatExactDuration(bucket.listened_seconds);
        const plays = formatCount(bucket.qualified_plays, "play");
        const height =
          maxSeconds > 0 && bucket.listened_seconds > 0
            ? Math.max(2, (bucket.listened_seconds / maxSeconds) * 100)
            : 0;
        const animationDelay =
          buckets.length > 1
            ? Math.round((index / (buckets.length - 1)) * 220)
            : 0;
        const detail = `${bucket.label}: ${exactTime} listening time, ${plays}`;
        return (
          <div
            className="stats-bar-column"
            key={`${bucket.start_at}-${bucket.label}`}
          >
            <button
              className="stats-bar-target"
              type="button"
              aria-label={detail}
              title={detail}
            >
              <span className="stats-bar-detail" aria-hidden="true">
                {exactTime}
              </span>
              <span
                className="stats-bar"
                style={{
                  height: `${height}%`,
                  animationDelay: `${animationDelay}ms`,
                }}
                aria-hidden="true"
              />
            </button>
            <span className="stats-bar-label" aria-hidden="true">
              {bucket.label}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function RankingValue({ plays, seconds }: { plays: number; seconds: number }) {
  return (
    <span className="stats-ranking-values">
      <span>{formatCount(plays, "play")}</span>
      <span>{formatExactDuration(seconds)}</span>
    </span>
  );
}

interface RankingCardProps<T> {
  title: string;
  items: T[];
  emptyLabel: string;
  getKey: (item: T) => string;
  getTitle: (item: T) => string;
  getSubtitle: (item: T) => string;
  getArtwork: (item: T) => string | undefined;
  getAvailable: (item: T) => boolean;
  getPlays: (item: T) => number;
  getSeconds: (item: T) => number;
  onOpen: (item: T) => void;
}

function RankingCard<T>({
  title,
  items,
  emptyLabel,
  getKey,
  getTitle,
  getSubtitle,
  getArtwork,
  getAvailable,
  getPlays,
  getSeconds,
  onOpen,
}: RankingCardProps<T>) {
  return (
    <section className="stats-ranking-card">
      <h2>{title}</h2>
      {items.length === 0 ? (
        <p className="stats-ranking-empty">{emptyLabel}</p>
      ) : (
        <ol className="stats-ranking-list">
          {items.map((item, index) => {
            const available = getAvailable(item);
            const artwork = getArtwork(item);
            return (
              <li key={getKey(item)}>
                <button
                  className="stats-ranking-row"
                  type="button"
                  disabled={!available}
                  onClick={() => onOpen(item)}
                  title={
                    available
                      ? `Play ${getTitle(item)}`
                      : `${getTitle(item)} is no longer in the library`
                  }
                >
                  <span className="stats-ranking-position">{index + 1}</span>
                  <div className="stats-ranking-artwork">
                    {artwork ? (
                      <img src={artwork} alt="" loading="lazy" />
                    ) : (
                      <span className="stats-art-empty">
                        <Music2 size={14} />
                      </span>
                    )}
                  </div>
                  <span className="stats-ranking-copy">
                    <span className="stats-ranking-title">
                      {getTitle(item)}
                    </span>
                    <span className="stats-ranking-subtitle">
                      {getSubtitle(item)}
                      {available ? "" : " · Removed from Library"}
                    </span>
                  </span>
                  <RankingValue
                    plays={getPlays(item)}
                    seconds={getSeconds(item)}
                  />
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

export function Stats() {
  const dashboard = useStore((state) => state.listeningDashboard);
  const artCache = useStore((state) => state.artCache);
  const preloadTrackArt = useStore((state) => state.preloadTrackArt);
  const loadDashboard = useStore((state) => state.loadListeningDashboard);
  const { playCollection } = useAudioControls();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [range, setRange] = useState<StatsRange>("30d");
  const [metric, setMetric] = useState<StatsMetric>("plays");
  const [shareSnapshot, setShareSnapshot] =
    useState<ListeningStatsDashboard | null>(null);
  const checkpointTimeout = useRef<number | null>(null);

  const refresh = useCallback(
    async (showLoading = false) => {
      if (showLoading) setLoading(true);
      setError(null);
      try {
        await loadDashboard(range, metric);
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason));
      } finally {
        if (showLoading) setLoading(false);
      }
    },
    [loadDashboard, metric, range],
  );

  useEffect(() => {
    void refresh(true);
    const interval = window.setInterval(() => void refresh(), 10_000);
    const handleCheckpoint = () => {
      if (checkpointTimeout.current !== null)
        window.clearTimeout(checkpointTimeout.current);
      checkpointTimeout.current = window.setTimeout(() => {
        checkpointTimeout.current = null;
        void refresh();
      }, 350);
    };
    window.addEventListener(
      "astra:listening-history-checkpoint",
      handleCheckpoint,
    );
    return () => {
      window.clearInterval(interval);
      window.removeEventListener(
        "astra:listening-history-checkpoint",
        handleCheckpoint,
      );
      if (checkpointTimeout.current !== null)
        window.clearTimeout(checkpointTimeout.current);
    };
  }, [refresh]);

  const artworkPaths = useMemo(() => {
    const paths = new Set<string>();
    const add = (path: string | null | undefined) => {
      if (path && !artCache[path]) paths.add(path);
    };
    dashboard?.top_tracks.forEach(({ track }) => add(track.path));
    dashboard?.top_artists.forEach((artist) => add(artist.path));
    dashboard?.top_albums.forEach((album) => add(album.path));
    return [...paths];
  }, [artCache, dashboard]);

  useEffect(() => {
    for (const path of artworkPaths) void preloadTrackArt(path);
  }, [artworkPaths, preloadTrackArt]);

  const playableTracks = useMemo(
    () =>
      dashboard?.top_tracks.flatMap(({ track }) =>
        track.path && track.id >= 0 ? [track] : [],
      ) ?? [],
    [dashboard],
  );

  const hasDetailedHistory = Boolean(
    dashboard && dashboard.status.started_at > 0,
  );
  const hasRangeActivity = Boolean(
    dashboard &&
    (dashboard.summary.listened_seconds > 0 ||
      dashboard.summary.qualified_plays > 0),
  );

  const handlePlayTrack = (item: RankedTrack) => {
    const index = playableTracks.findIndex(
      (track) => track.path === item.track.path,
    );
    if (index < 0) return;
    void playCollection(playableTracks, index);
  };

  const handleOpenArtist = (artist: RankedArtist) => {
    void libraryArtistTracks(artist.name).then((tracks) =>
      playCollection(tracks),
    );
  };

  const handleOpenAlbum = (album: RankedAlbum) => {
    void libraryAlbumTracks(album.name).then((tracks) =>
      playCollection(tracks),
    );
  };

  return (
    <div className="stats-page">
      <header className="stats-header">
        <div>
          <p className="stats-eyebrow">Your Library</p>
          <h1>Listening Stats</h1>
          <p>
            Local listening time and qualified plays from this installation.
          </p>
        </div>
        <div className="stats-header-actions">
          <button
            className="stats-share-button"
            type="button"
            disabled={!dashboard || !hasDetailedHistory || !hasRangeActivity}
            title={
              hasRangeActivity
                ? "View a shareable listening-stats summary"
                : "Listen to something in this range before sharing"
            }
            onClick={() => setShareSnapshot(dashboard)}
          >
            <Share2 size={16} /> Share
          </button>
          <div
            className="stats-range-control"
            role="group"
            aria-label="Listening stats date range"
          >
            {RANGE_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                className={range === option.value ? "active" : ""}
                aria-pressed={range === option.value}
                onClick={() => setRange(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
      </header>

      {error && (
        <div className="stats-state stats-state-error" role="alert">
          <strong>Listening Stats could not be loaded.</strong>
          <span>{error}</span>
          <button type="button" onClick={() => void refresh(true)}>
            Try Again
          </button>
        </div>
      )}

      {!error && loading && !dashboard && (
        <div className="stats-state" role="status">
          Loading listening history…
        </div>
      )}

      {!error && dashboard && !hasDetailedHistory && (
        <div className="stats-state">
          <strong>No detailed listening history yet</strong>
          <span>
            Play something from your library to begin. Existing play counts are
            intentionally not included here.
          </span>
        </div>
      )}

      {!error && dashboard && hasDetailedHistory && (
        <>
          <p className="stats-baseline">
            Detailed history since{" "}
            {formatBaseline(dashboard.status.started_at || Date.now())}
            {loading ? <span role="status"> · Refreshing…</span> : null}
          </p>

          <section className="stats-summary" aria-label="Listening summary">
            <article>
              <span>Listening Time</span>
              <strong>
                {formatExactDuration(dashboard.summary.listened_seconds)}
              </strong>
            </article>
            <article>
              <span>Qualified Plays</span>
              <strong>
                {dashboard.summary.qualified_plays.toLocaleString()}
              </strong>
            </article>
            <article>
              <span>Tracks Played</span>
              <strong>
                {dashboard.summary.tracks_played.toLocaleString()}
              </strong>
            </article>
            <article>
              <span>Active Days</span>
              <strong>{dashboard.summary.active_days.toLocaleString()}</strong>
            </article>
          </section>

          {!hasRangeActivity ? (
            <div className="stats-state stats-state-compact">
              <strong>No listening in this range</strong>
              <span>
                Choose another range or start playing a library track.
              </span>
            </div>
          ) : (
            <>
              <section className="stats-activity-card">
                <div className="stats-section-heading">
                  <div>
                    <p>Activity</p>
                    <h2>Listening Time</h2>
                  </div>
                  <span>Focus or hover a bar for exact time.</span>
                </div>
                <ActivityChart
                  key={dashboard.range}
                  buckets={dashboard.activity}
                />
              </section>

              <div className="stats-rankings-heading">
                <div>
                  <p>Rankings</p>
                  <h2>Your Top Listening</h2>
                </div>
                <div
                  className="stats-metric-control"
                  role="group"
                  aria-label="Rank listening results by"
                >
                  <button
                    type="button"
                    className={metric === "plays" ? "active" : ""}
                    aria-pressed={metric === "plays"}
                    onClick={() => setMetric("plays")}
                  >
                    Plays
                  </button>
                  <button
                    type="button"
                    className={metric === "time" ? "active" : ""}
                    aria-pressed={metric === "time"}
                    onClick={() => setMetric("time")}
                  >
                    Time
                  </button>
                </div>
              </div>

              <div className="stats-rankings-grid">
                <RankingCard
                  title="Top Tracks"
                  items={dashboard.top_tracks}
                  emptyLabel="No tracks in this range."
                  getKey={({ track }) => track.path || String(track.id)}
                  getTitle={({ track }) => track.title || "Unknown"}
                  getSubtitle={({ track }) =>
                    `${track.artist || "Unknown"} · ${track.album || "Unknown"}`
                  }
                  getArtwork={({ track }) =>
                    track.path ? artCache[track.path] : undefined
                  }
                  getAvailable={({ track }) => !!track.path && track.id >= 0}
                  getPlays={({ play_count }) => play_count}
                  getSeconds={({ listened_seconds }) => listened_seconds}
                  onOpen={handlePlayTrack}
                />
                <RankingCard
                  title="Top Artists"
                  items={dashboard.top_artists}
                  emptyLabel="No artists in this range."
                  getKey={(artist) => artist.id}
                  getTitle={(artist) => artist.name || "Unknown"}
                  getSubtitle={() => "Artist"}
                  getArtwork={(artist) =>
                    artist.path ? artCache[artist.path] : undefined
                  }
                  getAvailable={(artist) => artist.available}
                  getPlays={(artist) => artist.play_count}
                  getSeconds={(artist) => artist.listened_seconds}
                  onOpen={handleOpenArtist}
                />
                <RankingCard
                  title="Top Albums"
                  items={dashboard.top_albums}
                  emptyLabel="No albums in this range."
                  getKey={(album) => album.id}
                  getTitle={(album) => album.name || "Unknown"}
                  getSubtitle={(album) => album.artist || "Unknown"}
                  getArtwork={(album) =>
                    album.path ? artCache[album.path] : undefined
                  }
                  getAvailable={(album) => album.available}
                  getPlays={(album) => album.play_count}
                  getSeconds={(album) => album.listened_seconds}
                  onOpen={handleOpenAlbum}
                />
              </div>
            </>
          )}
        </>
      )}

      {shareSnapshot && (
        <StatsShareModal
          isOpen
          snapshot={shareSnapshot}
          onClose={() => setShareSnapshot(null)}
        />
      )}
    </div>
  );
}

function StatsShareModal({
  isOpen,
  snapshot,
  onClose,
}: {
  isOpen: boolean;
  snapshot: ListeningStatsDashboard | null;
  onClose: () => void;
}) {
  if (!isOpen || !snapshot) return null;

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div
        className="modal-content"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="modal-header">
          <h2>Share Listening Stats</h2>
          <button className="modal-close" onClick={onClose} aria-label="Close">
            <ChevronLeft size={20} />
          </button>
        </header>
        <div className="modal-body stats-share-body">
          <p>
            {formatCount(snapshot.summary.qualified_plays, "qualified play")} ·{" "}
            {formatExactDuration(snapshot.summary.listened_seconds)} listened
          </p>
          <p>
            {formatCount(snapshot.summary.tracks_played, "track")} ·{" "}
            {formatCount(snapshot.summary.active_days, "active day")} in the
            selected range.
          </p>
          {snapshot.top_tracks[0] && (
            <p>Top track: {snapshot.top_tracks[0].track.title || "Unknown"}</p>
          )}
          <button className="modal-primary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
