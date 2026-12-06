//! Optional network modules.
//!
//! `scrobbling` (reqwest-based Last.fm-style scrobbling) and `lan-playback`
//! (mdns device discovery) compile only behind their respective Cargo feature
//! flags. When the flag is off, `commands.rs` compiles the disabled stubs.

#[cfg(feature = "scrobbling")]
pub mod scrobbling;

pub mod discord;

#[cfg(feature = "lan-playback")]
pub mod lan;
