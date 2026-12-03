//! Audio analysis for the TAstra-style visualizer rack.

pub mod analyzer;
pub mod eq;
pub mod spatial;

pub use analyzer::{VisualizerEngine, VisualizerFrame, VisualizerSettings};
