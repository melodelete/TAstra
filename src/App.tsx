import { useEffect, useMemo, useState, type CSSProperties } from "react";
import {
  BrowserRouter,
  Routes,
  Route,
  NavLink,
  Link,
  useLocation,
} from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import {
  BarChart3,
  BookOpen,
  Clock,
  Grid2X2,
  Heart,
  History,
  ListMusic,
  Minus,
  PictureInPicture2,
  Settings as SettingsIconComponent,
  SlidersHorizontal,
  Square,
  X,
} from "lucide-react";
import { useStore } from "./store";
import "./stores/themeStore";
import {
  appStats,
  onFlacIntegrityComplete,
  onFlacIntegrityProgress,
  onScanProgress,
  FAVORITES_PLAYLIST_ID,
} from "./lib/api";
import { Library } from "./pages/Library";
import { Settings } from "./pages/Settings";
import { Home } from "./pages/Home";
import { Playlists } from "./pages/Playlists";
import { Stats } from "./pages/Stats";
import { Equalizer } from "./pages/Equalizer";
import { AnalyzerRack } from "./components/analyzer/AnalyzerRack";
import { ScopePopout } from "./components/analyzer/ScopePopout";
import { MiniPlayer } from "./components/mini/MiniPlayer";
import { NowPlayingBar } from "./components/NowPlayingBar";
import { LyricsPanel } from "./components/player/LyricsPanel";
import { FullscreenMode } from "./components/player/FullscreenMode";
import { openMiniPlayer } from "./lib/miniPlayerWindow";
import { useAudioEvents } from "./hooks/useAudioEvents";
import { useCoverArtAccent } from "./hooks/useCoverArtAccent";
import { useDiscordStore } from "./stores/discordStore";
import { usePhoneRemoteStore } from "./stores/phoneRemoteStore";
import { usePhoneRemoteCommands } from "./hooks/usePhoneRemoteCommands";
import { useMediaSession } from "./hooks/useMediaSession";
import { usePlaybackShortcuts } from "./hooks/usePlaybackShortcuts";
import { useListeningHistory } from "./hooks/useListeningHistory";
import { useVisualizerFrames } from "./hooks/useVisualizerFrames";
import { useMiniPlayerHost } from "./hooks/useMiniPlayerHost";
import { useVisualizerStore } from "./stores/visualizerStore";
import { useIntegrityStore } from "./stores/integrityStore";
import { useAudioStore } from "./stores/useAudioStore";
import { SCOPE_KINDS, type ScopeKind } from "./types/visualizer";
import type { NativeDspSettings } from "./types/audio";
import { nativeEqFilterType } from "./types/audio";

const IS_MAC =
  typeof navigator !== "undefined" &&
  /Macintosh|MacIntel|MacPPC|Mac68K/.test(navigator.userAgent);

async function runWindowCommand(
  command: "minimize" | "toggleMaximize" | "close",
) {
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
    return;
  }
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow()[command]();
  } catch (error) {
    console.error("Window command failed", error);
  }
}

function SidebarPlaylistLinks({ disabled }: { disabled: boolean }) {
  const location = useLocation();
  const playlists = useStore((state) => state.playlists);
  const artCache = useStore((state) => state.artCache);
  const preloadTrackArt = useStore((state) => state.preloadTrackArt);
  const selectedPlaylist = new URLSearchParams(location.search).get("playlist");

  // Favorites is always first. The next two slots are actual playlists the
  // user has played most recently, falling back to any unplayed playlists.
  const recentPlaylists = useMemo(() => {
    const played = playlists
      .filter((playlist) => playlist.id >= 0 && playlist.last_played)
      .sort((a, b) => (b.last_played ?? "").localeCompare(a.last_played ?? ""));
    const unplayed = playlists.filter(
      (playlist) => playlist.id >= 0 && !playlist.last_played,
    );
    return [...played, ...unplayed].slice(0, 2);
  }, [playlists]);

  useEffect(() => {
    for (const playlist of recentPlaylists) {
      if (playlist.track_path && !artCache[playlist.track_path]) {
        void preloadTrackArt(playlist.track_path);
      }
    }
  }, [artCache, preloadTrackArt, recentPlaylists]);

  const links = [
    {
      id: FAVORITES_PLAYLIST_ID,
      label: "Favorites",
      trackPath: null,
      icon: <Heart size={18} />,
    },
    ...recentPlaylists.map((playlist, index) => ({
      id: playlist.id,
      label: playlist.name,
      trackPath: playlist.track_path,
      icon: index === 0 ? <History size={18} /> : <Clock size={18} />,
    })),
  ];

  return (
    <nav className="sidebar-playlists" aria-label="Playlists">
      {links.map((link) => {
        const active =
          location.pathname === "/playlists" &&
          selectedPlaylist === String(link.id);
        return (
          <NavLink
            key={link.id}
            to={`/playlists?playlist=${link.id}`}
            state={{ fromSidebar: true }}
            className={() =>
              `sidebar-link sidebar-playlist-link${active ? " active" : ""}${disabled ? " disabled" : ""}`
            }
            title={disabled ? "Library scanning in progress" : link.label}
            aria-label={link.label}
            aria-disabled={disabled}
            onClick={disabled ? (event) => event.preventDefault() : undefined}
          >
            {link.trackPath && artCache[link.trackPath] ? (
              <img
                className="sidebar-playlist-art"
                src={artCache[link.trackPath]}
                alt=""
              />
            ) : (
              link.icon
            )}
          </NavLink>
        );
      })}
    </nav>
  );
}

