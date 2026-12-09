import {
  useEffect,
  useState,
  useCallback,
  useMemo,
  useRef,
  type ChangeEvent,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  Search,
  RefreshCw,
  Music,
  Play,
  Users,
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Columns3,
  Shuffle,
  Filter,
  ChevronLeft,
  ListPlus,
  Pencil,
  Server,
} from "lucide-react";
import { TrackRow } from "../components/TrackRow";
import { useStore } from "../store";
import { useAudioControls } from "@/hooks/useAudioEvents";
import {
  libraryAlbumTracks,
  libraryArtistTracks,
  mediaServerKey,
  trackSourceKey,
  trackSourceLabel,
  type Track,
} from "../lib/api";
import { useMediaServerStore } from "../stores/mediaServerStore";
import { toQueueTracks } from "../lib/queue";
import { useNearViewport } from "../hooks/useNearViewport";

function uniqueValues(values: (string | null | undefined)[]): string[] {
  return [
    ...new Set(
      values
        .map((value) => value?.trim())
        .filter((value): value is string => !!value),
    ),
  ];
}

function collectionYears(tracks: Track[]): string | null {
  const years = uniqueValues(tracks.map((track) => track.year))
    .filter((year) => /^\d{4}$/.test(year))
    .sort();
  if (!years.length) return null;
  return years.length > 1 ? `${years[0]}–${years[years.length - 1]}` : years[0];
}

function collectionDuration(tracks: Track[]): string | null {
  const seconds = tracks.reduce(
    (total, track) => total + Math.max(0, track.duration_sec ?? 0),
    0,
  );
  if (seconds < 60) return null;
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours && minutes) return `${hours} hr ${minutes} min`;
  if (hours) return `${hours} hr`;
  return `${minutes} min`;
}

function resizeArtistImage(file: File, maxSize = 512): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () =>
      reject(reader.error ?? new Error("Could not read image"));
    reader.onload = () => {
      const source = String(reader.result);
      const image = new Image();
      image.onerror = () => reject(new Error("Could not decode image"));
      image.onload = () => {
        const scale = Math.min(
          1,
          maxSize / Math.max(1, image.naturalWidth, image.naturalHeight),
        );
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        const context = canvas.getContext("2d");
        if (!context) {
          resolve(source);
          return;
        }
        context.fillStyle = "#0a0c0f";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", 0.86));
      };
      image.src = source;
    };
    reader.readAsDataURL(file);
  });
}

function LazyCover({
  src,
  onNeed,
  alt = "",
  className,
  fallback,
}: {
  src?: string;
  onNeed?: () => void;
  alt?: string;
  className: string;
  fallback: ReactNode;
}) {
  const onNeedRef = useRef(onNeed);
  onNeedRef.current = onNeed;
  const { ref: containerRef, near: nearViewport } =
    useNearViewport<HTMLDivElement>();

  useEffect(() => {
    if (nearViewport && !src) onNeedRef.current?.();
  }, [nearViewport, src]);

  return (
    <div className="lazy-cover" ref={containerRef}>
      {nearViewport && src ? (
        <img
          src={src}
          alt={alt}
          className={className}
          loading="lazy"
          decoding="async"
        />
      ) : (
        fallback
      )}
    </div>
  );
}

function cssPixels(value: string): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function detailCollapseDistance(element: HTMLElement | null): number {
  if (!element) return 74;
  const style = window.getComputedStyle(element);
  const expanded = cssPixels(
    style.getPropertyValue("--library-detail-header-expanded-height"),
  );
  const collapsed = cssPixels(
    style.getPropertyValue("--library-detail-header-collapsed-height"),
  );
  return Math.max(0, (expanded || 132) - (collapsed || 58));
}

