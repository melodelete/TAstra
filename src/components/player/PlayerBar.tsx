'use client';

import { useEffect, useRef, useCallback, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  SlidersHorizontal,
  Music,
  Headphones,
  Zap,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useAudioStore } from '@/stores/useAudioStore';
import { useAudioControls, useAudioEvents } from '@/hooks/useAudioEvents';
import type { EqBand } from '@/types/audio';
import type { TrackInfo } from '@/types/audio';

interface PlayerBarProps {
  className?: string;
}

export function PlayerBar({ className }: PlayerBarProps) {
  const {
    state,
    queue,
    currentIndex,
    bands,
    enabled: eqEnabled,
    devices,
    selectedDeviceId,
    outputMode,
  } = useAudioStore();

  const {
    play,
    pause,
    seek,
    setVolume: setVolumeLevel,
    nextTrack,
    previousTrack,
    toggleEq,
    resetEqualizer,
    loadDevices,
    changeDevice,
    loadState,
    updateEqBand,
  } = useAudioControls();

  const { subscribeToTelemetry } = useAudioEvents();

  const volumeRef = useRef(state.volume);
  const progressRef = useRef<HTMLDivElement>(null);
  const [showVolumeSlider, setShowVolumeSlider] = useState(false);
  const [showDeviceMenu, setShowDeviceMenu] = useState(false);
  const [showEqPanel, setShowEqPanel] = useState(false);

  // Initialize on mount
  useEffect(() => {
    loadState();
    loadDevices();

    const unsubscribe = subscribeToTelemetry(() => {});
    return unsubscribe;
  }, [loadState, loadDevices, subscribeToTelemetry]);

  // Sync volume ref
  useEffect(() => {
    volumeRef.current = state.volume;
  }, [state.volume]);

  const handlePlayPause = useCallback(() => {
    if (state.playing) {
      pause();
    } else if (state.track) {
      play(state.track.path);
    }
  }, [state.playing, state.track, play, pause]);

  const handleSeek = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (!progressRef.current || !state.duration) return;
    const rect = progressRef.current.getBoundingClientRect();
    const percent = (e.clientX - rect.left) / rect.width;
    const position = percent * state.duration;
    seek(position);
  }, [state.duration, seek]);

  const volumeBypassed = outputMode === 'bitperfect';

  const handleVolumeChange = useCallback((value: number) => {
    if (volumeBypassed) return;
    setVolumeLevel(value);
  }, [setVolumeLevel, volumeBypassed]);

  const formatTime = useCallback((seconds: number) => {
    if (!isFinite(seconds)) return '0:00';
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  }, []);

  const currentTrack = state.track;
  const progress = state.duration > 0 ? (state.position / state.duration) * 100 : 0;

  // TrackInfo doesn't have art_path, use a placeholder or track.path
  const trackArtPath = currentTrack ? (currentTrack as TrackInfo & { art_path?: string }).art_path : undefined;

  return (
    <footer
      className={cn(
        'player-dock',
        'fixed bottom-0 left-0 right-0 z-50',
        'bg-background/95 backdrop-blur-xl border-t border-border',
        'transition-all duration-300',
        className
      )}
      data-empty={!currentTrack}
    >
      {/* Track Info */}
      <div className="dock-track flex items-center gap-4 px-4 min-w-0 flex-1">
        <AnimatePresence mode="wait">
          {currentTrack ? (
            <motion.div
              key={currentTrack.path}
              initial={{ opacity: 0, x: -20 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 20 }}
              className="dock-art-wrapper relative"
            >
              {trackArtPath ? (
                <img
                  src={trackArtPath.startsWith('data:')
                    ? trackArtPath
                    : `file://${trackArtPath}`}
                  alt=""
                  className="dock-art w-12 h-12 rounded-lg object-cover shadow-lg"
                  loading="lazy"
                />
              ) : (
                <div className="dock-art-empty w-12 h-12 rounded-lg bg-muted flex items-center justify-center">
                  <Music size={20} className="text-muted-foreground" />
                </div>
              )}
              <div className="dock-art-glow absolute inset-0 rounded-lg bg-gradient-to-r from-primary/20 to-transparent opacity-0 hover:opacity-100 transition-opacity" />
            </motion.div>
          ) : (
            <motion.div
              key="empty"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="dock-art-wrapper w-12 h-12"
            >
              <div className="dock-art-empty w-full h-full rounded-lg bg-muted flex items-center justify-center">
                <Music size={20} className="text-muted-foreground" />
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <div className="dock-track-copy min-w-0 flex-1">
          <div className="dock-track-title font-medium truncate text-sm">
            {currentTrack?.title || currentTrack?.path?.split('/').pop() || 'No track selected'}
          </div>
          <div className="dock-track-artist text-xs text-muted-foreground truncate flex items-center gap-1">
            {currentTrack?.artist || 'Select a track from your library'}
            {state.sampleRate > 48000 && (
              <>
                <span className="px-1.5 py-0.5 text-[10px] font-mono bg-primary/10 text-primary rounded">
                  {state.sampleRate / 1000}kHz
                </span>
                <Zap size={10} className="text-primary" />
              </>
            )}
          </div>
        </div>
      </div>

      {/* Transport Controls */}
      <div className="dock-controls flex items-center justify-center gap-2 px-4">
        <div className="transport-controls flex items-center gap-1">
          <button
            className="tool-btn p-2 rounded-lg hover:bg-accent transition-colors"
            onClick={previousTrack}
            disabled={queue.length === 0 || currentIndex <= 0}
            title="Previous"
            aria-label="Previous track"
          >
            <SkipBack size={18} />
          </button>

          <motion.button
            className="play-btn p-3 rounded-full bg-primary text-primary-foreground hover:scale-105 transition-transform"
            onClick={handlePlayPause}
            disabled={!currentTrack}
            whileTap={{ scale: 0.95 }}
            aria-label={state.playing ? 'Pause' : 'Play'}
          >
            {state.playing ? (
              <Pause size={20} />
            ) : (
              <Play size={20} className="ml-1" />
            )}
          </motion.button>

          <button
            className="tool-btn p-2 rounded-lg hover:bg-accent transition-colors"
            onClick={() => {
              const next = nextTrack();
              if (next) play(next.path);
            }}
            disabled={queue.length === 0 || currentIndex >= queue.length - 1}
            title="Next"
            aria-label="Next track"
          >
            <SkipForward size={18} />
          </button>
        </div>

        {/* Progress Bar */}
        <div className="progress-section flex items-center gap-3 min-w-[300px] max-w-[500px]">
          <span className="time text-xs font-mono text-muted-foreground w-14 text-right">
            {formatTime(state.position)}
          </span>
          <div
            ref={progressRef}
            className="progress-bar flex-1 h-1.5 bg-muted rounded-full cursor-pointer relative overflow-hidden"
            onClick={handleSeek}
            role="slider"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress)}
            aria-label="Playback progress"
          >
            <motion.div
              className="progress-fill h-full bg-primary rounded-full origin-left"
              animate={{ scaleX: progress / 100 }}
              transition={{ duration: 0.1, ease: 'linear' }}
            />
            <div className="progress-buffered h-full bg-muted-foreground/30 rounded-full absolute top-0 left-0" />
          </div>
          <span className="time text-xs font-mono text-muted-foreground w-14">
            {formatTime(state.duration)}
          </span>
        </div>
      </div>

      {/* Right Side Tools */}
      <nav className="dock-tools flex items-center gap-1 px-4" aria-label="Player tools">
        {/* Volume Control */}
        <div className="relative">
          <button
            className={`tool-btn p-2 rounded-lg transition-colors${volumeBypassed ? ' opacity-40 cursor-not-allowed' : ' hover:bg-accent'}`}
            onClick={() => {
              if (volumeBypassed) return;
              setVolumeLevel(state.volume > 0 ? 0 : volumeRef.current);
            }}
            aria-label={volumeBypassed ? 'Volume unavailable in bit-perfect mode' : state.volume > 0 ? 'Mute' : 'Unmute'}
            title={volumeBypassed ? 'Bit-perfect mode bypasses app volume' : undefined}
            onMouseEnter={() => setShowVolumeSlider(!volumeBypassed)}
            onMouseLeave={() => setShowVolumeSlider(false)}
            disabled={volumeBypassed}
          >
            {state.volume === 0 ? (
              <VolumeX size={18} />
            ) : (
              <Volume2 size={18} />
            )}
          </button>

          <AnimatePresence>
            {showVolumeSlider && (
              <motion.div
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 10 }}
                className="absolute bottom-full right-0 mb-2 p-2 bg-background border border-border rounded-lg shadow-lg"
                onMouseEnter={() => setShowVolumeSlider(true)}
                onMouseLeave={() => setShowVolumeSlider(false)}
              >
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.01"
                  value={state.volume}
                  onChange={(e) => handleVolumeChange(Number(e.target.value))}
                  className="volume-slider h-2 w-32 appearance-none bg-muted rounded-full [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-primary [&::-moz-range-thumb]:w-4 [&::-moz-range-thumb]:h-4 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:bg-primary"
                  aria-label="Volume"
                  disabled={volumeBypassed}
                />
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Device Selector */}
        <div className="relative">
          <button
            className="tool-btn p-2 rounded-lg hover:bg-accent transition-colors"
            onClick={() => setShowDeviceMenu(!showDeviceMenu)}
            aria-label="Audio output device"
            aria-expanded={showDeviceMenu}
          >
            <Headphones size={18} />
          </button>

          <AnimatePresence>
            {showDeviceMenu && (
              <motion.div
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 10 }}
                className="absolute bottom-full right-0 mb-2 w-56 bg-background border border-border rounded-lg shadow-lg overflow-hidden p-1"
              >
                {devices.map(device => (
                  <button
                    key={device.id}
                    className={cn(
                      'w-full px-3 py-2 text-left text-sm rounded transition-colors',
                      selectedDeviceId === device.id
                        ? 'bg-primary text-primary-foreground'
                        : 'hover:bg-accent'
                    )}
                    onClick={() => {
                      changeDevice(device.id);
                      setShowDeviceMenu(false);
                    }}
                  >
                    <div className="flex items-center justify-between">
                      <span className="truncate">{device.name}</span>
                      {device.isDefault && (
                        <span className="text-xs text-muted-foreground ml-2">Default</span>
                      )}
                    </div>
                    <div className="text-xs text-muted-foreground flex items-center gap-1">
                      {device.sampleRates.slice(-3).map(sr => (
                        <span key={sr} className="px-1 py-0.5 bg-muted rounded text-[10px]">
                          {sr / 1000}k
                        </span>
                      ))}
                    </div>
                  </button>
                ))}
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* EQ Toggle */}
        <div className="relative">
          <button
            className={cn(
              'tool-btn p-2 rounded-lg transition-colors',
              eqEnabled ? 'bg-primary/10 text-primary' : 'hover:bg-accent'
            )}
            onClick={() => {
              toggleEq(!eqEnabled);
              setShowEqPanel(!showEqPanel);
            }}
            aria-label={eqEnabled ? 'Disable EQ' : 'Enable EQ'}
            aria-pressed={eqEnabled}
          >
            <SlidersHorizontal size={18} />
          </button>

          <AnimatePresence>
            {showEqPanel && (
              <motion.div
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 10 }}
                className="absolute bottom-full right-0 mb-2 w-72 bg-background border border-border rounded-lg shadow-lg p-3"
              >
                <div className="flex items-center justify-between mb-2">
                  <h4 className="font-medium">20-Band Parametric EQ</h4>
                  <button
                    className="text-xs text-muted-foreground hover:text-foreground"
                    onClick={resetEqualizer}
                  >
                    Reset
                  </button>
                </div>
                <div className="space-y-1 max-h-60 overflow-y-auto">
                  {bands.slice(0, 10).map((band) => (
                    <EqBandControl
                      key={band.index}
                      band={band}
                      updateEqBand={updateEqBand}
                    />
                  ))}
                </div>
                <button
                  className="text-xs text-primary hover:underline mt-2"
                  onClick={() => setShowEqPanel(false)}
                >
                  Show all 20 bands →
                </button>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </nav>

      {/* Format Info */}
      <div className="dock-format flex items-center gap-2 px-4 text-xs text-muted-foreground">
        <span className="dock-format-label font-medium uppercase tracking-wide">FORMAT</span>
        <span className="dock-format-value font-mono">
          {currentTrack
            ? `${currentTrack.sampleRate / 1000}kHz / ${currentTrack.bitDepth}-bit / ${currentTrack.channels}ch`
            : '—'}
        </span>
      </div>
    </footer>
  );
}

