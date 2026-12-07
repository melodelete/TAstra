"use client";

import { useEffect, useRef, useCallback, useState } from "react";
import { useVisualizer } from "@/hooks/useAudioEvents";
import { accentAlpha, visualizerTheme } from "@/lib/visualizerTheme";
import { cn } from "@/components/ui";

interface SpectrumVisualizerProps {
  className?: string;
  type?: "bars" | "line" | "circular" | "waveform";
  barCount?: number;
  height?: number;
  showRms?: boolean;
  showPeak?: boolean;
}

export function SpectrumVisualizer({
  className,
  type = "bars",
  barCount = 64,
  height = 120,
  showRms = true,
  showPeak = true,
}: SpectrumVisualizerProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const { getSpectrum, getRmsDb, getPeakDb, start, stop } = useVisualizer();
  const animationRef = useRef<number>(0);
  const [isActive, setIsActive] = useState(false);

  // Configuration
  const smoothing = 0.8;

  // Smoothed spectrum for visual appeal
  const smoothedSpectrumRef = useRef<Float32Array>(
    new Float32Array(barCount).fill(-100),
  );

  const render = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const { width, height: canvasHeight } = canvas;
    const spectrum = getSpectrum();
    const rmsDb = getRmsDb();
    const peakDb = getPeakDb();

    // Clear canvas
    ctx.clearRect(0, 0, width, canvasHeight);

    // Map spectrum to bar count
    const sourceLen = spectrum.length;
    const bars: number[] = [];
    for (let i = 0; i < barCount; i++) {
      const start = Math.floor((i / barCount) * sourceLen);
      const end = Math.floor(((i + 1) / barCount) * sourceLen);
      let sum = 0;
      let count = 0;
      for (let j = start; j < end; j++) {
        sum += spectrum[j];
        count++;
      }
      bars[i] = count > 0 ? sum / count : minDb;
    }

    // Smooth spectrum
    for (let i = 0; i < barCount; i++) {
      smoothedSpectrumRef.current[i] =
        smoothedSpectrumRef.current[i] * smoothing + bars[i] * (1 - smoothing);
    }

    // Draw based on type
    switch (type) {
      case "bars":
        drawBars(ctx, width, canvasHeight, smoothedSpectrumRef.current);
        break;
      case "line":
        drawLine(ctx, width, canvasHeight, smoothedSpectrumRef.current);
        break;
      case "circular":
        drawCircular(
          ctx,
          width,
          canvasHeight,
          smoothedSpectrumRef.current,
          rmsDb,
        );
        break;
      case "waveform":
        drawWaveform(ctx, width, canvasHeight, smoothedSpectrumRef.current);
        break;
    }

    // Draw RMS/Peak meters
    if (showRms || showPeak) {
      drawMeters(ctx, width, canvasHeight, rmsDb, peakDb);
    }

    animationRef.current = requestAnimationFrame(render);
  }, [
    getSpectrum,
    getRmsDb,
    getPeakDb,
    type,
    barCount,
    height,
    showRms,
    showPeak,
  ]);

  useEffect(() => {
    if (!isActive) return;

    const unsubscribe = start();
    animationRef.current = requestAnimationFrame(render);

    return () => {
      stop();
      cancelAnimationFrame(animationRef.current);
      unsubscribe();
    };
  }, [isActive, start, stop, render]);

  // Auto-start when component mounts
  useEffect(() => {
    setIsActive(true);
    return () => setIsActive(false);
  }, []);

  // Handle resize
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const resize = () => {
      const rect = canvas.parentElement?.getBoundingClientRect();
      if (rect) {
        canvas.width = rect.width;
        canvas.height = height;
      }
    };

    resize();
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [height]);

  return (
    <canvas
      ref={canvasRef}
      className={cn("spectrum-canvas", className)}
      style={{ width: "100%", height }}
      aria-label="Audio spectrum visualizer"
    />
  );
}

