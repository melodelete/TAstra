import { useEffect, useState } from "react";
import { Settings as SettingsIcon, FolderOpen, FolderPlus, Database, ChevronRight, AudioLines, Headphones, ShieldCheck } from "lucide-react";
import { useStore } from "../store";
import { pickMusicFolders } from "../lib/folderPicker";
import { useVisualizerStore } from "../stores/visualizerStore";
import { useIntegrityStore } from "../stores/integrityStore";
import { useAudioStore } from "../stores/useAudioStore";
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

const SETTINGS_SECTIONS = [
  { id: "audio", label: "Audio Output", icon: Headphones, keywords: ["playback", "bit-perfect", "exclusive", "dsp", "normalization", "replaygain", "loudness", "upmix", "surround"] },
  { id: "analyzer", label: "Analyzer", icon: AudioLines, keywords: ["visualizer", "spectrum", "scopes"] },
  { id: "library", label: "Library", icon: Database, keywords: ["folders", "scan", "music", "metadata", "artist", "ratings"] },
  { id: "integrity", label: "Integrity", icon: ShieldCheck, keywords: ["flac", "corrupt", "checksum", "verify", "files"] },
] as const;

type SettingsSectionId = typeof SETTINGS_SECTIONS[number]["id"];

interface SettingsSectionProps {
  activeSection: SettingsSectionId;
  folders: string[];
  scanProgress: { current: string | null; done: number; total: number; finished: boolean } | null;
  folderBusy: boolean;
  folderMessage: { text: string; error: boolean } | null;
  chooseFolders: () => Promise<void>;
}

