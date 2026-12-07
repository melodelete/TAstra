import { Menu, Disc3 } from "lucide-react";
import { useStore } from "../store";

export function PlayerBar() {
  const trackArt = useStore((s) => s.trackArt);
  const selectedTrack = useStore((s) => s.selectedTrack);

  const artUrl = trackArt ?? selectedTrack?.art_path ?? null;

  return (
    <div className="fixed inset-x-0 bottom-0 z-50 h-16 border-t border-white/5 bg-[#0b0c10]/80 backdrop-blur-lg">
      <div className="flex h-full w-full items-center gap-2 px-4">
        <button className="p-1 rounded-lg text-[var(--text-muted)] hover:text-white hover:bg-white/5">
          <Menu size={18} />
        </button>

        <div className="relative w-11 h-11 flex-shrink-0">
          {artUrl ? (
            <img
              src={artUrl.startsWith("data:") ? artUrl : `file://${artUrl}`}
              alt=""
              className="w-full h-full rounded-lg object-cover border border-white/10"
            />
          ) : (
            <div className="w-full h-full rounded-lg bg-white/5 flex items-center justify-center text-[var(--text-muted)] text-[10px] font-semibold">
              <Disc3 size={16} />
            </div>
          )}
        </div>

        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 mb-0.5">
            <span className="text-xs font-semibold text-[var(--text)] truncate">
              {selectedTrack?.title
                ? selectedTrack.title
                : selectedTrack?.path?.split("/").pop()
                  ? selectedTrack.path.split("/").pop()!
                  : "No track selected"}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-[var(--text-muted)] text-xs truncate">
              {selectedTrack?.artist ?? "Select a track from your library"}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-[var(--text-muted)] text-xs">
            Playback engine removed
          </span>
        </div>
      </div>
    </div>
  );
}
