import { useEffect, useMemo, useState } from "react";
import { RefreshCw, Clock, Filter } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useStore } from "../store";
import { useAudioControls } from "@/hooks/useAudioEvents";
import { libraryAlbumTracks, type RecentTrack } from "../lib/api";
import { HomeGreetingCard } from "../components/home/HomeGreetingCard";
import { HomeAlbumSection, HomeSectionHeader } from "../components/home/HomeSection";

export function Home() {
  const tracks = useStore((state) => state.tracks);
  const albums = useStore((state) => state.albums);
  const recentTracks = useStore((state) => state.recentTracks);
  const artCache = useStore((state) => state.artCache);
  const preloadTrackArt = useStore((state) => state.preloadTrackArt);
  const fetchTracks = useStore((state) => state.fetchTracks);
  const fetchAlbums = useStore((state) => state.fetchAlbums);
  const fetchAlbumTracks = useStore((state) => state.fetchAlbumTracks);
  const playingTrackId = useStore((state) => state.playingTrackId);
  const listeningStats = useStore((state) => state.listeningStats);
  const loadListeningStats = useStore((state) => state.loadListeningStats);
  const loadRecentTracks = useStore((state) => state.loadRecentTracks);
  const navigate = useNavigate();
  const { playCollection, queueCollection } = useAudioControls();

  const [homeDataLoaded, setHomeDataLoaded] = useState(false);
  const [hideSingles, setHideSingles] = useState(false);

  // Only fetch limited data needed for home page - not all tracks/albums/artists
  useEffect(() => {
    let mounted = true;
    
    const loadHomeData = async () => {
      // Fetch limited data for home page - only what we display
      await fetchTracks({ offset: 0, limit: 50 });
      
      // Load listening stats for the greeting card (has total duration, etc.)
      await loadListeningStats();
      
      // Load recent listening history
      await loadRecentTracks(10);
      
      if (mounted) setHomeDataLoaded(true);
    };
    
    loadHomeData();
    return () => { mounted = false; };
  }, [fetchTracks, loadListeningStats, loadRecentTracks]);

  // Albums are fetched separately so the singles filter can refresh only them.
  useEffect(() => {
    void fetchAlbums(undefined, 12, hideSingles);
  }, [fetchAlbums, hideSingles]);

  // Preload cover art ONLY for the albums actually displayed (first 12)
  useEffect(() => {
    if (!homeDataLoaded) return;
    
    const displayAlbums = albums.slice(0, 12);
    for (const album of displayAlbums) {
      // Try track_path first, then fall back to art_path
      const path = album.track_path || album.art_path;
      if (path && !artCache[path]) void preloadTrackArt(path);
    }
  }, [albums, artCache, preloadTrackArt, homeDataLoaded]);

  // Recent tracks are keyed by their audio path in the shared art cache. The
  // row's art_path is a sidecar file path, not a cache key, so load by path and
  // hand the card the same key back.
  useEffect(() => {
    if (!homeDataLoaded) return;

    for (const { track } of recentTracks.slice(0, 10)) {
      if (track.path && !artCache[track.path]) void preloadTrackArt(track.path);
    }
  }, [recentTracks, artCache, preloadTrackArt, homeDataLoaded]);

  // Prepare data for home sections
  const recentAlbums = useMemo(() =>
    albums.slice(0, 12).map(album => ({
      id: String(album.id),
      title: album.title,
      artist: album.artist || "Unknown artist",
      artworkHash: album.track_path || album.art_path, // fallback to album art path if track_path is null
      playback: {
        playing: false, // We don't have track IDs for albums in this context
        pending: false,
        disabled: false,
      }
    })), [albums]);

  // Prepare recent listening tracks
  const recentListeningTracks = useMemo(() =>
    recentTracks.slice(0, 10).map((rt: RecentTrack) => ({
      id: `recent-${rt.track.id}`,
      title: rt.track.title || "Unknown title",
      artist: rt.track.artist || "Unknown artist",
      artworkHash: rt.track.path || null,
      playback: {
        playing: playingTrackId === rt.track.id,
        pending: false,
        disabled: false,
      }
    })), [recentTracks, playingTrackId]);

  // Use listening stats for greeting card (already computed on backend)
  const totalTracks = listeningStats?.tracks_played ?? tracks.length;
  const totalAlbums = albums.length;
  const totalArtists = 0;
  const totalDurationSeconds = listeningStats?.listened_seconds ?? 
    tracks.reduce((total, track) => total + (track.duration_sec ?? 0), 0);

  return (
    <div className="home-page">
      <HomeGreetingCard
        totalTracks={totalTracks}
        totalAlbums={totalAlbums}
        totalArtists={totalArtists}
        totalDurationSeconds={totalDurationSeconds}
        hasLibraryContent={tracks.length > 0 || albums.length > 0}
        onOpenLibrary={() => navigate("/library")}
      />

      <main className="home-content">
        {recentListeningTracks.length > 0 ? (
          <HomeAlbumSection
            header={
              <HomeSectionHeader title="Recent Listening">
                <Clock size={12} style={{ opacity: 0.5 }} />
              </HomeSectionHeader>
            }
            items={recentListeningTracks}
            onOpen={(id) => {
              const rt = recentTracks.find((r: RecentTrack) => `recent-${r.track.id}` === id);
              if (rt) {
                // Navigate to library view for this track
                navigate("/library");
              }
            }}
            onPlay={(id) => {
              const index = recentTracks.findIndex((r: RecentTrack) => `recent-${r.track.id}` === id);
              if (index >= 0) void playCollection(recentTracks.map((r: RecentTrack) => r.track), index);
            }}
            reason={`Played ${new Date(recentTracks[0]?.last_played || '').toLocaleDateString()}`}
            initialRows={2}
            maxRows={4}
          />
        ) : (
          <section className="home-section home-section--empty">
            <HomeSectionHeader title="Recent Listening" />
            <div className="home-empty-state">
              <Clock size={32} style={{ opacity: 0.3, marginBottom: 8 }} />
              <p>Play something first :(</p>
            </div>
          </section>
        )}

        <HomeAlbumSection
          header={
            <HomeSectionHeader title="Rediscover">
              <button
                className="home-refresh"
                onClick={() => { void fetchAlbums(undefined, 12, hideSingles); }}
                aria-label="Refresh albums"
              >
                <RefreshCw size={12} /> Refresh
              </button>
              <button
                className={`home-refresh${hideSingles ? " active" : ""}`}
                onClick={() => setHideSingles((value) => !value)}
                aria-pressed={hideSingles}
                aria-label={hideSingles ? "Show singles" : "Hide singles"}
                title={hideSingles ? "Show singles" : "Hide singles"}
              >
                <Filter size={12} /> {hideSingles ? "Singles OFF" : "Singles ON"}
              </button>
            </HomeSectionHeader>
          }
          items={recentAlbums}
          onOpen={(id) => {
            const album = albums.find(a => String(a.id) === id);
            if (!album) return;
            void fetchAlbumTracks(album.title, album.album_artist ?? undefined).then((tracks) => {
              queueCollection(tracks);
              navigate("/library");
            });
          }}
          onPlay={(id) => {
            const album = albums.find(a => String(a.id) === id);
            if (!album) return;
            void libraryAlbumTracks(album.title, album.album_artist ?? undefined).then((tracks) => playCollection(tracks));
          }}
          reason="Based on your listening history"
          initialRows={2}
          maxRows={4}
        />
      </main>
    </div>
  );
}
