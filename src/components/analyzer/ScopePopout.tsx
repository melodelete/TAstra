import { useEffect } from "react";
import { emit } from "@tauri-apps/api/event";
import { ScopeCanvas } from "./ScopeCanvas";
import { useVisualizerStore } from "@/stores/visualizerStore";
import { SCOPE_LABELS, type ScopeKind } from "@/types/visualizer";

interface ScopePopoutProps {
  scope: ScopeKind;
}

export function ScopePopout({ scope }: ScopePopoutProps) {
  const settings = useVisualizerStore((state) => state.settingsByScope);

  useEffect(() => {
    document.title = `TAstra · ${SCOPE_LABELS[scope]}`;
  }, [scope]);

  const dock = async () => {
    if (!("__TAURI_INTERNALS__" in window)) {
      window.close();
      return;
    }
    try {
      await emit("visualizer:recall", scope);
      const { getCurrentWebviewWindow } =
        await import("@tauri-apps/api/webviewWindow");
      await getCurrentWebviewWindow().close();
    } catch {
      window.close();
    }
  };

  return (
    <div className="scope-popout-root">
      <header className="scope-popout-header">
        <div className="scope-popout-drag">
          <span className="scope-popout-badge">TAstra</span>
          <span className="scope-popout-title">{SCOPE_LABELS[scope]}</span>
        </div>
        <div className="scope-popout-controls">
          <button
            type="button"
            className="scope-popout-btn"
            onClick={() => void dock()}
          >
            Dock
          </button>
        </div>
      </header>
      <main className="scope-popout-body">
        <ScopeCanvas
          scope={scope}
          settings={settings}
          className="scope-popout-canvas"
        />
      </main>
    </div>
  );
}
