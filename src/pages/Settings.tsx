import { useEffect, useState } from "react";
import { Settings as SettingsIcon, FolderOpen, FolderPlus, Database, ChevronRight } from "lucide-react";
import { useStore } from "../store";
import { pickMusicFolders } from "../lib/folderPicker";

const SETTINGS_SECTIONS = [
  { id: "library", label: "Library", icon: Database, keywords: ["folders", "scan", "music", "metadata", "artist", "ratings"] },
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
    activeSection: "library" as SettingsSectionId,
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
                  className="settings-nav-item active"
                  aria-current="page"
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
            <LibrarySection {...sectionProps} />
          </div>
        </div>
      </div>
    </div>
  );
}