import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/// Reserved id of the built-in Favorites playlist.
export const FAVORITES_PLAYLIST_ID = -1;
export const BUILTIN_PLAYLIST_IDS = [FAVORITES_PLAYLIST_ID];

export type Track = {
  id: number;
  path: string;
  title: string | null;
  artist: string | null;
  album_artist: string | null;
  album: string | null;
  genre: string | null;
  year: string | null;
  track_no: number | null;
  track_total: number | null;
  disc_no: number | null;
  disc_total: number | null;
  duration_sec: number | null;
  art_path: string | null;
  has_lyrics: boolean;
  available: boolean;
};

export type ScanProgress = {
  total: number;
  done: number;
  current: string | null;
  finished: boolean;
};
export type FlacIntegritySeverity = "error" | "warning";
export type FlacIntegrityIssue = {
  path: string;
  title: string | null;
  severity: FlacIntegritySeverity;
  code: string;
  message: string;
};
export type FlacIntegrityProgress = {
  total: number;
  done: number;
  current: string | null;
  finished: boolean;
};
export type FlacIntegrityReport = {
  total: number;
  passed: number;
  failed: number;
  errors: number;
  warnings: number;
  issues: FlacIntegrityIssue[];
};
export type Album = {
  id: number;
  title: string;
  artist: string | null;
  album_artist: string | null;
  track_count: number;
  art_path: string | null;
  track_path: string | null;
};
export type Artist = {
  name: string;
  track_count: number;
  collaboration: boolean;
};
export type LibraryCounts = {
  tracks: number;
  albums: number;
  artists: number;
};
export type Playlist = {
  id: number;
  name: string;
  track_count: number;
  track_path: string | null;
  last_played: string | null;
  kind: "normal" | "dynamic";
  rules_json: string | null;
};
export type TrackPreference = {
  track_id: number;
  rating: number;
  favorite: boolean;
};
export type RankedTrack = {
  track: Track;
  play_count: number;
  listened_seconds: number;
  last_played: string;
};
export type RankedArtist = {
  id: string;
  name: string;
  play_count: number;
  listened_seconds: number;
  art_path: string | null;
  path: string | null;
  available: boolean;
};
export type RankedAlbum = {
  id: string;
  name: string;
  artist: string;
  play_count: number;
  listened_seconds: number;
  art_path: string | null;
  path: string | null;
  available: boolean;
};
export type ActivityBucket = {
  start_at: number;
  label: string;
  listened_seconds: number;
  qualified_plays: number;
};
/** Compact all-time totals used by the Home greeting. */
export type ListeningStats = {
  total_plays: number;
  listened_seconds: number;
  total_listened_seconds: number;
  tracks_played: number;
  top_tracks: RankedTrack[];
};
export type ListeningHistoryStatus = { generation: number; started_at: number };
export type ListeningStatsSummary = {
  listened_seconds: number;
  qualified_plays: number;
  tracks_played: number;
  active_days: number;
};
export type ListeningStatsDashboard = {
  status: ListeningHistoryStatus;
  range: "7d" | "30d" | "1y" | "all";
  ranking_metric: "plays" | "time";
  range_start_at: number;
  range_end_at: number;
  granularity: "day" | "week" | "month";
  summary: ListeningStatsSummary;
  activity: ActivityBucket[];
  top_tracks: RankedTrack[];
  top_artists: RankedArtist[];
  top_albums: RankedAlbum[];
};
export type ListeningSessionCheckpoint = {
  generation: number;
  session_key: string;
  segment_key: string;
  track_path: string;
  track_title: string | null;
  track_artist: string | null;
  track_album: string | null;
  session_started_at: number;
  segment_started_at: number;
  observed_at: number;
  session_listened_seconds: number;
  segment_listened_seconds: number;
  track_duration_seconds: number | null;
  qualification_eligible: boolean;
  finalize_segment: boolean;
  finalize_session: boolean;
  completed_naturally: boolean;
};
export type ListeningCheckpointResult = {
  qualified_now: boolean;
  listened_seconds: number;
  generation: number;
};

export type RecentTrack = {
  track: Track;
  play_count: number;
  listened_seconds: number;
  last_played: string;
};
export type AppStats = {
  memory_mb: number;
  cpu_percent: number;
};

// ---------------------------------------------------------------------------
// Library
// ---------------------------------------------------------------------------

export const libraryAddFolder = (path: string) =>
  invoke<void>("library_add_folder", { path });