function AudioOutputSection({ activeSection }: { activeSection: SettingsSectionId }) {
  const outputMode = useAudioStore((state) => state.outputMode);
  const outputModeStatus = useAudioStore((state) => state.outputModeStatus);
  const dspLimiterEnabled = useAudioStore((state) => state.dspLimiterEnabled);
  const setDspLimiterEnabled = useAudioStore((state) => state.setDspLimiterEnabled);
  const dspPreampDb = useAudioStore((state) => state.dspPreampDb);
  const setDspPreampDb = useAudioStore((state) => state.setDspPreampDb);
  const nowPlayingSubtitle = useAudioStore((state) => state.nowPlayingSubtitle);
  const setNowPlayingSubtitle = useAudioStore((state) => state.setNowPlayingSubtitle);
  const crossfadeEnabled = useAudioStore((state) => state.crossfadeEnabled);
  const setCrossfadeEnabled = useAudioStore((state) => state.setCrossfadeEnabled);
  const crossfadeDurationSec = useAudioStore((state) => state.crossfadeDurationSec);
  const setCrossfadeDurationSec = useAudioStore((state) => state.setCrossfadeDurationSec);
  const normalizationEnabled = useAudioStore((state) => state.normalizationEnabled);
  const setNormalizationEnabled = useAudioStore((state) => state.setNormalizationEnabled);
  const normalizationMode = useAudioStore((state) => state.normalizationMode);
  const setNormalizationMode = useAudioStore((state) => state.setNormalizationMode);
  const stereoUpmixEnabled = useAudioStore((state) => state.stereoUpmixEnabled);
  const setStereoUpmixEnabled = useAudioStore((state) => state.setStereoUpmixEnabled);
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
        <p className="settings-section-description">Choose how decoded audio reaches your output device.</p>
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
              onChange={(event) => void requestMode(event.target.value as PlaybackOutputMode)}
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
            <p className="settings-mode-note">Choose what appears under the track title in the player bar.</p>
          </div>
          <div className="settings-field-control">
            <select
              className="settings-select"
              value={nowPlayingSubtitle}
              onChange={(event) =>
                setNowPlayingSubtitle(event.target.value as NowPlayingSubtitleMode)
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
              Overlap the end of one track with the start of the next. Available in Standard playback; Exclusive
              and Bit-Perfect change the output format per track.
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
              <p className="settings-mode-note">{crossfadeDurationSec} seconds</p>
            </span>
            <input
              type="range"
              min={1}
              max={12}
              step={1}
              value={crossfadeDurationSec}
              onChange={(event) => setCrossfadeDurationSec(Number(event.target.value))}
              aria-label="Crossfade length"
            />
          </label>
        )}
        <div className="settings-field">
          <span>
            <div className="settings-field-label">Normalization</div>
            <p className="settings-mode-note">
              Apply ReplayGain tags so tracks play at a consistent loudness. Peak tags cap the boost to avoid
              clipping; untagged tracks play unchanged. Bit-perfect bypasses normalization.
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
                Track keeps every song at the same level; Album preserves the level differences inside an album.
              </p>
            </span>
            <select
              className="settings-select"
              value={normalizationMode}
              onChange={(event) => setNormalizationMode(event.target.value as NormalizationMode)}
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
              Spread stereo music across the center and surround speakers when the output has more than two
              channels. Multichannel sources are left alone, and LFE stays silent.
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
                <p className="settings-mode-note">Ceiling at -1 dBFS after EQ and preamp.</p>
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
                <p className="settings-mode-note">{dspPreampDb > 0 ? "+" : ""}{dspPreampDb.toFixed(1)} dB</p>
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
              EQ bands and spatial settings come from the Equalizer page. Processing runs natively in Rust before
              the samples reach an exclusively owned device. ReplayGain normalization follows the setting above.
            </p>
          </>
        )}
        {outputMode === "bitperfect" && (
          <p className="settings-mode-note">
            Bit-perfect opens the device only when it accepts the source rate/channel layout and a wire format that
            can carry the source exactly. F32 is accepted for 16/24-bit sources; wider integer sources fail closed.
            It never silently resamples or falls back. Check Native Status for the verified backend and wire format.
          </p>
        )}
        {nativeStatus && (
          <div className="settings-native-status" aria-label="Native Status">
            <div className="settings-native-status-title">Native Status</div>
            <dl>
              <div><dt>Backend</dt><dd>{nativeStatus.backend}</dd></div>
              <div><dt>Device</dt><dd>{nativeStatus.device_id || "System default"}</dd></div>
              <div><dt>Exclusive requested</dt><dd>{nativeStatus.exclusive_requested ? "Yes" : "No"}</dd></div>
              <div><dt>Exclusive reserved</dt><dd>{nativeStatus.exclusive_reserved ? "Yes" : "No"}</dd></div>
              <div><dt>Stream initialized</dt><dd>{nativeStatus.stream_initialized ? "Yes" : "No"}</dd></div>
              <div><dt>Bit-perfect active</dt><dd>{nativeStatus.bit_perfect_active ? "Yes" : "No"}</dd></div>
              {nativeStatus.requested_format && (
                <div><dt>Requested format</dt><dd>{nativeStatus.requested_format}</dd></div>
              )}
              {nativeStatus.wire_format && (
                <div><dt>Wire format</dt><dd>{nativeStatus.wire_format}</dd></div>
              )}
            </dl>
          </div>
        )}
        {outputModeStatus && (
          <p className="settings-message error" role="alert">{outputModeStatus}</p>
        )}
      </div>

      {showBitPerfectWarning && (
        <div className="modal-overlay">
          <div className="modal-content" role="dialog" aria-modal="true" aria-labelledby="bit-perfect-warning-title">
            <div className="modal-header">
              <h2 id="bit-perfect-warning-title">Enable Bit-Perfect Exclusive Mode?</h2>
            </div>
            <div className="modal-body">
              <p>
                Bit-perfect mode sends decoded PCM unchanged. App volume/mute, EQ, normalization, channel routing,
                delay compensation, and spatial processing are bypassed. Other apps may lose audio while the device
                is in use, and changing sample rate can interrupt playback.
              </p>
            </div>
            <div className="modal-actions">
              <button type="button" className="modal-button" onClick={() => setShowBitPerfectWarning(false)}>
                Stay in Standard
              </button>
              <button type="button" className="modal-button primary" onClick={() => void confirmBitPerfect()}>
                Enable Exclusive Mode
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function AnalyzerSection({ activeSection }: { activeSection: SettingsSectionId }) {
  const masterEnabled = useVisualizerStore((state) => state.masterEnabled);
  const setMasterEnabled = useVisualizerStore((state) => state.setMasterEnabled);
  const layout = useVisualizerStore((state) => state.layout);
  const setScopeVisible = useVisualizerStore((state) => state.setScopeVisible);
  const rackHeight = useVisualizerStore((state) => state.rackHeight);
  const setRackHeight = useVisualizerStore((state) => state.setRackHeight);
  const setEditing = useVisualizerStore((state) => state.setEditing);
  const miniVisualizer = useVisualizerStore((state) => state.miniVisualizer);
  const setMiniVisualizer = useVisualizerStore((state) => state.setMiniVisualizer);

  if (activeSection !== "analyzer") return null;

  return (
    <section className="settings-section">
      <div className="settings-section-header">
        <h2 className="settings-section-title">Analyzer</h2>
        <p className="settings-section-description">Control the real-time scope rack shown above the library.</p>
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
                  checked={layout.find((item) => item.kind === scope)?.visible ?? false}
                  onChange={(event) => setScopeVisible(scope, event.target.checked)}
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
            <small>Backdrop animation in the separate mini player window.</small>
          </span>
          <select
            className="settings-select"
            value={miniVisualizer}
            onChange={(event) => setMiniVisualizer(event.target.value as MiniPlayerVisualizerMode)}
          >
            {MINI_PLAYER_VISUALIZER_MODES.map((mode) => (
              <option key={mode} value={mode}>{MINI_PLAYER_VISUALIZER_LABELS[mode]}</option>
            ))}
          </select>
        </label>
        <button type="button" className="settings-button primary" onClick={() => setEditing(true)} disabled={!masterEnabled}>
          Open Scope Editor
        </button>
      </div>
    </section>
  );
}

function IntegritySection({ activeSection }: { activeSection: SettingsSectionId }) {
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
          Decode every indexed FLAC file and compare it with its embedded checksum and sample count.
          This check only reads files; nothing is changed.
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
            <button type="button" className="settings-button secondary" onClick={clear}>
              Clear results
            </button>
          )}
        </div>

        {progress && (
          <div className="settings-scan-progress" role="status" aria-live="polite">
            <span title={progress.current ?? undefined}>
              {progress.current
                ? progress.current.split(/[\\/]/).pop()
                : running
                  ? "Preparing…"
                  : "Check complete."}
            </span>
            <span>{progress.done}/{progress.total}</span>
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
                {report.passed} passed · {report.failed} failed · {report.errors} errors · {report.warnings} warnings
              </span>
            )}
          </div>
        )}

        {report && report.issues.length > 0 && (
          <ul className="flac-integrity-issues" aria-label="FLAC integrity findings">
            {report.issues.map((issue, index) => {
              const name = issue.title || issue.path.split(/[\\/]/).pop() || issue.path;
              return (
                <li
                  key={`${issue.path}-${issue.code}-${index}`}
                  className={`flac-integrity-issue ${issue.severity}`}
                >
                  <div className="flac-integrity-issue-heading">
                    <span>{issue.severity === "error" ? "ERROR" : "WARNING"}</span>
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

function LibrarySection({ activeSection, folders, scanProgress, folderBusy, folderMessage, chooseFolders }: SettingsSectionProps) {
  if (activeSection !== "library") return null;

  return (
    <section className="settings-section">
      <div className="settings-section-header">
        <h2 className="settings-section-title">Music Folders</h2>
        <p className="settings-section-description">Choose folders from your computer to add their music to the library.</p>
      </div>
      <div className="settings-section-content">
        <div className="library-folder-picker-row">
          <button className="settings-button primary" onClick={chooseFolders} disabled={folderBusy}>
            <FolderPlus size={14} />
            {folderBusy ? "Adding…" : "Add folder"}
          </button>
        </div>
        {folderMessage && (
          <p className={`settings-message${folderMessage.error ? " error" : ""}`} role={folderMessage.error ? "alert" : "status"}>
            {folderMessage.text}
          </p>
        )}
        {scanProgress && !scanProgress.finished && (
          <div className="settings-scan-progress" role="status">
            <span>{scanProgress.current || "Scanning library…"}</span>
            <span>{scanProgress.done}/{scanProgress.total}</span>
            <div className="scan-progress-bar">
              <span style={{ width: `${Math.min(100, (scanProgress.done / Math.max(1, scanProgress.total)) * 100)}%` }} />
            </div>
          </div>
        )}
        {folders.length ? (
          <ul className="library-folder-list">
            {folders.map((folder) => (
              <li key={folder}><FolderOpen size={14} /><span title={folder}>{folder}</span></li>
            ))}
          </ul>
        ) : (
          <div className="library-folder-empty">No music folders added yet.</div>
        )}
      </div>
    </section>
  );
}

export function Settings() {
  const folders = useStore((s) => s.folders);
  const fetchFolders = useStore((s) => s.fetchFolders);
  const addFolder = useStore((s) => s.addFolder);
  const scan = useStore((s) => s.scan);
  const scanProgress = useStore((s) => s.scanProgress);

  const [activeSection, setActiveSection] = useState<SettingsSectionId>("analyzer");
  const [folderBusy, setFolderBusy] = useState(false);
  const [folderMessage, setFolderMessage] = useState<{ text: string; error: boolean } | null>(null);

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
      setFolderMessage({ text: `Added ${paths.length} folder${paths.length === 1 ? "" : "s"}. Scanning your music library…`, error: false });
    } catch (error) {
      setFolderMessage({ text: error instanceof Error ? error.message : String(error), error: true });
    } finally {
      setFolderBusy(false);
    }
  };

  const sectionProps = {
    activeSection,
    folders,
    scanProgress,
    folderBusy,
    folderMessage,
    chooseFolders,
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
                  aria-current={activeSection === section.id ? "page" : undefined}
                  onClick={() => setActiveSection(section.id)}
                >
                  <section.icon size={16} aria-hidden="true" />
                  <span>{section.label}</span>
                  <ChevronRight size={12} className="settings-nav-chevron" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </nav>

        <div className="settings-main">
          <div className="settings-content">
            <AudioOutputSection activeSection={activeSection} />
            <AnalyzerSection activeSection={activeSection} />
            <LibrarySection {...sectionProps} />
            <IntegritySection activeSection={activeSection} />
          </div>
        </div>
      </div>
    </div>
  );
}