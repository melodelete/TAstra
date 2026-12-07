"use client";

import { X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useAudioControls } from "@/hooks/useAudioEvents";
import { libraryTrack } from "@/lib/api";
import { selectLyrics, type LyricsPreference } from "@/lib/lyrics";
import { useAudioStore } from "@/stores/useAudioStore";
import { useStore } from "@/store";

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

function LyricsPanelContent() {
  const state = useAudioStore((store) => store.state);
  const { seek } = useAudioControls();
  const lyrics = useStore((store) => store.lyrics);
  const lyricsPath = useStore((store) => store.lyricsPath);
  const lyricsLoading = useStore((store) => store.lyricsLoading);
  const lyricsError = useStore((store) => store.lyricsError);
  const setLyricsOpen = useStore((store) => store.setLyricsOpen);

  const [preference, setPreference] = useState<LyricsPreference>("lrc");
  const [title, setTitle] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const lineRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const selected = useMemo(
    () => selectLyrics(lyrics, preference),
    [lyrics, preference],
  );
  const hasSidecar = !!lyrics?.sidecar?.trim();
  const hasEmbedded = !!lyrics?.embedded?.trim();
  const canSwitchSource = hasSidecar && hasEmbedded;

  const isCurrentTrack = !!lyricsPath && state.track?.path === lyricsPath;
  const position = state.position;
  const activeIndex = useMemo(() => {
    if (!selected.parsed.synced) return -1;
    let active = -1;
    selected.parsed.lines.forEach((line, index) => {
      if (line.time !== null && line.time <= position + 0.12) active = index;
    });
    return active;
  }, [position, selected.parsed]);

  useEffect(() => {
    setPreference("lrc");
    bodyRef.current?.scrollTo({ top: 0, behavior: "auto" });
  }, [lyricsPath]);

  useEffect(() => {
    if (!lyricsPath) {
      setTitle(null);
      return;
    }
    if (state.track?.path === lyricsPath) {
      setTitle(state.track.title || fileName(lyricsPath));
      return;
    }

    let cancelled = false;
    setTitle(fileName(lyricsPath));
    void libraryTrack(lyricsPath)
      .then((track) => {
        if (!cancelled && track?.title) setTitle(track.title);
      })
      .catch(() => {
        /* filename fallback is already shown */
      });
    return () => {
      cancelled = true;
    };
  }, [lyricsPath, state.track?.path, state.track?.title]);

  useEffect(() => {
    if (activeIndex < 0) return;
    const container = bodyRef.current;
    const line = lineRefs.current[activeIndex];
    if (!container || !line) return;
    const top =
      line.offsetTop - container.clientHeight / 2 + line.offsetHeight / 2;
    container.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
  }, [activeIndex]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setLyricsOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [setLyricsOpen]);

  let body: ReactNode;
  if (lyricsLoading) {
    body = <p className="lyrics-placeholder">Loading lyrics…</p>;
  } else if (lyricsError) {
    body = (
      <p className="lyrics-placeholder">Could not load lyrics: {lyricsError}</p>
    );
  } else if (!lyricsPath) {
    body = (
      <p className="lyrics-placeholder">Play a track to see its lyrics.</p>
    );
  } else if (selected.raw) {
    if (selected.parsed.synced) {
      body = (
        <div className="lyrics-lines">
          {selected.parsed.lines.map((line, index) => (
            <button
              key={`${index}-${line.time ?? "plain"}-${line.text.slice(0, 8)}`}
              ref={(node) => {
                lineRefs.current[index] = node;
              }}
              type="button"
              className={`lyrics-line${activeIndex === index ? " is-active" : ""}`}
              data-synced={line.time !== null}
              disabled={!isCurrentTrack || line.time === null}
              title={
                isCurrentTrack && line.time !== null
                  ? "Click to seek to this line"
                  : undefined
              }
              onClick={() => {
                if (!isCurrentTrack || line.time === null) return;
                void seek(line.time);
              }}
            >
              {line.text || "\u00A0"}
            </button>
          ))}
        </div>
      );
    } else {
      body = <pre className="lyrics-plain">{selected.raw}</pre>;
    }
  } else {
    body = (
      <div className="lyrics-placeholder">
        <p>No local lyrics were found for this track.</p>
        <p className="lyrics-hint">
          Add a .lrc or .xlrc file beside the audio file, or embed a lyrics/USLT
          tag.
        </p>
      </div>
    );
  }

  return (
    <aside className="lyrics-panel" role="dialog" aria-label="Lyrics">
      <header className="lyrics-panel-header">
        <div className="lyrics-panel-heading">
          <span className="lyrics-panel-kicker">LYRICS</span>
          <strong>
            {title || fileName(lyricsPath || "") || "Nothing playing"}
          </strong>
        </div>
        <div className="lyrics-panel-actions">
          {selected.label && (
            <span className="lyrics-source-label">{selected.label}</span>
          )}
          {canSwitchSource && (
            <div
              className="lyrics-source-tabs"
              role="tablist"
              aria-label="Lyrics source"
            >
              <button
                type="button"
                role="tab"
                aria-selected={preference === "lrc"}
                className={preference === "lrc" ? "active" : ""}
                onClick={() => setPreference("lrc")}
              >
                LRC
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={preference === "tag"}
                className={preference === "tag" ? "active" : ""}
                onClick={() => setPreference("tag")}
              >
                Tag
              </button>
            </div>
          )}
          <button
            type="button"
            className="lyrics-close"
            onClick={() => setLyricsOpen(false)}
            aria-label="Close lyrics"
            title="Close lyrics"
          >
            <X size={16} />
          </button>
        </div>
      </header>

      <div className="lyrics-panel-body" ref={bodyRef}>
        {body}
      </div>

      {selected.raw && (
        <footer className="lyrics-panel-footer">
          {selected.label && <span>Source: {selected.label}</span>}
          {selected.parsed.synced && (
            <span>
              {isCurrentTrack
                ? "Click a line to seek"
                : `Viewing ${fileName(lyricsPath || "")}`}
            </span>
          )}
        </footer>
      )}
    </aside>
  );
}

export function LyricsPanel() {
  const lyricsOpen = useStore((store) => store.lyricsOpen);
  if (!lyricsOpen) return null;
  return <LyricsPanelContent />;
}
