"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Download,
  FileText,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  Upload,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useAudioStore } from "@/stores/useAudioStore";
import { useAudioControls } from "@/hooks/useAudioEvents";
import {
  BUILTIN_EQ_PRESETS,
  EQ_MAX_BANDS,
  computeCombinedEQMagnitude,
  serializeEqPreset,
} from "@/lib/eq";
import type { EqBand, FilterType } from "@/types/audio";

interface EqPanelProps {
  className?: string;
  compact?: boolean;
}

const FILTER_LABELS: Record<FilterType, string> = {
  peaking: "Peaking",
  lowShelf: "Low Shelf",
  highShelf: "High Shelf",
  highpass: "High Pass",
  lowpass: "Low Pass",
};

function formatFrequency(frequency: number): string {
  return frequency >= 1000
    ? `${(frequency / 1000).toFixed(frequency >= 10000 ? 1 : 2)}k`
    : `${Math.round(frequency)}`;
}

function frequencyPosition(frequency: number): number {
  const min = Math.log10(20);
  const max = Math.log10(20000);
  return (
    ((Math.log10(Math.max(20, Math.min(20000, frequency))) - min) /
      (max - min)) *
    1000
  );
}

function positionFrequency(position: number): number {
  const min = Math.log10(20);
  const max = Math.log10(20000);
  return Math.round(
    Math.pow(
      10,
      min + (Math.max(0, Math.min(1000, position)) / 1000) * (max - min),
    ),
  );
}

