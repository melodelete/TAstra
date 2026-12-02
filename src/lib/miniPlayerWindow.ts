export const MINI_PLAYER_WINDOW_LABEL = "mini-player";

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function openMiniPlayer(): Promise<void> {
  if (!isTauriRuntime()) return;

  try {
    const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    const existing = await WebviewWindow.getByLabel(MINI_PLAYER_WINDOW_LABEL);
    if (existing) {
      await existing.show();
      await existing.setFocus();
      return;
    }

    new WebviewWindow(MINI_PLAYER_WINDOW_LABEL, {
      url: "?mini=1",
      title: "TAstra Mini",
      width: 440,
      height: 164,
      minWidth: 300,
      minHeight: 116,
      maxWidth: 720,
      maxHeight: 720,
      resizable: true,
      maximizable: false,
      fullscreen: false,
      decorations: false,
      transparent: true,
      shadow: true,
      alwaysOnTop: true,
      center: true,
    });
  } catch (error) {
    console.error("Could not open mini player", error);
  }
}