function drawBars(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  spectrum: Float32Array,
) {
  const barCount = spectrum.length;
  const barWidth = (width / barCount) * 0.8;
  const gap = (width / barCount) * 0.2;

  const theme = visualizerTheme();
  // Gradient for bars
  const gradient = ctx.createLinearGradient(0, height, 0, 0);
  gradient.addColorStop(0, accentAlpha(0.32));
  gradient.addColorStop(0.5, theme.accent);
  gradient.addColorStop(1, accentAlpha(0.86));

  ctx.fillStyle = gradient;

  for (let i = 0; i < barCount; i++) {
    const db = Math.max(minDb, Math.min(maxDb, spectrum[i]));
    const normalized = (db - minDb) / (maxDb - minDb);
    const barHeight = normalized * height * 0.9;
    const x = i * (barWidth + gap) + gap / 2;
    const y = height - barHeight;

    // Rounded bar
    const radius = Math.max(1, barWidth / 2);
    ctx.beginPath();
    ctx.roundRect(x, y, barWidth, barHeight, radius);
    ctx.fill();

    // Peak indicator
    if (normalized > 0.9) {
      ctx.fillStyle = theme.text;
      ctx.fillRect(x, y - 2, barWidth, 2);
      ctx.fillStyle = gradient;
    }
  }
}

function drawLine(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  spectrum: Float32Array,
) {
  const barCount = spectrum.length;

  const theme = visualizerTheme();
  // Gradient stroke
  const gradient = ctx.createLinearGradient(0, 0, width, 0);
  gradient.addColorStop(0, accentAlpha(0.3));
  gradient.addColorStop(0.5, theme.accent);
  gradient.addColorStop(1, accentAlpha(0.86));

  ctx.strokeStyle = gradient;
  ctx.lineWidth = 2;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  ctx.beginPath();
  for (let i = 0; i < barCount; i++) {
    const db = Math.max(minDb, Math.min(maxDb, spectrum[i]));
    const normalized = (db - minDb) / (maxDb - minDb);
    const x = (i / (barCount - 1)) * width;
    const y = height - normalized * height * 0.9;

    if (i === 0) {
      ctx.moveTo(x, y);
    } else {
      ctx.lineTo(x, y);
    }
  }
  ctx.stroke();

  // Fill under curve
  ctx.lineTo(width, height);
  ctx.lineTo(0, height);
  ctx.closePath();

  const fillGradient = ctx.createLinearGradient(0, height, 0, 0);
  fillGradient.addColorStop(0, accentAlpha(0.28));
  fillGradient.addColorStop(1, accentAlpha(0.04));
  ctx.fillStyle = fillGradient;
  ctx.fill();
}

function drawCircular(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  spectrum: Float32Array,
  rmsDb: number,
) {
  const theme = visualizerTheme();
  const centerX = width / 2;
  const centerY = height / 2;
  const radius = Math.min(width, height) / 2 - 20;
  const barCount = spectrum.length;
  const innerRadius = radius * 0.3;

  // Outer ring
  ctx.strokeStyle = theme.grid;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(centerX, centerY, radius, 0, Math.PI * 2);
  ctx.stroke();

  // Spectrum bars radiating outward
  for (let i = 0; i < barCount; i++) {
    const db = Math.max(minDb, Math.min(maxDb, spectrum[i]));
    const normalized = (db - minDb) / (maxDb - minDb);
    const barLength = normalized * radius * 0.8;

    const angle = (i / barCount) * Math.PI * 2 - Math.PI / 2;

    const x1 = centerX + Math.cos(angle) * innerRadius;
    const y1 = centerY + Math.sin(angle) * innerRadius;
    const x2 = centerX + Math.cos(angle) * (innerRadius + barLength);
    const y2 = centerY + Math.sin(angle) * (innerRadius + barLength);

    ctx.strokeStyle = accentAlpha(0.32 + normalized * 0.6);
    ctx.lineWidth = Math.max(1, (width / barCount) * 0.8);
    ctx.lineCap = "round";

    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }

  // RMS circle
  const rmsNormalized = Math.max(
    0,
    Math.min(1, (rmsDb - minDb) / (maxDb - minDb)),
  );
  const rmsRadius = innerRadius + rmsNormalized * radius * 0.5;
  ctx.strokeStyle = accentAlpha(0.8);
  ctx.lineWidth = 2;
  ctx.setLineDash([5, 5]);
  ctx.beginPath();
  ctx.arc(centerX, centerY, rmsRadius, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);
}

