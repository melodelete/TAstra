import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type DragEvent,
  type ReactNode,
  type UIEvent as ReactUIEvent,
} from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import {
  ListMusic,
  Plus,
  Upload,
  Trash2,
  X,
  Search,
  MoreVertical,
  Play,
  Shuffle,
  ChevronLeft,
  ChevronRight,
  Edit2,
  Share2,
  Music2,
  Heart,
  Sparkles,
  SlidersHorizontal,
} from "lucide-react";
import { TrackRow } from "../components/TrackRow";
import { DynamicPlaylistEditor } from "../components/playlists/DynamicPlaylistEditor";
import {
  parseDynamicRules,
  serializeDynamicRules,
} from "../lib/dynamicPlaylist";
import { useAudioControls } from "../hooks/useAudioEvents";
import {
  BUILTIN_PLAYLIST_IDS,
  FAVORITES_PLAYLIST_ID,
  libraryImportPlaylist,
  libraryPlaylistTracks,
} from "../lib/api";
import { pickPlaylistFile } from "../lib/playlistPicker";
import { useStore } from "../store";

type SortKey =
  | "title"
  | "artist"
  | "album"
  | "year"
  | "duration"
  | "added"
  | "codec"
  | "play_count"
  | "rating";
type SortDirection = "asc" | "desc";
type SortState = { key: SortKey; direction: SortDirection } | null;

interface Track {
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
}

const SORT_OPTIONS: Array<{ key: SortKey; label: string }> = [
  { key: "title", label: "Title" },
  { key: "artist", label: "Artist" },
  { key: "album", label: "Album" },
  { key: "year", label: "Year" },
  { key: "duration", label: "Duration" },
  { key: "added", label: "Date Added" },
  { key: "codec", label: "Codec" },
  { key: "play_count", label: "Play Count" },
  { key: "rating", label: "Rating" },
];

function normalizeSortText(value: string | null | undefined): string {
  return (value ?? "").trim();
}

function compareTextValue(
  a: string | null | undefined,
  b: string | null | undefined,
): number {
  return normalizeSortText(a).localeCompare(normalizeSortText(b), undefined, {
    numeric: true,
    sensitivity: "base",
  });
}

function compareWithDirection(value: number, direction: SortDirection): number {
  return direction === "asc" ? value : -value;
}

function toSortableDuration(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0)
    return null;
  return value;
}

function compareNullableDuration(
  a: number | null | undefined,
  b: number | null | undefined,
  direction: SortDirection,
): number {
  const aValue = toSortableDuration(a);
  const bValue = toSortableDuration(b);
  const aMissing = aValue === null;
  const bMissing = bValue === null;
  if (aMissing && bMissing) return 0;
  if (aMissing) return 1;
  if (bMissing) return -1;
  return compareWithDirection(aValue - bValue, direction);
}

function compareNullableKey(
  a: string | null | undefined,
  b: string | null | undefined,
  direction: SortDirection,
): number {
  const aValue = normalizeSortText(a);
  const bValue = normalizeSortText(b);
  const aMissing = aValue.length === 0;
  const bMissing = bValue.length === 0;
  if (aMissing && bMissing) return 0;
  if (aMissing) return 1;
  if (bMissing) return -1;
  return compareWithDirection(compareTextValue(aValue, bValue), direction);
}

function compareNullableRating(
  a: number | null | undefined,
  b: number | null | undefined,
  direction: SortDirection,
): number {
  const aMissing = typeof a !== "number";
  const bMissing = typeof b !== "number";
  if (aMissing && bMissing) return 0;
  if (aMissing) return 1;
  if (bMissing) return -1;
  return compareWithDirection((a ?? 0) - (b ?? 0), direction);
}

function compareNullableYear(
  a: string | null | undefined,
  b: string | null | undefined,
  direction: SortDirection,
): number {
  const aYear = typeof a === "string" && a.trim() ? parseInt(a, 10) : null;
  const bYear = typeof b === "string" && b.trim() ? parseInt(b, 10) : null;
  const aMissing = aYear === null || !Number.isFinite(aYear);
  const bMissing = bYear === null || !Number.isFinite(bYear);
  if (aMissing && bMissing) return 0;
  if (aMissing) return 1;
  if (bMissing) return -1;
  return compareWithDirection(aYear - bYear, direction);
}

function comparePlaylistTracksBySort(
  a: Track,
  b: Track,
  sortState: SortState,
  ratings: Record<number, { rating: number; favorite: boolean }>,
): number {
  if (!sortState) return 0;

  if (sortState.key === "title") {
    return compareWithDirection(
      compareTextValue(a.title, b.title),
      sortState.direction,
    );
  }
  if (sortState.key === "artist") {
    return compareWithDirection(
      compareTextValue(a.artist, b.artist),
      sortState.direction,
    );
  }
  if (sortState.key === "album") {
    return compareWithDirection(
      compareTextValue(a.album, b.album),
      sortState.direction,
    );
  }
  if (sortState.key === "year") {
    return compareNullableYear(a.year, b.year, sortState.direction);
  }
  if (sortState.key === "duration") {
    return compareNullableDuration(
      a.duration_sec,
      b.duration_sec,
      sortState.direction,
    );
  }
  if (sortState.key === "added") {
    // For now, sort by path as fallback
    return compareNullableKey(a.path, b.path, sortState.direction);
  }
  if (sortState.key === "codec") {
    return compareNullableKey("mp3", "mp3", sortState.direction); // Placeholder
  }
  if (sortState.key === "play_count") {
    return 0; // Placeholder - would need play count data
  }
  if (sortState.key === "rating") {
    const aRating = ratings[a.id]?.rating ?? null;
    const bRating = ratings[b.id]?.rating ?? null;
    return compareNullableRating(aRating, bRating, sortState.direction);
  }
  return 0;
}

