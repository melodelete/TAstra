import { useEffect, useRef } from "react";
import {
  getVisualizerFrame,
  startVisualizerFrames,
  subscribeVisualizerFrames,
} from "@/hooks/useVisualizerFrames";
import {
  createScopeRenderState,
  drawScope,
  IDLE_FRAME,
  prepareCanvas,
} from "@/lib/visualizerDraw";
import type { ScopeKind, ScopeSettingsMap } from "@/types/visualizer";
import { useThemeStore } from "@/stores/themeStore";

interface ScopeCanvasProps {
  scope: ScopeKind;
  settings: ScopeSettingsMap;
  className?: string;
}

export function ScopeCanvas({ scope, settings, className }: ScopeCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const renderRef = useRef<() => void>(() => {});
  const stateRef = useRef(createScopeRenderState());
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const themeSignature = useThemeStore(
    (state) => `${state.presetId}:${state.accent}`,
  );

  renderRef.current = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const frame = getVisualizerFrame();
    const surface = prepareCanvas(canvas);
    if (surface) {
      drawScope(
        surface,
        frame ?? IDLE_FRAME,
        scope,
        settingsRef.current,
        stateRef.current,
        !frame,
      );
    }
  };

  useEffect(() => {
    stateRef.current = createScopeRenderState();
    const release = startVisualizerFrames();
    const unsubscribe = subscribeVisualizerFrames(() => renderRef.current());
    const observer = new ResizeObserver(() => renderRef.current());
    if (canvasRef.current) observer.observe(canvasRef.current);
    renderRef.current();
    return () => {
      unsubscribe();
      observer.disconnect();
      release();
    };
  }, [scope]);

  useEffect(() => {
    renderRef.current();
  }, [settings, scope, themeSignature]);

  return (
    <canvas
      ref={canvasRef}
      className={className ?? "visualizer-canvas"}
      aria-label={`${scope} visualizer`}
    />
  );
}
