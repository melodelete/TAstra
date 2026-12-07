import { useEffect, useRef } from "react";
import {
  getVisualizerFrame,
  startVisualizerFrames,
  subscribeVisualizerFrames,
} from "@/hooks/useVisualizerFrames";
import type { MiniPlayerVisualizerMode } from "@/types/miniPlayer";

interface MiniPlayerBackdropVisualizerProps {
  mode: MiniPlayerVisualizerMode;
  lineColor: string;
  isIdle: boolean;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

export function MiniPlayerBackdropVisualizer({
  mode,
  lineColor,
  isIdle,
}: MiniPlayerBackdropVisualizerProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const modeRef = useRef(mode);
  const colorRef = useRef(lineColor);
  const idleRef = useRef(isIdle);
  modeRef.current = mode;
  colorRef.current = lineColor;
  idleRef.current = isIdle;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const draw = () => {
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const rect = canvas.getBoundingClientRect();
      const width = Math.max(1, Math.floor(rect.width));
      const height = Math.max(1, Math.floor(rect.height));
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const bitmapWidth = Math.floor(width * dpr);
      const bitmapHeight = Math.floor(height * dpr);
      if (canvas.width !== bitmapWidth || canvas.height !== bitmapHeight) {
        canvas.width = bitmapWidth;
        canvas.height = bitmapHeight;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const frame = getVisualizerFrame();
      if (!frame || modeRef.current === "off") return;

      const color = colorRef.current;
      const idleScale = idleRef.current ? 0.28 : 1;
      ctx.globalCompositeOperation = "lighter";

      if (modeRef.current === "spectrum") {
        const bars = Math.max(24, Math.min(96, Math.floor(width / 6)));
        const gap = Math.max(1, width / bars / 4);
        const barWidth = Math.max(1, width / bars - gap);
        const values = frame.spectrum;
        for (let index = 0; index < bars; index += 1) {
          const source = Math.min(
            values.length - 1,
            Math.floor((index / bars) * values.length),
          );
          const value = clamp01(values[source] ?? 0) * idleScale;
          const barHeight = Math.max(1, value * height * 0.62);
          const x = (index / bars) * width;
          const gradient = ctx.createLinearGradient(
            0,
            height,
            0,
            height - barHeight,
          );
          gradient.addColorStop(0, `${color}00`);
          gradient.addColorStop(1, color);
          ctx.fillStyle = gradient;
          ctx.globalAlpha = 0.28 + value * 0.5;
          ctx.fillRect(x, height - barHeight, barWidth, barHeight);
        }
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = "source-over";
        return;
      }

      const samples = frame.waveform;
      const stride = samples.length >= 4 ? 2 : 1;
      const sampleCount = Math.max(1, Math.floor(samples.length / stride));
      const center = height * 0.54;
      const amplitude = height * 0.3 * idleScale;
      ctx.beginPath();
      for (let index = 0; index < sampleCount; index += 1) {
        const value = samples[index * stride] ?? 0;
        const x = (index / (sampleCount - 1)) * width;
        const y = center - value * amplitude;
        if (index === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = color;
      ctx.globalAlpha = 0.6;
      ctx.lineWidth = Math.max(1.2, width / 360);
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.shadowColor = color;
      ctx.shadowBlur = 12;
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
    };

    const release = startVisualizerFrames();
    const unsubscribe = subscribeVisualizerFrames(draw);
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    draw();

    return () => {
      unsubscribe();
      observer.disconnect();
      release();
    };
  }, []);

  return (
    <div
      className="mini-player-backdrop-visualizer"
      data-mode={mode}
      aria-hidden="true"
    >
      <canvas
        ref={canvasRef}
        className="mini-player-backdrop-visualizer-canvas"
      />
    </div>
  );
}
