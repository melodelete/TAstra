import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, Share2, Music2 } from "lucide-react";
import { useStore } from "../store";
import { useAudioControls } from "../hooks/useAudioEvents";
import { libraryAlbumTracks, libraryArtistTracks, type Track } from "../lib/api";

const RANGE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "7d", label: "7D" },
  { value: "30d", label: "30D" },
  { value: "1y", label: "1Y" },
  { value: "all", label: "All" }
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
    minute: "2-digit"
  });
}

function ActivityChart({ buckets, maxSeconds }: { buckets: Array<{ startAt: number; label: string; listened_seconds: number; qualifiedPlays: number }>; maxSeconds: number }) {
  return (
    <div className="stats-activity-chart" role="group" aria-label="Listening time activity chart">
      {buckets.map((bucket, index) => {
        const exactTime = formatExactDuration(bucket.listened_seconds);
        const plays = formatCount(bucket.qualifiedPlays, "play");
        const height = maxSeconds > 0 && bucket.listened_seconds > 0
          ? Math.max(2, (bucket.listened_seconds / maxSeconds) * 100)
          : 0;
        const animationDelay = buckets.length > 1
          ? Math.round((index / (buckets.length - 1)) * 220)
          : 0;
        const detail = `${bucket.label}: ${exactTime} listening time, ${plays}`;
        return (
          <div className="stats-bar-column" key={bucket.startAt}>
            <button className="stats-bar-target" type="button" aria-label={detail} title={detail}>
              <span className="stats-bar-detail" aria-hidden="true">{exactTime}</span>
              <span
                className="stats-bar"
                style={{ height: `${height}%`, animationDelay: `${animationDelay}ms` }}
                aria-hidden="true"
              />
            </button>
            <span className="stats-bar-label" aria-hidden="true">{bucket.label}</span>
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
  getArtworkHash: (item: T) => string | undefined;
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
  getArtworkHash,
  getAvailable,
  getPlays,
  getSeconds,
  onOpen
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
            return (
              <li key={getKey(item)}>
                <button
                  className="stats-ranking-row"
                  type="button"
                  disabled={!available}
                  onClick={() => onOpen(item)}
                  title={available ? `Play ${getTitle(item)}` : `${getTitle(item)} is no longer in the library`}
                >
                  <span className="stats-ranking-position">{index + 1}</span>
                  <div className="stats-ranking-artwork">
                    {getArtworkHash(item) ? (
                      <img src={getArtworkHash(item)} alt="" />
                    ) : (
                      <span className="stats-art-empty"><Music2 size={14} /></span>
                    )}
                  </div>
                  <span className="stats-ranking-copy">
                    <span className="stats-ranking-title">{getTitle(item)}</span>
                    <span className="stats-ranking-subtitle">
                      {getSubtitle(item)}{available ? "" : " · Removed from Library"}
                    </span>
                  </span>
                  <RankingValue plays={getPlays(item)} seconds={getSeconds(item)} />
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
  const stats = useStore((state) => state.listeningStats);
  const artCache = useStore((state) => state.artCache);
  const preloadTrackArt = useStore((state) => state.preloadTrackArt);
  const loadStats = useStore((state) => state.loadListeningStats);
  const { playCollection } = useAudioControls();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [range, setRange] = useState<"7d" | "30d" | "1y" | "all">("30d");
  const [metric, setMetric] = useState<"plays" | "time">("plays");
  const [shareSnapshot, setShareSnapshot] = useState<typeof stats | null>(null);

  const refresh = async () => {
    setLoading(true);
    setError(null);
    try {
      await loadStats();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  // Preload cover art for every top-played track so stats artwork renders.
  useEffect(() => {
    if (!stats?.top_tracks.length) return;
    for (const { track } of stats.top_tracks) {
      if (track.path && !artCache[track.path]) void preloadTrackArt(track.path);
    }
  }, [stats?.top_tracks, artCache, preloadTrackArt]);

  // Compute filtered stats based on range
  // Note: The backend would ideally filter by range, but for now we show all-time stats
  // In the reference app, the server provides range-filtered data

  const maxSeconds = useMemo(() => {
    if (!stats?.activity) return 0;
    return Math.max(0, ...stats.activity.map((b) => b.listened_seconds));
  }, [stats?.activity]);

  const hasRangeActivity = useMemo(() => {
    if (!stats) return false;
    return stats.listened_seconds > 0 || stats.total_plays > 0;
  }, [stats]);

  const playableTrackPaths = useMemo(
    () => stats?.top_tracks.flatMap(({ track }) => track.available !== false && track.path ? [track.path] : []) ?? [],
    [stats]
  );

  const handlePlayTrack = ({ track }: { track: Track }) => {
    const index = playableTrackPaths.indexOf(track.path);
    if (index < 0) return;
    void playCollection(
      stats?.top_tracks.map(({ track: item }) => item) ?? [],
      index,
    );
  };

  const handleOpenArtist = (artist: string) => {
    void libraryArtistTracks(artist).then((tracks) => playCollection(tracks));
  };

  const handleOpenAlbum = (album: string) => {
    void libraryAlbumTracks(album).then((tracks) => playCollection(tracks));
  };

  return (
    <div className="stats-page">
      <header className="stats-header">
        <div>
          <p className="stats-eyebrow">Your Library</p>
          <h1>Listening Stats</h1>
          <p>Local listening time and qualified plays from this installation.</p>
        </div>
        <div className="stats-header-actions">
          <button
            className="stats-share-button"
            type="button"
            disabled={!stats || !hasRangeActivity}
            title={hasRangeActivity ? "Create a shareable listening-stats image" : "Listen to something in this range before sharing"}
            onClick={() => setShareSnapshot(stats)}
          >
            <Share2 size={16} /> Share
          </button>
          <div className="stats-range-control" role="group" aria-label="Listening stats date range">
            {RANGE_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                className={range === option.value ? "active" : ""}
                aria-pressed={range === option.value}
                onClick={() => setRange(option.value as "7d" | "30d" | "1y" | "all")}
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
          <button type="button" onClick={() => void refresh()}>Try Again</button>
        </div>
      )}

      {!error && loading && !stats && (
        <div className="stats-state" role="status">Loading listening history…</div>
      )}

      {!error && stats && !hasRangeActivity && (
        <div className="stats-state">
          <strong>No detailed listening history yet</strong>
          <span>Play something from your library to begin. Existing play counts are intentionally not included here.</span>
        </div>
      )}

      {!error && stats && hasRangeActivity && (
        <>
          <p className="stats-baseline">
            Detailed history since {formatBaseline(stats.started_at || Date.now())}
            {loading ? <span role="status"> · Refreshing…</span> : null}
          </p>

          <section className="stats-summary" aria-label="Listening summary">
            <article>
              <span>Listening Time</span>
              <strong>{formatExactDuration(stats.listened_seconds)}</strong>
            </article>
            <article>
              <span>Qualified Plays</span>
              <strong>{stats.total_plays.toLocaleString()}</strong>
            </article>
            <article>
              <span>Tracks Played</span>
              <strong>{stats.tracks_played.toLocaleString()}</strong>
            </article>
            <article>
              <span>Active Days</span>
              <strong>{stats.active_days?.toLocaleString() ?? "0"}</strong>
            </article>
          </section>

          {!hasRangeActivity ? (
            <div className="stats-state stats-state-compact">
              <strong>No listening in this range</strong>
              <span>Choose another range or start playing a library track.</span>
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
                <ActivityChart key={range} buckets={stats.activity} maxSeconds={maxSeconds} />
              </section>

              <div className="stats-rankings-heading">
                <div>
                  <p>Rankings</p>
                  <h2>Your Top Listening</h2>
                </div>
                <div className="stats-metric-control" role="group" aria-label="Rank listening results by">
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
                  items={stats.top_tracks}
                  emptyLabel="No tracks in this range."
                  getKey={({ track }) => String(track.id)}
                  getTitle={({ track }) => track.title || "Unknown"}
                  getSubtitle={({ track }) => `${track.artist || "Unknown"} · ${track.album || "Unknown"}`}
                  getArtworkHash={({ track }) => track.path ? artCache[track.path] : undefined}
                  getAvailable={({ track }) => track.available !== false && !!track.path}
                  getPlays={({ play_count }) => play_count}
                  getSeconds={({ listened_seconds }) => listened_seconds}
                  onOpen={({ track }) => handlePlayTrack({ track })}
                />
                <RankingCard
                  title="Top Artists"
                  items={stats.top_artists ?? []}
                  emptyLabel="No artists in this range."
                  getKey={(artist: any) => artist.id}
                  getTitle={(artist: any) => artist.name || "Unknown"}
                  getSubtitle={() => "Artist"}
                  getArtworkHash={(artist: any) => artist.artwork_hash ?? undefined}
                  getAvailable={(artist: any) => artist.available ?? true}
                  getPlays={(artist: any) => artist.play_count ?? 0}
                  getSeconds={(artist: any) => artist.listened_seconds ?? 0}
                  onOpen={(artist: any) => handleOpenArtist(artist.name)}
                />
                <RankingCard
                  title="Top Albums"
                  items={stats.top_albums ?? []}
                  emptyLabel="No albums in this range."
                  getKey={(album: any) => album.id}
                  getTitle={(album: any) => album.name || "Unknown"}
                  getSubtitle={(album: any) => album.artist || "Unknown"}
                  getArtworkHash={(album: any) => album.artwork_hash ?? undefined}
                  getAvailable={(album: any) => album.available !== false}
                  getPlays={(album: any) => album.play_count ?? 0}
                  getSeconds={(album: any) => album.listened_seconds ?? 0}
                  onOpen={(album: any) => handleOpenAlbum(album.name)}
                />
              </div>
            </>
          )}
        </>
      )}

      {shareSnapshot && (
        <StatsShareModal
          isOpen={!!shareSnapshot}
          snapshot={shareSnapshot}
          onClose={() => setShareSnapshot(null)}
        />
      )}
    </div>
  );
}

function StatsShareModal({ isOpen, snapshot, onClose }: { isOpen: boolean; snapshot: any; onClose: () => void }) {
  if (!isOpen || !snapshot) return null;

  // This is a placeholder - the reference app has a full share modal with canvas rendering
  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content" onClick={(e) => e.stopPropagation()}>
        <header className="modal-header">
          <h2>Share Listening Stats</h2>
          <button className="modal-close" onClick={onClose} aria-label="Close">
            <ChevronLeft size={20} />
          </button>
        </header>
        <div className="modal-body">
          <p>Share functionality coming soon...</p>
          <button className="modal-primary" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
