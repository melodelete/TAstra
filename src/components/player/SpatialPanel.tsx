"use client";

import { RotateCcw } from "lucide-react";
import { cn } from "@/lib/utils";
import { useAudioStore } from "@/stores/useAudioStore";

interface SpatialPanelProps {
  className?: string;
}

const DEFAULT_WIDTH = 1.15;
const DEFAULT_CROSSFEED = 0.2;

export function SpatialPanel({ className }: SpatialPanelProps) {
  const outputMode = useAudioStore((state) => state.outputMode);
  const enabled = useAudioStore((state) => state.spatialEnabled);
  const width = useAudioStore((state) => state.spatialWidth);
  const crossfeed = useAudioStore((state) => state.spatialCrossfeed);
  const setSpatialEnabled = useAudioStore((state) => state.setSpatialEnabled);
  const setSpatialWidth = useAudioStore((state) => state.setSpatialWidth);
  const setSpatialCrossfeed = useAudioStore(
    (state) => state.setSpatialCrossfeed,
  );
  const bitPerfect = outputMode === "bitperfect";

  return (
    <div className={cn("eq-editor", className)}>
      <div className="eq-editor-header">
        <div>
          <h2>Spatial Audio</h2>
          <p>
            Stereo width and headphone crossfeed · Standard and Exclusive DSP
          </p>
        </div>
        <div className="eq-editor-actions">
          <label className="eq-switch">
            <input
              type="checkbox"
              checked={enabled && !bitPerfect}
              disabled={bitPerfect}
              onChange={(event) => setSpatialEnabled(event.target.checked)}
            />
            <span>Enabled</span>
          </label>
          <button
            type="button"
            className="eq-button"
            disabled={bitPerfect}
            onClick={() => {
              setSpatialWidth(DEFAULT_WIDTH);
              setSpatialCrossfeed(DEFAULT_CROSSFEED);
            }}
          >
            <RotateCcw size={14} /> Reset
          </button>
        </div>
      </div>

      {bitPerfect && (
        <p className="eq-notice" role="status">
          Bit-perfect playback bypasses spatial processing. Switch to Standard
          or Exclusive DSP to use it.
        </p>
      )}

      <div className="spatial-controls">
        <label className="eq-preamp">
          <span>
            Width
            <small>{Math.round(width * 100)}%</small>
          </span>
          <input
            type="range"
            min={0}
            max={2}
            step={0.05}
            value={width}
            disabled={bitPerfect}
            onChange={(event) => setSpatialWidth(Number(event.target.value))}
            aria-label="Stereo width"
          />
        </label>
        <label className="eq-preamp">
          <span>
            Crossfeed
            <small>{Math.round(crossfeed * 100)}%</small>
          </span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={crossfeed}
            disabled={bitPerfect}
            onChange={(event) =>
              setSpatialCrossfeed(Number(event.target.value))
            }
            aria-label="Headphone crossfeed"
          />
        </label>
      </div>
    </div>
  );
}