// Local EqBandControl component that uses updateEqBand from the hook
function EqBandControl({ band, updateEqBand }: { band: EqBand; updateEqBand: (index: number, updates: Partial<EqBand>) => void }) {
  const freqLabel = band.frequency >= 1000
    ? `${(band.frequency / 1000).toFixed(1)}k`
    : `${band.frequency}`;

  return (
    <div className="flex items-center gap-2 px-1">
      <label className="flex items-center gap-1.5 cursor-pointer">
        <input
          type="checkbox"
          checked={band.enabled}
          onChange={(e) => updateEqBand(band.index, { enabled: e.target.checked })}
          className="h-3 w-3 rounded border-border text-primary focus:ring-primary"
        />
        <span className="text-xs font-mono text-muted-foreground w-10">{freqLabel}</span>
      </label>
      {band.enabled && (
        <>
          <input
            type="range"
            min="-12"
            max="12"
            step="0.5"
            value={band.gainDb}
            onChange={(e) => updateEqBand(band.index, { gainDb: Number(e.target.value) })}
            className="flex-1 h-1.5 appearance-none bg-muted rounded-full [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-primary"
            aria-label={`Gain ${freqLabel}`}
          />
          <span className="text-xs font-mono w-10 text-right">
            {band.gainDb > 0 ? '+' : ''}{band.gainDb.toFixed(1)}
          </span>
        </>
      )}
    </div>
  );
}

export function usePlayerBar() {
  const { updateEqBand } = useAudioControls();
  return { updateEqBand };
}