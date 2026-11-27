import type { Track } from "./api";
import type { TrackInfo } from "@/types/audio";

/// Convert a library track into the lightweight shape used by the player queue.
export function toQueueTrack(track: Track): TrackInfo {
  return {
    path: track.path,
    title: track.title || track.path.split("/").pop() || "Unknown",
    artist: track.artist || "",
    album: track.album || "",
    duration: track.duration_sec || 0,
    sampleRate: 0,
    channels: 0,
    bitDepth: 0,
    codec: track.path.split(".").pop()?.toUpperCase() || "",
  };
}

export function toQueueTracks(tracks: Track[]): TrackInfo[] {
  return tracks.filter((track) => !!track.path).map(toQueueTrack);
}
