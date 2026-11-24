import { useEffect, useState } from "react";
import {
  BrowserRouter, Routes, Route, NavLink, Link,
} from "react-router-dom";
import {
  AudioLines, BarChart3, BookOpen, Grid2X2, ListMusic,
  Settings as SettingsIconComponent
} from "lucide-react";
import { useStore } from "./store";
import { onScanProgress, systemStats } from "./lib/api";
import { Library } from "./pages/Library";
import { Settings } from "./pages/Settings";
import { Home } from "./pages/Home";
import { Playlists } from "./pages/Playlists";
import { Stats } from "./pages/Stats";

export default function App() {
  const setScanProgress = useStore((s) => s.setScanProgress);
  const scanProgress = useStore((s) => s.scanProgress);
  const isScanning = !!scanProgress && !scanProgress.finished;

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
    const store = useStore.getState();
    void store.loadPlaylists().catch((error: unknown) => console.error("Could not load playlists", error));
    void store.loadTrackPreferences().catch((error: unknown) => console.error("Could not load track ratings", error));
  }, []);

  const navItems = [
    { id: 'home', label: 'Home', icon: <Grid2X2 size={18} /> },
    { id: 'library', label: 'Library', icon: <BookOpen size={18} /> },
    { id: 'playlists', label: 'Playlists', icon: <ListMusic size={18} /> },
    { id: 'stats', label: 'Stats', icon: <BarChart3 size={18} /> },
  ];

  return (
    <BrowserRouter>
      <div className="app-shell">
        <header className="app-titlebar" data-tauri-drag-region>
          <div className="window-lights" aria-hidden="true"><i /><i /><i /></div>
          <Link to="/" className="titlebar-brand"><AudioLines size={12} /> ASTRA<span className="titlebar-version"> v0.8.0-beta</span><span className="titlebar-separator">·</span><span className="titlebar-version">947ec5b</span></Link>
          <TitlebarStats />
        </header>

        <div className="app-workspace">
          <aside className="app-sidebar">
            <div className="sidebar-live"><span className="live-dot" /><span>EDIT</span></div>
            <nav className="sidebar-nav" aria-label="Main navigation">
              {navItems.map((item) => (
                <NavLink
                  key={item.id}
                  to={item.id === 'home' ? '/' : `/${item.id}`}
                  end={item.id === 'home'}
                  className={({ isActive }) => `sidebar-link${isActive ? " active" : ""}${isScanning ? " disabled" : ""}`}
                  title={isScanning ? "Library scanning in progress" : item.label}
                  aria-label={item.label}
                  aria-disabled={isScanning}
                  onClick={isScanning ? (e) => e.preventDefault() : undefined}
                >
                  {item.icon}
                </NavLink>
              ))}
            </nav>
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

          <main className="app-main">
            <div className="route-content">
              <Routes>
                <Route path="/" element={<Home />} />
                <Route path="/library" element={<Library />} />
                <Route path="/settings" element={<Settings />} />
                <Route path="/playlists" element={<Playlists />} />
                <Route path="/stats" element={<Stats />} />
              </Routes>
            </div>
          </main>
        </div>
      </div>
    </BrowserRouter>
  );
}

function TitlebarStats() {
  const [fps, setFps] = useState(0);
  const [mem, setMem] = useState<{ used: number; total: number } | null>(null);
  const [cpu, setCpu] = useState(0);

  // FPS tied to the monitor's native refresh rate when the browser reports it,
  // falling back to a live requestAnimationFrame measurement otherwise.
  useEffect(() => {
    const refreshRate = (screen as any).refreshRate;
    if (refreshRate && refreshRate > 0) {
      setFps(refreshRate);
      return;
    }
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

  // Memory + CPU polled from the Rust backend.
  useEffect(() => {
    let cancelled = false;
    const loop = async () => {
      if (cancelled) return;
      try {
        const s = await systemStats();
        setMem({ used: s.memory_used_mb, total: s.memory_total_mb });
        setCpu(Math.round(s.cpu_percent));
      } catch {
        // backend unavailable; leave previous values
      }
      if (!cancelled) setTimeout(loop, 1000);
    };
    void loop();
    return () => { cancelled = true; };
  }, []);

  if (!mem) return null;
  return (
    <div className="titlebar-stats">
      <span className="titlebar-stat-label">FPS</span>
      <span className="titlebar-stat-value">{fps}</span>
      <span className="titlebar-stat-label">CPU</span>
      <span className="titlebar-stat-value">{cpu}%</span>
      <span className="titlebar-stat-label">MEM</span>
      <span className="titlebar-stat-value">{mem.used}/{mem.total}MB</span>
    </div>
  );
}