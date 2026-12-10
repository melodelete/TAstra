import { useEffect, useState, type FormEvent } from "react";
import {
  Settings as SettingsIcon,
  FolderOpen,
  FolderPlus,
  Database,
  ChevronRight,
  AudioLines,
  Headphones,
  MessageCircle,
  Palette,
  Server,
  Trash2,
  ShieldCheck,
  Smartphone,
  Timer,
} from "lucide-react";
import { useStore } from "../store";
import { pickMusicFolders } from "../lib/folderPicker";
import {
  MEDIA_SERVER_LABELS,
  onMediaServerSyncProgress,
  type MediaServerKind,
} from "../lib/api";
import { useVisualizerStore } from "../stores/visualizerStore";
import { useIntegrityStore } from "../stores/integrityStore";
import { useAudioStore } from "../stores/useAudioStore";
import { useMediaServerStore } from "../stores/mediaServerStore";
import { useAudioControls } from "../hooks/useAudioEvents";
import { SCOPE_KINDS, SCOPE_LABELS } from "../types/visualizer";
import {
  MINI_PLAYER_VISUALIZER_LABELS,
  MINI_PLAYER_VISUALIZER_MODES,
  type MiniPlayerVisualizerMode,
} from "../types/miniPlayer";
import {
  BIT_PERFECT_WARNING_STORAGE_KEY,
  type NormalizationMode,
  type NowPlayingSubtitleMode,
  type PlaybackOutputMode,
} from "../types/audio";
import {
  DEFAULT_UI_SCALE_PERCENT,
  MAX_UI_SCALE_PERCENT,
  MIN_UI_SCALE_PERCENT,
  THEME_PRESETS,
  UI_SCALE_STEP_PERCENT,
  normalizeHexColor,
  useThemeStore,
  type AccentSource,
  type CoverArtAccentMethod,
  type ThemePresetId,
} from "../stores/themeStore";
import { useDiscordStore } from "../stores/discordStore";
import { usePhoneRemoteStore } from "../stores/phoneRemoteStore";
import {
  SLEEP_TIMER_MAX_MINUTES,
  SLEEP_TIMER_MIN_MINUTES,
  SLEEP_TIMER_PRESET_MINUTES,
  formatSleepTimerRemaining,
  useSleepTimerStore,
} from "../stores/sleepTimerStore";

const SETTINGS_SECTIONS = [
  {
    id: "appearance",
    label: "Appearance",
    icon: Palette,
    keywords: ["theme", "accent", "color", "dark", "light", "appearance"],
  },
  {
    id: "audio",
    label: "Audio Output",
    icon: Headphones,
    keywords: [
      "playback",
      "bit-perfect",
      "exclusive",
      "dsp",
      "normalization",
      "replaygain",
      "loudness",
      "upmix",
      "surround",
    ],
  },
  {
    id: "sleep",
    label: "Sleep Timer",
    icon: Timer,
    keywords: ["sleep", "timer", "stop", "pause", "bedtime"],
  },
  {
    id: "analyzer",
    label: "Analyzer",
    icon: AudioLines,
    keywords: ["visualizer", "spectrum", "scopes"],
  },
  {
    id: "library",
    label: "Library",
    icon: Database,
    keywords: ["folders", "scan", "music", "metadata", "artist", "ratings"],
  },
  {
    id: "servers",
    label: "Media Servers",
    icon: Server,
    keywords: [
      "jellyfin",
      "plex",
      "subsonic",
      "navidrome",
      "stream",
      "remote",
      "server",
    ],
  },
  {
    id: "discord",
    label: "Discord",
    icon: MessageCircle,
    keywords: ["discord", "rich presence", "rpc", "status"],
  },
  {
    id: "remote",
    label: "Phone Remote",
    icon: Smartphone,
    keywords: ["phone", "remote", "qr", "controller", "lan"],
  },
  {
    id: "integrity",
    label: "Integrity",
    icon: ShieldCheck,
    keywords: ["flac", "corrupt", "checksum", "verify", "files"],
  },
] as const;

type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number]["id"];

interface SettingsSectionProps {
  activeSection: SettingsSectionId;
  folders: string[];
  scanProgress: {
    current: string | null;
    done: number;
    total: number;
    finished: boolean;
  } | null;
  folderBusy: boolean;
  removingFolder: string | null;
  folderMessage: { text: string; error: boolean } | null;
  chooseFolders: () => Promise<void>;
  removeFolder: (path: string) => Promise<void>;
}