function drawWaveform(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  spectrum: Float32Array,
) {
  // Draw as mirrored waveform (like classic audio editors)
  const midY = height / 2;
  const barCount = spectrum.length;

  const gradient = ctx.createLinearGradient(0, 0, 0, height);
  gradient.addColorStop(0, accentAlpha(0.8));
  gradient.addColorStop(0.5, accentAlpha(0.6));
  gradient.addColorStop(1, accentAlpha(0.8));

  ctx.fillStyle = gradient;

  ctx.beginPath();
  ctx.moveTo(0, midY);

  // Top half
  for (let i = 0; i < barCount; i++) {
    const db = Math.max(minDb, Math.min(maxDb, spectrum[i]));
    const normalized = (db - minDb) / (maxDb - minDb);
    const x = (i / (barCount - 1)) * width;
    const y = midY - normalized * midY * 0.8;
    ctx.lineTo(x, y);
  }

  // Bottom half (mirrored)
  for (let i = barCount - 1; i >= 0; i--) {
    const db = Math.max(minDb, Math.min(maxDb, spectrum[i]));
    const normalized = (db - minDb) / (maxDb - minDb);
    const x = (i / (barCount - 1)) * width;
    const y = midY + normalized * midY * 0.8;
    ctx.lineTo(x, y);
  }

  ctx.closePath();
  ctx.fill();
}

function drawMeters(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  rmsDb: number,
  peakDb: number,
) {
  const meterWidth = 4;
  const meterHeight = height * 0.8;
  const meterX = width - meterWidth - 8;
  const meterY = (height - meterHeight) / 2;

  const theme = visualizerTheme();
  // Background
  ctx.fillStyle = theme.grid;
  ctx.fillRect(meterX, meterY, meterWidth, meterHeight);

  // RMS level
  const rmsNormalized = Math.max(
    0,
    Math.min(1, (rmsDb - minDb) / (maxDb - minDb)),
  );
  const rmsHeight = rmsNormalized * meterHeight;
  ctx.fillStyle = rmsDb > -10 ? "#ef4444" : rmsDb > -20 ? "#f59e0b" : "#22c55e";
  ctx.fillRect(meterX, meterY + meterHeight - rmsHeight, meterWidth, rmsHeight);

  // Peak indicator
  const peakNormalized = Math.max(
    0,
    Math.min(1, (peakDb - minDb) / (maxDb - minDb)),
  );
  const peakY = meterY + meterHeight - peakNormalized * meterHeight;
  ctx.fillStyle = theme.text;
  ctx.fillRect(meterX - 1, peakY - 1, meterWidth + 2, 2);

  // Labels
  ctx.font = "8px monospace";
  ctx.fillStyle = theme.muted;
  ctx.textAlign = "right";
  ctx.fillText(
    `${Math.round(rmsDb)}`,
    meterX - 4,
    meterY + meterHeight - rmsHeight - 2,
  );
}

const minDb = -100;
const maxDb = 0;

// Full-screen visualizer for now playing
export function FullscreenVisualizer() {
  const { getSpectrum, getRmsDb, getPeakDb, start, stop } = useVisualizer();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const animationRef = useRef<number>(0);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const unsubscribe = start();

    const render = () => {
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const { width, height } = canvas;
      const spectrum = getSpectrum();
      const rmsDb = getRmsDb();

      ctx.clearRect(0, 0, width, height);

      // Circular visualizer centered
      drawCircular(
        ctx,
        width,
        height,
        new Float32Array(spectrum.slice(0, 128)),
        rmsDb,
      );

      animationRef.current = requestAnimationFrame(render);
    };

    // Setup canvas size
    const resize = () => {
      if (canvas) {
        canvas.width = window.innerWidth;
        canvas.height = window.innerHeight;
      }
    };
    resize();
    window.addEventListener("resize", resize);

    animationRef.current = requestAnimationFrame(render);

    return () => {
      stop();
      cancelAnimationFrame(animationRef.current);
      window.removeEventListener("resize", resize);
      unsubscribe();
    };
  }, [start, stop, getSpectrum, getRmsDb, getPeakDb]);

  return (
    <canvas ref={canvasRef} className="fixed inset-0 z-0" aria-hidden="true" />
  );
}