export const libraryRemoveFolder = (path: string) =>
  invoke<void>("library_remove_folder", { path });
export const libraryFolders = () => invoke<string[]>("library_folders", {});
export const libraryScan = () => invoke<ScanProgress>("library_scan", {});
export const libraryStartFlacIntegrity = () =>
  invoke<void>("library_start_flac_integrity", {});
export const libraryRemoveMissing = () =>
  invoke<number>("library_remove_missing", {});
export const libraryTracks = (args: {
  offset: number;
  limit: number;
  query?: string | null;
  artist?: string | null;
  album?: string | null;
}) => invoke<Track[]>("library_tracks", args);
export const libraryTrack = (path: string) =>
  invoke<Track | null>("library_track", { path });
export const libraryArtists = (limit?: number) =>
  invoke<Artist[]>("library_artists", { limit });
export const libraryCounts = () => invoke<LibraryCounts>("library_counts", {});
export const libraryAlbums = (
  artist?: string | null,
  limit?: number,
  excludeSingles?: boolean,
  random?: boolean,
) =>
  invoke<Album[]>("library_albums", { artist, limit, excludeSingles, random });
export const libraryAlbumTracks = (album: string, artist?: string | null) =>
  invoke<Track[]>("library_album_tracks", { album, artist });
export const libraryArtistTracks = (artist: string) =>
  invoke<Track[]>("library_artist_tracks", { artist });
export const libraryPlaylists = () =>
  invoke<Playlist[]>("library_playlists", {});
export const libraryCreatePlaylist = (name: string) =>
  invoke<number>("library_create_playlist", { name });

export type PlaylistImportResult = {
  playlist_id: number;
  name: string;
  imported: number;
  skipped: number;
};

export const libraryImportPlaylist = (path: string) =>
  invoke<PlaylistImportResult>("library_import_playlist", { path });

export const libraryCreateDynamicPlaylist = (name: string, rulesJson: string) =>
  invoke<number>("library_create_dynamic_playlist", { name, rulesJson });

export const libraryUpdateDynamicPlaylist = (
  playlistId: number,
  name: string,
  rulesJson: string,
) =>
  invoke<void>("library_update_dynamic_playlist", {
    playlistId,
    name,
    rulesJson,
  });
export const libraryDeletePlaylist = (playlistId: number) =>
  invoke<void>("library_delete_playlist", { playlistId });
export const libraryAddTrackToPlaylist = (
  playlistId: number,
  trackId: number,
) => invoke<void>("library_add_track_to_playlist", { playlistId, trackId });
export const libraryRemoveTrackFromPlaylist = (
  playlistId: number,
  trackId: number,
) =>
  invoke<void>("library_remove_track_from_playlist", { playlistId, trackId });
export const libraryPlaylistTracks = (playlistId: number) =>
  invoke<Track[]>("library_playlist_tracks", { playlistId });
export const libraryRecordPlaylistPlay = (playlistId: number) =>
  invoke<void>("library_record_playlist_play", { playlistId });
export const libraryTrackPreferences = () =>
  invoke<TrackPreference[]>("library_track_preferences", {});
export const libraryFavoriteTracks = () =>
  invoke<Track[]>("library_favorite_tracks", {});
export const librarySetTrackRating = (trackId: number, rating: number) =>
  invoke<void>("library_set_track_rating", { trackId, rating });
export const librarySetTrackFavorite = (trackId: number, favorite: boolean) =>
  invoke<void>("library_set_track_favorite", { trackId, favorite });
export const libraryRecordTrackPlay = (trackId: number) =>
  invoke<void>("library_record_track_play", { trackId });
export const libraryRecordListenedSeconds = (
  trackId: number,
  seconds: number,
) => invoke<void>("library_record_listened_seconds", { trackId, seconds });
export const libraryListeningStats = () =>
  invoke<ListeningStats>("library_listening_stats", {});
export const libraryListeningHistoryStatus = () =>
  invoke<ListeningHistoryStatus>("library_get_listening_history_status", {});
export const libraryCheckpointListeningSession = (
  checkpoint: ListeningSessionCheckpoint,
) =>
  invoke<ListeningCheckpointResult>("library_checkpoint_listening_session", {
    checkpoint,
  });
export const libraryListeningStatsDashboard = (
  range: string,
  metric: "plays" | "time",
) =>
  invoke<ListeningStatsDashboard>("library_listening_stats_dashboard", {
    range,
    metric,
  });