function AppearanceSection({
  activeSection,
}: {
  activeSection: SettingsSectionId;
}) {
  const presetId = useThemeStore((state) => state.presetId);
  const customAccent = useThemeStore((state) => state.customAccent);
  const accentSource = useThemeStore((state) => state.accentSource);
  const coverArtAccentMethod = useThemeStore(
    (state) => state.coverArtAccentMethod,
  );
  const uiScalePercent = useThemeStore((state) => state.uiScalePercent);
  const setPreset = useThemeStore((state) => state.setPreset);
  const setCustomAccent = useThemeStore((state) => state.setCustomAccent);
  const usePresetAccent = useThemeStore((state) => state.usePresetAccent);
  const setAccentSource = useThemeStore((state) => state.setAccentSource);
  const setCoverArtAccentMethod = useThemeStore(
    (state) => state.setCoverArtAccentMethod,
  );
  const setUiScalePercent = useThemeStore((state) => state.setUiScalePercent);
  const resetUiScale = useThemeStore((state) => state.resetUiScale);
  const resetTheme = useThemeStore((state) => state.resetTheme);
  const selectedPreset =
    THEME_PRESETS.find((preset) => preset.id === presetId) ?? THEME_PRESETS[0];
  const fallbackAccent = customAccent ?? selectedPreset.accent;
  const [accentDraft, setAccentDraft] = useState(fallbackAccent);

  useEffect(() => {
    setAccentDraft(fallbackAccent);
  }, [fallbackAccent]);

  if (activeSection !== "appearance") return null;

  const commitAccent = (value: string) => {
    const normalized = normalizeHexColor(value);
    if (!normalized) {
      setAccentDraft(fallbackAccent);
      return;
    }
    setAccentDraft(normalized);
    setCustomAccent(normalized);
  };

  return (
    <section className="settings-section">
      <div className="settings-section-header">
        <h2 className="settings-section-title">Appearance</h2>
        <p className="settings-section-description">
          Choose a theme, accent color, and the overall look of the player.
        </p>
      </div>
      <div className="settings-section-content">
        <div className="settings-theme-grid">
          {THEME_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className={`settings-theme-card${presetId === preset.id ? " active" : ""}`}
              onClick={() => setPreset(preset.id as ThemePresetId)}
              aria-pressed={presetId === preset.id}
            >
              <span
                className="settings-theme-swatch"
                style={{
                  background: `linear-gradient(135deg, ${preset.bgSecondary} 0%, ${preset.surface} 55%, ${preset.accent} 100%)`,
                }}
                aria-hidden="true"
              />
              <span className="settings-theme-copy">
                <strong>{preset.label}</strong>
                <small>{preset.description}</small>
              </span>
            </button>
          ))}
        </div>
        <div className="settings-field">
          <span>
            <div className="settings-field-label">Accent source</div>
            <p className="settings-mode-note">
              Use a fixed color or derive it from the current album cover.
            </p>
          </span>
          <div className="settings-field-control settings-segmented">
            {(["theme", "cover-art"] as AccentSource[]).map((source) => (
              <button
                key={source}
                type="button"
                className={accentSource === source ? "active" : ""}
                onClick={() => setAccentSource(source)}
                aria-pressed={accentSource === source}
              >
                {source === "theme" ? "Theme" : "Cover art"}
              </button>
            ))}
          </div>
        </div>
        {accentSource === "cover-art" && (
          <label className="settings-field">
            <span>
              <div className="settings-field-label">Cover art method</div>
              <p className="settings-mode-note">
                Dominant is stable; vibrant favors stronger colors; average is
                calmest.
              </p>
            </span>
            <select
              className="settings-select"
              value={coverArtAccentMethod}
              onChange={(event) =>
                setCoverArtAccentMethod(
                  event.target.value as CoverArtAccentMethod,
                )
              }
              aria-label="Cover art accent method"
            >
              <option value="dominant">Dominant</option>
              <option value="vibrant">Vibrant</option>
              <option value="average">Average</option>
            </select>
          </label>
        )}
        <div className="settings-field">
          <span>
            <div className="settings-field-label">
              {accentSource === "cover-art"
                ? "Fallback accent color"
                : "Accent color"}
            </div>
            <p className="settings-mode-note">
              {accentSource === "cover-art"
                ? "Used when the current cover has no usable color."
                : "Used by active controls, selections, progress, and visualizers."}
            </p>
          </span>
          <div className="settings-field-control settings-accent-control">
            <input
              className="settings-color-input"
              type="color"
              value={fallbackAccent}
              onChange={(event) => commitAccent(event.target.value)}
              aria-label="Accent color"
            />
            <input
              className="settings-select settings-accent-hex"
              type="text"
              value={accentDraft}
              onChange={(event) => setAccentDraft(event.target.value)}
              onBlur={() => commitAccent(accentDraft)}
              onKeyDown={(event) => {
                if (event.key === "Enter") commitAccent(accentDraft);
              }}
              spellCheck={false}
              aria-label="Accent hex color"
            />
            {customAccent && (
              <button
                type="button"
                className="settings-button secondary"
                onClick={usePresetAccent}
              >
                Use preset
              </button>
            )}
          </div>
        </div>
        <div className="settings-field">
          <span>
            <div className="settings-field-label">Interface scale</div>
            <p className="settings-mode-note">
              {uiScalePercent}% — scale the whole interface up or down.
            </p>
          </span>
          <div className="settings-field-control settings-scale-control">
            <input
              className="settings-range"
              type="range"
              min={MIN_UI_SCALE_PERCENT}
              max={MAX_UI_SCALE_PERCENT}
              step={UI_SCALE_STEP_PERCENT}
              value={uiScalePercent}
              onChange={(event) =>
                setUiScalePercent(Number(event.target.value))
              }
              aria-label="Interface scale"
            />
            <button
              type="button"
              className="settings-button secondary"
              onClick={resetUiScale}
              disabled={uiScalePercent === DEFAULT_UI_SCALE_PERCENT}
            >
              Reset
            </button>
          </div>
        </div>
        <div className="settings-field">
          <span>
            <div className="settings-field-label">Theme</div>
            <p className="settings-mode-note">
              {customAccent
                ? "The preset accent has been replaced by a custom color."
                : "Using the preset accent."}
            </p>
          </span>
          <button
            type="button"
            className="settings-button secondary"
            onClick={resetTheme}
          >
            Reset theme
          </button>
        </div>
      </div>
    </section>
  );
}

