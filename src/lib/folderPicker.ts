import { open } from "@tauri-apps/plugin-dialog";

export async function pickMusicFolders(): Promise<string[]> {
  const selected = await open({
    directory: true,
    multiple: true,
    title: "Choose music folders",
  });
  if (!selected) return [];
  return Array.isArray(selected) ? selected : [selected];
}
