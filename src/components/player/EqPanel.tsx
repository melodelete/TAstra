'use client';

import { useState, useCallback, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  SlidersHorizontal,
  RotateCcw,
  FileText,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useAudioStore } from '@/stores/useAudioStore';
import { useAudioControls } from '@/hooks/useAudioEvents';
import type { EqBand, FilterType } from '@/types/audio';

interface EqPanelProps {
  className?: string;
  compact?: boolean;
}

export function EqPanel({ className, compact = false }: EqPanelProps) {
  const { bands, enabled } = useAudioStore();
  const { updateEqBand, toggleEq, resetEqualizer, loadAutoEq, getBuiltinProfiles, loadState } = useAudioControls();
  const [showPresets, setShowPresets] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(!compact);
  const [customProfileText, setCustomProfileText] = useState('');
  const [builtinProfiles, setBuiltinProfiles] = useState<Record<string, string>>({});

  // Load builtin profiles on mount
  const loadProfiles = useCallback(async () => {
    const profiles = await getBuiltinProfiles();
    setBuiltinProfiles(profiles);
  }, [getBuiltinProfiles]);

  // Initialize
  useEffect(() => {
    loadProfiles();
    loadState();
  }, [loadProfiles, loadState]);

  const handleBandUpdate = useCallback((index: number, updates: Partial<EqBand>) => {
    updateEqBand(index, updates);
  }, [updateEqBand]);

  const handleLoadPreset = useCallback((_name: string, text: string) => {
    loadAutoEq(text);
    setShowPresets(false);
  }, [loadAutoEq]);

  const handleCustomProfile = useCallback(() => {
    if (customProfileText.trim()) {
      loadAutoEq(customProfileText);
    }
  }, [customProfileText, loadAutoEq]);

  if (compact) {
    return (
      <div className={cn('eq-panel-compact', className)}>
        <button
          className={cn(
            'flex items-center gap-2 px-3 py-2 rounded-lg transition-colors',
            enabled ? 'bg-primary/10 text-primary' : 'hover:bg-accent'
          )}
          onClick={() => toggleEq(!enabled)}
          aria-label={enabled ? 'Disable EQ' : 'Enable EQ'}
        >
          <SlidersHorizontal size={16} />
          <span className="text-sm font-medium">EQ</span>
          {enabled && (
            <span className="px-1.5 py-0.5 text-[10px] font-mono bg-primary/20 text-primary rounded">
              ON
            </span>
          )}
        </button>
      </div>
    );
  }

  return (
    <div className={cn('eq-panel bg-background border border-border rounded-xl p-4', className)}>
      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-3">
          <div className="p-2 bg-primary/10 rounded-lg text-primary">
            <SlidersHorizontal size={20} />
          </div>
          <div>
            <h3 className="font-semibold">Parametric EQ</h3>
            <p className="text-xs text-muted-foreground">20 bands • Real-time processing</p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => toggleEq(e.target.checked)}
              className="h-4 w-4 rounded border-border text-primary focus:ring-primary"
            />
            <span className="text-sm font-medium">Enabled</span>
          </label>

          <button
            className="tool-btn p-2 rounded-lg hover:bg-accent transition-colors"
            onClick={() => setShowPresets(!showPresets)}
            aria-label="Load EQ preset"
          >
            <FileText size={16} />
          </button>

          <button
            className="tool-btn p-2 rounded-lg hover:bg-accent transition-colors"
            onClick={resetEqualizer}
            aria-label="Reset EQ to flat"
          >
            <RotateCcw size={16} />
          </button>
        </div>
      </div>

      {/* Presets Panel */}
      <AnimatePresence>
        {showPresets && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            className="mb-4 overflow-hidden"
          >
            <div className="bg-muted/50 rounded-lg p-3">
              <div className="flex items-center justify-between mb-3">
                <h4 className="font-medium">EQ Presets</h4>
                <button
                  className="text-xs text-muted-foreground hover:text-foreground"
                  onClick={() => setShowPresets(false)}
                >
                  Close
                </button>
              </div>

              <div className="space-y-2 mb-3">
                {Object.entries(builtinProfiles).map(([name, text]) => (
                  <button
                    key={name}
                    className="w-full px-3 py-2 text-left text-sm rounded hover:bg-accent transition-colors flex items-center justify-between"
                    onClick={() => handleLoadPreset(name, text)}
                  >
                    <span>{name}</span>
                    <ChevronDown size={14} className="text-muted-foreground" />
                  </button>
                ))}
              </div>

              <div className="border-t border-border pt-3">
                <label className="block text-xs text-muted-foreground mb-1">
                  Custom AutoEQ Profile (paste text)
                </label>
                <textarea
                  value={customProfileText}
                  onChange={(e) => setCustomProfileText(e.target.value)}
                  placeholder="Paste AutoEQ format text here..."
                  className="w-full p-2 text-xs font-mono bg-background border border-border rounded focus:ring-1 focus:ring-primary"
                  rows={4}
                />
                <button
                  className="mt-2 w-full px-3 py-2 text-sm bg-primary text-primary-foreground rounded hover:opacity-90 transition-opacity"
                  onClick={handleCustomProfile}
                >
                  Apply Custom Profile
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* EQ Bands Grid */}
      <div className="space-y-3">
        {bands.map((band, index) => (
          <EqBandRow
            key={band.index}
            band={band}
            index={index}
            onUpdate={handleBandUpdate}
            showAdvanced={showAdvanced}
          />
        ))}
      </div>

      {/* Advanced Toggle */}
      <button
        className="w-full mt-4 px-3 py-2 text-sm text-muted-foreground hover:text-foreground flex items-center justify-center gap-1"
        onClick={() => setShowAdvanced(!showAdvanced)}
      >
        {showAdvanced ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        {showAdvanced ? 'Hide advanced' : 'Show advanced (Q, Filter Type)'}
      </button>
    </div>
  );
}