function AudioOutputSection({
  activeSection,
}: {
  activeSection: SettingsSectionId;
}) {
  const outputMode = useAudioStore((state) => state.outputMode);
  const outputModeStatus = useAudioStore((state) => state.outputModeStatus);
  const dspLimiterEnabled = useAudioStore((state) => state.dspLimiterEnabled);
  const setDspLimiterEnabled = useAudioStore(
    (state) => state.setDspLimiterEnabled,
  );
  const dspPreampDb = useAudioStore((state) => state.dspPreampDb);
  const setDspPreampDb = useAudioStore((state) => state.setDspPreampDb);
  const nowPlayingSubtitle = useAudioStore((state) => state.nowPlayingSubtitle);
  const setNowPlayingSubtitle = useAudioStore(
    (state) => state.setNowPlayingSubtitle,
  );
  const crossfadeEnabled = useAudioStore((state) => state.crossfadeEnabled);
  const setCrossfadeEnabled = useAudioStore(
    (state) => state.setCrossfadeEnabled,
  );
  const crossfadeDurationSec = useAudioStore(
    (state) => state.crossfadeDurationSec,
  );
  const setCrossfadeDurationSec = useAudioStore(
    (state) => state.setCrossfadeDurationSec,
  );
  const normalizationEnabled = useAudioStore(
    (state) => state.normalizationEnabled,
  );
  const setNormalizationEnabled = useAudioStore(
    (state) => state.setNormalizationEnabled,
  );
  const normalizationMode = useAudioStore((state) => state.normalizationMode);
  const setNormalizationMode = useAudioStore(
    (state) => state.setNormalizationMode,
  );
  const stereoUpmixEnabled = useAudioStore((state) => state.stereoUpmixEnabled);
  const setStereoUpmixEnabled = useAudioStore(
    (state) => state.setStereoUpmixEnabled,
  );
  const nativeStatus = useAudioStore((state) => state.state.nativeStatus);
  const { changeOutputMode } = useAudioControls();
  const [showBitPerfectWarning, setShowBitPerfectWarning] = useState(false);

  if (activeSection !== "audio") return null;

  const requestMode = async (mode: PlaybackOutputMode) => {
    if (mode === outputMode) return;
    if (
      mode === "bitperfect" &&
      typeof localStorage !== "undefined" &&
      localStorage.getItem(BIT_PERFECT_WARNING_STORAGE_KEY) !== "true"
    ) {
      setShowBitPerfectWarning(true);
      return;
    }
    await changeOutputMode(mode);
  };

  const confirmBitPerfect = async () => {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(BIT_PERFECT_WARNING_STORAGE_KEY, "true");
    }
    setShowBitPerfectWarning(false);
    await changeOutputMode("bitperfect");
  };

  return (
    <section className="settings-section">
      <div className="settings-section-header">
        <h2 className="settings-section-title">Audio Output</h2>
        <p className="settings-section-description">
          Choose how decoded audio reaches your output device.
        </p>
      </div>
      <div className="settings-section-content">
        <div className="settings-field">
          <div>
            <div className="settings-field-label">Playback Path</div>
            <p className="settings-mode-note">
              {outputMode === "standard"
                ? "Standard uses the shared system audio path with app volume and DSP."
                : outputMode === "exclusive"
                  ? "Exclusive DSP takes the output device exclusively, then applies volume, EQ, spatial processing, preamp, and the safety limiter in Rust before output."
                  : "Bit-perfect takes the output device exclusively and requests unmodified PCM at the source format. App volume and resampling are bypassed."}
            </p>
          </div>
          <div className="settings-field-control">
            <select
              className="settings-select"
              value={outputMode}
              onChange={(event) =>
                void requestMode(event.target.value as PlaybackOutputMode)
              }
              aria-label="Playback Path"
            >
              <option value="standard">Standard</option>
              <option value="exclusive">Exclusive • DSP</option>
              <option value="bitperfect">Bit-Perfect (Exclusive)</option>
            </select>
            {outputMode === "bitperfect" && (
              <span className="settings-experimental-badge">Experimental</span>
            )}
          </div>
        </div>
        <div className="settings-field">
          <div>
            <div className="settings-field-label">Now Playing Subtitle</div>
            <p className="settings-mode-note">
              Choose what appears under the track title in the player bar.
            </p>
          </div>
          <div className="settings-field-control">
            <select
              className="settings-select"
              value={nowPlayingSubtitle}
              onChange={(event) =>
                setNowPlayingSubtitle(
                  event.target.value as NowPlayingSubtitleMode,
                )
              }
              aria-label="Now Playing Subtitle"
            >
              <option value="album">Album</option>
              <option value="file">File name</option>
              <option value="device">Audio output device</option>
            </select>
          </div>
        </div>
        <div className="settings-field">
          <span>
            <div className="settings-field-label">Crossfade</div>
            <p className="settings-mode-note">
              Overlap the end of one track with the start of the next. Available
              in Standard playback; Exclusive and Bit-Perfect change the output
              format per track.
            </p>
          </span>
          <input
            type="checkbox"
            checked={crossfadeEnabled}
            disabled={outputMode !== "standard"}
            onChange={(event) => setCrossfadeEnabled(event.target.checked)}
            aria-label="Crossfade"
          />
        </div>
        {outputMode === "standard" && crossfadeEnabled && (
          <label className="settings-field">
            <span>
              <div className="settings-field-label">Crossfade length</div>
              <p className="settings-mode-note">
                {crossfadeDurationSec} seconds
              </p>
            </span>
            <input
              type="range"
              min={1}
              max={12}
              step={1}
              value={crossfadeDurationSec}
              onChange={(event) =>
                setCrossfadeDurationSec(Number(event.target.value))
              }
              aria-label="Crossfade length"
            />
          </label>
        )}
        <div className="settings-field">
          <span>
            <div className="settings-field-label">Normalization</div>
            <p className="settings-mode-note">
              Apply ReplayGain tags so tracks play at a consistent loudness.
              Peak tags cap the boost to avoid clipping; untagged tracks play
              unchanged. Bit-perfect bypasses normalization.
            </p>
          </span>
          <input
            type="checkbox"
            checked={normalizationEnabled}
            disabled={outputMode === "bitperfect"}
            onChange={(event) => setNormalizationEnabled(event.target.checked)}
            aria-label="ReplayGain normalization"
          />
        </div>
        {normalizationEnabled && outputMode !== "bitperfect" && (
          <label className="settings-field">
            <span>
              <div className="settings-field-label">Normalization mode</div>
              <p className="settings-mode-note">
                Track keeps every song at the same level; Album preserves the
                level differences inside an album.
              </p>
            </span>
            <select
              className="settings-select"
              value={normalizationMode}
              onChange={(event) =>
                setNormalizationMode(event.target.value as NormalizationMode)
              }
              aria-label="Normalization mode"
            >
              <option value="track">Track</option>
              <option value="album">Album</option>
            </select>
          </label>
        )}
        <div className="settings-field">
          <span>
            <div className="settings-field-label">Stereo Upmix</div>
            <p className="settings-mode-note">
              Spread stereo music across the center and surround speakers when
              the output has more than two channels. Multichannel sources are
              left alone, and LFE stays silent.
            </p>
          </span>
          <input
            type="checkbox"
            checked={stereoUpmixEnabled}
            disabled={outputMode === "bitperfect"}
            onChange={(event) => setStereoUpmixEnabled(event.target.checked)}
            aria-label="Stereo upmix"
          />
        </div>
        {outputMode === "exclusive" && (
          <>
            <div className="settings-field">
              <span>
                <div className="settings-field-label">Safety Limiter</div>
                <p className="settings-mode-note">
                  Ceiling at -1 dBFS after EQ and preamp.
                </p>
              </span>
              <input
                type="checkbox"
                checked={dspLimiterEnabled}
                onChange={(event) => setDspLimiterEnabled(event.target.checked)}
                aria-label="Safety Limiter"
              />
            </div>
            <label className="settings-field">
              <span>
                <div className="settings-field-label">Preamp</div>
                <p className="settings-mode-note">
                  {dspPreampDb > 0 ? "+" : ""}
                  {dspPreampDb.toFixed(1)} dB
                </p>
              </span>
              <input
                type="range"
                min={-12}
                max={12}
                step={0.5}
                value={dspPreampDb}
                onChange={(event) => setDspPreampDb(Number(event.target.value))}
                aria-label="Preamp"
              />
            </label>
            <p className="settings-mode-note">
              EQ bands and spatial settings come from the Equalizer page.
              Processing runs natively in Rust before the samples reach an
              exclusively owned device. ReplayGain normalization follows the
              setting above.
            </p>
          </>
        )}
        {outputMode === "bitperfect" && (
          <p className="settings-mode-note">
            Bit-perfect opens the device only when it accepts the source
            rate/channel layout and a wire format that can carry the source
            exactly. F32 is accepted for 16/24-bit sources; wider integer
            sources fail closed. It never silently resamples or falls back.
            Check Native Status for the verified backend and wire format.
          </p>
        )}
        {nativeStatus && (
          <div className="settings-native-status" aria-label="Native Status">
            <div className="settings-native-status-title">Native Status</div>
            <dl>
              <div>
                <dt>Backend</dt>
                <dd>{nativeStatus.backend}</dd>
              </div>
              <div>
                <dt>Device</dt>
                <dd>{nativeStatus.device_id || "System default"}</dd>
              </div>
              <div>
                <dt>Exclusive requested</dt>
                <dd>{nativeStatus.exclusive_requested ? "Yes" : "No"}</dd>
              </div>
              <div>
                <dt>Exclusive reserved</dt>
                <dd>{nativeStatus.exclusive_reserved ? "Yes" : "No"}</dd>
              </div>
              <div>
                <dt>Stream initialized</dt>
                <dd>{nativeStatus.stream_initialized ? "Yes" : "No"}</dd>
              </div>
              <div>
                <dt>Bit-perfect active</dt>
                <dd>{nativeStatus.bit_perfect_active ? "Yes" : "No"}</dd>
              </div>
              {nativeStatus.requested_format && (
                <div>
                  <dt>Requested format</dt>
                  <dd>{nativeStatus.requested_format}</dd>
                </div>
              )}
              {nativeStatus.wire_format && (
                <div>
                  <dt>Wire format</dt>
                  <dd>{nativeStatus.wire_format}</dd>
                </div>
              )}
            </dl>
          </div>
        )}
        {outputModeStatus && (
          <p className="settings-message error" role="alert">
            {outputModeStatus}
          </p>
        )}
      </div>

      {showBitPerfectWarning && (
        <div className="modal-overlay">
          <div
            className="modal-content"
            role="dialog"
            aria-modal="true"
            aria-labelledby="bit-perfect-warning-title"
          >
            <div className="modal-header">
              <h2 id="bit-perfect-warning-title">
                Enable Bit-Perfect Exclusive Mode?
              </h2>
            </div>
            <div className="modal-body">
              <p>
                Bit-perfect mode sends decoded PCM unchanged. App volume/mute,
                EQ, normalization, channel routing, delay compensation, and
                spatial processing are bypassed. Other apps may lose audio while
                the device is in use, and changing sample rate can interrupt
                playback.
              </p>
            </div>
            <div className="modal-actions">
              <button
                type="button"
                className="modal-button"
                onClick={() => setShowBitPerfectWarning(false)}
              >
                Stay in Standard
              </button>
              <button
                type="button"
                className="modal-button primary"
                onClick={() => void confirmBitPerfect()}
              >
                Enable Exclusive Mode
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function AnalyzerSection({
  activeSection,
}: {
  activeSection: SettingsSectionId;
}) {
  const masterEnabled = useVisualizerStore((state) => state.masterEnabled);
  const setMasterEnabled = useVisualizerStore(
    (state) => state.setMasterEnabled,
  );
  const layout = useVisualizerStore((state) => state.layout);
  const setScopeVisible = useVisualizerStore((state) => state.setScopeVisible);
  const rackHeight = useVisualizerStore((state) => state.rackHeight);
  const setRackHeight = useVisualizerStore((state) => state.setRackHeight);
  const setEditing = useVisualizerStore((state) => state.setEditing);
  const miniVisualizer = useVisualizerStore((state) => state.miniVisualizer);
  const setMiniVisualizer = useVisualizerStore(
    (state) => state.setMiniVisualizer,
  );

  if (activeSection !== "analyzer") return null;

  return (
    <section className="settings-section">
      <div className="settings-section-header">
        <h2 className="settings-section-title">Analyzer</h2>
        <p className="settings-section-description">
          Control the real-time scope rack shown above the library.
        </p>
      </div>
      <div className="settings-section-content analyzer-settings-content">
        <label className="analyzer-setting-row">
          <span>
            <strong>Enable analyzer</strong>
            <small>Stream audio to all visualizer scopes.</small>
          </span>
          <input
            type="checkbox"
            checked={masterEnabled}
            onChange={(event) => setMasterEnabled(event.target.checked)}
          />
        </label>
        <label className="analyzer-setting-row">
          <span>
            <strong>Rack height</strong>
            <small>{rackHeight}px</small>
          </span>
          <input
            type="range"
            min={144}
            max={340}
            step={4}
            value={rackHeight}
            onChange={(event) => setRackHeight(Number(event.target.value))}
            disabled={!masterEnabled}
          />
        </label>
        <div className="analyzer-setting-row analyzer-setting-scopes">
          <span>
            <strong>Docked scopes</strong>
            <small>Choose which scopes are visible in the rack.</small>
          </span>
          <div className="analyzer-scope-toggles">
            {SCOPE_KINDS.map((scope) => (
              <label key={scope}>
                <input
                  type="checkbox"
                  checked={
                    layout.find((item) => item.kind === scope)?.visible ?? false
                  }
                  onChange={(event) =>
                    setScopeVisible(scope, event.target.checked)
                  }
                  disabled={!masterEnabled}
                />
                {SCOPE_LABELS[scope]}
              </label>
            ))}
          </div>
        </div>
        <label className="analyzer-setting-row">
          <span>
            <strong>Mini Player Visualizer</strong>
            <small>
              Backdrop animation in the separate mini player window.
            </small>
          </span>
          <select
            className="settings-select"
            value={miniVisualizer}
            onChange={(event) =>
              setMiniVisualizer(event.target.value as MiniPlayerVisualizerMode)
            }
          >
            {MINI_PLAYER_VISUALIZER_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {MINI_PLAYER_VISUALIZER_LABELS[mode]}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="settings-button primary"
          onClick={() => setEditing(true)}
          disabled={!masterEnabled}
        >
          Open Scope Editor
        </button>
      </div>
    </section>
  );
}

function SleepTimerSection({
  activeSection,
}: {
  activeSection: SettingsSectionId;
}) {
  const track = useAudioStore((state) => state.state.track);
  const isActive = useSleepTimerStore((state) => state.isActive);
  const remainingMs = useSleepTimerStore((state) => state.remainingMs);
  const expiresAtMs = useSleepTimerStore((state) => state.expiresAtMs);
  const startTimer = useSleepTimerStore((state) => state.startTimer);
  const cancelTimer = useSleepTimerStore((state) => state.cancelTimer);
  const [customMinutes, setCustomMinutes] = useState("30");
  const [feedback, setFeedback] = useState("");
  const [feedbackError, setFeedbackError] = useState(false);

  if (activeSection !== "sleep") return null;

  const start = (minutes: number) => {
    if (
      !Number.isInteger(minutes) ||
      minutes < SLEEP_TIMER_MIN_MINUTES ||
      minutes > SLEEP_TIMER_MAX_MINUTES
    ) {
      setFeedbackError(true);
      setFeedback(
        `Use a whole number between ${SLEEP_TIMER_MIN_MINUTES} and ${SLEEP_TIMER_MAX_MINUTES} minutes.`,
      );
      return;
    }
    if (!startTimer(minutes)) {
      setFeedbackError(true);
      setFeedback("Load a track before starting a sleep timer.");
      return;
    }
    setFeedbackError(false);
    setFeedback(
      `Sleep timer ${isActive ? "replaced" : "started"} for ${minutes} minute${minutes === 1 ? "" : "s"}.`,
    );
  };

  const startCustom = () => {
    start(Number(customMinutes));
  };

  const remainingLabel = formatSleepTimerRemaining(remainingMs);
  const endsAtLabel = expiresAtMs
    ? new Date(expiresAtMs).toLocaleTimeString([], {
        hour: "numeric",
        minute: "2-digit",
      })
    : null;

  return (
    <section className="settings-section">
      <div className="settings-section-header">
        <h2 className="settings-section-title">Sleep Timer</h2>
        <p className="settings-section-description">
          Pause playback automatically after a set amount of time.
        </p>
      </div>
      <div className="settings-section-content">
        <div className={`settings-sleep-panel${isActive ? " active" : ""}`}>
          <div className="settings-sleep-status-row">
            <span
              className={`settings-sleep-dot${isActive ? " active" : ""}`}
              aria-hidden="true"
            />
            <div>
              <strong>
                {isActive
                  ? `${remainingLabel} remaining`
                  : "No active sleep timer"}
              </strong>
              <span>
                {isActive && endsAtLabel
                  ? `Playback pauses at ${endsAtLabel}.`
                  : track
                    ? "Choose a preset or enter a custom duration."
                    : "Load a track to start a sleep timer."}
              </span>
            </div>
            {isActive && (
              <button
                type="button"
                className="settings-button secondary"
                onClick={cancelTimer}
              >
                Cancel
              </button>
            )}
          </div>
          <div
            className="settings-sleep-presets"
            role="group"
            aria-label="Sleep timer presets"
          >
            {SLEEP_TIMER_PRESET_MINUTES.map((minutes) => (
              <button
                key={minutes}
                type="button"
                className="settings-button secondary"
                onClick={() => start(minutes)}
                disabled={!track}
              >
                {minutes} min
              </button>
            ))}
          </div>
          <div className="settings-sleep-custom">
            <label htmlFor="sleep-timer-custom">Custom</label>
            <input
              id="sleep-timer-custom"
              className="settings-select"
              type="number"
              min={SLEEP_TIMER_MIN_MINUTES}
              max={SLEEP_TIMER_MAX_MINUTES}
              step={1}
              value={customMinutes}
              onChange={(event) => setCustomMinutes(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  startCustom();
                }
              }}
            />
            <span>minutes</span>
            <button
              type="button"
              className="settings-button primary"
              onClick={startCustom}
              disabled={!track}
            >
              {isActive ? "Replace timer" : "Start timer"}
            </button>
          </div>
          {feedback && (
            <p
              className={`settings-sleep-feedback${feedbackError ? " error" : ""}`}
              role={feedbackError ? "alert" : "status"}
            >
              {feedback}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

type MediaServerFormState = {
  kind: MediaServerKind;
  name: string;
  baseUrl: string;
  username: string;
  secret: string;
};

const EMPTY_MEDIA_SERVER_FORM: MediaServerFormState = {
  kind: "jellyfin",
  name: "",
  baseUrl: "",
  username: "",
  secret: "",
};

function formatSyncTime(value: number | null): string {
  if (!value) return "Never synced";
  return `Synced ${new Date(value).toLocaleString()}`;
}

function MediaServersSection({
  activeSection,
}: {
  activeSection: SettingsSectionId;
}) {
  const servers = useMediaServerStore((state) => state.servers);
  const loading = useMediaServerStore((state) => state.loading);
  const busy = useMediaServerStore((state) => state.busy);
  const syncingId = useMediaServerStore((state) => state.syncingId);
  const progress = useMediaServerStore((state) => state.progress);
  const error = useMediaServerStore((state) => state.error);
  const message = useMediaServerStore((state) => state.message);
  const load = useMediaServerStore((state) => state.load);
  const add = useMediaServerStore((state) => state.add);
  const update = useMediaServerStore((state) => state.update);
  const remove = useMediaServerStore((state) => state.remove);
  const test = useMediaServerStore((state) => state.test);
  const sync = useMediaServerStore((state) => state.sync);
  const setProgress = useMediaServerStore((state) => state.setProgress);
  const clearMessages = useMediaServerStore((state) => state.clearMessages);
  const [form, setForm] = useState<MediaServerFormState>(
    EMPTY_MEDIA_SERVER_FORM,
  );
  const [editingId, setEditingId] = useState<number | null>(null);
  const [showForm, setShowForm] = useState(false);

  useEffect(() => {
    if (activeSection === "servers") void load();
  }, [activeSection, load]);

  useEffect(() => {
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    void (async () => {
      unsubscribe = await onMediaServerSyncProgress(setProgress);
      if (cancelled) unsubscribe();
    })();
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [setProgress]);

  if (activeSection !== "servers") return null;

  const setField = <Key extends keyof MediaServerFormState>(
    key: Key,
    value: MediaServerFormState[Key],
  ) => {
    setForm((current) => ({ ...current, [key]: value }));
  };

  const resetForm = () => {
    setForm(EMPTY_MEDIA_SERVER_FORM);
    setEditingId(null);
    setShowForm(false);
  };

  const startEdit = (server: (typeof servers)[number]) => {
    setEditingId(server.id);
    setShowForm(true);
    setForm({
      kind: server.kind,
      name: server.name,
      baseUrl: server.base_url,
      username: server.username,
      secret: "",
    });
    clearMessages();
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    try {
      if (editingId !== null) {
        await update(editingId, {
          name: form.name,
          baseUrl: form.baseUrl,
          username: form.kind === "plex" ? undefined : form.username,
          secret: form.secret.trim() || undefined,
        });
        resetForm();
      } else {
        await add({
          kind: form.kind,
          name: form.name,
          baseUrl: form.baseUrl,
          username: form.kind === "plex" ? undefined : form.username,
          secret: form.secret,
        });
        resetForm();
      }
    } catch {
      // The store surfaces the error next to the form.
    }
  };

  const handleRemove = async (server: (typeof servers)[number]) => {
    if (
      !window.confirm(
        `Remove “${server.name}” and its synced tracks from the library?`,
      )
    )
      return;
    try {
      await remove(server.id);
      if (editingId === server.id) resetForm();
    } catch {
      // The store surfaces the error.
    }
  };

  const progressLabel =
    progress?.server_id === syncingId
      ? progress.phase === "albums"
        ? `Reading the album list… ${progress.fetched}`
        : `Reading tracks… ${progress.fetched}${progress.total ? ` / ${progress.total}` : ""}`
      : null;

  return (
    <section className="settings-section">
      <div className="settings-section-header">
        <h2 className="settings-section-title">Media Servers</h2>
        <p className="settings-section-description">
          Connect Jellyfin, Plex, or Subsonic-compatible servers. Synced tracks
          join your library; audio is downloaded to a local cache before
          playback.
        </p>
      </div>
      <div className="settings-section-content">
        {error && (
          <p className="settings-message error" role="alert">
            {error}
          </p>
        )}
        {message && (
          <p className="settings-message" role="status">
            {message}
          </p>
        )}
        {progressLabel && (
          <p className="settings-message" role="status">
            {progressLabel}
          </p>
        )}

        {!showForm && (
          <div className="media-server-toolbar">
            <button
              type="button"
              className="settings-button primary"
              onClick={() => {
                setShowForm(true);
                clearMessages();
              }}
              disabled={busy || syncingId !== null}
            >
              Add server
            </button>
          </div>
        )}

        {showForm && (
          <form className="media-server-form" onSubmit={handleSubmit}>
            <div className="media-server-form-grid">
              <label className="settings-field">
                <span className="settings-field-label">Server type</span>
                <div className="settings-field-control">
                  <select
                    className="settings-select"
                    value={form.kind}
                    disabled={editingId !== null}
                    onChange={(event) =>
                      setField("kind", event.target.value as MediaServerKind)
                    }
                  >
                    {(
                      ["jellyfin", "plex", "subsonic"] as MediaServerKind[]
                    ).map((kind) => (
                      <option key={kind} value={kind}>
                        {MEDIA_SERVER_LABELS[kind]}
                      </option>
                    ))}
                  </select>
                </div>
              </label>
              <label className="settings-field">
                <span className="settings-field-label">Name</span>
                <div className="settings-field-control">
                  <input
                    className="input"
                    value={form.name}
                    onChange={(event) => setField("name", event.target.value)}
                    placeholder="Home server"
                    required
                  />
                </div>
              </label>
              <label className="settings-field media-server-form-wide">
                <span className="settings-field-label">Server URL</span>
                <div className="settings-field-control">
                  <input
                    className="input"
                    type="url"
                    value={form.baseUrl}
                    onChange={(event) =>
                      setField("baseUrl", event.target.value)
                    }
                    placeholder="https://music.example.com"
                    required
                  />
                </div>
              </label>
              {form.kind !== "plex" && (
                <label className="settings-field">
                  <span className="settings-field-label">Username</span>
                  <div className="settings-field-control">
                    <input
                      className="input"
                      value={form.username}
                      onChange={(event) =>
                        setField("username", event.target.value)
                      }
                      autoComplete="username"
                      required
                    />
                  </div>
                </label>
              )}
              <label className="settings-field">
                <span className="settings-field-label">
                  {form.kind === "plex" ? "Plex token" : "Password"}
                </span>
                <div className="settings-field-control">
                  <input
                    className="input"
                    type="password"
                    value={form.secret}
                    onChange={(event) => setField("secret", event.target.value)}
                    autoComplete="off"
                    placeholder={
                      editingId !== null ? "Leave blank to keep current" : ""
                    }
                    required={editingId === null}
                  />
                </div>
              </label>
            </div>
            <div className="media-server-form-actions">
              <button
                type="submit"
                className="settings-button primary"
                disabled={busy || syncingId !== null}
              >
                {editingId !== null ? "Save changes" : "Add server"}
              </button>
              <button
                type="button"
                className="settings-button"
                onClick={() => {
                  resetForm();
                  clearMessages();
                }}
                disabled={busy || syncingId !== null}
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        {loading && servers.length === 0 && (
          <p className="media-server-empty">Loading media servers…</p>
        )}
        {!loading && servers.length === 0 && !showForm && (
          <p className="media-server-empty">No media servers configured.</p>
        )}

        <div className="media-server-list">
          {servers.map((server) => (
            <div className="media-server-card" key={server.id}>
              <div className="media-server-card-main">
                <div className="media-server-card-title">
                  <span className={`media-server-kind is-${server.kind}`}>
                    {MEDIA_SERVER_LABELS[server.kind]}
                  </span>
                  <strong>{server.name}</strong>
                </div>
                <div className="media-server-card-meta">
                  <span>{server.base_url}</span>
                  <span>
                    {server.track_count} track
                    {server.track_count === 1 ? "" : "s"}
                  </span>
                  <span>{formatSyncTime(server.last_sync_at)}</span>
                </div>
                {server.last_error && (
                  <p className="media-server-card-error" role="alert">
                    {server.last_error}
                  </p>
                )}
                {progress?.server_id === server.id &&
                  syncingId === server.id &&
                  progressLabel && (
                    <p className="media-server-card-progress" role="status">
                      {progressLabel}
                    </p>
                  )}
              </div>
              <div className="media-server-card-actions">
                <button
                  type="button"
                  className="settings-button"
                  onClick={() => void test(server.id).catch(() => {})}
                  disabled={busy || syncingId !== null}
                >
                  Test
                </button>
                <button
                  type="button"
                  className="settings-button primary"
                  onClick={() => void sync(server.id).catch(() => {})}
                  disabled={busy || syncingId !== null}
                >
                  {syncingId === server.id ? "Syncing…" : "Sync"}
                </button>
                <button
                  type="button"
                  className="settings-button"
                  onClick={() => startEdit(server)}
                  disabled={busy || syncingId !== null}
                >
                  Edit
                </button>
                <button
                  type="button"
                  className="settings-button danger"
                  onClick={() => void handleRemove(server)}
                  disabled={busy || syncingId !== null}
                >
                  Remove
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function DiscordSection({
  activeSection,
}: {
  activeSection: SettingsSectionId;
}) {
  const enabled = useDiscordStore((state) => state.enabled);
  const status = useDiscordStore((state) => state.status);
  const busy = useDiscordStore((state) => state.busy);
  const setEnabled = useDiscordStore((state) => state.setEnabled);
  const refreshStatus = useDiscordStore((state) => state.refreshStatus);

  if (activeSection !== "discord") return null;

  return (
    <section className="settings-section">
      <div className="settings-section-header">
        <h2 className="settings-section-title">Discord</h2>
        <p className="settings-section-description">
          Show the current track and playback state on your Discord profile.
        </p>
      </div>
      <div className="settings-section-content">
        <div className="settings-field">
          <span>
            <div className="settings-field-label">Discord Rich Presence</div>
            <p className="settings-mode-note">
              Uses the local Discord desktop client. Album covers are looked up
              from public catalog services when a track starts.
            </p>
          </span>
          <input
            type="checkbox"
            checked={enabled}
            disabled={busy}
            onChange={(event) => void setEnabled(event.target.checked)}
            aria-label="Discord Rich Presence"
          />
        </div>
        <div className="settings-field">
          <span>
            <div className="settings-field-label">Connection</div>
            <p
              className={`settings-mode-note${enabled && status && !status.connected ? " settings-discord-warning" : ""}`}
            >
              {status?.message ??
                (enabled
                  ? "Connecting to Discord…"
                  : "Discord Rich Presence is disabled.")}
            </p>
          </span>
          <div className="settings-field-control settings-discord-status">
            <span
              className={`settings-discord-dot${status?.connected ? " connected" : ""}`}
              aria-hidden="true"
            />
            <span>{status?.connected ? "Connected" : "Disconnected"}</span>
            {enabled && (
              <button
                type="button"
                className="settings-button secondary"
                onClick={() => void refreshStatus()}
                disabled={busy}
              >
                Refresh
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

function PhoneRemoteSection({
  activeSection,
}: {
  activeSection: SettingsSectionId;
}) {
  const enabled = usePhoneRemoteStore((state) => state.enabled);
  const status = usePhoneRemoteStore((state) => state.status);
  const busy = usePhoneRemoteStore((state) => state.busy);
  const setEnabled = usePhoneRemoteStore((state) => state.setEnabled);
  const refresh = usePhoneRemoteStore((state) => state.refresh);
  const approve = usePhoneRemoteStore((state) => state.approve);
  const deny = usePhoneRemoteStore((state) => state.deny);
  const revoke = usePhoneRemoteStore((state) => state.revoke);

  useEffect(() => {
    if (activeSection !== "remote" || !enabled) return;
    const timer = window.setInterval(() => void refresh(), 1500);
    return () => window.clearInterval(timer);
  }, [activeSection, enabled, refresh]);

  if (activeSection !== "remote") return null;

  const pending = status?.pending_requests ?? [];
  const devices = status?.devices ?? [];

  return (
    <section className="settings-section">
      <div className="settings-section-header">
        <h2 className="settings-section-title">Phone Remote</h2>
        <p className="settings-section-description">
          Control playback from a phone on the same local network.
        </p>
      </div>
      <div className="settings-section-content">
        <div className="settings-field">
          <span>
            <div className="settings-field-label">Enable Phone Remote</div>
            <p className="settings-mode-note">
              Starts a token-protected controller on your LAN. Allow TAstra
              through the macOS firewall if prompted.
            </p>
          </span>
          <input
            type="checkbox"
            checked={enabled}
            disabled={busy}
            onChange={(event) => void setEnabled(event.target.checked)}
            aria-label="Enable Phone Remote"
          />
        </div>
        {enabled && (
          <>
            <div className="settings-field">
              <span>
                <div className="settings-field-label">Connection</div>
                <p
                  className={`settings-mode-note${status && !status.url ? " settings-discord-warning" : ""}`}
                >
                  {status?.message ?? "Starting Phone Remote…"}
                </p>
              </span>
              <div className="settings-field-control settings-discord-status">
                <span
                  className={`settings-discord-dot${status?.url ? " connected" : ""}`}
                  aria-hidden="true"
                />
                <span>{status?.url ? "Ready" : "Not ready"}</span>
                <button
                  type="button"
                  className="settings-button secondary"
                  onClick={() => void refresh()}
                  disabled={busy}
                >
                  Refresh
                </button>
              </div>
            </div>
            {status?.qr_svg && (
              <div className="settings-remote-card">
                <div
                  className="settings-remote-qr"
                  dangerouslySetInnerHTML={{ __html: status.qr_svg }}
                  aria-label="Phone Remote pairing QR code"
                />
                <div className="settings-remote-copy">
                  <strong>Scan to pair a phone</strong>
                  <p>
                    Keep the phone and computer on the same Wi-Fi network. The
                    request must be approved here.
                  </p>
                  <code>{status.pairing_url || status.url}</code>
                </div>
              </div>
            )}
            {pending.length > 0 && (
              <div className="settings-remote-list">
                <div className="settings-remote-list-title">
                  Waiting for approval
                </div>
                {pending.map((request) => (
                  <div className="settings-remote-row" key={request.id}>
                    <div>
                      <strong>{request.name}</strong>
                      <span>
                        {new Date(request.created_at).toLocaleTimeString()}
                      </span>
                    </div>
                    <div className="settings-remote-row-actions">
                      <button
                        type="button"
                        className="settings-button primary"
                        onClick={() => void approve(request.id)}
                        disabled={busy}
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        className="settings-button secondary"
                        onClick={() => void deny(request.id)}
                        disabled={busy}
                      >
                        Deny
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            <div className="settings-remote-list">
              <div className="settings-remote-list-title">Paired devices</div>
              {devices.length === 0 ? (
                <p className="settings-mode-note">No paired phones yet.</p>
              ) : (
                devices.map((device) => (
                  <div className="settings-remote-row" key={device.id}>
                    <div>
                      <strong>{device.name}</strong>
                      <span>
                        Paired{" "}
                        {new Date(device.created_at).toLocaleDateString()}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="settings-button danger"
                      onClick={() => void revoke(device.id)}
                      disabled={busy}
                    >
                      Remove
                    </button>
                  </div>
                ))
              )}
            </div>
          </>
        )}
      </div>
    </section>
  );
}

function IntegritySection({
  activeSection,
}: {
  activeSection: SettingsSectionId;
}) {
  const running = useIntegrityStore((state) => state.running);
  const progress = useIntegrityStore((state) => state.progress);
  const report = useIntegrityStore((state) => state.report);
  const error = useIntegrityStore((state) => state.error);
  const start = useIntegrityStore((state) => state.start);
  const clear = useIntegrityStore((state) => state.clear);

  if (activeSection !== "integrity") return null;

  const percent = progress
    ? Math.min(100, (progress.done / Math.max(1, progress.total)) * 100)
    : 0;

  return (
    <section className="settings-section">
      <div className="settings-section-header">
        <h2 className="settings-section-title">FLAC Integrity</h2>
        <p className="settings-section-description">
          Decode every indexed FLAC file and compare it with its embedded
          checksum and sample count. This check only reads files; nothing is
          changed.
        </p>
      </div>
      <div className="settings-section-content">
        <div className="flac-integrity-actions">
          <button
            type="button"
            className="settings-button primary"
            onClick={() => void start()}
            disabled={running}
          >
            <ShieldCheck size={14} />
            {running ? "Checking…" : "Check FLAC files"}
          </button>
          {!running && (report || error) && (
            <button
              type="button"
              className="settings-button secondary"
              onClick={clear}
            >
              Clear results
            </button>
          )}
        </div>

        {progress && (
          <div
            className="settings-scan-progress"
            role="status"
            aria-live="polite"
          >
            <span title={progress.current ?? undefined}>
              {progress.current
                ? progress.current.split(/[\\/]/).pop()
                : running
                  ? "Preparing…"
                  : "Check complete."}
            </span>
            <span>
              {progress.done}/{progress.total}
            </span>
            <div
              className="scan-progress-bar"
              role="progressbar"
              aria-label="FLAC integrity check progress"
              aria-valuemin={0}
              aria-valuemax={Math.max(1, progress.total)}
              aria-valuenow={progress.done}
            >
              <span style={{ width: `${percent}%` }} />
            </div>
          </div>
        )}

        {error && (
          <p className="settings-message error" role="alert">
            {error}
          </p>
        )}

        {report && !running && (
          <div
            className={`flac-integrity-summary${report.failed ? " has-errors" : report.warnings ? " has-warnings" : ""}`}
            role="status"
          >
            <strong>
              {report.total === 0
                ? "No indexed FLAC files found"
                : report.failed
                  ? "FLAC integrity issues found"
                  : report.warnings
                    ? "FLAC files verified with warnings"
                    : "All FLAC files verified"}
            </strong>
            {report.total > 0 && (
              <span>
                {report.passed} passed · {report.failed} failed ·{" "}
                {report.errors} errors · {report.warnings} warnings
              </span>
            )}
          </div>
        )}

        {report && report.issues.length > 0 && (
          <ul
            className="flac-integrity-issues"
            aria-label="FLAC integrity findings"
          >
            {report.issues.map((issue, index) => {
              const name =
                issue.title || issue.path.split(/[\\/]/).pop() || issue.path;
              return (
                <li
                  key={`${issue.path}-${issue.code}-${index}`}
                  className={`flac-integrity-issue ${issue.severity}`}
                >
                  <div className="flac-integrity-issue-heading">
                    <span>
                      {issue.severity === "error" ? "ERROR" : "WARNING"}
                    </span>
                    <strong>{name}</strong>
                  </div>
                  <p>{issue.message}</p>
                  <code title={issue.path}>{issue.path}</code>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}

function LibrarySection({
  activeSection,
  folders,
  scanProgress,
  folderBusy,
  removingFolder,
  folderMessage,
  chooseFolders,
  removeFolder,
}: SettingsSectionProps) {
  if (activeSection !== "library") return null;

  return (
    <section className="settings-section">
      <div className="settings-section-header">
        <h2 className="settings-section-title">Music Folders</h2>
        <p className="settings-section-description">
          Choose folders from your computer to add their music to the library.
        </p>
      </div>
      <div className="settings-section-content">
        <div className="library-folder-picker-row">
          <button
            className="settings-button primary"
            onClick={chooseFolders}
            disabled={folderBusy || removingFolder !== null}
          >
            <FolderPlus size={14} />
            {folderBusy ? "Adding…" : "Add folder"}
          </button>
        </div>
        {folderMessage && (
          <p
            className={`settings-message${folderMessage.error ? " error" : ""}`}
            role={folderMessage.error ? "alert" : "status"}
          >
            {folderMessage.text}
          </p>
        )}
        {scanProgress && !scanProgress.finished && (
          <div className="settings-scan-progress" role="status">
            <span>{scanProgress.current || "Scanning library…"}</span>
            <span>
              {scanProgress.done}/{scanProgress.total}
            </span>
            <div className="scan-progress-bar">
              <span
                style={{
                  width: `${Math.min(100, (scanProgress.done / Math.max(1, scanProgress.total)) * 100)}%`,
                }}
              />
            </div>
          </div>
        )}
        {folders.length ? (
          <ul className="library-folder-list">
            {folders.map((folder) => (
              <li key={folder}>
                <FolderOpen size={14} />
                <span title={folder}>{folder}</span>
                <button
                  type="button"
                  className="settings-button danger library-folder-remove"
                  onClick={() => void removeFolder(folder)}
                  disabled={folderBusy || removingFolder !== null}
                  aria-label={`Remove music library ${folder}`}
                  title="Remove this music library"
                >
                  <Trash2 size={12} />
                  {removingFolder === folder ? "Removing…" : "Remove"}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <div className="library-folder-empty">
            No music folders added yet.
          </div>
        )}
      </div>
    </section>
  );
}

export function Settings() {
  const folders = useStore((s) => s.folders);
  const fetchFolders = useStore((s) => s.fetchFolders);
  const addFolder = useStore((s) => s.addFolder);
  const removeFolderFromStore = useStore((s) => s.removeFolder);
  const scan = useStore((s) => s.scan);
  const scanProgress = useStore((s) => s.scanProgress);

  const [activeSection, setActiveSection] =
    useState<SettingsSectionId>("analyzer");
  const [folderBusy, setFolderBusy] = useState(false);
  const [removingFolder, setRemovingFolder] = useState<string | null>(null);
  const [folderMessage, setFolderMessage] = useState<{
    text: string;
    error: boolean;
  } | null>(null);

  useEffect(() => {
    fetchFolders();
  }, [fetchFolders]);

  const chooseFolders = async () => {
    setFolderBusy(true);
    setFolderMessage(null);
    try {
      const paths = await pickMusicFolders();
      if (!paths.length) return;
      for (const path of paths) await addFolder(path);
      await scan();
      setFolderMessage({
        text: `Added ${paths.length} folder${paths.length === 1 ? "" : "s"}. Scanning your music library…`,
        error: false,
      });
    } catch (error) {
      setFolderMessage({
        text: error instanceof Error ? error.message : String(error),
        error: true,
      });
    } finally {
      setFolderBusy(false);
    }
  };

  const removeFolder = async (path: string) => {
    if (
      !window.confirm(
        `Remove this music library?\n\n${path}\n\nTracks will be removed from TAstra. Files on disk are not deleted.`,
      )
    ) {
      return;
    }
    setRemovingFolder(path);
    setFolderMessage(null);
    try {
      await removeFolderFromStore(path);
      setFolderMessage({ text: "Music library removed.", error: false });
    } catch (error) {
      setFolderMessage({
        text: error instanceof Error ? error.message : String(error),
        error: true,
      });
    } finally {
      setRemovingFolder(null);
    }
  };

  const sectionProps = {
    activeSection,
    folders,
    scanProgress,
    folderBusy,
    removingFolder,
    folderMessage,
    chooseFolders,
    removeFolder,
  };

  return (
    <div className="settings-page">
      <header className="settings-header">
        <div>
          <div className="settings-eyebrow">PREFERENCES</div>
          <h1 className="settings-title">Settings</h1>
        </div>
        <SettingsIcon className="settings-header-icon" size={21} />
      </header>

      <div className="settings-layout">
        <nav className="settings-sidebar" aria-label="Settings sections">
          <ul className="settings-nav">
            {SETTINGS_SECTIONS.map((section) => (
              <li key={section.id}>
                <button
                  className={`settings-nav-item${activeSection === section.id ? " active" : ""}`}
                  aria-current={
                    activeSection === section.id ? "page" : undefined
                  }
                  onClick={() => setActiveSection(section.id)}
                >
                  <section.icon size={16} aria-hidden="true" />
                  <span>{section.label}</span>
                  <ChevronRight
                    size={12}
                    className="settings-nav-chevron"
                    aria-hidden="true"
                  />
                </button>
              </li>
            ))}
          </ul>
        </nav>

        <div className="settings-main">
          <div className="settings-content">
            <AppearanceSection activeSection={activeSection} />
            <AudioOutputSection activeSection={activeSection} />
            <SleepTimerSection activeSection={activeSection} />
            <AnalyzerSection activeSection={activeSection} />
            <LibrarySection {...sectionProps} />
            <MediaServersSection activeSection={activeSection} />
            <DiscordSection activeSection={activeSection} />
            <PhoneRemoteSection activeSection={activeSection} />
            <IntegritySection activeSection={activeSection} />
          </div>
        </div>
      </div>
    </div>
  );
}
