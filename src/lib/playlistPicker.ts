import { open } from "@tauri-apps/plugin-dialog";

export async function pickPlaylistFile(): Promise<string | null> {
  const selected = await open({
    multiple: false,
    title: "Import playlist",
    filters: [{ name: "Playlists", extensions: ["m3u", "m3u8", "pls"] }],
  });
  return typeof selected === "string" ? selected : null;
}