export default function App() {
  const params = new URLSearchParams(window.location.search);
  if (params.get("mini") === "1") return <MiniPlayer />;

  const popoutScopeParam = params.get("scope");
  const popoutScope: ScopeKind | null =
    SCOPE_KINDS.find((scope) => scope === popoutScopeParam) ?? null;
  if (popoutScope) return <ScopePopout scope={popoutScope} />;

  return <MainApp />;
}

function MainApp() {
  const setScanProgress = useStore((s) => s.setScanProgress);
  const setFlacIntegrityProgress = useIntegrityStore((s) => s.setProgress);
  const setFlacIntegrityReport = useIntegrityStore((s) => s.setReport);
  const scanProgress = useStore((s) => s.scanProgress);
  const isScanning = !!scanProgress && !scanProgress.finished;
  const masterEnabled = useVisualizerStore((state) => state.masterEnabled);
  const miniVisualizer = useVisualizerStore((state) => state.miniVisualizer);
  const rackHeight = useVisualizerStore((state) => state.rackHeight);
  const editing = useVisualizerStore((state) => state.editing);
  const spectrumSettings = useVisualizerStore(
    (state) => state.settingsByScope.spectrum,
  );
  const setMasterEnabled = useVisualizerStore(
    (state) => state.setMasterEnabled,
  );
  const toggleEditing = useVisualizerStore((state) => state.toggleEditing);

  const outputMode = useAudioStore((state) => state.outputMode);
  const eqBands = useAudioStore((state) => state.bands);
  const eqEnabled = useAudioStore((state) => state.enabled);
  const dspLimiterEnabled = useAudioStore((state) => state.dspLimiterEnabled);
  const dspPreampDb = useAudioStore((state) => state.dspPreampDb);
  const spatialEnabled = useAudioStore((state) => state.spatialEnabled);
  const spatialWidth = useAudioStore((state) => state.spatialWidth);
  const spatialCrossfeed = useAudioStore((state) => state.spatialCrossfeed);
  const normalizationEnabled = useAudioStore(
    (state) => state.normalizationEnabled,
  );
  const normalizationMode = useAudioStore((state) => state.normalizationMode);
  const stereoUpmixEnabled = useAudioStore((state) => state.stereoUpmixEnabled);
  const [appVisible, setAppVisible] = useState(
    () =>
      typeof document === "undefined" || document.visibilityState !== "hidden",
  );

  useAudioEvents();
  useCoverArtAccent();
  useMediaSession();
  usePhoneRemoteCommands();
  useEffect(() => {
    void useDiscordStore.getState().initialize();
    void usePhoneRemoteStore.getState().initialize();
  }, []);
  usePlaybackShortcuts();
  useListeningHistory();
  useVisualizerFrames();
  useMiniPlayerHost();

  useEffect(() => {
    const updateVisibility = () =>
      setAppVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", updateVisibility);
    return () =>
      document.removeEventListener("visibilitychange", updateVisibility);
  }, []);

  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    void invoke("audio_set_visualizer_settings", {
      settings: {
        // The mini player can show a backdrop analyzer even when the rack is off.
        // Stop producing frames while the main window is hidden unless the
        // separate mini player still needs them.
        enabled: (masterEnabled && appVisible) || miniVisualizer !== "off",
        fft_size: spectrumSettings.fftSize,
        spectrum_smoothing: spectrumSettings.smoothing,
      },
    }).catch((error: unknown) =>
      console.error("Could not configure analyser", error),
    );
  }, [
    appVisible,
    masterEnabled,
    miniVisualizer,
    spectrumSettings.fftSize,
    spectrumSettings.smoothing,
  ]);

  useEffect(() => {
    // Bit-perfect must remain untouched. Every processed path receives the
    // same native DSP settings; Standard keeps app volume in PcmRenderer.
    if (outputMode === "bitperfect" || !("__TAURI_INTERNALS__" in window))
      return;
    const settings: NativeDspSettings = {
      eq_enabled: eqEnabled,
      preamp_db: dspPreampDb,
      limiter_enabled: dspLimiterEnabled,
      bands: eqBands.map((band) => ({
        index: band.index,
        enabled: band.enabled,
        filter_type: nativeEqFilterType(band.filterType),
        frequency: band.frequency,
        gain_db: band.gainDb,
        q: band.q,
      })),
      spatial: {
        enabled: spatialEnabled,
        width: spatialWidth,
        crossfeed: spatialCrossfeed,
      },
      normalization: {
        enabled: normalizationEnabled,
        mode: normalizationMode,
      },
      stereo_upmix: stereoUpmixEnabled,
    };
    void invoke("audio_set_native_dsp_settings", { settings }).catch(
      (error: unknown) =>
        console.error("Could not configure native DSP", error),
    );
  }, [
    dspLimiterEnabled,
    dspPreampDb,
    eqBands,
    eqEnabled,
    normalizationEnabled,
    normalizationMode,
    outputMode,
    spatialEnabled,
    spatialCrossfeed,
    spatialWidth,
    stereoUpmixEnabled,
  ]);

  useEffect(() => {
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    void (async () => {
      unsubscribe = await onScanProgress(setScanProgress);
      if (cancelled) unsubscribe();
    })();
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [setScanProgress]);

  useEffect(() => {
    let cancelled = false;
    let unsubscribeProgress: (() => void) | undefined;
    let unsubscribeComplete: (() => void) | undefined;
    void (async () => {
      [unsubscribeProgress, unsubscribeComplete] = await Promise.all([
        onFlacIntegrityProgress(setFlacIntegrityProgress),
        onFlacIntegrityComplete(setFlacIntegrityReport),
      ]);
      if (cancelled) {
        unsubscribeProgress();
        unsubscribeComplete();
      }
    })();
    return () => {
      cancelled = true;
      unsubscribeProgress?.();
      unsubscribeComplete?.();
    };
  }, [setFlacIntegrityProgress, setFlacIntegrityReport]);

  useEffect(() => {
    const store = useStore.getState();
    void store
      .loadPlaylists()
      .catch((error: unknown) =>
        console.error("Could not load playlists", error),
      );
    void store
      .loadTrackPreferences()
      .catch((error: unknown) =>
        console.error("Could not load track ratings", error),
      );
  }, []);

  const navItems = [
    { id: "home", label: "Home", icon: <Grid2X2 size={18} /> },
    { id: "library", label: "Library", icon: <BookOpen size={18} /> },
    { id: "playlists", label: "Playlists", icon: <ListMusic size={18} /> },
    { id: "eq", label: "Equalizer", icon: <SlidersHorizontal size={18} /> },
    { id: "stats", label: "Stats", icon: <BarChart3 size={18} /> },
  ];

  return (
    <BrowserRouter>
      <div
        className={`app-shell${editing ? " is-analyzer-editing" : ""}${IS_MAC ? " is-mac" : ""}`}
        style={{ "--analyzer-height": `${rackHeight}px` } as CSSProperties}
      >
        <header className="app-titlebar" data-tauri-drag-region>
          <div className="window-lights" aria-hidden="true">
            <i />
            <i />
            <i />
          </div>
          <Link to="/" className="titlebar-brand">
            <span className="titlebar-logo" aria-hidden="true" /> TAstra
            <span className="titlebar-version"> v0.1.0-beta</span>
          </Link>
          <TitlebarStats />
          <button
            type="button"
            className="titlebar-mini-toggle"
            onClick={() => void openMiniPlayer()}
            title="Open mini player"
            aria-label="Open mini player"
          >
            <PictureInPicture2 size={13} />
          </button>
          {!IS_MAC && (
            <div className="titlebar-window-controls">
              <button
                type="button"
                onClick={() => void runWindowCommand("minimize")}
                title="Minimize"
                aria-label="Minimize"
              >
                <Minus size={14} />
              </button>
              <button
                type="button"
                onClick={() => void runWindowCommand("toggleMaximize")}
                title="Maximize or restore"
                aria-label="Maximize or restore"
              >
                <Square size={11} />
              </button>
              <button
                type="button"
                className="titlebar-window-close"
                onClick={() => void runWindowCommand("close")}
                title="Close"
                aria-label="Close"
              >
                <X size={14} />
              </button>
            </div>
          )}
        </header>

        <div className="app-workspace">
          <aside className="app-sidebar">
            {masterEnabled ? (
              <button
                type="button"
                className={`sidebar-live sidebar-editor-toggle${editing ? " is-editing" : ""}`}
                onClick={toggleEditing}
                aria-pressed={editing}
                aria-label={
                  editing ? "Close scope editor" : "Open scope editor"
                }
                title={editing ? "Close scope editor" : "Open scope editor"}
              >
                <span className="live-dot" aria-hidden="true" />
                <span
                  className={`sidebar-editor-label${editing ? " active" : ""}`}
                >
                  {editing ? "DONE" : "EDIT"}
                </span>
              </button>
            ) : (
              <div
                className="sidebar-live sidebar-editor-toggle sidebar-editor-placeholder"
                aria-hidden="true"
              >
                <span className="live-dot" />
              </div>
            )}
            <nav className="sidebar-nav" aria-label="Main navigation">
              {navItems.map((item) => (
                <NavLink
                  key={item.id}
                  to={item.id === "home" ? "/" : `/${item.id}`}
                  end={item.id === "home"}
                  className={({ isActive }) =>
                    `sidebar-link${isActive ? " active" : ""}${isScanning ? " disabled" : ""}`
                  }
                  title={
                    isScanning ? "Library scanning in progress" : item.label
                  }
                  aria-label={item.label}
                  aria-disabled={isScanning}
                  onClick={isScanning ? (e) => e.preventDefault() : undefined}
                >
                  {item.icon}
                </NavLink>
              ))}
            </nav>
            <SidebarPlaylistLinks disabled={isScanning} />
            <div className="sidebar-bottom">
              <NavLink
                to="/settings"
                className={`sidebar-link${isScanning ? " disabled" : ""}`}
                title={isScanning ? "Library scanning in progress" : "Settings"}
                aria-label="Settings"
                aria-disabled={isScanning}
                onClick={isScanning ? (e) => e.preventDefault() : undefined}
              >
                <SettingsIconComponent size={17} />
              </NavLink>
            </div>
          </aside>

          <div className="app-content">
            <main className="app-main">
              {masterEnabled ? (
                <div className="analyzer-rack-shell">
                  <AnalyzerRack />
                </div>
              ) : (
                <button
                  type="button"
                  className="analyzer-rack-toggle analyzer-rack-restore-toggle"
                  onClick={() => setMasterEnabled(true)}
                >
                  Show analyzer
                </button>
              )}
              <div className="route-content">
                <Routes>
                  <Route path="/" element={<Home />} />
                  <Route path="/library" element={<Library />} />
                  <Route path="/settings" element={<Settings />} />
                  <Route path="/playlists" element={<Playlists />} />
                  <Route path="/eq" element={<Equalizer />} />
                  <Route path="/stats" element={<Stats />} />
                </Routes>
              </div>
            </main>

            <LyricsPanel />
            <NowPlayingBar />
          </div>
        </div>
      </div>

      <FullscreenMode />
    </BrowserRouter>
  );
}

