# TAstra
A local music desktop player in Tauri.

## Stack

| Layer | Tech |
|-------|------|
| Framework | Tauri v2 |
| Frontend | React 18, TypeScript, Vite, Tailwind CSS |
| Audio | Symphonia (decode) -> Rubato (resample) -> CPAL (output) |
| State | Zustand |
| Routing | React Router |
| Database | SQLite (rusqlite) |
| Metadata | Lofty (tags), ID3 (lyrics/art) |

##  Running

```bash
npm install

# Dev server
npm run tauri dev

# Build/Release for your running OS
npm run tauri build
```

## Layout

```
src/                    # React frontend (Vite + Tailwind)
  src/lib/api.ts        # Wrappers
  src/store.ts          # Zustand state (tracks, library, playback, art cache)
  src/pages/            # Home, Library, Stats
  src/components/       # TrackRow, virtualized track list
src-tauri/              # Rust backend
  src-tauri/Cargo.toml
  src-tauri/build.rs    # Tauri build script
  src-tauri/src/main.rs         # Tauri app entry + command registry
  src-tauri/src/audio/ # Playback
    decoder.rs          # Audio decoder thread (Symphonia -> Rubato -> CPAL)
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
* **Time Tracking**
* **Audio Visualizers/Scopes**
* **Bit-Perfect Playback (Expiremental)**
* **Exclusive DSP Playback**
* **Ratings**
* **Queue**
* **Lyrics**
* **Equalizer**
* **Fullscreen**
* **Mini**
* **Integrity check**
* **Spatial Audio (untested)**
* **Crossfade**
* **Multichannel**  
* **Normalization**
* **Stereo Upmix**
* **Discord RPC**
* **Sleep Timer**
* **Media Server Support (untested)**
* **Smart Playlists**
* **Add Widgets to README**
* **Add Performance stats to README**

## To-Do    
* **Keybings (Global)**
* **Library Graph**
* **Better Metadata grabbing**
* **QOL**

## License
This project is licensed under the GNU General Public License v3.0. See LICENSE for the full text.

## Credits
Inspired by Astra by Boof2015

## AI Declaration
AI Was used to optimize code, and assist in audio playback