import { create } from "zustand";
import type {
  Track, ScanProgress, Playlist,
  TrackPreference, ListeningStats, RecentTrack,
} from "./lib/api";
import * as api from "./lib/api";

type LibraryView = "tracks" | "artists" | "albums" | "genres" | "years" | "folders" | "favorites";

type PlayerStore = {
  // ---- library ----
  folders: string[];
  fetchFolders: () => Promise<void>;
  tracks: Track[];
  artists: { name: string; track_count: number }[];
  albums: { id: number; title: string; artist: string | null; track_count: number; art_path: string | null; track_path: string | null }[];
  artistArt: Record<string, string>;
  isBrowsingAlbum: boolean;
  selectedArtist: string | null;
  libraryView: LibraryView;
  setLibraryView: (v: LibraryView) => void;
  setIsBrowsingAlbum: (b: boolean) => void;
  setSelectedArtist: (artist: string | null) => void;
  scanProgress: ScanProgress | null;
  setScanProgress: (progress: ScanProgress) => void;
  loading: boolean;
  fetchTracks: (args?: { offset?: number; limit?: number; query?: string | null; artist?: string | null; album?: string | null }) => Promise<void>;
  favoriteTracks: Track[];
  fetchFavoriteTracks: () => Promise<void>;
  fetchArtists: (limit?: number) => Promise<void>;
  fetchAlbums: (artist?: string, limit?: number) => Promise<void>;
  fetchAlbumTracks: (album: string, artist?: string) => Promise<void>;
  fetchArtistTracks: (artist: string) => Promise<void>;
  addFolder: (path: string) => Promise<void>;
  scan: () => Promise<void>;
  playlists: Playlist[];
  playlistTracks: Track[];
  selectedPlaylistId: number | null;
  loadPlaylists: () => Promise<void>;
  loadPlaylistTracks: (id: number) => Promise<void>;
  createPlaylist: (name: string) => Promise<void>;
  deletePlaylist: (id: number) => Promise<void>;
  addTrackToPlaylist: (playlistId: number, trackId: number) => Promise<void>;
  removeTrackFromPlaylist: (playlistId: number, trackId: number) => Promise<void>;
  trackPreferences: Record<number, TrackPreference>;
  loadTrackPreferences: () => Promise<void>;
  setTrackRating: (trackId: number, rating: number) => Promise<void>;
  setTrackFavorite: (trackId: number, favorite: boolean) => Promise<void>;
  recordTrackPlay: (trackId: number) => Promise<void>;
  recordListenedSeconds: (trackId: number, seconds: number) => Promise<void>;
  listeningStats: ListeningStats | null;
  loadListeningStats: () => Promise<void>;
  recentTracks: RecentTrack[];
  loadRecentTracks: (limit?: number) => Promise<void>;

  // ---- currently selected track / art ----
  selectedTrack: Track | null;
  setSelectedTrack: (t: Track | null) => void;
  trackArt: string | null; // data url
  trackMime: string | null;
  artCache: Record<string, string>; // track path -> artwork data url
  
  // ---- playing track (for UI indication only, no playback engine) ----
  playingTrackId: number | null;
  setPlayingTrackId: (id: number | null) => void;
  fetchTrackArt: (path: string) => Promise<void>;
  preloadTrackArt: (path: string) => Promise<void>;
  preloadArtistArt: (name: string) => Promise<void>;
  fetchLyrics: (path: string) => Promise<void>;
  lyrics: { embedded: string | null; sidecar: string | null } | null;
};