function TitlebarStats() {
  const [fps, setFps] = useState(0);
  const [memMb, setMemMb] = useState<number | null>(null);
  const [cpu, setCpu] = useState(0);

  // Live requestAnimationFrame measurement, not the monitor's refresh rate.
  useEffect(() => {
    let raf: number;
    let frames = 0;
    let last = performance.now();
    const tick = () => {
      frames++;
      const now = performance.now();
      if (now - last >= 1000) {
        setFps(Math.round((frames * 1000) / (now - last)));
        frames = 0;
        last = now;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  // TAstra process memory and CPU, polled from the Rust backend.
  useEffect(() => {
    let cancelled = false;
    const loop = async () => {
      if (cancelled) return;
      try {
        const stats = await appStats();
        setMemMb(stats.memory_mb);
        setCpu(Math.round(stats.cpu_percent));
      } catch {
        // backend unavailable; leave previous values
      }
      if (!cancelled) setTimeout(loop, 1000);
    };
    void loop();
    return () => {
      cancelled = true;
    };
  }, []);

  if (memMb === null) return null;
  return (
    <div className="titlebar-stats" title="TAstra process CPU and memory usage">
      <span className="titlebar-stat-label">FPS</span>
      <span className="titlebar-stat-value">{fps}</span>
      <span className="titlebar-stat-label">CPU</span>
      <span className="titlebar-stat-value">{cpu}%</span>
      <span className="titlebar-stat-label">MEM</span>
      <span className="titlebar-stat-value">{memMb}MB</span>
    </div>
  );
}
