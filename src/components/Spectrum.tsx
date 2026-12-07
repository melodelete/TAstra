import { useEffect, useRef } from "react";
import { accentAlpha, visualizerTheme } from "@/lib/visualizerTheme";

type SpectrumProps = {
  bands: number[];
  rms_l: number;
  rms_r: number;
  active?: boolean;
  className?: string;
  width?: number;
  height?: number;
};

export function Spectrum({
  bands,
  rms_l,
  rms_r,
  active = false,
  className,
  width = 320,
  height = 120,
}: SpectrumProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const w = width;
    const h = height;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    ctx.scale(dpr, dpr);

    const barCount = bands.length || 32;
    const barW = 4;
    const gap = 2;
    const total = barCount * barW + (barCount - 1) * gap;
    const startX = (w - total) / 2;

    // Floor value so it never goes fully flat when active.
    const floor = active ? 0.015 : 0.0;

    ctx.clearRect(0, 0, w, h);
    const theme = visualizerTheme();
    const gradient = ctx.createLinearGradient(0, h, 0, 0);
    gradient.addColorStop(0, accentAlpha(0.32));
    gradient.addColorStop(0.5, theme.accent);
    gradient.addColorStop(1, accentAlpha(0.82));
    ctx.fillStyle = gradient;

    const maxMag = Math.max(...bands.map((b) => Math.log1p(b * 6)), 0.05);
    const rms = (Math.abs(rms_l) + Math.abs(rms_r)) / 2;

    for (let i = 0; i < barCount; i++) {
      let mag = bands[i] ?? 0;
      mag = Math.log1p(mag * 6) / Math.log1p(maxMag * 6 + 1e-6);
      mag = Math.max(mag, floor + rms * 0.4);
      const hx = Math.max(2, h * Math.min(1, mag));
      const x = startX + i * (barW + gap);
      ctx.fillRect(x, h - hx, barW, hx);
    }
  }, [bands, rms_l, rms_r, active, width, height]);

  return (
    <canvas ref={canvasRef} className={className} style={{ width, height }} />
  );
}
