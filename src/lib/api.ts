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
export type Album = {
  id: number;
  title: string;
  artist: string | null;
  track_count: number;
  art_path: string | null;
  track_path: string | null;
};
export type Playlist = {
  id: number;
  name: string;
  track_count: number;
  track_path: string | null;
  last_played: string | null;
};
export type TrackPreference = { track_id: number; rating: number; favorite: boolean };
export type RankedTrack = { track: Track; play_count: number; listened_seconds: number };
export type RankedArtist = { id: number; name: string; play_count: number; listened_seconds: number; artwork_hash: string | null; available: boolean };
export type RankedAlbum = { id: number; name: string; artist: string; play_count: number; listened_seconds: number; artwork_hash: string | null; available: boolean };
export type ActivityBucket = { startAt: number; label: string; listened_seconds: number; qualifiedPlays: number };
export type ListeningStats = {
  total_plays: number;
  listened_seconds: number;
  tracks_played: number;
  active_days: number;
  started_at: number;
  top_tracks: RankedTrack[];
  top_artists: RankedArtist[];
  top_albums: RankedAlbum[];
  activity: ActivityBucket[];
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

export const libraryAddFolder = (path: string) => invoke<void>("library_add_folder", { path });
export const libraryRemoveFolder = (path: string) =>
  invoke<void>("library_remove_folder", { path });
export const libraryFolders = () => invoke<string[]>("library_folders", {});
export const libraryScan = () => invoke<ScanProgress>("library_scan", {});
export const libraryRemoveMissing = () => invoke<number>("library_remove_missing", {});
export const libraryTracks = (args: {
  offset: number;
  limit: number;
  query?: string | null;
  artist?: string | null;
  album?: string | null;
}) => invoke<Track[]>("library_tracks", args);
export const libraryTrack = (path: string) => invoke<Track | null>("library_track", { path });
export const libraryArtists = (limit?: number) => invoke<{ name: string; track_count: number }[]>("library_artists", { limit });
export const libraryAlbums = (artist?: string | null, limit?: number, excludeSingles?: boolean) =>
  invoke<Album[]>("library_albums", { artist, limit, excludeSingles });
export const libraryAlbumTracks = (album: string, artist?: string | null) =>
  invoke<Track[]>("library_album_tracks", { album, artist });
export const libraryArtistTracks = (artist: string) =>
  invoke<Track[]>("library_artist_tracks", { artist });
export const libraryPlaylists = () => invoke<Playlist[]>("library_playlists", {});
export const libraryCreatePlaylist = (name: string) =>
  invoke<number>("library_create_playlist", { name });
export const libraryDeletePlaylist = (playlistId: number) =>
  invoke<void>("library_delete_playlist", { playlistId });
export const libraryAddTrackToPlaylist = (playlistId: number, trackId: number) =>
  invoke<void>("library_add_track_to_playlist", { playlistId, trackId });
export const libraryRemoveTrackFromPlaylist = (playlistId: number, trackId: number) =>
  invoke<void>("library_remove_track_from_playlist", { playlistId, trackId });
export const libraryPlaylistTracks = (playlistId: number) =>
  invoke<Track[]>("library_playlist_tracks", { playlistId });
export const libraryRecordPlaylistPlay = (playlistId: number) =>
  invoke<void>("library_record_playlist_play", { playlistId });
export const libraryTrackPreferences = () =>
  invoke<TrackPreference[]>("library_track_preferences", {});
export const libraryFavoriteTracks = () => invoke<Track[]>("library_favorite_tracks", {});
export const librarySetTrackRating = (trackId: number, rating: number) =>
  invoke<void>("library_set_track_rating", { trackId, rating });
export const librarySetTrackFavorite = (trackId: number, favorite: boolean) =>
  invoke<void>("library_set_track_favorite", { trackId, favorite });
export const libraryRecordTrackPlay = (trackId: number) =>
  invoke<void>("library_record_track_play", { trackId });
export const libraryRecordListenedSeconds = (trackId: number, seconds: number) =>
  invoke<void>("library_record_listened_seconds", { trackId, seconds });
export const libraryListeningStats = () => invoke<ListeningStats>("library_listening_stats", {});
export const libraryRecentTracks = (limit?: number) => invoke<RecentTrack[]>("library_recent_tracks", { limit });
/** Lyrics stored beside the audio file or embedded in its tags. */
export interface LocalLyricsPayload {
  embedded: string | null;
  sidecar: string | null;
}

export const libraryLyrics = (path: string) =>
  invoke<LocalLyricsPayload>("library_lyrics", { path });
export const libraryTrackArt = (path: string) =>
  invoke<{ mime: string; data_url: string } | null>("library_track_art", { path });

// ---------------------------------------------------------------------------
// App stats
// ---------------------------------------------------------------------------

export const appStats = () => invoke<AppStats>("app_stats", {});

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

export type Listener = ReturnType<typeof listen>;

export const onScanProgress = async (cb: (progress: ScanProgress) => void): Promise<Listener> =>
  listen<ScanProgress>("library:scan-progress", (event) => cb(event.payload));
