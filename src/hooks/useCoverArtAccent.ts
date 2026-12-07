import { useEffect } from "react";
import { useAudioStore } from "@/stores/useAudioStore";
import { useStore } from "@/store";
import {
  THEME_PRESETS,
  useThemeStore,
  type CoverArtAccentMethod,
} from "@/stores/themeStore";
import { extractCoverArtAccent } from "@/lib/coverArtAccent";

const cache = new Map<string, string | null>();
const MAX_CACHE_ENTRIES = 128;

function cacheSet(key: string, value: string | null) {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

export function useCoverArtAccent() {
  const trackPath = useAudioStore((state) => state.state.track?.path ?? null);
  const artUrl = useStore((state) =>
    trackPath ? state.artCache[trackPath] : undefined,
  );
  const preloadTrackArt = useStore((state) => state.preloadTrackArt);
  const accentSource = useThemeStore((state) => state.accentSource);
  const method = useThemeStore((state) => state.coverArtAccentMethod);
  const presetId = useThemeStore((state) => state.presetId);
  const setCoverArtAccent = useThemeStore((state) => state.setCoverArtAccent);
  const isLight = Boolean(
    THEME_PRESETS.find((preset) => preset.id === presetId)?.isLight,
  );

  useEffect(() => {
    if (accentSource !== "cover-art") {
      setCoverArtAccent(null);
      return;
    }
    if (!trackPath) {
      setCoverArtAccent(null);
      return;
    }
    if (!artUrl) {
      void preloadTrackArt(trackPath);
      setCoverArtAccent(null);
      return;
    }

    const key = `${artUrl}|${method}|${isLight ? "light" : "dark"}`;
    if (cache.has(key)) {
      setCoverArtAccent(cache.get(key) ?? null);
      return;
    }

    let cancelled = false;
    void extractCoverArtAccent(
      artUrl,
      method as CoverArtAccentMethod,
      isLight,
    ).then((accent) => {
      if (cancelled) return;
      cacheSet(key, accent);
      setCoverArtAccent(accent);
    });
    return () => {
      cancelled = true;
    };
  }, [
    accentSource,
    artUrl,
    isLight,
    method,
    preloadTrackArt,
    setCoverArtAccent,
    trackPath,
  ]);
}
