import { create } from "zustand";
import { convertFileSrc } from "@tauri-apps/api/core";
import type {
  Track,
  ScanProgress,
  Album,
  Artist,
  Playlist,
  TrackPreference,
  ListeningStats,
  ListeningHistoryStatus,
  ListeningStatsDashboard,
  RecentTrack,
  LocalLyricsPayload,
} from "./lib/api";
import * as api from "./lib/api";

type LibraryView =
  | "tracks"
  | "artists"
  | "albums"
  | "genres"
  | "years"
  | "folders"
  | "favorites";

type PlayerStore = {
  // ---- library ----
  folders: string[];
  fetchFolders: () => Promise<void>;
  removeFolder: (path: string) => Promise<void>;
  tracks: Track[];
  artists: Artist[];
  albums: Album[];
  artistArt: Record<string, string>;
  artistArtOverrides: Record<string, string>;
  setArtistArtOverride: (name: string, dataUrl: string) => void;
  clearArtistArtOverride: (name: string) => void;
  isBrowsingAlbum: boolean;
  selectedArtist: string | null;
  libraryView: LibraryView;
  setLibraryView: (v: LibraryView) => void;
  setIsBrowsingAlbum: (b: boolean) => void;
  setSelectedArtist: (artist: string | null) => void;
  scanProgress: ScanProgress | null;
  setScanProgress: (progress: ScanProgress) => void;
  loading: boolean;
  fetchTracks: (args?: {
    offset?: number;
    limit?: number;
    query?: string | null;
    artist?: string | null;
    album?: string | null;
  }) => Promise<void>;
  favoriteTracks: Track[];
  fetchFavoriteTracks: () => Promise<void>;
  fetchArtists: (limit?: number) => Promise<void>;
  fetchAlbums: (
    artist?: string,
    limit?: number,
    excludeSingles?: boolean,
    random?: boolean,
  ) => Promise<void>;
  fetchAlbumTracks: (album: string, artist?: string) => Promise<Track[]>;
  fetchArtistTracks: (artist: string) => Promise<Track[]>;
  addFolder: (path: string) => Promise<void>;
  scan: () => Promise<void>;
  playlists: Playlist[];
  playlistTracks: Track[];
  selectedPlaylistId: number | null;
  loadPlaylists: () => Promise<void>;
  loadPlaylistTracks: (id: number) => Promise<void>;
  clearSelectedPlaylist: () => void;
  recordPlaylistPlay: (id: number) => Promise<void>;
  createPlaylist: (name: string) => Promise<void>;
  createDynamicPlaylist: (name: string, rulesJson: string) => Promise<number>;
  updateDynamicPlaylist: (
    id: number,
    name: string,
    rulesJson: string,
  ) => Promise<void>;
  deletePlaylist: (id: number) => Promise<void>;
  addTrackToPlaylist: (playlistId: number, trackId: number) => Promise<void>;
  removeTrackFromPlaylist: (
    playlistId: number,
    trackId: number,
  ) => Promise<void>;
  trackPreferences: Record<number, TrackPreference>;
  loadTrackPreferences: () => Promise<void>;
  setTrackRating: (trackId: number, rating: number) => Promise<void>;
  setTrackFavorite: (trackId: number, favorite: boolean) => Promise<void>;
  recordTrackPlay: (trackId: number) => Promise<void>;
  recordListenedSeconds: (trackId: number, seconds: number) => Promise<void>;
  listeningStats: ListeningStats | null;
  loadListeningStats: () => Promise<void>;
  listeningStatus: ListeningHistoryStatus | null;
  listeningDashboard: ListeningStatsDashboard | null;
  loadListeningHistoryStatus: () => Promise<ListeningHistoryStatus>;
  loadListeningDashboard: (
    range: string,
    metric: "plays" | "time",
  ) => Promise<ListeningStatsDashboard>;
  clearListeningHistory: () => Promise<ListeningHistoryStatus>;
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
  lyrics: LocalLyricsPayload | null;
  lyricsPath: string | null;
  lyricsLoading: boolean;
  lyricsError: string | null;
  lyricsOpen: boolean;
  setLyricsOpen: (open: boolean) => void;
  toggleLyrics: () => void;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const ARTIST_ART_OVERRIDES_KEY = "astra-artist-art-overrides";
const MAX_ART_CACHE_ENTRIES = 2048;
const inflightTrackArt = new Map<string, Promise<void>>();
const inflightArtistArt = new Map<string, Promise<void>>();

async function decodeArtwork(url: string): Promise<void> {
  if (typeof Image === "undefined") return;
  const image = new Image();
  image.src = url;
  if (typeof image.decode !== "function") return;
  try {
    await image.decode();
  } catch {
    // Let the browser decode it when the image element renders.
  }
}

function putArtCache(
  cache: Record<string, string>,
  key: string,
  value: string,
): Record<string, string> {
  const next = cache[key] === value ? { ...cache } : { ...cache, [key]: value };
  const keys = Object.keys(next);
  if (keys.length <= MAX_ART_CACHE_ENTRIES) return next;
  const overflow = keys.length - MAX_ART_CACHE_ENTRIES;
  for (let i = 0; i < overflow; i += 1) {
    const stale = keys[i];
    if (stale !== key) delete next[stale];
  }
  return next;
}

function loadArtistArtOverrides(): Record<string, string> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(ARTIST_ART_OVERRIDES_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? Object.fromEntries(
          Object.entries(parsed as Record<string, unknown>).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string",
          ),
        )
      : {};
  } catch {
    return {};
  }
}