interface EqBandRowProps {
  band: EqBand;
  index: number;
  onUpdate: (index: number, updates: Partial<EqBand>) => void;
  showAdvanced: boolean;
}

function EqBandRow({ band, index, onUpdate, showAdvanced }: EqBandRowProps) {
  const freqLabel = band.frequency >= 1000
    ? `${(band.frequency / 1000).toFixed(1)}k`
    : `${band.frequency}`;

  const filterTypeLabels: Record<FilterType, string> = {
    peaking: 'PK',
    lowShelf: 'LS',
    highShelf: 'HS',
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: index * 0.02 }}
      className={cn(
        'eq-band-row p-3 rounded-lg border transition-colors',
        band.enabled ? 'bg-primary/5 border-primary/20' : 'bg-muted/30'
      )}
    >
      <div className="flex items-center gap-3">
        {/* Enable Toggle */}
        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={band.enabled}
            onChange={(e) => onUpdate(index, { enabled: e.target.checked })}
            className="h-4 w-4 rounded border-border text-primary focus:ring-primary"
          />
        </label>

        {/* Frequency Label */}
        <div className="w-16 flex items-center">
          <span className="text-xs font-mono text-muted-foreground">{freqLabel}</span>
          <span className="text-xs text-muted-foreground ml-1">Hz</span>
        </div>

        {/* Gain Slider */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between mb-1">
            <span className="text-xs text-muted-foreground">Gain</span>
            <span className="text-xs font-mono w-10 text-right">
              {band.gainDb > 0 ? '+' : ''}{band.gainDb.toFixed(1)} dB
            </span>
          </div>
          <input
            type="range"
            min="-18"
            max="18"
            step="0.5"
            value={band.gainDb}
            onChange={(e) => onUpdate(index, { gainDb: Number(e.target.value) })}
            disabled={!band.enabled}
            className={cn(
              'w-full h-1.5 appearance-none bg-muted rounded-full',
              '[&::-webkit-slider-thumb]:appearance-none',
              '[&::-webkit-slider-thumb]:w-4',
              '[&::-webkit-slider-thumb]:h-4',
              '[&::-webkit-slider-thumb]:rounded-full',
              '[&::-webkit-slider-thumb]:bg-primary',
              '[&::-moz-range-thumb]:w-4',
              '[&::-moz-range-thumb]:h-4',
              '[&::-moz-range-thumb]:rounded-full',
              '[&::-moz-range-thumb]:bg-primary',
              'disabled:opacity-50 disabled:cursor-not-allowed'
            )}
            aria-label={`Gain ${freqLabel}Hz`}
          />
        </div>

        {showAdvanced && (
          <>
            {/* Filter Type */}
            <div className="w-24">
              <label className="text-xs text-muted-foreground block mb-1">Type</label>
              <select
                value={band.filterType}
                onChange={(e) => onUpdate(index, { filterType: e.target.value as FilterType })}
                disabled={!band.enabled}
                className="w-full px-2 py-1 text-xs bg-background border border-border rounded focus:ring-1 focus:ring-primary disabled:opacity-50"
              >
                <option value="peaking">Peaking</option>
                <option value="lowShelf">Low Shelf</option>
                <option value="highShelf">High Shelf</option>
              </select>
            </div>

            {/* Q Factor */}
            <div className="w-24">
              <label className="text-xs text-muted-foreground block mb-1">Q</label>
              <input
                type="range"
                min="0.1"
                max="10"
                step="0.05"
                value={band.q}
                onChange={(e) => onUpdate(index, { q: Number(e.target.value) })}
                disabled={!band.enabled || band.filterType !== 'peaking'}
                className={cn(
                  'w-full h-1.5 appearance-none bg-muted rounded-full',
                  '[&::-webkit-slider-thumb]:appearance-none',
                  '[&::-webkit-slider-thumb]:w-4',
                  '[&::-webkit-slider-thumb]:h-4',
                  '[&::-webkit-slider-thumb]:rounded-full',
                  '[&::-webkit-slider-thumb]:bg-primary',
                  'disabled:opacity-50 disabled:cursor-not-allowed'
                )}
                aria-label={`Q factor ${freqLabel}Hz`}
              />
              <span className="text-xs font-mono text-right block w-full mt-1">
                {band.q.toFixed(2)}
              </span>
            </div>
          </>
        )}

        {/* Filter Type Badge (compact) */}
        {!showAdvanced && band.enabled && (
          <span className={cn(
            'px-2 py-0.5 text-[10px] font-mono rounded',
            band.filterType === 'peaking' && 'bg-blue-500/20 text-blue-400',
            band.filterType === 'lowShelf' && 'bg-green-500/20 text-green-400',
            band.filterType === 'highShelf' && 'bg-purple-500/20 text-purple-400'
          )}>
            {filterTypeLabels[band.filterType]}
          </span>
        )}
      </div>
    </motion.div>
  );
}