export const useStore = create<PlayerStore>((set, get) => ({
  tracks: [],
  artists: [],
  albums: [],
  libraryView: "tracks",
  setLibraryView: (v) => set({ libraryView: v }),
  setIsBrowsingAlbum: (b) => set({ isBrowsingAlbum: b }),
  setSelectedArtist: (artist) => set({ selectedArtist: artist }),
  selectedArtist: null,
  scanProgress: null,
  setScanProgress: (scanProgress) => set({ scanProgress }),
  loading: false,
  fetchTracks: async (args) => {
    set({ loading: true });
    const tracks = await api.libraryTracks({
      offset: args?.offset ?? 0,
      limit: args?.limit ?? 50,
      query: args?.query ?? null,
      artist: args?.artist ?? null,
      album: args?.album ?? null,
    });
    set({ tracks, loading: false });
  },
  favoriteTracks: [],
  fetchFavoriteTracks: async () => {
    set({ loading: true });
    try {
      const favoriteTracks = await api.libraryFavoriteTracks();
      set({ favoriteTracks });
    } finally {
      set({ loading: false });
    }
  },
  folders: [],
  fetchFolders: async () => { const folders = await api.libraryFolders(); set({ folders }); },
  fetchArtists: async (limit) => { const a = await api.libraryArtists(limit); set({ artists: a }); },
  fetchAlbums: async (artist, limit) => { const al = await api.libraryAlbums(artist ?? undefined, limit); set({ albums: al }); },
  fetchAlbumTracks: async (album, artist) => { const t = await api.libraryAlbumTracks(album, artist ?? undefined); set({ tracks: t, libraryView: "tracks", isBrowsingAlbum: true }); },
  fetchArtistTracks: async (artist) => { const t = await api.libraryArtistTracks(artist); set({ tracks: t, libraryView: "tracks", selectedArtist: artist }); },
  addFolder: async (path) => { await api.libraryAddFolder(path); await get().fetchFolders(); },
  scan: async () => { const p = await api.libraryScan(); set({ scanProgress: p }); },
  playlists: [],
  playlistTracks: [],
  selectedPlaylistId: null,
  loadPlaylists: async () => { const playlists = await api.libraryPlaylists(); set({ playlists }); },
  loadPlaylistTracks: async (id) => {
    const playlistTracks = await api.libraryPlaylistTracks(id);
    set({ selectedPlaylistId: id, playlistTracks });
  },
  createPlaylist: async (name) => {
    const id = await api.libraryCreatePlaylist(name);
    await get().loadPlaylists();
    await get().loadPlaylistTracks(id);
  },
  deletePlaylist: async (id) => {
    await api.libraryDeletePlaylist(id);
    await get().loadPlaylists();
    if (get().selectedPlaylistId === id) set({ selectedPlaylistId: null, playlistTracks: [] });
  },
  addTrackToPlaylist: async (playlistId, trackId) => {
    await api.libraryAddTrackToPlaylist(playlistId, trackId);
    await get().loadPlaylists();
    if (get().selectedPlaylistId === playlistId) await get().loadPlaylistTracks(playlistId);
  },
  removeTrackFromPlaylist: async (playlistId, trackId) => {
    await api.libraryRemoveTrackFromPlaylist(playlistId, trackId);
    await get().loadPlaylists();
    if (get().selectedPlaylistId === playlistId) await get().loadPlaylistTracks(playlistId);
  },
  trackPreferences: {},
  loadTrackPreferences: async () => {
    const preferences = await api.libraryTrackPreferences();
    set({ trackPreferences: Object.fromEntries(preferences.map((preference) => [preference.track_id, preference])) });
  },
  setTrackRating: async (trackId, rating) => {
    await api.librarySetTrackRating(trackId, rating);
    set((st) => ({
      trackPreferences: {
        ...st.trackPreferences,
        [trackId]: { track_id: trackId, rating, favorite: st.trackPreferences[trackId]?.favorite ?? false },
      },
    }));
  },
  setTrackFavorite: async (trackId, favorite) => {
    await api.librarySetTrackFavorite(trackId, favorite);
    const favoriteTracks = await api.libraryFavoriteTracks();
    set((st) => ({
      favoriteTracks,
      trackPreferences: {
        ...st.trackPreferences,
        [trackId]: { track_id: trackId, rating: st.trackPreferences[trackId]?.rating ?? 0, favorite },
      },
    }));
  },
  recordTrackPlay: async (trackId) => { await api.libraryRecordTrackPlay(trackId); },
  recordListenedSeconds: async (trackId, seconds) => { await api.libraryRecordListenedSeconds(trackId, seconds); },
  listeningStats: null,
  loadListeningStats: async () => { const listeningStats = await api.libraryListeningStats(); set({ listeningStats }); },
  recentTracks: [] as RecentTrack[],
  loadRecentTracks: async (limit = 10) => { const recentTracks = await api.libraryRecentTracks(limit); set({ recentTracks }); },

  selectedTrack: null,
  setSelectedTrack: (t) => set({ selectedTrack: t }),
  trackArt: null,
  trackMime: null,
  artCache: {},
  artistArt: {},
  isBrowsingAlbum: false,
  playingTrackId: null,
  setPlayingTrackId: (id) => set({ playingTrackId: id }),
  fetchTrackArt: async (path) => {
    const art = await api.libraryTrackArt(path);
    const dataUrl = art?.data_url ?? null;
    set({ trackArt: dataUrl, trackMime: art?.mime ?? null });
    if (dataUrl) set((st) => ({ artCache: { ...st.artCache, [path]: dataUrl } }));
  },
  preloadTrackArt: async (path: string) => {
    if (get().artCache[path]) return;
    const art = await api.libraryTrackArt(path);
    const dataUrl = art?.data_url ?? null;
    if (dataUrl) set((st) => ({ artCache: { ...st.artCache, [path]: dataUrl } }));
  },

  preloadArtistArt: async (name: string) => {
    if (get().artistArt[name]) return;
    const tracks = await api.libraryTracks({ offset: 0, limit: 1, artist: name });
    const track = tracks?.[0];
    if (!track?.path) return;
    const art = await api.libraryTrackArt(track.path);
    const dataUrl = art?.data_url ?? null;
    if (dataUrl) set((st) => ({ artistArt: { ...st.artistArt, [name]: dataUrl } }));
  },
  fetchLyrics: async (path) => { const l = await api.libraryLyrics(path); set({ lyrics: l }); },
  lyrics: null,
}));

