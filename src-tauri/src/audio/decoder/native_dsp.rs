use super::*;

/// A small native DSP chain used by the Exclusive • DSP playback path.
/// It runs on decoded PCM before the samples are handed to the device.
pub(super) struct NativeDspProcessor {
    settings: NativeDspSettings,
    filters: Vec<Vec<BiquadFilter>>,
    spatial: SpatialProcessor,
    built_rate: u32,
    built_channels: u16,
    dirty: bool,
}

impl NativeDspProcessor {
    pub(super) fn new() -> Self {
        Self {
            settings: NativeDspSettings::default(),
            filters: Vec::new(),
            spatial: SpatialProcessor::new(),
            built_rate: 0,
            built_channels: 0,
            dirty: true,
        }
    }

    pub(super) fn set_settings(&mut self, settings: NativeDspSettings) {
        if !settings.spatial.enabled {
            self.spatial.reset();
        }
        self.settings = settings;
        self.dirty = true;
    }

    fn ensure_filters(&mut self, sample_rate: u32, channels: usize) {
        if !self.dirty && self.built_rate == sample_rate && self.built_channels == channels as u16 {
            return;
        }

        let rate = sample_rate.max(1) as f32;
        self.filters = (0..channels)
            .map(|_| {
                self.settings
                    .bands
                    .iter()
                    .filter(|band| band.enabled)
                    .map(|band| {
                        let mut filter = BiquadFilter::new();
                        match band.filter_type {
                            EqFilterType::Peaking => {
                                filter.set_peaking(band.frequency, rate, band.gain_db, band.q)
                            }
                            EqFilterType::LowShelf => {
                                filter.set_low_shelf(band.frequency, rate, band.gain_db, band.q)
                            }
                            EqFilterType::HighShelf => {
                                filter.set_high_shelf(band.frequency, rate, band.gain_db, band.q)
                            }
                            EqFilterType::HighPass => {
                                filter.set_high_pass(band.frequency, rate, band.q)
                            }
                            EqFilterType::LowPass => {
                                filter.set_low_pass(band.frequency, rate, band.q)
                            }
                        }
                        filter
                    })
                    .collect()
            })
            .collect();
        self.built_rate = sample_rate;
        self.built_channels = channels as u16;
        self.dirty = false;
    }

    pub(super) fn process(
        &mut self,
        chunk: &mut [f32],
        channels: usize,
        sample_rate: u32,
        volume: f32,
        apply_volume: bool,
        apply_exclusive_dsp: bool,
    ) {
        if chunk.is_empty() || channels == 0 {
            return;
        }
        // Standard playback is untouched unless EQ or spatial processing is
        // enabled. Exclusive DSP keeps its existing preamp/limiter behavior.
        let spatial_enabled = self.settings.spatial.enabled;
        if !self.settings.eq_enabled && !spatial_enabled && !apply_exclusive_dsp {
            return;
        }

        self.ensure_filters(sample_rate, channels);
        let preamp_gain = 10.0_f32.powf(self.settings.preamp_db.clamp(-12.0, 12.0) / 20.0);
        let volume_gain = if apply_volume {
            volume.clamp(0.0, 1.0)
        } else {
            1.0
        };
        let gain = volume_gain * preamp_gain;
        let eq_enabled = self.settings.eq_enabled;
        let limiter_enabled = self.settings.limiter_enabled;

        for frame in chunk.chunks_exact_mut(channels) {
            for (channel, sample) in frame.iter_mut().enumerate() {
                let mut value = *sample * gain;
                if eq_enabled {
                    if let Some(filters) = self.filters.get_mut(channel) {
                        for filter in filters.iter_mut() {
                            value = filter.process(value);
                        }
                    }
                }
                *sample = value;
            }
            if spatial_enabled {
                self.spatial
                    .process_frame(frame, sample_rate, &self.settings.spatial);
            }
            for sample in frame.iter_mut() {
                if limiter_enabled {
                    *sample = soft_limit(*sample);
                }
                *sample = sample.clamp(-1.0, 1.0);
            }
        }
    }
}

/// Soft-knee ceiling approximating TAstra's native safety limiter.
fn soft_limit(value: f32) -> f32 {
    let ceiling = 0.891; // -1 dBFS
    let magnitude = value.abs();
    if magnitude <= ceiling {
        return value;
    }
    let excess = ((magnitude - ceiling) / (1.0 - ceiling)).min(4.0);
    let limited = ceiling + (1.0 - ceiling) * excess.tanh();
    if value.is_sign_negative() {
        -limited
    } else {
        limited
    }
}

/// Convert ReplayGain metadata into a linear gain. Peak tags cap the gain so
/// normalization cannot clip; without a peak, only attenuation is applied.
pub(super) fn replay_gain_linear(gain: ReplayGain, mode: NormalizationMode) -> f32 {
    let Some(gain_db) = gain.gain_db(mode == NormalizationMode::Album) else {
        return 1.0;
    };
    let gain_db = gain_db.clamp(-24.0, 24.0);
    let mut linear = 10.0_f32.powf(gain_db / 20.0);
    match gain
        .peak(mode == NormalizationMode::Album)
        .filter(|peak| peak.is_finite() && *peak > 0.0)
    {
        Some(peak) => linear = linear.min(1.0 / peak),
        None if linear > 1.0 => linear = 1.0,
        None => {}
    }
    linear.clamp(0.0, 16.0)
}