export function Library() {
  const tracks = useStore((s) => s.tracks);
  const favoriteTracks = useStore((s) => s.favoriteTracks);
  const fetchTracks = useStore((s) => s.fetchTracks);
  const fetchFavoriteTracks = useStore((s) => s.fetchFavoriteTracks);
  const scan = useStore((s) => s.scan);
  const scanProgress = useStore((s) => s.scanProgress);
  const loading = useStore((s) => s.loading);
  const isScanning = !!scanProgress && !scanProgress.finished;
  const libraryView = useStore((s) => s.libraryView);
  // Preserve full LibraryView type to avoid TypeScript control flow narrowing issues
  const libView:
    | "tracks"
    | "artists"
    | "albums"
    | "genres"
    | "years"
    | "folders"
    | "favorites" = libraryView;
  const setLibraryView = useStore((s) => s.setLibraryView);
  const isBrowsingAlbum = useStore((s) => s.isBrowsingAlbum);
  const setIsBrowsingAlbum = useStore((s) => s.setIsBrowsingAlbum);
  const selectedArtist = useStore((s) => s.selectedArtist);
  const setSelectedArtist = useStore((s) => s.setSelectedArtist);
  const albums = useStore((s) => s.albums);
  const artists = useStore((s) => s.artists);
  const artistArt = useStore((s) => s.artistArt);
  const artistArtOverrides = useStore((s) => s.artistArtOverrides);
  const setArtistArtOverride = useStore((s) => s.setArtistArtOverride);
  const clearArtistArtOverride = useStore((s) => s.clearArtistArtOverride);
  const preloadArtistArt = useStore((s) => s.preloadArtistArt);
  const fetchAlbums = useStore((s) => s.fetchAlbums);
  const fetchArtists = useStore((s) => s.fetchArtists);
  const fetchAlbumTracks = useStore((s) => s.fetchAlbumTracks);
  const fetchArtistTracks = useStore((s) => s.fetchArtistTracks);
  const selectedTrack = useStore((s) => s.selectedTrack);
  const playingTrackId = useStore((s) => s.playingTrackId);
  const artCache = useStore((s) => s.artCache);
  const preloadTrackArt = useStore((s) => s.preloadTrackArt);
  const mediaServers = useMediaServerStore((s) => s.servers);
  const loadMediaServers = useMediaServerStore((s) => s.load);
  const { playCollection, queueCollection, addToQueue, setShuffle } =
    useAudioControls();
  const sourceNames = useMemo(
    () =>
      new Map(
        mediaServers.map((server) => [mediaServerKey(server), server.name]),
      ),
    [mediaServers],
  );

  const [sourceFilter, setSourceFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [sortBy, setSortBy] = useState("title");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("asc");
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [visibleColumns, setVisibleColumns] = useState({
    artist: true,
    album: true,
    codec: true,
  });
  const [categoryFilter, setCategoryFilter] = useState<string | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [showSingles, setShowSingles] = useState(true);
  const [showCollaborations, setShowCollaborations] = useState(false);
  const trackListRef = useRef<HTMLDivElement>(null);
  const detailHeaderRef = useRef<HTMLElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [containerHeight, setContainerHeight] = useState(0);
  const [detailCollapsed, setDetailCollapsed] = useState(false);
  const [queueNotice, setQueueNotice] = useState("");
  const [artistImageMenuOpen, setArtistImageMenuOpen] = useState(false);
  const [artistImageBusy, setArtistImageBusy] = useState(false);
  const artistImageControlRef = useRef<HTMLDivElement>(null);
  const artistImageInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (trackListRef.current)
      setContainerHeight(trackListRef.current.clientHeight);
  }, []);

  useEffect(() => {
    void loadMediaServers();
  }, [loadMediaServers]);

  useEffect(() => {
    if (
      sourceFilter !== "all" &&
      sourceFilter !== "local" &&
      !sourceNames.has(sourceFilter)
    ) {
      setSourceFilter("all");
    }
  }, [sourceFilter, sourceNames]);

  useEffect(() => {
    if (!queueNotice) return;
    const timer = window.setTimeout(() => setQueueNotice(""), 1800);
    return () => window.clearTimeout(timer);
  }, [queueNotice]);

  useEffect(() => {
    if (!artistImageMenuOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (
        artistImageControlRef.current &&
        !artistImageControlRef.current.contains(event.target as Node)
      ) {
        setArtistImageMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setArtistImageMenuOpen(false);
    };
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [artistImageMenuOpen]);

  const load = useCallback(() => {
    if (libView === "albums")
      void fetchAlbums(undefined, undefined, !showSingles);
    else if (libView === "artists") void fetchArtists();
    else if (libView === "favorites") void fetchFavoriteTracks();
    // Keep the album's/artist's tracks when a card was opened instead of
    // refetching the whole library over the top of them.
    else if (!isBrowsingAlbum && !selectedArtist) {
      // No artificial cap on library size — fetch every matching track.
      void fetchTracks({
        offset: 0,
        limit: 1000000,
        query: query || undefined,
      });
    }
  }, [
    libView,
    query,
    selectedArtist,
    fetchAlbums,
    fetchArtists,
    fetchFavoriteTracks,
    fetchTracks,
    isBrowsingAlbum,
    showSingles,
  ]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (scanProgress?.finished) load();
  }, [load, scanProgress?.finished]);

  // Opening an album should show its tracks in disc/track order instead of
  // the default alphabetical sort.
  useEffect(() => {
    if (isBrowsingAlbum) setSortBy("album-order");
  }, [isBrowsingAlbum]);

  const detail = useMemo(() => {
    if (isBrowsingAlbum) {
      const first = tracks[0];
      const title = first?.album || "Unknown Album";
      // Two albums can share a title; prefer the row that matches this
      // album's artist, then fall back to the title-only match.
      const album =
        albums.find(
          (entry) =>
            entry.title === title &&
            entry.album_artist === (first?.album_artist ?? null),
        ) ?? albums.find((entry) => entry.title === title);
      const credits = uniqueValues(tracks.map((track) => track.artist));
      const subtitle =
        first?.album_artist ||
        (credits.length > 1 ? "Various Artists" : credits[0]) ||
        "Unknown artist";
      const artPath =
        album?.track_path ||
        tracks.find((track) => artCache[track.path])?.path ||
        first?.path ||
        "";
      return {
        kind: "album" as const,
        eyebrow: "ALBUM",
        title,
        subtitle,
        meta: [
          collectionYears(tracks),
          `${tracks.length} tracks`,
          collectionDuration(tracks),
        ].filter((part): part is string => !!part),
        artwork: artPath ? artCache[artPath] : null,
      };
    }
    if (selectedArtist) {
      const artistAlbums = uniqueValues(
        tracks.map((track) => track.album),
      ).filter((name) => name.toLowerCase() !== "unknown album");
      const artPath = tracks.find((track) => artCache[track.path])?.path || "";
      return {
        kind: "artist" as const,
        eyebrow: "ARTIST",
        title: selectedArtist,
        subtitle: null,
        meta: [
          artistAlbums.length ? `${artistAlbums.length} albums` : null,
          `${tracks.length} tracks`,
          collectionDuration(tracks),
        ].filter((part): part is string => !!part),
        artwork:
          artistArtOverrides[selectedArtist] ||
          artistArt[selectedArtist] ||
          (artPath ? artCache[artPath] : null),
      };
    }
    return null;
  }, [
    albums,
    artCache,
    artistArt,
    artistArtOverrides,
    isBrowsingAlbum,
    selectedArtist,
    tracks,
  ]);

  useEffect(() => {
    setDetailCollapsed(false);
    setArtistImageMenuOpen(false);
    if (trackListRef.current) trackListRef.current.scrollTop = 0;
    setScrollTop(0);
  }, [detail?.kind, detail?.title]);

  const closeDetail = () =>
    selectView(detail?.kind === "album" ? "albums" : "artists");

  const handleDetailPlay = () => {
    const filtered = filterTracksBySource(tracks);
    if (!filtered.length) return;
    setShuffle(false);
    void playCollection(filtered, 0, { shuffleStart: false, shuffle: false });
  };

  const handleDetailShuffle = () => {
    const filtered = filterTracksBySource(tracks);
    if (!filtered.length) return;
    setShuffle(false);
    void playCollection(filtered, 0, { shuffleStart: true, shuffle: true });
  };

  const handleDetailQueue = () => {
    const filtered = filterTracksBySource(tracks);
    if (!filtered.length) return;
    addToQueue(toQueueTracks(filtered));
    setQueueNotice(
      `Added ${tracks.length} track${tracks.length === 1 ? "" : "s"} to queue`,
    );
  };

  const canResetArtistImage =
    detail?.kind === "artist" && !!artistArtOverrides[detail.title];

  const handleArtistImageFile = async (
    event: ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || detail?.kind !== "artist") return;
    setArtistImageBusy(true);
    try {
      setArtistArtOverride(detail.title, await resizeArtistImage(file));
      setArtistImageMenuOpen(false);
    } catch (error) {
      console.error("Could not set artist image", error);
    } finally {
      setArtistImageBusy(false);
    }
  };

  const handleArtistImageReset = () => {
    if (detail?.kind !== "artist") return;
    clearArtistArtOverride(detail.title);
    setArtistImageMenuOpen(false);
  };

  const handleScan = async () => {
    setScanError(null);
    try {
      await scan();
    } catch (error) {
      setScanError(error instanceof Error ? error.message : String(error));
    }
  };

  const handleLibraryScroll = () => {
    const container = trackListRef.current;
    if (!container) return;
    setScrollTop(container.scrollTop);
    if (!detail) return;
    const distance = detailCollapseDistance(detailHeaderRef.current);
    const maxScrollTop = Math.max(
      0,
      container.scrollHeight - container.clientHeight,
    );
    setDetailCollapsed((collapsed) => {
      if (collapsed) return container.scrollTop > 8;
      return container.scrollTop > 40 && maxScrollTop - distance > 8;
    });
  };

  const selectView = (
    view:
      | "tracks"
      | "albums"
      | "artists"
      | "genres"
      | "years"
      | "folders"
      | "favorites",
  ) => {
    setLibraryView(view);
    setCategoryFilter(null);
    setSelectedArtist(null);
    setSortBy("title");
    setSortDirection("asc");
    setIsBrowsingAlbum(false);
  };

  const folderLabel = useCallback(
    (track: Track) => {
      const source = trackSourceKey(track.path);
      if (source !== "local") {
        return sourceNames.get(source) ?? trackSourceLabel(track.path);
      }
      return (
        track.path.replace(/\\/g, "/").split("/").slice(0, -1).pop() || "Music"
      );
    },
    [sourceNames],
  );

  const categories = useMemo(() => {
    const categoryKey: (track: Track) => string | null =
      libView === "genres"
        ? (track) => track.genre?.trim() || null
        : libView === "years"
          ? (track) => track.year?.trim() || null
          : folderLabel;
    const counts = new Map<string, number>();
    for (const track of tracks) {
      if (sourceFilter !== "all" && trackSourceKey(track.path) !== sourceFilter)
        continue;
      const key = categoryKey(track);
      if (!key) continue;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const normalizedQuery = query.trim().toLocaleLowerCase();
    const direction = sortDirection === "asc" ? 1 : -1;
    return [...counts]
      .filter(
        ([name]) =>
          !normalizedQuery ||
          name.toLocaleLowerCase().includes(normalizedQuery),
      )
      .sort(
        ([a], [b]) =>
          direction * a.localeCompare(b, undefined, { numeric: true }),
      );
  }, [folderLabel, libView, query, sortDirection, sourceFilter, tracks]);

  const sourcesByAlbum = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const track of tracks) {
      if (!track.album) continue;
      const key = `${track.album}\u0000${track.album_artist ?? ""}`;
      const sources = map.get(key) ?? new Set<string>();
      sources.add(trackSourceKey(track.path));
      map.set(key, sources);
    }
    return map;
  }, [tracks]);

  const sourcesByArtist = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const track of tracks) {
      const sources = trackSourceKey(track.path);
      for (const name of [track.artist, track.album_artist]) {
        if (!name) continue;
        const set = map.get(name) ?? new Set<string>();
        set.add(sources);
        map.set(name, set);
      }
    }
    return map;
  }, [tracks]);

  const filterTracksBySource = useCallback(
    (list: Track[]) =>
      sourceFilter === "all"
        ? list
        : list.filter((track) => trackSourceKey(track.path) === sourceFilter),
    [sourceFilter],
  );

  // Albums/artists are rendered from these filtered lists so the shared search
  // box and sort control work in every library tab, not just Tracks.
  const shownAlbums = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase();
    const direction = sortDirection === "asc" ? 1 : -1;
    return albums
      .filter((album) => {
        if (sourceFilter !== "all") {
          const key = `${album.title}\u0000${album.album_artist ?? ""}`;
          const sources = sourcesByAlbum.get(key);
          if (sources && !sources.has(sourceFilter)) return false;
        }
        if (!normalizedQuery) return true;
        return `${album.title} ${album.artist ?? ""}`
          .toLocaleLowerCase()
          .includes(normalizedQuery);
      })
      .sort((a, b) => {
        if (sortBy === "duration")
          return direction * (a.track_count - b.track_count);
        if (sortBy === "artist") {
          return (
            direction *
            (a.artist ?? "").localeCompare(b.artist ?? "", undefined, {
              numeric: true,
              sensitivity: "base",
            })
          );
        }
        return (
          direction *
          a.title.localeCompare(b.title, undefined, {
            numeric: true,
            sensitivity: "base",
          })
        );
      });
  }, [albums, query, sortBy, sortDirection, sourceFilter, sourcesByAlbum]);

  const shownArtists = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase();
    const direction = sortDirection === "asc" ? 1 : -1;
    return artists
      .filter((artist) => {
        if (!showCollaborations && artist.collaboration) return false;
        if (sourceFilter !== "all") {
          const sources = sourcesByArtist.get(artist.name);
          if (sources && !sources.has(sourceFilter)) return false;
        }
        if (!normalizedQuery) return true;
        return artist.name.toLocaleLowerCase().includes(normalizedQuery);
      })
      .sort((a, b) => {
        if (sortBy === "duration")
          return direction * (a.track_count - b.track_count);
        return (
          direction *
          a.name.localeCompare(b.name, undefined, {
            numeric: true,
            sensitivity: "base",
          })
        );
      });
  }, [
    artists,
    query,
    showCollaborations,
    sortBy,
    sortDirection,
    sourceFilter,
    sourcesByArtist,
  ]);

  const shownTracks = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase();
    const sourceTracks = libView === "favorites" ? favoriteTracks : tracks;
    return sourceTracks
      .filter((track) => {
        const category =
          libView === "genres"
            ? track.genre || "Unknown genre"
            : libView === "years"
              ? track.year || "Unknown year"
              : libView === "folders"
                ? folderLabel(track)
                : null;
        const matchesSource =
          sourceFilter === "all" || trackSourceKey(track.path) === sourceFilter;
        const matchesCategory = !categoryFilter || category === categoryFilter;
        const text =
          `${track.title ?? ""} ${track.artist ?? ""} ${track.album ?? ""} ${track.genre ?? ""} ${track.path}`.toLocaleLowerCase();
        const matchesQuery = !normalizedQuery || text.includes(normalizedQuery);
        // Only hide tracks explicitly tagged as singles; remote libraries often
        // omit the album track count.
        const isSingle = track.track_total === 1;
        const matchesSinglesFilter = showSingles || !isSingle;
        return (
          matchesSource &&
          matchesCategory &&
          matchesQuery &&
          matchesSinglesFilter
        );
      })
      .sort((a, b) => {
        // Album browse keeps the backend's disc/track/path order.
        if (sortBy === "album-order") return 0;
        const direction = sortDirection === "asc" ? 1 : -1;
        if (sortBy === "duration")
          return direction * ((a.duration_sec ?? 0) - (b.duration_sec ?? 0));
        const aValue =
          sortBy === "artist"
            ? a.artist
            : sortBy === "album"
              ? a.album
              : a.title;
        const bValue =
          sortBy === "artist"
            ? b.artist
            : sortBy === "album"
              ? b.album
              : b.title;
        return (
          direction *
          (aValue ?? "").localeCompare(bValue ?? "", undefined, {
            numeric: true,
            sensitivity: "base",
          })
        );
      });
  }, [
    categoryFilter,
    favoriteTracks,
    folderLabel,
    libView,
    query,
    sortBy,
    sortDirection,
    sourceFilter,
    tracks,
    showSingles,
  ]);

  // Virtualized track list: only rows inside the scroll window (+ buffer) are
  // mounted, so artwork IPC and DOM work scale with what's visible, not library size.
  const ROW_HEIGHT = 50;
  const BUFFER = 6;

  const visibleRange = useMemo(() => {
    const start = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - BUFFER);
    const end = Math.min(
      shownTracks.length,
      Math.ceil((scrollTop + containerHeight) / ROW_HEIGHT) + BUFFER,
    );
    return { start, end };
  }, [scrollTop, containerHeight, shownTracks.length]);

  const visibleTracks = shownTracks.slice(visibleRange.start, visibleRange.end);

  const selectFirstTrack = () => {
    if (libraryView === "tracks" || libraryView === "favorites") {
      if (shownTracks.length) void playCollection(shownTracks, 0);
      return;
    }
    if (libraryView === "albums" && shownAlbums.length > 0) {
      const firstAlbum = shownAlbums[0];
      // Titles can repeat across artists, so disambiguate when the album has
      // an album artist. Compilations intentionally pass none.
      void libraryAlbumTracks(
        firstAlbum.title,
        firstAlbum.album_artist ?? undefined,
      ).then((tracks) => playCollection(filterTracksBySource(tracks), 0));
      return;
    }
    if (libraryView === "artists" && shownArtists.length > 0) {
      const firstArtist = shownArtists[0];
      void libraryArtistTracks(firstArtist.name).then((tracks) =>
        playCollection(filterTracksBySource(tracks), 0),
      );
    }
  };

  const isCategoryView =
    libView === "genres" || libView === "years" || libView === "folders";
  const isBrowsingCategories = isCategoryView && categoryFilter === null;
  const trackGridTemplate = useMemo(
    () =>
      [
        "minmax(235px, 1.55fr)",
        ...(visibleColumns.artist ? ["minmax(120px, 1fr)"] : []),
        ...(visibleColumns.album ? ["minmax(120px, 0.95fr)"] : []),
        ...(visibleColumns.codec ? ["minmax(66px, 0.4fr)"] : []),
        "minmax(68px, 0.45fr)",
      ].join(" "),
    [visibleColumns],
  );

  return (
    <div className="library-page">
      {detail && (
        <div className="library-detail-toolbar">
          <div className="library-detail-toolbar-left">
            <button
              type="button"
              className="library-detail-back"
              onClick={closeDetail}
              disabled={isScanning}
              aria-label={`Back to ${detail.kind === "album" ? "albums" : "artists"}`}
              title={
                isScanning
                  ? "Library scanning in progress"
                  : `Back to ${detail.kind === "album" ? "albums" : "artists"}`
              }
            >
              <ChevronLeft size={15} />
            </button>
            <div
              className="library-detail-breadcrumb"
              aria-label={`Library, ${detail.eyebrow.toLowerCase()} detail`}
            >
              <span>Library</span>
              <span className="library-detail-breadcrumb-separator">/</span>
              <span>{detail.eyebrow}</span>
            </div>
          </div>
          <div className="library-detail-toolbar-right">
            <div className="library-search">
              <Search size={13} />
              <input
                placeholder="Search tracks..."
                value={query}
                onChange={(event) =>
                  !isScanning && setQuery(event.target.value)
                }
                onKeyDown={(event) =>
                  event.key === "Enter" && !isScanning && load()
                }
                disabled={isScanning}
                aria-label="Search tracks"
              />
            </div>
            <button
              type="button"
              onClick={handleScan}
              className="library-action"
              disabled={isScanning}
              title={
                isScanning
                  ? "Refreshing library"
                  : "Refresh library and metadata"
              }
            >
              <RefreshCw
                size={14}
                className={isScanning ? "animate-spin" : ""}
              />
            </button>
          </div>
        </div>
      )}
      {detail ? (
        <header
          ref={detailHeaderRef}
          className={`library-detail-header${detailCollapsed ? " is-collapsed" : ""}`}
          style={
            {
              "--library-detail-art": detail.artwork
                ? `url("${detail.artwork}")`
                : "none",
            } as CSSProperties
          }
        >
          {detail.artwork && (
            <div className="library-detail-hero-backdrop" aria-hidden="true" />
          )}
          {detail.kind === "artist" ? (
            <div
              className="library-detail-artwork-control"
              ref={artistImageControlRef}
            >
              <div
                className={`library-detail-artwork is-artist${detail.artwork ? " is-image" : ""}`}
              >
                {detail.artwork ? (
                  <img src={detail.artwork} alt="" />
                ) : (
                  detail.title.charAt(0).toUpperCase()
                )}
              </div>
              <button
                type="button"
                className="library-detail-artist-edit"
                onClick={() => setArtistImageMenuOpen((open) => !open)}
                disabled={artistImageBusy || isScanning}
                aria-haspopup="menu"
                aria-expanded={artistImageMenuOpen}
                aria-label="Edit artist image"
                title="Edit artist image"
              >
                <Pencil size={11} />
              </button>
              {artistImageMenuOpen && (
                <div className="library-detail-artist-image-menu" role="menu">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => artistImageInputRef.current?.click()}
                    disabled={artistImageBusy}
                  >
                    Change image
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={handleArtistImageReset}
                    disabled={artistImageBusy || !canResetArtistImage}
                  >
                    Reset image
                  </button>
                </div>
              )}
              <input
                ref={artistImageInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif,image/bmp"
                onChange={(event) => void handleArtistImageFile(event)}
                hidden
              />
            </div>
          ) : (
            <div
              className={`library-detail-artwork${detail.artwork ? " is-image" : ""}`}
            >
              {detail.artwork ? <img src={detail.artwork} alt="" /> : "♫"}
            </div>
          )}
          <div className="library-detail-copy">
            <div className="library-detail-eyebrow-row">
              <span className="library-detail-eyebrow">{detail.eyebrow}</span>
            </div>
            <h2 title={detail.title}>{detail.title}</h2>
            <div className="library-detail-meta-row">
              <span className="library-detail-meta">
                {detail.subtitle && (
                  <>
                    {detail.subtitle !== "Various Artists" ? (
                      <button
                        type="button"
                        className="artist-name-link-inline"
                        onClick={() => void fetchArtistTracks(detail.subtitle!)}
                      >
                        {detail.subtitle}
                      </button>
                    ) : (
                      detail.subtitle
                    )}
                    {" · "}
                  </>
                )}
                {detail.meta.join(" · ")}
              </span>
            </div>
          </div>
          <div className="library-detail-header-actions">
            <button
              type="button"
              className="library-detail-action is-play"
              onClick={handleDetailPlay}
              disabled={!tracks.length || isScanning}
              title={
                isScanning
                  ? "Library scanning in progress"
                  : `Play ${detail.title}`
              }
            >
              <Play size={14} fill="currentColor" />
              <span>Play</span>
            </button>
            <button
              type="button"
              className="library-detail-action"
              onClick={handleDetailShuffle}
              disabled={!tracks.length || isScanning}
              title="Shuffle and play"
            >
              <Shuffle size={14} />
              <span>Shuffle</span>
            </button>
            <button
              type="button"
              className="library-detail-action"
              onClick={handleDetailQueue}
              disabled={!tracks.length || isScanning}
              title="Add all tracks to queue"
            >
              <ListPlus size={14} />
              <span>Queue</span>
            </button>
          </div>
          {queueNotice && (
            <span className="library-detail-notice" role="status">
              {queueNotice}
            </span>
          )}
        </header>
      ) : (
        <header className="library-heading">
          <div className="library-tabs">
            <span className="library-heading-label">LIBRARY</span>
            {(
              [
                "tracks",
                "albums",
                "artists",
                "genres",
                "years",
                "folders",
              ] as const
            ).map((view) => (
              <button
                key={view}
                className={`library-tab${libView === view ? " active" : ""}${isScanning ? " disabled" : ""}`}
                onClick={isScanning ? undefined : () => selectView(view)}
                disabled={isScanning}
                title={isScanning ? "Library scanning in progress" : undefined}
                aria-disabled={isScanning}
              >
                {view.toUpperCase()}
              </button>
            ))}
            <span className="library-count">
              {libView === "albums"
                ? `${shownAlbums.length} albums`
                : libView === "artists"
                  ? `${shownArtists.length} artists`
                  : `${shownTracks.length} tracks`}
            </span>
          </div>
          <div className="library-actions">
            {mediaServers.length > 0 && (
              <label className="library-sort library-source-filter">
                <Server size={12} />
                <span>Source:</span>
                <select
                  value={sourceFilter}
                  onChange={(event) => setSourceFilter(event.target.value)}
                  disabled={isScanning}
                  aria-label="Filter by source"
                >
                  <option value="all">All</option>
                  <option value="local">Local</option>
                  {mediaServers.map((server) => (
                    <option
                      key={mediaServerKey(server)}
                      value={mediaServerKey(server)}
                    >
                      {server.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {(libraryView === "tracks" || libraryView === "favorites") && (
              <>
                <label className="library-sort">
                  <ArrowDownWideNarrow size={12} />
                  <span>Sort:</span>
                  <select
                    value={sortBy}
                    onChange={(event) =>
                      !isScanning && setSortBy(event.target.value)
                    }
                    disabled={isScanning}
                    aria-label="Sort tracks"
                    aria-disabled={isScanning}
                  >
                    <option value="title">Title</option>
                    <option value="artist">Artist</option>
                    <option value="album">Album</option>
                    <option value="duration">Length</option>
                    {isBrowsingAlbum && (
                      <option value="album-order">Album order</option>
                    )}
                  </select>
                </label>
                <button
                  className="library-tool-button"
                  onClick={
                    isScanning
                      ? undefined
                      : () =>
                          setSortDirection((direction) =>
                            direction === "asc" ? "desc" : "asc",
                          )
                  }
                  disabled={isScanning}
                  aria-label={`Sort ${sortDirection === "asc" ? "descending" : "ascending"}`}
                  title={sortDirection === "asc" ? "Ascending" : "Descending"}
                >
                  {sortDirection === "asc" ? (
                    <ArrowUpNarrowWide size={13} />
                  ) : (
                    <ArrowDownWideNarrow size={13} />
                  )}
                  <span>{sortDirection === "asc" ? "ASC" : "DESC"}</span>
                </button>
                <div className="columns-control">
                  <button
                    className={`library-tool-button${columnsOpen ? " active" : ""}${isScanning ? " disabled" : ""}`}
                    onClick={
                      isScanning
                        ? undefined
                        : () => setColumnsOpen(!columnsOpen)
                    }
                    disabled={isScanning}
                    aria-disabled={isScanning}
                    title={
                      isScanning ? "Library scanning in progress" : undefined
                    }
                  >
                    <Columns3 size={13} />
                    <span>Columns</span>
                  </button>
                  {!isScanning && columnsOpen && (
                    <div className="columns-menu">
                      {(
                        Object.keys(
                          visibleColumns,
                        ) as (keyof typeof visibleColumns)[]
                      ).map((column) => (
                        <label key={column}>
                          <input
                            type="checkbox"
                            checked={visibleColumns[column]}
                            onChange={(event) =>
                              setVisibleColumns({
                                ...visibleColumns,
                                [column]: event.target.checked,
                              })
                            }
                          />
                          {column.toUpperCase()}
                        </label>
                      ))}
                    </div>
                  )}
                </div>
                {libView === "folders" && (
                  <button
                    className={`library-tool-button${showSingles ? " active" : ""}${isScanning ? " disabled" : ""}`}
                    onClick={
                      isScanning
                        ? undefined
                        : () => setShowSingles(!showSingles)
                    }
                    disabled={isScanning}
                    aria-disabled={isScanning}
                    aria-pressed={showSingles}
                    title={
                      isScanning
                        ? "Library scanning in progress"
                        : showSingles
                          ? "Hide singles"
                          : "Show singles"
                    }
                  >
                    <Filter size={13} />
                    <span>Singles</span>
                  </button>
                )}
                <button
                  className="library-play-action"
                  onClick={isScanning ? undefined : () => selectFirstTrack()}
                  disabled={isScanning || !shownTracks.length}
                  aria-disabled={isScanning || !shownTracks.length}
                  title={
                    isScanning ? "Library scanning in progress" : undefined
                  }
                >
                  <Play size={12} fill="currentColor" />
                  <span>PLAY</span>
                </button>
              </>
            )}
            {(libraryView === "albums" || libraryView === "artists") && (
              <>
                <label className="library-sort">
                  <ArrowDownWideNarrow size={12} />
                  <span>Sort:</span>
                  <select
                    value={sortBy}
                    onChange={(event) =>
                      !isScanning && setSortBy(event.target.value)
                    }
                    disabled={isScanning}
                    aria-label={`Sort ${libraryView}`}
                    aria-disabled={isScanning}
                  >
                    <option value="title">
                      {libView === "albums" ? "Name" : "Artist"}
                    </option>
                    {libView === "albums" && (
                      <option value="artist">Album Artist</option>
                    )}
                    <option value="duration">Track Count</option>
                  </select>
                </label>
                <button
                  className="library-tool-button"
                  onClick={
                    isScanning
                      ? undefined
                      : () =>
                          setSortDirection((direction) =>
                            direction === "asc" ? "desc" : "asc",
                          )
                  }
                  disabled={isScanning}
                  aria-label={`Sort ${sortDirection === "asc" ? "descending" : "ascending"}`}
                  title={sortDirection === "asc" ? "Ascending" : "Descending"}
                >
                  {sortDirection === "asc" ? (
                    <ArrowUpNarrowWide size={13} />
                  ) : (
                    <ArrowDownWideNarrow size={13} />
                  )}
                  <span>{sortDirection === "asc" ? "ASC" : "DESC"}</span>
                </button>
                {libView === "artists" && (
                  <button
                    className={`library-tool-button${showCollaborations ? " active" : ""}`}
                    onClick={
                      isScanning
                        ? undefined
                        : () => setShowCollaborations(!showCollaborations)
                    }
                    disabled={isScanning}
                    aria-disabled={isScanning}
                    aria-pressed={showCollaborations}
                    title={
                      isScanning
                        ? "Library scanning in progress"
                        : showCollaborations
                          ? "Hide collaborations"
                          : "Show collaborations"
                    }
                  >
                    <Users size={13} />
                    <span>Collaborations</span>
                  </button>
                )}
                {libView === "albums" && (
                  <button
                    className={`library-tool-button${showSingles ? " active" : ""}${isScanning ? " disabled" : ""}`}
                    onClick={
                      isScanning
                        ? undefined
                        : () => setShowSingles(!showSingles)
                    }
                    disabled={isScanning}
                    aria-disabled={isScanning}
                    aria-pressed={showSingles}
                    title={
                      isScanning
                        ? "Library scanning in progress"
                        : showSingles
                          ? "Hide singles"
                          : "Show singles"
                    }
                  >
                    <Filter size={13} />
                    <span>Singles</span>
                  </button>
                )}
                <button
                  className="library-play-action"
                  onClick={isScanning ? undefined : () => selectFirstTrack()}
                  disabled={
                    isScanning ||
                    (libraryView === "albums"
                      ? shownAlbums.length === 0
                      : shownArtists.length === 0)
                  }
                  aria-disabled={
                    isScanning ||
                    (libraryView === "albums"
                      ? shownAlbums.length === 0
                      : shownArtists.length === 0)
                  }
                  title={
                    isScanning ? "Library scanning in progress" : undefined
                  }
                >
                  <Play size={12} fill="currentColor" />
                  <span>PLAY</span>
                </button>
              </>
            )}
            <div className="library-search">
              <Search size={13} />
              <input
                placeholder={`Search ${libView}...`}
                value={query}
                onChange={(e) => !isScanning && setQuery(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && !isScanning && load()}
                disabled={isScanning}
                aria-disabled={isScanning}
                title={isScanning ? "Library scanning in progress" : undefined}
              />
            </div>
            <button
              onClick={handleScan}
              className="library-action"
              disabled={isScanning}
              title={
                isScanning
                  ? "Refreshing library"
                  : "Refresh library and metadata"
              }
            >
              <RefreshCw
                size={14}
                className={isScanning ? "animate-spin" : ""}
              />
            </button>
          </div>
        </header>
      )}

      {scanError && (
        <p className="library-folder-message error" role="alert">
          {scanError}
        </p>
      )}
      {isScanning && (
        <div className="library-subtoolbar">
          <div className="scan-status">
            <span>{scanProgress.current || "Scanning library…"}</span>
            <span>
              {scanProgress.done}/{scanProgress.total}
            </span>
            <div className="scan-progress">
              <span
                style={{
                  width: `${Math.min(100, (scanProgress.done / Math.max(1, scanProgress.total)) * 100)}%`,
                }}
              />
            </div>
          </div>
        </div>
      )}

      <div
        className="library-content"
        ref={trackListRef}
        onScroll={handleLibraryScroll}
      >
        {isBrowsingCategories && (
          <div className="category-grid">
            {categories.map(([name, count]) => (
              <button
                key={name}
                onClick={isScanning ? undefined : () => setCategoryFilter(name)}
                disabled={isScanning}
                aria-disabled={isScanning}
                title={isScanning ? "Library scanning in progress" : undefined}
                className={`category-card${isScanning ? " disabled" : ""}`}
              >
                <span>{name}</span>
                <small>
                  {count} {count === 1 ? "track" : "tracks"}
                </small>
              </button>
            ))}
          </div>
        )}

        {(libView === "tracks" ||
          libView === "favorites" ||
          (isCategoryView && categoryFilter !== null)) &&
          shownTracks.length > 0 && (
            <div
              className="track-table"
              style={
                { "--track-grid-template": trackGridTemplate } as CSSProperties
              }
            >
              {categoryFilter && (
                <button
                  className={`category-back${isScanning ? " disabled" : ""}`}
                  onClick={
                    isScanning ? undefined : () => setCategoryFilter(null)
                  }
                  disabled={isScanning}
                  aria-disabled={isScanning}
                  title={
                    isScanning ? "Library scanning in progress" : undefined
                  }
                >
                  ← {libView.toUpperCase()} / {categoryFilter}
                </button>
              )}
              <div className="track-table-heading">
                <span>TITLE ↓</span>
                {visibleColumns.artist && <span>ARTIST</span>}
                {visibleColumns.album && <span>ALBUM</span>}
                {visibleColumns.codec && <span>CODEC</span>}
                <span>LENGTH</span>
              </div>
              <div
                className="track-list"
                style={{
                  position: "relative",
                  height: shownTracks.length * ROW_HEIGHT,
                }}
              >
                <div style={{ height: visibleRange.start * ROW_HEIGHT }} />
                {visibleTracks.map((track: Track, localIndex: number) => {
                  const i = visibleRange.start + localIndex;
                  const isSelected = selectedTrack?.id === track.id;
                  const isPlaying = playingTrackId === track.id;
                  return (
                    <div
                      key={track.id}
                      style={{
                        position: "absolute",
                        top: i * ROW_HEIGHT,
                        width: "100%",
                      }}
                    >
                      <TrackRow
                        track={track}
                        index={i}
                        isSelected={isSelected}
                        isPlaying={isPlaying}
                        visibleColumns={visibleColumns}
                        onPlay={() => void playCollection(shownTracks, i)}
                      />
                    </div>
                  );
                })}
                <div
                  style={{
                    height: Math.max(
                      0,
                      (shownTracks.length - visibleRange.end) * ROW_HEIGHT,
                    ),
                  }}
                />
              </div>
            </div>
          )}

        {libView === "albums" && shownAlbums.length > 0 && (
          <div className="album-grid">
            {shownAlbums.map((album) => {
              const artUrl = artCache[album.track_path ?? ""];
              return (
                <div
                  key={album.id}
                  className={`album-card${isScanning ? " disabled" : ""}`}
                  onClick={
                    isScanning
                      ? undefined
                      : () => {
                          void fetchAlbumTracks(
                            album.title,
                            album.album_artist ?? undefined,
                          ).then((tracks) =>
                            queueCollection(filterTracksBySource(tracks)),
                          );
                        }
                  }
                >
                  <LazyCover
                    src={artUrl}
                    onNeed={
                      album.track_path
                        ? () => preloadTrackArt(album.track_path!)
                        : undefined
                    }
                    className="album-art"
                    fallback={
                      <div
                        className="album-art-empty album-art-initial"
                        aria-hidden="true"
                      >
                        <span className="album-art-initial-letter">
                          {album.title.trim().charAt(0).toUpperCase() || "♫"}
                        </span>
                      </div>
                    }
                  />
                  <strong>{album.title}</strong>
                  <span>
                    {album.artist || "Unknown artist"} · {album.track_count}{" "}
                    tracks
                  </span>
                  {album.track_path && (
                    <button
                      className="album-play-button"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (isScanning) return;
                        void libraryAlbumTracks(
                          album.title,
                          album.album_artist ?? undefined,
                        ).then((tracks) =>
                          playCollection(filterTracksBySource(tracks)),
                        );
                      }}
                      disabled={isScanning}
                      aria-label={`Play ${album.title}`}
                      title={
                        isScanning
                          ? "Library scanning in progress"
                          : `Play ${album.title}`
                      }
                    >
                      <Play size={14} fill="currentColor" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {libView === "artists" && shownArtists.length > 0 && (
          <div className="album-grid artist-grid">
            {shownArtists.map((artist) => {
              const artUrl =
                artistArtOverrides[artist.name] || artistArt[artist.name];
              return (
                <div
                  key={artist.name}
                  className={`album-card artist-card${isScanning ? " disabled" : ""}`}
                  onClick={
                    isScanning
                      ? undefined
                      : () => {
                          void fetchArtistTracks(artist.name).then((tracks) =>
                            queueCollection(filterTracksBySource(tracks)),
                          );
                        }
                  }
                >
                  <LazyCover
                    src={artUrl}
                    onNeed={() => preloadArtistArt(artist.name)}
                    className="album-art"
                    fallback={
                      <div
                        className="album-art-empty album-art-initial"
                        aria-hidden="true"
                      >
                        <span className="album-art-initial-letter">
                          {artist.name.trim().charAt(0).toUpperCase() || "♫"}
                        </span>
                      </div>
                    }
                  />
                  <strong>{artist.name}</strong>
                  <span>{artist.track_count} tracks</span>
                  <button
                    className="album-play-button"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (isScanning) return;
                      void libraryArtistTracks(artist.name).then((tracks) =>
                        playCollection(filterTracksBySource(tracks)),
                      );
                    }}
                    disabled={isScanning}
                    aria-label={`Play ${artist.name}`}
                    title={
                      isScanning
                        ? "Library scanning in progress"
                        : `Play ${artist.name}`
                    }
                  >
                    <Play size={14} fill="currentColor" />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {!loading &&
          (((libView === "tracks" ||
            libView === "favorites" ||
            isCategoryView) &&
            !isBrowsingCategories &&
            shownTracks.length === 0) ||
            (isBrowsingCategories && categories.length === 0) ||
            (libView === "albums" && shownAlbums.length === 0) ||
            (libView === "artists" && shownArtists.length === 0)) && (
            <div className="library-empty">
              <Music size={30} />
              <span>
                {query
                  ? "No matches found"
                  : isBrowsingCategories && libView === "genres"
                    ? "No genre metadata"
                    : isBrowsingCategories && libView === "years"
                      ? "No year metadata"
                      : libView === "favorites"
                        ? "No favorite tracks yet"
                        : "Your library is empty"}
              </span>
              <p>
                {query
                  ? "Try a different search."
                  : isBrowsingCategories &&
                      (libView === "genres" || libView === "years")
                    ? "Tracks without this tag are still available in the Tracks tab."
                    : libView === "favorites"
                      ? "Mark a track as a favorite from its options menu."
                      : "Add a music folder to start building your collection."}
              </p>
            </div>
          )}
      </div>
    </div>
  );
}