export const libraryClearDetailedListeningHistory = () =>
  invoke<ListeningHistoryStatus>(
    "library_clear_detailed_listening_history",
    {},
  );
export const libraryRecentTracks = (limit?: number) =>
  invoke<RecentTrack[]>("library_recent_tracks", { limit });
/** Lyrics stored beside the audio file or embedded in its tags. */
export interface LocalLyricsPayload {
  embedded: string | null;
  sidecar: string | null;
}

export const libraryLyrics = (path: string) =>
  invoke<LocalLyricsPayload>("library_lyrics", { path });
export const libraryTrackArt = (path: string) =>
  invoke<{ mime: string; path: string } | null>("library_track_art", { path });

// ---------------------------------------------------------------------------
// Media servers
// ---------------------------------------------------------------------------

export type MediaServerKind = "jellyfin" | "plex" | "subsonic";

export const MEDIA_SERVER_LABELS: Record<MediaServerKind, string> = {
  jellyfin: "Jellyfin",
  plex: "Plex",
  subsonic: "Subsonic",
};

export type MediaServer = {
  id: number;
  kind: MediaServerKind;
  name: string;
  base_url: string;
  username: string;
  last_sync_at: number | null;
  last_error: string | null;
  track_count: number;
};

export type MediaServerInput = {
  kind: MediaServerKind;
  name: string;
  baseUrl: string;
  username?: string;
  secret: string;
};

export type MediaServerUpdateInput = {
  name: string;
  baseUrl: string;
  username?: string;
  secret?: string;
};

export type MediaServerSyncResult = {
  total: number;
  removed: number;
  synced_at: number;
};

export type MediaServerSyncProgress = {
  server_id: number;
  phase: "albums" | "tracks";
  fetched: number;
  total: number | null;
};

const REMOTE_TRACK_PATH = /^(jellyfin|plex|subsonic):\/\/(\d+)\//;

export function trackSourceKind(path: string): MediaServerKind | null {
  const match = REMOTE_TRACK_PATH.exec(path);
  return match ? (match[1] as MediaServerKind) : null;
}

export function trackSourceKey(path: string): string {
  const match = REMOTE_TRACK_PATH.exec(path);
  return match ? `${match[1]}:${match[2]}` : "local";
}

export function trackSourceLabel(path: string): string {
  const kind = trackSourceKind(path);
  return kind ? MEDIA_SERVER_LABELS[kind] : "Local";
}

export function mediaServerKey(
  server: Pick<MediaServer, "kind" | "id">,
): string {
  return `${server.kind}:${server.id}`;
}

export const mediaServersList = () =>
  invoke<MediaServer[]>("media_servers_list");
export const mediaServerAdd = (input: MediaServerInput) =>
  invoke<MediaServer>("media_server_add", { input });
export const mediaServerUpdate = (id: number, input: MediaServerUpdateInput) =>
  invoke<MediaServer>("media_server_update", { id, input });
export const mediaServerRemove = (id: number) =>
  invoke<void>("media_server_remove", { id });
export const mediaServerTest = (id: number) =>
  invoke<void>("media_server_test", { id });
export const mediaServerSync = (serverId: number) =>
  invoke<MediaServerSyncResult>("media_server_sync", { serverId });
export const onMediaServerSyncProgress = async (
  cb: (progress: MediaServerSyncProgress) => void,
): Promise<Listener> =>
  listen<MediaServerSyncProgress>("media-server:sync-progress", (event) =>
    cb(event.payload),
  );

// ---------------------------------------------------------------------------
// App stats
// ---------------------------------------------------------------------------

export const appStats = () => invoke<AppStats>("app_stats", {});

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

export type Listener = ReturnType<typeof listen>;

export const onScanProgress = async (
  cb: (progress: ScanProgress) => void,
): Promise<Listener> =>
  listen<ScanProgress>("library:scan-progress", (event) => cb(event.payload));
export const onFlacIntegrityProgress = async (
  cb: (progress: FlacIntegrityProgress) => void,
): Promise<Listener> =>
  listen<FlacIntegrityProgress>("library:flac-integrity-progress", (event) =>
    cb(event.payload),
  );
export const onFlacIntegrityComplete = async (
  cb: (report: FlacIntegrityReport) => void,
): Promise<Listener> =>
  listen<FlacIntegrityReport>("library:flac-integrity-complete", (event) =>
    cb(event.payload),
  );
