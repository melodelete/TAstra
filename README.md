# TAstra
### WIP NOT READY TO USE
A Recration of the local desktop music player, Astra by Boof2015 but built with Tauri v2.

## Stack

| Layer | Tech |
|-------|------|
| Framework | Tauri v2 |
| Frontend | React 18, TypeScript, Vite, Tailwind CSS |
| Audio | Symphonia (decode) → Rubato (resample) → CPAL (output) |
| State | Zustand |
| Routing | React Router |
| Database | SQLite (rusqlite) |
| Metadata | Lofty (tags), ID3 (lyrics/art) |

##  Running

```bash
# Install frontend dependencies
npm install

# Dev server
npm run tauri dev

# Build for OS
npm run tauri build
```

## layout

```
src/                    # React frontend (Vite + Tailwind)
  src/lib/api.ts        # Tauri invoke wrappers
  src/store.ts          # Zustand state (tracks, library, playback, art cache)
  src/pages/            # Home, Library, Stats
  src/components/       # TrackRow, virtualized track list
src-tauri/              # Rust backend
  src-tauri/Cargo.toml
  src-tauri/build.rs    # Tauri build script
  src-tauri/src/main.rs         # Tauri app entry + command registry
  src-tauri/src/audio/
    decoder.rs          # Audio decoder thread (Symphonia → Rubato → CPAL)
    engine.rs           # AudioEngine Tauri commands
    state.rs            # Shared playback state & events
  src-tauri/src/library.rs      # Library scan / metadata / SQLite
  src-tauri/src/commands.rs     # Tauri commands (library, playback)
  src-tauri/src/tags.rs         # ID3/FLAC/OGG tag reading
package.json            # Scripts & deps
vite.config.ts          # Vite + Tauri plugin config
tauri.conf.json         # Tauri v2 config (permissions, window, bundle)
```

## Current Features
* **Standard Playback**
* **Playlists**
* **Time Tracking (sort of)**
* **Audio Visualizers**
* **Bit-Perfect Playback (Expiremental)**
* **DSP Playback (Experimental)**

## To-Do
* **Now Playing Bar**
* **Fullscreen**
* **Mini**
* **Premade Favorite Playlist**
* **Spatial Audio**
* **Equalizer**
* **Scrobbling**
* **Discord RPC**
* **Media Server Support**
* **Phone Controller**
* **Lyrics**
* **Stereo Upmix**
* **Multichannel**
* **Appearence**
* **Normalization**
* **Ratings**
* **Crossfade**
* **Sleep Timer**
* **Keybings (Global)**
* **Library Graph**
* **Integrity check**
* **UI**
* **True Exclusive**
* **Final Fixes**

## License
This project is licensed under the GNU General Public License v3.0. See LICENSE for the full text.