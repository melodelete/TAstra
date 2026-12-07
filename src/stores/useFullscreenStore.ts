// Immersive fullscreen player state.
import { create } from "zustand";

interface FullscreenState {
  open: boolean;
  lyricsVisible: boolean;
  setOpen: (open: boolean) => void;
  toggleLyricsVisible: () => void;
}

export const useFullscreenStore = create<FullscreenState>((set) => ({
  open: false,
  lyricsVisible: false,
  setOpen: (open) => set({ open }),
  toggleLyricsVisible: () =>
    set((state) => ({ lyricsVisible: !state.lyricsVisible })),
}));
