import { useCallback, useEffect, useRef, useState } from "react";

// Shared reduced motion state - single listener for all cards
let reducedMotionState = false;
let reducedMotionInitialized = false;
const reducedMotionListeners = new Set<(value: boolean) => void>();

function initializeReducedMotion() {
  if (typeof window === "undefined" || reducedMotionInitialized) return;
  reducedMotionInitialized = true;
  const mediaQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  reducedMotionState = mediaQuery.matches;
  const handler = (e: MediaQueryListEvent) => {
    reducedMotionState = e.matches;
    reducedMotionListeners.forEach((listener) => listener(e.matches));
  };
  mediaQuery.addEventListener?.("change", handler);
}

function subscribeReducedMotion(listener: (value: boolean) => void) {
  initializeReducedMotion();
  reducedMotionListeners.add(listener);
  return () => {
    reducedMotionListeners.delete(listener);
  };
}

interface HoverRevealCardReturn {
  cardProps: {
    onMouseEnter: () => void;
    onMouseLeave: () => void;
    onFocus: () => void;
    onBlur: () => void;
  };
  reveal: boolean;
  reducedMotion: boolean;
}

export function useHoverRevealCard(
  key: string,
  enabled = true,
): HoverRevealCardReturn {
  const [reveal, setReveal] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keyRef = useRef(key);
  const enabledRef = useRef(enabled);

  // Keep refs updated
  keyRef.current = key;
  enabledRef.current = enabled;

  // Subscribe to shared reduced motion state
  useEffect(() => {
    setReducedMotion(reducedMotionState);
    return subscribeReducedMotion(setReducedMotion);
  }, []);

  const handleEnter = useCallback(() => {
    if (!enabledRef.current || reducedMotion) return;
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      setReveal(true);
    }, 350);
  }, [reducedMotion]);

  const handleLeave = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setReveal(false);
  }, []);

  return {
    cardProps: {
      onMouseEnter: handleEnter,
      onMouseLeave: handleLeave,
      onFocus: handleEnter,
      onBlur: handleLeave,
    },
    reveal,
    reducedMotion,
  };
}