function formatDuration(seconds: number | null): string {
  if (!seconds) return "--:--";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

function PlaylistArtwork({
  trackPath,
  className,
  icon,
}: {
  trackPath: string | null;
  className: string;
  icon: ReactNode;
}) {
  const artCache = useStore((state) => state.artCache);
  const artwork = trackPath ? artCache[trackPath] : undefined;
  if (artwork) {
    return (
      <img
        className={`${className} is-image`}
        src={artwork}
        alt=""
        loading="lazy"
        decoding="async"
      />
    );
  }
  return <div className={className}>{icon}</div>;
}

function builtInPlaylistIcon(id: number, size: number): ReactNode {
  return id === FAVORITES_PLAYLIST_ID ? (
    <Heart size={size} />
  ) : (
    <Music2 size={size} />
  );
}

export function Playlists() {
  const playlists = useStore((state) => state.playlists);
  const playlistTracks = useStore((state) => state.playlistTracks);
  const selectedPlaylistId = useStore((state) => state.selectedPlaylistId);
  const trackPreferences = useStore((state) => state.trackPreferences);
  const loadPlaylists = useStore((state) => state.loadPlaylists);
  const loadPlaylistTracks = useStore((state) => state.loadPlaylistTracks);
  const clearSelectedPlaylist = useStore(
    (state) => state.clearSelectedPlaylist,
  );
  const createPlaylist = useStore((state) => state.createPlaylist);
  const createDynamicPlaylist = useStore(
    (state) => state.createDynamicPlaylist,
  );
  const updateDynamicPlaylist = useStore(
    (state) => state.updateDynamicPlaylist,
  );
  const deletePlaylist = useStore((state) => state.deletePlaylist);
  const removeTrackFromPlaylist = useStore(
    (state) => state.removeTrackFromPlaylist,
  );
  const recordPlaylistPlay = useStore((state) => state.recordPlaylistPlay);
  const selectedTrack = useStore((state) => state.selectedTrack);
  const playingTrackId = useStore((state) => state.playingTrackId);
  const setSelectedTrack = useStore((state) => state.setSelectedTrack);
  const artCache = useStore((state) => state.artCache);
  const preloadTrackArt = useStore((state) => state.preloadTrackArt);
  const { playCollection, setShuffle } = useAudioControls();

  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [isPlaylistBrowser, setIsPlaylistBrowser] = useState(
    () => !searchParams.get("playlist"),
  );
  const [playlistSearchQuery, setPlaylistSearchQuery] = useState("");
  const [trackSearchQuery, setTrackSearchQuery] = useState("");
  const [sortState, setSortState] = useState<SortState>(null);
  const [isRenaming, setIsRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [isSmartEditorOpen, setIsSmartEditorOpen] = useState(false);
  const [editingSmartId, setEditingSmartId] = useState<number | null>(null);
  const [smartEditorBusy, setSmartEditorBusy] = useState(false);
  const [smartEditorError, setSmartEditorError] = useState<string | null>(null);
  const [isCreatePlaylistModalOpen, setIsCreatePlaylistModalOpen] =
    useState(false);
  const [isContextMenuOpen, setIsContextMenuOpen] = useState(false);
  const [contextMenuPosition, setContextMenuPosition] = useState({
    x: 0,
    y: 0,
  });
  const [contextMenuPlaylistId, setContextMenuPlaylistId] = useState<
    number | null
  >(null);
  const [draggedPlaylistId, setDraggedPlaylistId] = useState<number | null>(
    null,
  );
  const [isDetailHeaderCollapsed, setIsDetailHeaderCollapsed] = useState(false);
  const [isTrackContextMenuOpen, setIsTrackContextMenuOpen] = useState(false);
  const [trackContextMenuPosition, setTrackContextMenuPosition] = useState({
    x: 0,
    y: 0,
  });
  const [trackContextMenuTrack, setTrackContextMenuTrack] =
    useState<Track | null>(null);

  const detailHeaderRef = useRef<HTMLElement | null>(null);
  const playlistBrowserSearchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void loadPlaylists().catch((reason: unknown) =>
      setError(reason instanceof Error ? reason.message : String(reason)),
    );
  }, [loadPlaylists]);

  // Playlist cards and the detail header use the first track's cached artwork.
  useEffect(() => {
    for (const playlist of playlists) {
      if (playlist.track_path && !artCache[playlist.track_path]) {
        void preloadTrackArt(playlist.track_path);
      }
    }
  }, [playlists, artCache, preloadTrackArt]);

  // Track rows fetch their own covers only when they approach the viewport.

  useEffect(() => {
    document.addEventListener("mousedown", handleGlobalMouseDown);
    document.addEventListener("keydown", handleGlobalKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleGlobalMouseDown);
      document.removeEventListener("keydown", handleGlobalKeyDown);
    };
  }, []);

  const handleGlobalMouseDown = (event: MouseEvent) => {
    const target = event.target as Node | null;
    if (isContextMenuOpen && !target) {
      setIsContextMenuOpen(false);
    }
    if (isTrackContextMenuOpen && !target) {
      setIsTrackContextMenuOpen(false);
    }
  };

  const handleGlobalKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      setIsContextMenuOpen(false);
      setIsTrackContextMenuOpen(false);
      setIsCreatePlaylistModalOpen(false);
      if (isRenaming) {
        setIsRenaming(false);
      }
    }
  };

  const submitPlaylist = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return;
    setError(null);
    try {
      await createPlaylist(name.trim());
      setName("");
      setIsCreatePlaylistModalOpen(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const handleOpenCreatePlaylist = () => {
    setName("");
    setIsCreatePlaylistModalOpen(true);
  };

  const handleOpenSmartEditor = (playlistId: number | null) => {
    setEditingSmartId(playlistId);
    setSmartEditorError(null);
    setIsSmartEditorOpen(true);
    setIsContextMenuOpen(false);
  };

  const handleSaveSmartPlaylist = async (
    playlistName: string,
    rules: Parameters<typeof serializeDynamicRules>[0],
  ) => {
    setSmartEditorBusy(true);
    setSmartEditorError(null);
    try {
      const rulesJson = serializeDynamicRules(rules);
      if (editingSmartId !== null) {
        await updateDynamicPlaylist(editingSmartId, playlistName, rulesJson);
      } else {
        const playlistId = await createDynamicPlaylist(
          playlistName,
          rulesJson,
        );
        setIsPlaylistBrowser(false);
        setSearchParams(
          { playlist: String(playlistId) },
          { replace: true },
        );
      }
      setIsSmartEditorOpen(false);
      setEditingSmartId(null);
    } catch (reason) {
      setSmartEditorError(
        reason instanceof Error ? reason.message : String(reason),
      );
    } finally {
      setSmartEditorBusy(false);
    }
  };

  const handleRenamePlaylist = async (playlistId: number) => {
    if (BUILTIN_PLAYLIST_IDS.includes(playlistId)) return;
    const playlist = playlists.find((p) => p.id === playlistId);
    if (!playlist) return;
    setRenameValue(playlist.name);
    setIsRenaming(true);
    setContextMenuPlaylistId(playlistId);
    setIsContextMenuOpen(false);
  };

  const handleConfirmRename = async () => {
    if (!renameValue.trim() || contextMenuPlaylistId === null) {
      setIsRenaming(false);
      return;
    }
    // Would call rename API
    setIsRenaming(false);
  };

  const handleDeletePlaylist = (playlistId: number) => {
    if (BUILTIN_PLAYLIST_IDS.includes(playlistId)) return;
    const playlist = playlists.find((p) => p.id === playlistId);
    if (playlist && window.confirm(`Delete playlist "${playlist.name}"?`)) {
      void deletePlaylist(playlistId).catch((reason: unknown) =>
        setError(reason instanceof Error ? reason.message : String(reason)),
      );
    }
    setIsContextMenuOpen(false);
  };

  const handleSortColumnToggle = (key: SortKey) => {
    if (sortState?.key === key) {
      setSortState({
        key,
        direction: sortState.direction === "asc" ? "desc" : "asc",
      });
      return;
    }
    setSortState({
      key,
      direction: key === "play_count" ? "desc" : "asc",
    });
  };

  const handleResetToDefaultOrder = () => {
    setSortState(null);
  };

  const selectPlaylist = async (playlistId: number) => {
    setError(null);
    setIsPlaylistBrowser(false);
    setSearchParams({ playlist: String(playlistId) }, { replace: true });
    await loadPlaylistTracks(playlistId).catch((reason: unknown) =>
      setError(reason instanceof Error ? reason.message : String(reason)),
    );
  };

  const handleBack = () => {
    const fromSidebar = Boolean(
      (location.state as { fromSidebar?: boolean } | null)?.fromSidebar,
    );
    setIsPlaylistBrowser(true);
    setTrackSearchQuery("");
    setSortState(null);
    if (fromSidebar) {
      clearSelectedPlaylist();
      navigate(-1);
      return;
    }
    // Let the URL clear before dropping the selection. Otherwise the
    // playlistParam effect sees a null selection and reloads the playlist,
    // which makes Back appear to do nothing on the first click.
    setSearchParams({}, { replace: true });
  };

  const handleImportPlaylist = async () => {
    setError(null);
    setNotice(null);
    let selected: string | null = null;
    try {
      selected = await pickPlaylistFile();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      return;
    }
    if (!selected) return;
    setImportBusy(true);
    try {
      const result = await libraryImportPlaylist(selected);
      await loadPlaylists();
      await selectPlaylist(result.playlist_id);
      const imported = `${result.imported} track${result.imported === 1 ? "" : "s"}`;
      const skipped = result.skipped > 0 ? `, ${result.skipped} skipped` : "";
      setNotice(`Imported ${imported}${skipped} into “${result.name}”.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setImportBusy(false);
    }
  };

  const handlePlaylistContextMenu = (
    event: React.MouseEvent<HTMLElement>,
    playlistId: number,
  ) => {
    if (BUILTIN_PLAYLIST_IDS.includes(playlistId)) return;
    event.preventDefault();
    event.stopPropagation();
    setContextMenuPlaylistId(playlistId);
    setContextMenuPosition({ x: event.clientX, y: event.clientY });
    setIsContextMenuOpen(true);
  };

  const handleTrackContextMenu = (event: React.MouseEvent, track: Track) => {
    event.preventDefault();
    event.stopPropagation();
    setTrackContextMenuTrack(track);
    setTrackContextMenuPosition({ x: event.clientX, y: event.clientY });
    setIsTrackContextMenuOpen(true);
  };

  const handleDragStart = (
    event: DragEvent<HTMLLIElement>,
    playlistId: number,
  ) => {
    setDraggedPlaylistId(playlistId);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(
      "application/x-astra-playlist",
      String(playlistId),
    );
  };

  const handleDragEnd = () => {
    setDraggedPlaylistId(null);
  };

  const handleDragOver = (
    event: DragEvent<HTMLLIElement>,
    _targetPlaylistId: number,
  ) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  };

  const handleDrop = (
    event: DragEvent<HTMLLIElement>,
    _targetPlaylistId: number,
  ) => {
    event.preventDefault();
    const transferredPlaylistId = Number.parseInt(
      event.dataTransfer.getData("application/x-astra-playlist"),
      10,
    );
    const sourcePlaylistId = Number.isInteger(transferredPlaylistId)
      ? transferredPlaylistId
      : draggedPlaylistId;
    setDraggedPlaylistId(null);
    if (sourcePlaylistId === null) return;
    // Would implement reorder here
  };

  const handleTrackDragStart = (
    event: DragEvent<HTMLDivElement>,
    track: Track,
  ) => {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("application/x-astra-track", track.path);
  };

  const handleTrackDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  };

  const handleTrackDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    const trackPath = event.dataTransfer.getData("application/x-astra-track");
    if (selectedPlaylistId && trackPath) {
      // Find track by path and add to playlist
      // This would need the track ID
    }
  };

  const handlePlaylistContentScroll = (event: ReactUIEvent<HTMLDivElement>) => {
    const target = event.currentTarget;
    if (target.scrollHeight <= target.clientHeight + 1) return;

    const collapseDistance =
      detailHeaderRef.current?.getBoundingClientRect().height ?? 200;
    setIsDetailHeaderCollapsed((isCollapsed) => {
      const scrollTop = target.scrollTop;

      if (!isCollapsed && scrollTop > collapseDistance) return true;
      if (isCollapsed && scrollTop < collapseDistance / 2) return false;
      return isCollapsed;
    });
  };

  useEffect(() => {
    setIsDetailHeaderCollapsed(false);
  }, [selectedPlaylistId]);

  const playlistParam = searchParams.get("playlist");
  useEffect(() => {
    if (!playlistParam) {
      if (selectedPlaylistId !== null) clearSelectedPlaylist();
      return;
    }
    const playlistId = Number(playlistParam);
    if (!Number.isInteger(playlistId)) return;
    setIsPlaylistBrowser(false);
    if (playlistId === selectedPlaylistId) return;
    void loadPlaylistTracks(playlistId).catch((reason: unknown) =>
      setError(reason instanceof Error ? reason.message : String(reason)),
    );
  }, [
    playlistParam,
    selectedPlaylistId,
    loadPlaylistTracks,
    clearSelectedPlaylist,
  ]);

  const playPlaylistTracks = async (
    tracks: Track[],
    playlistId: number | null,
    trackIndex = 0,
    options?: { shuffleStart?: boolean; shuffle?: boolean },
  ) => {
    setError(null);
    try {
      if (!tracks.length) return;
      const startIndex = Math.min(Math.max(trackIndex, 0), tracks.length - 1);
      await playCollection(
        tracks,
        startIndex,
        options ?? { shuffleStart: trackIndex === 0 },
      );
      if (playlistId !== null && playlistId !== FAVORITES_PLAYLIST_ID) {
        await recordPlaylistPlay(playlistId);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const playPlaylist = async (playlistId: number, trackIndex = 0) => {
    const tracks =
      playlistId === selectedPlaylistId
        ? playlistTracks
        : await libraryPlaylistTracks(playlistId);
    await playPlaylistTracks(tracks, playlistId, trackIndex);
  };

  // The detail header already has the playlist tracks on screen. Play that
  // exact list instead of depending on the selected id or a second fetch.
  const playLoadedPlaylist = async (shuffle = false) => {
    // Headers always clear the global shuffle indicator. Shuffle applies only
    // to this one queue, so the player bar stays in normal mode.
    setShuffle(false);
    await playPlaylistTracks(playlistTracks, selectedPlaylistId, 0, {
      shuffleStart: shuffle,
      shuffle,
    });
  };

  // Filter playlists for browser view
  const filteredPlaylists = useMemo(() => {
    const query = playlistSearchQuery.trim().toLowerCase();
    if (!query) return playlists;
    return playlists.filter((playlist) =>
      playlist.name.toLowerCase().includes(query),
    );
  }, [playlists, playlistSearchQuery]);

  // Sort and filter tracks for detail view
  const sortedTracks = useMemo(() => {
    if (!sortState) return playlistTracks;

    const indexedTracks = playlistTracks.map((track, index) => ({
      track,
      index,
    }));
    indexedTracks.sort((left, right) => {
      const comparison = comparePlaylistTracksBySort(
        left.track,
        right.track,
        sortState,
        trackPreferences,
      );
      if (comparison !== 0) return comparison;

      const pathComparison = compareTextValue(
        left.track.path,
        right.track.path,
      );
      if (pathComparison !== 0) return pathComparison;

      return left.index - right.index;
    });

    return indexedTracks.map(({ track }) => track);
  }, [playlistTracks, sortState, trackPreferences]);

  const filteredTracks = useMemo(() => {
    const query = trackSearchQuery.trim().toLowerCase();
    if (!query) return sortedTracks;
    return sortedTracks.filter(
      (track) =>
        track.title?.toLowerCase().includes(query) ||
        track.artist?.toLowerCase().includes(query) ||
        track.album?.toLowerCase().includes(query),
    );
  }, [sortedTracks, trackSearchQuery]);

  const isPlaylistBrowserView =
    isPlaylistBrowser &&
    selectedPlaylistId === null &&
    !searchParams.get("playlist");
  const currentPlaylist = playlists.find((p) => p.id === selectedPlaylistId);
  const editingSmartPlaylist =
    editingSmartId !== null
      ? playlists.find((playlist) => playlist.id === editingSmartId)
      : undefined;
  const smartEditorRules = useMemo(
    () => parseDynamicRules(editingSmartPlaylist?.rules_json),
    [editingSmartPlaylist?.rules_json],
  );
  const isDynamicPlaylist = currentPlaylist?.kind === "dynamic";
  const isBuiltInPlaylist =
    selectedPlaylistId !== null &&
    BUILTIN_PLAYLIST_IDS.includes(selectedPlaylistId);
  const currentArtwork = currentPlaylist?.track_path
    ? artCache[currentPlaylist.track_path]
    : undefined;
  const collectionDuration = useMemo(() => {
    const seconds = filteredTracks.reduce(
      (total, track) => total + Math.max(0, track.duration_sec ?? 0),
      0,
    );
    if (seconds < 60) return null;
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    if (hours && minutes) return `${hours} hr ${minutes} min`;
    if (hours) return `${hours} hr`;
    return `${minutes} min`;
  }, [filteredTracks]);

  return (
    <div className="playlist-page">
      <header className="playlist-header">
        <div className="playlist-header-left">
          {isPlaylistBrowserView ? (
            <>
              <div className="eyebrow">YOUR COLLECTION</div>
              <h1 className="page-title">Playlists</h1>
            </>
          ) : (
            <button
              className="playlist-back-button"
              onClick={handleBack}
              aria-label="Back to playlists"
            >
              <ChevronLeft size={20} />
            </button>
          )}
        </div>

        {isPlaylistBrowserView ? (
          <div className="playlist-header-right">
            <div className="playlist-search-wrapper">
              <Search size={16} className="playlist-search-icon" />
              <input
                ref={playlistBrowserSearchRef}
                type="search"
                value={playlistSearchQuery}
                onChange={(e) => setPlaylistSearchQuery(e.target.value)}
                placeholder="Search playlists..."
                className="playlist-search-input"
                aria-label="Search playlists"
              />
            </div>
            <button
              className="playlist-action-button secondary"
              onClick={() => void handleImportPlaylist()}
              disabled={importBusy}
            >
              <Upload size={16} /> {importBusy ? "Importing…" : "Import"}
            </button>
            <button
              className="playlist-action-button secondary"
              onClick={() => handleOpenSmartEditor(null)}
            >
              <Sparkles size={16} /> Smart Playlist
            </button>
            <button
              className="playlist-action-button primary"
              onClick={handleOpenCreatePlaylist}
            >
              <Plus size={16} /> New Playlist
            </button>
          </div>
        ) : (
          <div className="playlist-header-right">
            <div className="playlist-search-wrapper">
              <Search size={16} className="playlist-search-icon" />
              <input
                type="search"
                value={trackSearchQuery}
                onChange={(e) => setTrackSearchQuery(e.target.value)}
                placeholder="Search tracks..."
                className="playlist-search-input"
                aria-label="Search tracks"
              />
            </div>
            <div className="playlist-sort-controls">
              <select
                value={
                  sortState ? `${sortState.key}:${sortState.direction}` : ""
                }
                onChange={(e) => {
                  const value = e.target.value;
                  if (!value) {
                    setSortState(null);
                    return;
                  }
                  const [key, direction] = value.split(":") as [
                    SortKey,
                    SortDirection,
                  ];
                  setSortState({ key, direction });
                }}
                className="playlist-sort-select"
                aria-label="Sort by"
              >
                <option value="">Default Order</option>
                {SORT_OPTIONS.map((option) => (
                  <optgroup label={option.label}>
                    <option value={`${option.key}:asc`}>
                      ▲ {option.label}
                    </option>
                    <option value={`${option.key}:desc`}>
                      ▼ {option.label}
                    </option>
                  </optgroup>
                ))}
              </select>
              {sortState && (
                <button
                  className="playlist-reset-sort"
                  onClick={handleResetToDefaultOrder}
                  title="Reset to default order"
                >
                  <ChevronRight size={12} />
                </button>
              )}
            </div>
            {!isBuiltInPlaylist && (
              <button
                className="playlist-action-button danger"
                title="Delete playlist"
                onClick={() =>
                  currentPlaylist && handleDeletePlaylist(currentPlaylist.id)
                }
              >
                <Trash2 size={16} />
              </button>
            )}
          </div>
        )}
      </header>

      {error && (
        <p className="playlist-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="playlist-notice" role="status">
          {notice}
        </p>
      )}

      {isPlaylistBrowserView ? (
        <section className="playlist-browser">
          {filteredPlaylists.length === 0 ? (
            <div className="playlist-empty-state">
              <ListMusic size={48} />
              <h2>No playlists yet</h2>
              <p>
                Create a playlist or import an M3U/PLS file to start organizing
                your music.
              </p>
              <div className="playlist-empty-actions">
                <button
                  className="playlist-action-button primary"
                  onClick={handleOpenCreatePlaylist}
                >
                  <Plus size={16} /> Create Playlist
                </button>
                <button
                  className="playlist-action-button secondary"
                  onClick={() => void handleImportPlaylist()}
                  disabled={importBusy}
                >
                  <Upload size={16} /> {importBusy ? "Importing…" : "Import"}
                </button>
                <button
                  className="playlist-action-button secondary"
                  onClick={() => handleOpenSmartEditor(null)}
                >
                  <Sparkles size={16} /> Smart Playlist
                </button>
              </div>
            </div>
          ) : (
            <ul className="playlist-grid" role="list">
              {filteredPlaylists.map((playlist) => (
                <li
                  key={playlist.id}
                  className="playlist-card"
                  draggable={!BUILTIN_PLAYLIST_IDS.includes(playlist.id)}
                  onDragStart={(e) => handleDragStart(e, playlist.id)}
                  onDragEnd={handleDragEnd}
                  onDragOver={(e) => handleDragOver(e, playlist.id)}
                  onDrop={(e) => handleDrop(e, playlist.id)}
                  onContextMenu={(e) =>
                    handlePlaylistContextMenu(e, playlist.id)
                  }
                  onClick={() => void selectPlaylist(playlist.id)}
                >
                  <PlaylistArtwork
                    trackPath={playlist.track_path}
                    className="playlist-card-artwork"
                    icon={builtInPlaylistIcon(playlist.id, 32)}
                  />
                  <div className="playlist-card-info">
                    <h3 className="playlist-card-name">{playlist.name}</h3>
                    <span className="playlist-card-count">
                      {playlist.track_count} tracks
                      {playlist.kind === "dynamic" && (
                        <span className="playlist-card-kind">
                          <Sparkles size={9} /> Smart
                        </span>
                      )}
                    </span>
                  </div>
                  <div className="playlist-card-actions">
                    <button
                      className="playlist-card-play"
                      onClick={(e) => {
                        e.stopPropagation();
                        void playPlaylist(playlist.id);
                      }}
                      aria-label={`Play ${playlist.name}`}
                    >
                      <Play size={20} />
                    </button>
                    {!BUILTIN_PLAYLIST_IDS.includes(playlist.id) && (
                      <button
                        className="playlist-card-more"
                        onClick={(e) => {
                          e.stopPropagation();
                          handlePlaylistContextMenu(e, playlist.id);
                        }}
                        aria-label="More options"
                      >
                        <MoreVertical size={16} />
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : (
        <section
          className="playlist-detail"
          onScroll={handlePlaylistContentScroll}
        >
          <header
            ref={detailHeaderRef}
            className={`library-detail-header${isDetailHeaderCollapsed ? " is-collapsed" : ""}`}
            style={
              {
                "--library-detail-art": currentArtwork
                  ? `url("${currentArtwork}")`
                  : "none",
              } as CSSProperties
            }
          >
            {currentArtwork && (
              <div
                className="library-detail-hero-backdrop"
                aria-hidden="true"
              />
            )}
            <div
              className={`library-detail-artwork${currentArtwork ? " is-image" : ""}`}
            >
              {currentArtwork ? (
                <img src={currentArtwork} alt="" />
              ) : (
                builtInPlaylistIcon(selectedPlaylistId ?? -1, 32)
              )}
            </div>
            <div className="library-detail-copy">
              <div className="library-detail-eyebrow-row">
                <span className="library-detail-eyebrow">
                  {selectedPlaylistId === FAVORITES_PLAYLIST_ID
                    ? "FAVORITES"
                    : isDynamicPlaylist
                      ? "SMART PLAYLIST"
                      : "PLAYLIST"}
                </span>
              </div>
              {isRenaming ? (
                <input
                  type="text"
                  value={renameValue}
                  onChange={(e) => setRenameValue(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleConfirmRename()}
                  onBlur={handleConfirmRename}
                  autoFocus
                  className="playlist-rename-input"
                />
              ) : (
                <h2
                  title={currentPlaylist?.name}
                  onContextMenu={(e) =>
                    currentPlaylist &&
                    handlePlaylistContextMenu(e, currentPlaylist.id)
                  }
                >
                  {currentPlaylist?.name}
                </h2>
              )}
              <div className="library-detail-meta-row">
                <span className="library-detail-meta">
                  {[`${filteredTracks.length} tracks`, collectionDuration]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </div>
            </div>
            <div className="library-detail-header-actions">
              <button
                type="button"
                className="library-detail-action is-play"
                onClick={() => void playLoadedPlaylist()}
                disabled={!filteredTracks.length}
                title={`Play ${currentPlaylist?.name ?? "playlist"}`}
              >
                <Play size={14} fill="currentColor" />
                <span>Play</span>
              </button>
              <button
                type="button"
                className="library-detail-action"
                onClick={() => void playLoadedPlaylist(true)}
                disabled={!filteredTracks.length}
                title={`Shuffle ${currentPlaylist?.name ?? "playlist"}`}
              >
                <Shuffle size={14} />
                <span>Shuffle</span>
              </button>
              {isDynamicPlaylist && currentPlaylist && (
                <button
                  type="button"
                  className="library-detail-action"
                  onClick={() => handleOpenSmartEditor(currentPlaylist.id)}
                  title="Edit smart playlist rules"
                >
                  <SlidersHorizontal size={14} />
                  <span>Rules</span>
                </button>
              )}
            </div>
          </header>

          <div className="playlist-track-list">
            {filteredTracks.length === 0 ? (
              <div className="playlist-empty-state">
                <Music2 size={48} />
                <h2>No tracks</h2>
                <p>
                  {selectedPlaylistId === FAVORITES_PLAYLIST_ID
                    ? "Favorite tracks from the Library appear here."
                    : "Add tracks from the Library using the track options menu."}
                </p>
              </div>
            ) : (
              <div
                className="playlist-track-table"
                onDragOver={handleTrackDragOver}
                onDrop={handleTrackDrop}
              >
                <div className="playlist-track-header">
                  <div className="playlist-track-col playlist-track-col-number">
                    #
                  </div>
                  <div
                    className="playlist-track-col playlist-track-col-title"
                    onClick={() => handleSortColumnToggle("title")}
                  >
                    Title{" "}
                    {sortState?.key === "title" &&
                      (sortState.direction === "asc" ? (
                        <ChevronUp />
                      ) : (
                        <ChevronDown />
                      ))}
                  </div>
                  <div
                    className="playlist-track-col playlist-track-col-artist"
                    onClick={() => handleSortColumnToggle("artist")}
                  >
                    Artist{" "}
                    {sortState?.key === "artist" &&
                      (sortState.direction === "asc" ? (
                        <ChevronUp />
                      ) : (
                        <ChevronDown />
                      ))}
                  </div>
                  <div
                    className="playlist-track-col playlist-track-col-album"
                    onClick={() => handleSortColumnToggle("album")}
                  >
                    Album{" "}
                    {sortState?.key === "album" &&
                      (sortState.direction === "asc" ? (
                        <ChevronUp />
                      ) : (
                        <ChevronDown />
                      ))}
                  </div>
                  <div
                    className="playlist-track-col playlist-track-col-duration"
                    onClick={() => handleSortColumnToggle("duration")}
                  >
                    Duration{" "}
                    {sortState?.key === "duration" &&
                      (sortState.direction === "asc" ? (
                        <ChevronUp />
                      ) : (
                        <ChevronDown />
                      ))}
                  </div>
                </div>
                {filteredTracks.map((track, index) => {
                  const isSelected = selectedTrack?.id === track.id;
                  const isPlaying = playingTrackId === track.id;
                  return (
                    <div
                      key={track.id}
                      className={`playlist-track-row${isSelected ? " selected" : ""}${isPlaying ? " playing" : ""}`}
                      draggable={!isDynamicPlaylist}
                      onDragStart={
                        isDynamicPlaylist
                          ? undefined
                          : (e) => handleTrackDragStart(e, track)
                      }
                      onContextMenu={(e) => handleTrackContextMenu(e, track)}
                      onClick={() => setSelectedTrack(track)}
                    >
                      <div className="playlist-track-col playlist-track-col-number">
                        {index + 1}
                        {isPlaying && (
                          <span className="playing-indicator">
                            <Music2 size={12} />
                          </span>
                        )}
                      </div>
                      <div className="playlist-track-col playlist-track-col-title">
                        <TrackRow
                          track={track}
                          index={index}
                          isSelected={isSelected}
                          isPlaying={isPlaying}
                          compact
                          showIndex={false}
                          visibleColumns={{
                            artist: false,
                            album: false,
                            codec: false,
                          }}
                          onPlay={() => {
                            if (!selectedPlaylistId) return;
                            const playlistIndex = playlistTracks.findIndex(
                              (item) => item.id === track.id,
                            );
                            void playPlaylist(
                              selectedPlaylistId,
                              Math.max(playlistIndex, 0),
                            );
                          }}
                        />
                      </div>
                      <div className="playlist-track-col playlist-track-col-artist">
                        {track.artist || "Unknown Artist"}
                      </div>
                      <div className="playlist-track-col playlist-track-col-album">
                        {track.album || "Unknown Album"}
                      </div>
                      <div className="playlist-track-col playlist-track-col-duration">
                        {formatDuration(track.duration_sec)}
                      </div>
                      {!isDynamicPlaylist && (
                        <button
                          className="playlist-track-remove"
                          aria-label={`Remove ${track.title || "track"} from ${selectedPlaylistId === FAVORITES_PLAYLIST_ID ? "favorites" : "playlist"}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            void removeTrackFromPlaylist(
                              selectedPlaylistId!,
                              track.id,
                            ).catch((reason: unknown) =>
                              setError(
                                reason instanceof Error
                                  ? reason.message
                                  : String(reason),
                              ),
                            );
                          }}
                        >
                          <X size={14} />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      )}

      {isContextMenuOpen && contextMenuPlaylistId && (
        <div
          className="context-menu"
          style={{ left: contextMenuPosition.x, top: contextMenuPosition.y }}
          role="menu"
        >
          {playlists.find(
            (playlist) => playlist.id === contextMenuPlaylistId,
          )?.kind === "dynamic" ? (
            <button
              role="menuitem"
              onClick={() => handleOpenSmartEditor(contextMenuPlaylistId!)}
            >
              <Sparkles size={14} /> Edit rules
            </button>
          ) : (
            <button
              role="menuitem"
              onClick={() => handleRenamePlaylist(contextMenuPlaylistId!)}
            >
              <Edit2 size={14} /> Rename
            </button>
          )}
          <button
            role="menuitem"
            className="danger"
            onClick={() => handleDeletePlaylist(contextMenuPlaylistId!)}
          >
            <Trash2 size={14} /> Delete
          </button>
        </div>
      )}

      {isTrackContextMenuOpen && trackContextMenuTrack && (
        <div
          className="context-menu"
          style={{
            left: trackContextMenuPosition.x,
            top: trackContextMenuPosition.y,
          }}
          role="menu"
        >
          <button
            role="menuitem"
            onClick={() => {
              setIsTrackContextMenuOpen(false);
              if (selectedPlaylistId) {
                const index = playlistTracks.findIndex(
                  (track) => track.id === trackContextMenuTrack.id,
                );
                void playPlaylist(selectedPlaylistId, Math.max(index, 0));
              }
            }}
          >
            <Play size={14} /> Play
          </button>
          <button role="menuitem">
            <Share2 size={14} /> Share
          </button>
          {!isDynamicPlaylist && (
            <>
              <hr />
              <button
                role="menuitem"
                className="danger"
                onClick={() => {
                  selectedPlaylistId &&
                    void removeTrackFromPlaylist(
                      selectedPlaylistId,
                      trackContextMenuTrack.id,
                    ).catch((reason: unknown) =>
                      setError(
                        reason instanceof Error
                          ? reason.message
                          : String(reason),
                      ),
                    );
                  setIsTrackContextMenuOpen(false);
                }}
              >
                <X size={14} /> Remove from{" "}
                {selectedPlaylistId === FAVORITES_PLAYLIST_ID
                  ? "favorites"
                  : "playlist"}
              </button>
            </>
          )}
        </div>
      )}

      {isCreatePlaylistModalOpen && (
        <div
          className="modal-overlay"
          onClick={() => setIsCreatePlaylistModalOpen(false)}
        >
          <div className="modal-content" onClick={(e) => e.stopPropagation()}>
            <header className="modal-header">
              <h2>Create Playlist</h2>
              <button
                className="modal-close"
                onClick={() => setIsCreatePlaylistModalOpen(false)}
                aria-label="Close"
              >
                <X size={20} />
              </button>
            </header>
            <form
              onSubmit={(e) => void submitPlaylist(e)}
              className="modal-body"
            >
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Playlist name"
                autoFocus
                maxLength={80}
                className="modal-input"
              />
              <div className="modal-actions">
                <button
                  type="button"
                  className="modal-button secondary"
                  onClick={() => setIsCreatePlaylistModalOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="modal-button primary"
                  disabled={!name.trim()}
                >
                  Create
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {isSmartEditorOpen && (
        <DynamicPlaylistEditor
          key={editingSmartId ?? "new"}
          initialName={editingSmartPlaylist?.name ?? ""}
          initialRules={smartEditorRules}
          busy={smartEditorBusy}
          error={smartEditorError}
          onCancel={() => {
            setIsSmartEditorOpen(false);
            setEditingSmartId(null);
            setSmartEditorError(null);
          }}
          onSave={(playlistName, rules) =>
            void handleSaveSmartPlaylist(playlistName, rules)
          }
        />
      )}
    </div>
  );
}

// Helper icons
function ChevronUp({ size = 12 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
    >
      <polyline points="18 15 12 9 6 15" />
    </svg>
  );
}
function ChevronDown({ size = 12 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
    >
      <polyline points="6 9 12 15 18 9" />
    </svg>
  );
}