function downloadJson(filename: string, value: unknown): void {
  const blob = new Blob([JSON.stringify(value, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export function EqPanel({ className, compact = false }: EqPanelProps) {
  const {
    bands,
    enabled,
    customPresets,
    activePresetId,
    dspPreampDb,
    outputMode,
  } = useAudioStore();
  const {
    updateEqBand,
    toggleEq,
    setEqPreamp,
    addEqBand,
    removeEqBand,
    applyEqPreset,
    saveEqPreset,
    deleteEqPreset,
    importEqPreset,
    resetEqualizer,
    loadAutoEq,
  } = useAudioControls();
  const [presetId, setPresetId] = useState(activePresetId ?? "");
  const [autoEqText, setAutoEqText] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const bitPerfect = outputMode === "bitperfect";

  useEffect(() => {
    setPresetId(activePresetId ?? "");
  }, [activePresetId]);

  const allPresets = useMemo(
    () => [...BUILTIN_EQ_PRESETS, ...customPresets],
    [customPresets],
  );
  const selectedPreset = allPresets.find((preset) => preset.id === presetId);

  const handlePreset = (id: string) => {
    setPresetId(id);
    const preset = allPresets.find((item) => item.id === id);
    if (preset) void applyEqPreset(preset);
  };

  const handleAutoEq = () => {
    if (!autoEqText.trim()) return;
    void loadAutoEq(autoEqText, "Imported AutoEQ.txt").then(() => {
      setPresetId("");
      setStatus("AutoEQ profile applied.");
    });
  };

  const handleImportFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const content = await file.text();
      if (/\.txt$/i.test(file.name)) {
        await loadAutoEq(content, file.name);
      } else {
        await importEqPreset(content);
      }
      setPresetId("");
      setStatus(`Imported ${file.name}.`);
    } catch (error) {
      setStatus(
        error instanceof Error ? error.message : "Could not import preset",
      );
    }
  };

  if (compact) {
    return (
      <div className={cn("eq-compact", className)}>
        <button
          type="button"
          className={cn(
            "eq-compact-button",
            enabled && !bitPerfect && "active",
          )}
          onClick={() => void toggleEq(!enabled)}
          disabled={bitPerfect}
          title={
            bitPerfect
              ? "EQ is bypassed in bit-perfect mode"
              : "Toggle equalizer"
          }
        >
          <SlidersHorizontal size={16} /> EQ
        </button>
      </div>
    );
  }

  return (
    <div className={cn("eq-editor", className)}>
      <div className="eq-editor-header">
        <div>
          <h2>Equalizer</h2>
          <p>
            {bands.length} band{bands.length === 1 ? "" : "s"} · native DSP ·
            20–20,000 Hz
          </p>
        </div>
        <div className="eq-editor-actions">
          <label className="eq-switch">
            <input
              type="checkbox"
              checked={enabled && !bitPerfect}
              disabled={bitPerfect}
              onChange={(event) => void toggleEq(event.target.checked)}
            />
            <span>Enabled</span>
          </label>
          <button
            type="button"
            className="eq-button"
            onClick={() => void resetEqualizer()}
          >
            <RotateCcw size={14} /> Reset
          </button>
        </div>
      </div>

      {bitPerfect && (
        <p className="eq-notice" role="status">
          Bit-perfect playback bypasses EQ, preamp, volume, and the limiter.
          Switch to Standard or Exclusive DSP to use the equalizer.
        </p>
      )}
      {status && (
        <p className="eq-status" role="status">
          {status}
        </p>
      )}

      <div className="eq-controls">
        <label className="eq-field">
          <span>Preset</span>
          <select
            value={presetId}
            onChange={(event) => handlePreset(event.target.value)}
            aria-label="EQ preset"
          >
            <option value="">Custom</option>
            <optgroup label="Built-in">
              {BUILTIN_EQ_PRESETS.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.name}
                </option>
              ))}
            </optgroup>
            {customPresets.length > 0 && (
              <optgroup label="My Presets">
                {customPresets.map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    {preset.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </label>
        <div className="eq-preset-actions">
          <button
            type="button"
            className="eq-button"
            onClick={() => {
              const name = window.prompt(
                "Save current EQ as preset",
                selectedPreset?.name ?? "My EQ",
              );
              if (name?.trim()) void saveEqPreset(name.trim());
            }}
          >
            Save preset
          </button>
          <button
            type="button"
            className="eq-button"
            disabled={
              !selectedPreset ||
              !customPresets.some((preset) => preset.id === presetId)
            }
            onClick={() => presetId && void deleteEqPreset(presetId)}
            title="Delete selected custom preset"
          >
            <Trash2 size={14} />
          </button>
          <button
            type="button"
            className="eq-button"
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={14} /> Import
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,.txt,application/json,text/plain"
            hidden
            onChange={(event) => void handleImportFile(event.target.files?.[0])}
          />
          <button
            type="button"
            className="eq-button"
            onClick={() =>
              downloadJson(
                "tastra-eq-preset.json",
                serializeEqPreset({
                  name: selectedPreset?.name ?? "Custom",
                  preampDb: dspPreampDb,
                  bands,
                }),
              )
            }
          >
            <Download size={14} /> Export
          </button>
        </div>
      </div>

      <label className="eq-preamp">
        <span>
          <strong>Preamp</strong>
          <small>
            {dspPreampDb > 0 ? "+" : ""}
            {dspPreampDb.toFixed(1)} dB
          </small>
        </span>
        <input
          type="range"
          min={-12}
          max={12}
          step={0.5}
          value={dspPreampDb}
          disabled={bitPerfect}
          onChange={(event) => void setEqPreamp(Number(event.target.value))}
          aria-label="EQ preamp"
        />
      </label>

      <FrequencyResponse
        bands={bands}
        preampDb={dspPreampDb}
        enabled={enabled && !bitPerfect}
      />

      <details className="eq-autoeq">
        <summary>
          <FileText size={14} /> Import AutoEQ text
        </summary>
        <textarea
          value={autoEqText}
          onChange={(event) => setAutoEqText(event.target.value)}
          rows={5}
          placeholder={
            "Preamp: -6.2 dB\nFilter 1: ON PK Fc 31 Hz Gain 4.5 dB Q 1.41"
          }
          aria-label="AutoEQ profile text"
        />
        <button
          type="button"
          className="eq-button primary"
          onClick={handleAutoEq}
          disabled={!autoEqText.trim()}
        >
          Apply AutoEQ
        </button>
      </details>

      <div className="eq-bands-header">
        <h3>Bands</h3>
        <button
          type="button"
          className="eq-button"
          disabled={bands.length >= EQ_MAX_BANDS}
          onClick={() => void addEqBand()}
        >
          <Plus size={14} /> Add band
        </button>
      </div>

      <div className="eq-band-list">
        {bands.map((band) => (
          <EqBandRow
            key={band.index}
            band={band}
            onChange={(updates) => void updateEqBand(band.index, updates)}
            onRemove={() => void removeEqBand(band.index)}
            canRemove={bands.length > 1}
            disabled={bitPerfect}
          />
        ))}
      </div>
    </div>
  );
}

interface EqBandRowProps {
  band: EqBand;
  onChange: (updates: Partial<EqBand>) => void;
  onRemove: () => void;
  canRemove: boolean;
  disabled: boolean;
}

function EqBandRow({
  band,
  onChange,
  onRemove,
  canRemove,
  disabled,
}: EqBandRowProps) {
  const passFilter =
    band.filterType === "highpass" || band.filterType === "lowpass";
  return (
    <div className={cn("eq-band", band.enabled && "active")}>
      <div className="eq-band-top">
        <label className="eq-band-enable">
          <input
            type="checkbox"
            checked={band.enabled}
            disabled={disabled}
            onChange={(event) => onChange({ enabled: event.target.checked })}
          />
          <strong>{formatFrequency(band.frequency)} Hz</strong>
        </label>
        <button
          type="button"
          className="eq-icon-button"
          onClick={onRemove}
          disabled={!canRemove || disabled}
          title="Remove band"
        >
          <Trash2 size={13} />
        </button>
      </div>
      <div className="eq-band-controls">
        <label>
          <span>Frequency</span>
          <input
            type="range"
            min={0}
            max={1000}
            step={1}
            value={frequencyPosition(band.frequency)}
            disabled={disabled || !band.enabled}
            onChange={(event) =>
              onChange({
                frequency: positionFrequency(Number(event.target.value)),
              })
            }
          />
          <small>{Math.round(band.frequency)} Hz</small>
        </label>
        <label>
          <span>Gain</span>
          <input
            type="range"
            min={-12}
            max={12}
            step={0.5}
            value={band.gainDb}
            disabled={disabled || !band.enabled || passFilter}
            onChange={(event) =>
              onChange({ gainDb: Number(event.target.value) })
            }
          />
          <small>
            {band.gainDb > 0 ? "+" : ""}
            {band.gainDb.toFixed(1)} dB
          </small>
        </label>
        <label>
          <span>Q</span>
          <input
            type="range"
            min={0.1}
            max={18}
            step={0.05}
            value={band.q}
            disabled={disabled || !band.enabled}
            onChange={(event) => onChange({ q: Number(event.target.value) })}
          />
          <small>{band.q.toFixed(2)}</small>
        </label>
        <label className="eq-band-type">
          <span>Type</span>
          <select
            value={band.filterType}
            disabled={disabled || !band.enabled}
            onChange={(event) =>
              onChange({ filterType: event.target.value as FilterType })
            }
          >
            {(Object.keys(FILTER_LABELS) as FilterType[]).map((type) => (
              <option key={type} value={type}>
                {FILTER_LABELS[type]}
              </option>
            ))}
          </select>
        </label>
      </div>
    </div>
  );
}

function FrequencyResponse({
  bands,
  preampDb,
  enabled,
}: {
  bands: EqBand[];
  preampDb: number;
  enabled: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sampleRate = useAudioStore((state) => state.state.sampleRate || 48000);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;

    const draw = () => {
      const rect = canvas.getBoundingClientRect();
      const ratio = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.floor(rect.width * ratio));
      canvas.height = Math.max(1, Math.floor(rect.height * ratio));
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      const width = rect.width;
      const height = rect.height;
      const zeroY = height / 2;
      context.clearRect(0, 0, width, height);

      context.strokeStyle = "rgba(255,255,255,0.06)";
      context.lineWidth = 1;
      for (let index = 0; index <= 10; index += 1) {
        const x = (index / 10) * width;
        context.beginPath();
        context.moveTo(x, 0);
        context.lineTo(x, height);
        context.stroke();
      }
      [-12, -6, 0, 6, 12].forEach((db) => {
        const y = zeroY - (db / 18) * (height / 2);
        context.beginPath();
        context.moveTo(0, y);
        context.lineTo(width, y);
        context.stroke();
      });

      context.strokeStyle = "rgba(255,255,255,0.2)";
      context.setLineDash([4, 4]);
      context.beginPath();
      context.moveTo(0, zeroY);
      context.lineTo(width, zeroY);
      context.stroke();
      context.setLineDash([]);

      if (!enabled) return;
      const gradient = context.createLinearGradient(0, height, 0, 0);
      gradient.addColorStop(0, "#56bade");
      gradient.addColorStop(0.5, "#a98cff");
      gradient.addColorStop(1, "#ff7ab6");
      context.strokeStyle = gradient;
      context.lineWidth = 2;
      context.beginPath();
      for (let pixel = 0; pixel <= width; pixel += 2) {
        const frequency = positionFrequency(
          (pixel / Math.max(1, width)) * 1000,
        );
        const db = Math.max(
          -18,
          Math.min(
            18,
            preampDb + computeCombinedEQMagnitude(bands, frequency, sampleRate),
          ),
        );
        const y = zeroY - (db / 18) * (height / 2);
        if (pixel === 0) context.moveTo(pixel, y);
        else context.lineTo(pixel, y);
      }
      context.stroke();
    };

    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [bands, enabled, preampDb, sampleRate]);

  return (
    <div className="eq-response">
      <canvas ref={canvasRef} aria-label="EQ frequency response" />
      <div className="eq-response-labels" aria-hidden="true">
        {[20, 100, 1000, 10000, 20000].map((frequency) => (
          <span key={frequency}>
            {frequency >= 1000 ? `${frequency / 1000}k` : frequency}
          </span>
        ))}
      </div>
    </div>
  );
}

export function FullEqEditor() {
  return <EqPanel />;
}