/* Full-screen EQ Editor for settings page */
export function FullEqEditor() {
  const { bands, enabled } = useAudioStore();
  const { updateEqBand, toggleEq, resetEqualizer, loadAutoEq, getBuiltinProfiles } = useAudioControls();
  const [builtinProfiles, setBuiltinProfiles] = useState<Record<string, string>>({});

  useEffect(() => {
    getBuiltinProfiles().then(setBuiltinProfiles);
  }, [getBuiltinProfiles]);

  const handleBandUpdate = useCallback((index: number, updates: Partial<EqBand>) => {
    updateEqBand(index, updates);
  }, [updateEqBand]);

  return (
    <div className="eq-editor h-full p-6 space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-2xl font-bold">Parametric Equalizer</h2>
          <p className="text-muted-foreground">20-band parametric EQ with real-time processing</p>
        </div>
        <div className="flex items-center gap-4">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => toggleEq(e.target.checked)}
              className="h-5 w-5 rounded border-border text-primary focus:ring-primary"
            />
            <span className="font-medium">Enabled</span>
          </label>
          <button
            className="px-4 py-2 bg-primary text-primary-foreground rounded-lg hover:opacity-90"
            onClick={resetEqualizer}
          >
            Reset to Flat
          </button>
        </div>
      </div>

      {/* Visual EQ Curve */}
      <EqCurveDisplay bands={bands} enabled={enabled} />

      {/* Bands Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {bands.map((band) => (
          <EqBandCard
            key={band.index}
            band={band}
            onUpdate={handleBandUpdate}
          />
        ))}
      </div>

      {/* Presets */}
      <div className="border-t border-border pt-6">
        <h3 className="font-semibold mb-4">Presets</h3>
        <div className="flex flex-wrap gap-2">
          {Object.entries(builtinProfiles).map(([name, text]) => (
            <button
              key={name}
              className="px-3 py-1.5 text-sm border border-border rounded-lg hover:bg-accent transition-colors"
              onClick={() => loadAutoEq(text)}
            >
              {name}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

interface EqBandCardProps {
  band: EqBand;
  onUpdate: (index: number, updates: Partial<EqBand>) => void;
}

function EqBandCard({ band, onUpdate }: EqBandCardProps) {
  const freqLabel = band.frequency >= 1000
    ? `${(band.frequency / 1000).toFixed(1)}k`
    : `${band.frequency}`;

  return (
    <div className={cn(
      'p-4 rounded-lg border transition-colors',
      band.enabled ? 'bg-primary/5 border-primary/20' : 'bg-muted/30'
    )}>
      <div className="flex items-center justify-between mb-3">
        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={band.enabled}
            onChange={(e) => onUpdate(band.index, { enabled: e.target.checked })}
            className="h-4 w-4 rounded border-border text-primary focus:ring-primary"
          />
          <span className="font-mono text-lg font-medium">{freqLabel}</span>
          <span className="text-xs text-muted-foreground">Hz</span>
        </label>
        <span className={cn(
          'px-2 py-0.5 text-[10px] font-mono rounded',
          band.filterType === 'peaking' && 'bg-blue-500/20 text-blue-400',
          band.filterType === 'lowShelf' && 'bg-green-500/20 text-green-400',
          band.filterType === 'highShelf' && 'bg-purple-500/20 text-purple-400'
        )}>
          {band.filterType === 'peaking' ? 'PK' : band.filterType === 'lowShelf' ? 'LS' : 'HS'}
        </span>
      </div>

      {/* Gain */}
      <div className="space-y-2">
        <div className="flex justify-between text-xs">
          <span className="text-muted-foreground">Gain</span>
          <span className="font-mono">{band.gainDb > 0 ? '+' : ''}{band.gainDb.toFixed(1)} dB</span>
        </div>
        <input
          type="range"
          min="-18"
          max="18"
          step="0.5"
          value={band.gainDb}
          onChange={(e) => onUpdate(band.index, { gainDb: Number(e.target.value) })}
          disabled={!band.enabled}
          className="w-full h-2 appearance-none bg-muted rounded-full [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-5 [&::-webkit-slider-thumb]:h-5 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-primary disabled:opacity-50"
        />
      </div>

      {/* Advanced Controls */}
      {band.enabled && (
        <div className="mt-4 space-y-3 pt-3 border-t border-border">
          <div>
            <label className="text-xs text-muted-foreground block mb-1">Filter Type</label>
            <select
              value={band.filterType}
              onChange={(e) => onUpdate(band.index, { filterType: e.target.value as FilterType })}
              className="w-full px-2 py-1 text-sm bg-background border border-border rounded focus:ring-1 focus:ring-primary"
            >
              <option value="peaking">Peaking</option>
              <option value="lowShelf">Low Shelf</option>
              <option value="highShelf">High Shelf</option>
            </select>
          </div>

          {(band.filterType === 'peaking') && (
            <div>
              <div className="flex justify-between text-xs mb-1">
                <span className="text-muted-foreground">Q Factor</span>
                <span className="font-mono">{band.q.toFixed(2)}</span>
              </div>
              <input
                type="range"
                min="0.1"
                max="10"
                step="0.05"
                value={band.q}
                onChange={(e) => onUpdate(band.index, { q: Number(e.target.value) })}
                className="w-full h-2 appearance-none bg-muted rounded-full [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-5 [&::-webkit-slider-thumb]:h-5 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-primary"
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

interface EqCurveDisplayProps {
  bands: EqBand[];
  enabled: boolean;
}

function EqCurveDisplay({ bands, enabled }: EqCurveDisplayProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const drawCurve = () => {
      const { width, height } = canvas;
      ctx.clearRect(0, 0, width, height);

      if (!enabled) return;

      // Frequency response calculation (simplified)
      const freqs = [20, 31, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000];
      const response = new Array(freqs.length).fill(0);

      // Calculate combined response
      bands.filter(b => b.enabled).forEach(band => {
        for (let i = 0; i < freqs.length; i++) {
          const f = freqs[i];
          const f0 = band.frequency;
          const gain = band.gainDb;
          const q = band.q;

          let magnitude = 0;
          if (band.filterType === 'peaking') {
            const ratio = f / f0;
            const ratio2 = ratio * ratio;
            const bandwidth = 1 / q;
            magnitude = gain * (ratio2 / (ratio2 + ratio * bandwidth + 1));
          } else if (band.filterType === 'lowShelf') {
            const ratio = f / f0;
            magnitude = gain / (1 + ratio * ratio);
          } else if (band.filterType === 'highShelf') {
            const ratio = f0 / f;
            magnitude = gain / (1 + ratio * ratio);
          }

          response[i] += magnitude;
        }
      });

      // Draw grid
      ctx.strokeStyle = 'rgba(255,255,255,0.05)';
      ctx.lineWidth = 1;
      for (let i = 0; i <= 10; i++) {
        const y = (i / 10) * height;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
      }
      for (let i = 0; i <= 10; i++) {
        const x = (i / 10) * width;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();
      }

      // Draw zero line
      const zeroY = height / 2;
      ctx.strokeStyle = 'rgba(255,255,255,0.2)';
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(0, zeroY);
      ctx.lineTo(width, zeroY);
      ctx.stroke();
      ctx.setLineDash([]);

      // Draw curve
      const gradient = ctx.createLinearGradient(0, height, 0, 0);
      gradient.addColorStop(0, 'hsl(220, 100%, 50%)');
      gradient.addColorStop(0.5, 'hsl(280, 100%, 60%)');
      gradient.addColorStop(1, 'hsl(340, 100%, 65%)');

      ctx.strokeStyle = gradient;
      ctx.lineWidth = 2;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      ctx.beginPath();
      for (let i = 0; i < freqs.length; i++) {
        const x = (Math.log10(freqs[i]) - Math.log10(20)) / (Math.log10(20000) - Math.log10(20)) * width;
        const db = Math.max(-18, Math.min(18, response[i]));
        const y = zeroY - (db / 18) * (height / 2);

        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      // Frequency labels
      ctx.font = '10px monospace';
      ctx.fillStyle = 'rgba(255,255,255,0.5)';
      ctx.textAlign = 'center';
      [20, 100, 1000, 10000, 20000].forEach(f => {
        const x = (Math.log10(f) - Math.log10(20)) / (Math.log10(20000) - Math.log10(20)) * width;
        ctx.fillText(f >= 1000 ? `${f/1000}k` : `${f}`, x, height - 4);
      });

      // dB labels
      ctx.textAlign = 'right';
      [-18, -12, -6, 0, 6, 12, 18].forEach(db => {
        const y = zeroY - (db / 18) * (height / 2);
        ctx.fillText(`${db > 0 ? '+' : ''}${db}`, 60, y + 3);
      });
    };

    // Resize handler
    const resize = () => {
      const rect = canvas.parentElement?.getBoundingClientRect();
      if (rect) {
        canvas.width = rect.width;
        canvas.height = 200;
      }
      drawCurve();
    };

    resize();
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, [bands, enabled]);

  return (
    <div className="bg-muted/30 rounded-lg border border-border">
      <canvas
        ref={canvasRef}
        className="w-full h-48"
        aria-label="EQ frequency response curve"
      />
    </div>
  );
}