function saveArtistArtOverrides(overrides: Record<string, string>): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      ARTIST_ART_OVERRIDES_KEY,
      JSON.stringify(overrides),
    );
  } catch {
    // Keep the in-memory image even when storage is full or unavailable.
  }
}

export const useStore = create<PlayerStore>((set, get) => ({
  tracks: [],
  artists: [],
  albums: [],
  artistArtOverrides: loadArtistArtOverrides(),
  setArtistArtOverride: (name, dataUrl) =>
    set((state) => {
      const artistArtOverrides = {
        ...state.artistArtOverrides,
        [name]: dataUrl,
      };
      saveArtistArtOverrides(artistArtOverrides);
      return { artistArtOverrides };
    }),
  clearArtistArtOverride: (name) =>
    set((state) => {
      const artistArtOverrides = { ...state.artistArtOverrides };
      delete artistArtOverrides[name];
      saveArtistArtOverrides(artistArtOverrides);
      return { artistArtOverrides };
    }),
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
  fetchFolders: async () => {
    const folders = await api.libraryFolders();
    set({ folders });
  },
  removeFolder: async (path) => {
    await api.libraryRemoveFolder(path);
    await get().fetchFolders();
  },
  fetchArtists: async (limit) => {
    const a = await api.libraryArtists(limit);
    set({ artists: a });
  },
  fetchAlbums: async (artist, limit, excludeSingles, random) => {
    const al = await api.libraryAlbums(
      artist ?? undefined,
      limit,
      excludeSingles,
      random,
    );
    set({ albums: al });
  },
  fetchAlbumTracks: async (album, artist) => {
    const t = await api.libraryAlbumTracks(album, artist ?? undefined);
    set({
      tracks: t,
      libraryView: "tracks",
      isBrowsingAlbum: true,
      selectedArtist: null,
    });
    return t;
  },
  fetchArtistTracks: async (artist) => {
    const t = await api.libraryArtistTracks(artist);
    set({
      tracks: t,
      libraryView: "tracks",
      selectedArtist: artist,
      isBrowsingAlbum: false,
    });
    return t;
  },
  addFolder: async (path) => {
    await api.libraryAddFolder(path);
    await get().fetchFolders();
  },
  scan: async () => {
    const p = await api.libraryScan();
    set({ scanProgress: p });
  },
  playlists: [],
  playlistTracks: [],
  selectedPlaylistId: null,
  loadPlaylists: async () => {
    const playlists = await api.libraryPlaylists();
    set({ playlists });
  },
  loadPlaylistTracks: async (id) => {
    const playlistTracks = await api.libraryPlaylistTracks(id);
    set({ selectedPlaylistId: id, playlistTracks });
  },
  clearSelectedPlaylist: () =>
    set({ selectedPlaylistId: null, playlistTracks: [] }),
  recordPlaylistPlay: async (id) => {
    await api.libraryRecordPlaylistPlay(id);
    await get().loadPlaylists();
  },
  createPlaylist: async (name) => {
    const id = await api.libraryCreatePlaylist(name);
    await get().loadPlaylists();
    await get().loadPlaylistTracks(id);
  },
  createDynamicPlaylist: async (name, rulesJson) => {
    const id = await api.libraryCreateDynamicPlaylist(name, rulesJson);
    await get().loadPlaylists();
    await get().loadPlaylistTracks(id);
    return id;
  },
  updateDynamicPlaylist: async (id, name, rulesJson) => {
    await api.libraryUpdateDynamicPlaylist(id, name, rulesJson);
    await get().loadPlaylists();
    if (get().selectedPlaylistId === id) {
      await get().loadPlaylistTracks(id);
    }
  },
  deletePlaylist: async (id) => {
    if (api.BUILTIN_PLAYLIST_IDS.includes(id)) {
      throw new Error("Built-in playlists cannot be deleted");
    }
    await api.libraryDeletePlaylist(id);
    await get().loadPlaylists();
    if (get().selectedPlaylistId === id)
      set({ selectedPlaylistId: null, playlistTracks: [] });
  },
  addTrackToPlaylist: async (playlistId, trackId) => {
    await api.libraryAddTrackToPlaylist(playlistId, trackId);
    await get().loadPlaylists();
    if (playlistId === api.FAVORITES_PLAYLIST_ID) {
      await get().loadTrackPreferences();
      await get().fetchFavoriteTracks();
    }
    if (get().selectedPlaylistId === playlistId)
      await get().loadPlaylistTracks(playlistId);
  },
  removeTrackFromPlaylist: async (playlistId, trackId) => {
    await api.libraryRemoveTrackFromPlaylist(playlistId, trackId);
    await get().loadPlaylists();
    if (playlistId === api.FAVORITES_PLAYLIST_ID) {
      await get().loadTrackPreferences();
      await get().fetchFavoriteTracks();
    }
    if (get().selectedPlaylistId === playlistId)
      await get().loadPlaylistTracks(playlistId);
  },
  trackPreferences: {},
  loadTrackPreferences: async () => {
    const preferences = await api.libraryTrackPreferences();
    set({
      trackPreferences: Object.fromEntries(
        preferences.map((preference) => [preference.track_id, preference]),
      ),
    });
  },
  setTrackRating: async (trackId, rating) => {
    await api.librarySetTrackRating(trackId, rating);
    set((st) => ({
      trackPreferences: {
        ...st.trackPreferences,
        [trackId]: {
          track_id: trackId,
          rating,
          favorite: st.trackPreferences[trackId]?.favorite ?? false,
        },
      },
    }));
  },
  setTrackFavorite: async (trackId, favorite) => {
    await api.librarySetTrackFavorite(trackId, favorite);
    const favoriteTracks = await api.libraryFavoriteTracks();
    await get().loadPlaylists();
    set((st) => ({
      favoriteTracks,
      trackPreferences: {
        ...st.trackPreferences,
        [trackId]: {
          track_id: trackId,
          rating: st.trackPreferences[trackId]?.rating ?? 0,
          favorite,
        },
      },
    }));
  },
  recordTrackPlay: async (trackId) => {
    await api.libraryRecordTrackPlay(trackId);
    await get().loadPlaylists();
  },
  recordListenedSeconds: async (trackId, seconds) => {
    await api.libraryRecordListenedSeconds(trackId, seconds);
  },
  listeningStats: null,
  loadListeningStats: async () => {
    const listeningStats = await api.libraryListeningStats();
    set({ listeningStats });
  },
  listeningStatus: null,
  listeningDashboard: null,
  loadListeningHistoryStatus: async () => {
    const listeningStatus = await api.libraryListeningHistoryStatus();
    set({ listeningStatus });
    return listeningStatus;
  },
  loadListeningDashboard: async (range, metric) => {
    const listeningDashboard = await api.libraryListeningStatsDashboard(
      range,
      metric,
    );
    set({ listeningDashboard, listeningStatus: listeningDashboard.status });
    return listeningDashboard;
  },
  clearListeningHistory: async () => {
    const listeningStatus = await api.libraryClearDetailedListeningHistory();
    set({ listeningStatus, listeningDashboard: null });
    return listeningStatus;
  },
  recentTracks: [] as RecentTrack[],
  loadRecentTracks: async (limit = 10) => {
    const recentTracks = await api.libraryRecentTracks(limit);
    set({ recentTracks });
  },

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
    const dataUrl = art?.path ? convertFileSrc(art.path) : null;
    if (dataUrl) await decodeArtwork(dataUrl);
    set({ trackArt: dataUrl, trackMime: art?.mime ?? null });
    if (dataUrl)
      set((st) => ({ artCache: putArtCache(st.artCache, path, dataUrl) }));
  },
  preloadTrackArt: async (path: string) => {
    const state = get();
    if (state.artCache[path] || inflightTrackArt.has(path)) return;
    const request = (async () => {
      const art = await api.libraryTrackArt(path);
      const dataUrl = art?.path ? convertFileSrc(art.path) : null;
      if (dataUrl) {
        await decodeArtwork(dataUrl);
        set((st) => ({ artCache: putArtCache(st.artCache, path, dataUrl) }));
      }
    })().finally(() => {
      inflightTrackArt.delete(path);
    });
    inflightTrackArt.set(path, request);
    await request;
  },

  preloadArtistArt: async (name: string) => {
    const state = get();
    if (state.artistArt[name] || inflightArtistArt.has(name)) return;
    const request = (async () => {
      const tryPaths = async (paths: Iterable<string>) => {
        for (const path of paths) {
          const art = await api.libraryTrackArt(path);
          const dataUrl = art?.path ? convertFileSrc(art.path) : null;
          if (dataUrl) {
            await decodeArtwork(dataUrl);
            set((st) => ({
              artistArt: putArtCache(st.artistArt, name, dataUrl),
            }));
            return true;
          }
        }
        return false;
      };

      const albumPaths = new Set<string>();
      const albums = await api.libraryAlbums(name, 24, false, false);
      for (const album of albums ?? []) {
        if (album.track_path) albumPaths.add(album.track_path);
      }
      if (await tryPaths(albumPaths)) return;

      const trackPaths = new Set<string>();
      const tracks = await api.libraryTracks({
        offset: 0,
        limit: 24,
        artist: name,
      });
      for (const track of tracks ?? []) {
        if (track.path) trackPaths.add(track.path);
      }
      await tryPaths(trackPaths);
    })().finally(() => {
      inflightArtistArt.delete(name);
    });
    inflightArtistArt.set(name, request);
    await request;
  },
  fetchLyrics: async (path) => {
    if (!path.trim()) {
      set({
        lyrics: null,
        lyricsPath: null,
        lyricsLoading: false,
        lyricsError: null,
      });
      return;
    }
    set({
      lyrics: null,
      lyricsPath: path,
      lyricsLoading: true,
      lyricsError: null,
    });
    try {
      const lyrics = await api.libraryLyrics(path);
      // Ignore a stale response if the playing/pinned track changed.
      if (get().lyricsPath !== path) return;
      set({ lyrics, lyricsLoading: false });
    } catch (error) {
      if (get().lyricsPath !== path) return;
      set({
        lyrics: null,
        lyricsLoading: false,
        lyricsError: errorMessage(error),
      });
    }
  },
  lyrics: null,
  lyricsPath: null,
  lyricsLoading: false,
  lyricsError: null,
  lyricsOpen: false,
  setLyricsOpen: (open) => set({ lyricsOpen: open }),
  toggleLyrics: () => set((state) => ({ lyricsOpen: !state.lyricsOpen })),
}));
