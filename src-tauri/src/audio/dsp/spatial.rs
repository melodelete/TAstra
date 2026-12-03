//! Stereo spatial processing for the native DSP playback path.

use crate::audio::state::NativeSpatialSettings;

/// Low frequencies are blended between channels for headphone crossfeed.
const CROSSFEED_CUTOFF_HZ: f32 = 700.0;

/// A stereo width and headphone crossfeed stage applied before limiting.
/// Non-stereo frames pass through untouched.
pub struct SpatialProcessor {
    sample_rate: u32,
    lowpass_coeff: f32,
    low_left: f32,
    low_right: f32,
}

impl SpatialProcessor {
    pub fn new() -> Self {
        Self {
            sample_rate: 0,
            lowpass_coeff: 0.0,
            low_left: 0.0,
            low_right: 0.0,
        }
    }

    pub fn reset(&mut self) {
        self.low_left = 0.0;
        self.low_right = 0.0;
    }

    pub fn process_frame(
        &mut self,
        frame: &mut [f32],
        sample_rate: u32,
        settings: &NativeSpatialSettings,
    ) {
        if !settings.enabled {
            self.reset();
            return;
        }
        if frame.len() != 2 {
            self.reset();
            return;
        }

        let width = settings.width.clamp(0.0, 2.0);
        let crossfeed = settings.crossfeed.clamp(0.0, 1.0);

        // Keep a neutral width bit-exact instead of round-tripping through mid/side.
        let (mut left, mut right) = if (width - 1.0).abs() < 1e-6 {
            (frame[0], frame[1])
        } else {
            let mid = (frame[0] + frame[1]) * 0.5;
            let side = (frame[0] - frame[1]) * 0.5 * width;
            (mid + side, mid - side)
        };

        if crossfeed <= 0.0 {
            self.reset();
        } else {
            self.update_lowpass(sample_rate);
            self.low_left += self.lowpass_coeff * (left - self.low_left);
            self.low_right += self.lowpass_coeff * (right - self.low_right);
            // Move only the low-frequency difference toward the opposite ear.
            let blend = (self.low_right - self.low_left) * crossfeed * 0.5;
            left += blend;
            right -= blend;
        }

        frame[0] = left;
        frame[1] = right;
    }

    fn update_lowpass(&mut self, sample_rate: u32) {
        let sample_rate = sample_rate.max(1);
        if self.sample_rate == sample_rate {
            return;
        }
        self.sample_rate = sample_rate;
        self.lowpass_coeff = 1.0
            - (-2.0 * std::f32::consts::PI * CROSSFEED_CUTOFF_HZ / sample_rate as f32).exp();
        self.reset();
    }
}

impl Default for SpatialProcessor {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settings(width: f32, crossfeed: f32) -> NativeSpatialSettings {
        NativeSpatialSettings {
            enabled: true,
            width,
            crossfeed,
        }
    }

    #[test]
    fn neutral_settings_leave_the_stereo_image_unchanged() {
        let mut processor = SpatialProcessor::new();
        let mut frame = [0.8_f32, -0.3];
        processor.process_frame(&mut frame, 48_000, &settings(1.0, 0.0));

        assert_eq!(frame, [0.8, -0.3]);
    }

    #[test]
    fn zero_width_collapses_the_image_to_mono() {
        let mut processor = SpatialProcessor::new();
        let mut frame = [0.8_f32, 0.2];
        processor.process_frame(&mut frame, 48_000, &settings(0.0, 0.0));

        assert!((frame[0] - 0.5).abs() < 1e-6);
        assert!((frame[1] - 0.5).abs() < 1e-6);
    }

    #[test]
    fn crossfeed_blends_steady_bass_toward_the_center() {
        let mut processor = SpatialProcessor::new();
        let mut frame = [1.0_f32, 0.0];
        for _ in 0..48_000 {
            frame = [1.0, 0.0];
            processor.process_frame(&mut frame, 48_000, &settings(1.0, 1.0));
        }

        assert!((frame[0] - 0.5).abs() < 0.01);
        assert!((frame[1] - 0.5).abs() < 0.01);
    }

    #[test]
    fn disabled_processing_leaves_samples_untouched() {
        let mut processor = SpatialProcessor::new();
        let mut frame = [0.9_f32, -0.4];
        let settings = NativeSpatialSettings {
            enabled: false,
            width: 0.0,
            crossfeed: 1.0,
        };
        processor.process_frame(&mut frame, 48_000, &settings);

        assert_eq!(frame, [0.9, -0.4]);
    }
}
