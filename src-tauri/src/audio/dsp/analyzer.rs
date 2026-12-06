//! Real-time analyser feeding the TAstra-style scopes in the renderer.
//!
//! Samples are tapped from the CPAL output callback after volume is applied.
//! This module owns the analysis state and emits compact frames over the
//! existing audio event channel; no UI work happens on the audio thread.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use rustfft::num_complex::Complex;
use rustfft::{Fft, FftPlanner};
use serde::{Deserialize, Serialize};

use crate::audio::state::{PlaybackEvent, SharedAudioState};

const SPECTRUM_BANDS: usize = 256;
const WAVE_SAMPLES: usize = 2048;
/// The oscilloscope does not need every history sample, and the waveform is the
/// largest field in each IPC frame. Sending fewer samples keeps the event queue
/// small without changing the visible scope.
const WAVE_EMIT_SAMPLES: usize = 1024;
const VECTOR_POINTS: usize = 256;
const MAX_TAPPED_SAMPLES: usize = 32_768;
const MAX_SAMPLES_PER_FRAME: usize = 16_384;
const FRAME_INTERVAL: Duration = Duration::from_millis(32);
const MIN_DB: f32 = -100.0;
const MAX_DB: f32 = 0.0;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VisualizerSettings {
    pub enabled: bool,
    pub fft_size: usize,
    pub spectrum_smoothing: f32,
}

impl Default for VisualizerSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            fft_size: 4096,
            spectrum_smoothing: 0.9,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct VuData {
    pub rms_l_db: f32,
    pub rms_r_db: f32,
    pub peak_l_db: f32,
    pub peak_r_db: f32,
    pub rms_db: f32,
    pub peak_db: f32,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct LufsData {
    pub momentary: f32,
    pub short_term: f32,
    pub integrated: f32,
    pub range: f32,
}

/// One analysis frame sent to the renderer.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VisualizerFrame {
    pub sample_rate: u32,
    pub timestamp_ms: u64,
    pub spectrum: Vec<f32>,
    pub spectrum_peaks: Vec<f32>,
    /// Interleaved left/right samples for the scrolling waveform.
    pub waveform: Vec<f32>,
    /// Interleaved x/y points for the vectorscope.
    pub vectorscope: Vec<f32>,
    pub vu: VuData,
    pub lufs: LufsData,
    pub pitch_hz: f32,
    /// Normalized trigger position (0..1) for the oscilloscope.
    pub trigger: f32,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn to_db(amplitude: f32) -> f32 {
    (amplitude.max(1e-9)).log10() * 20.0
}

fn clamp01(value: f32) -> f32 {
    value.clamp(0.0, 1.0)
}

#[derive(Clone)]
struct VuState {
    rms_l: f32,
    rms_r: f32,
    peak_l: f32,
    peak_r: f32,
}

impl Default for VuState {
    fn default() -> Self {
        Self {
            rms_l: 0.0,
            rms_r: 0.0,
            peak_l: 0.0,
            peak_r: 0.0,
        }
    }
}

impl VuState {
    fn update(&mut self, rms_l: f32, rms_r: f32, peak_l: f32, peak_r: f32) -> VuData {
        smooth_envelope(&mut self.rms_l, rms_l);
        smooth_envelope(&mut self.rms_r, rms_r);
        self.peak_l = peak_l.max(self.peak_l * 0.988);
        self.peak_r = peak_r.max(self.peak_r * 0.988);

        let rms = (self.rms_l * self.rms_l + self.rms_r * self.rms_r).sqrt() * 0.707_106_78;
        let peak = self.peak_l.max(self.peak_r);
        VuData {
            rms_l_db: to_db(self.rms_l).max(MIN_DB),
            rms_r_db: to_db(self.rms_r).max(MIN_DB),
            peak_l_db: to_db(self.peak_l).max(MIN_DB),
            peak_r_db: to_db(self.peak_r).max(MIN_DB),
            rms_db: to_db(rms).max(MIN_DB),
            peak_db: to_db(peak).max(MIN_DB),
        }
    }
}

fn smooth_envelope(state: &mut f32, target: f32) {
    let coefficient = if target > *state { 0.48 } else { 0.055 };
    *state += (target - *state) * coefficient;
}

struct LufsState {
    short_blocks: VecDeque<f32>,
    long_blocks: VecDeque<f32>,
    block_energy: f64,
    block_samples: usize,
    last_block: Instant,
    hp_prev_x: f32,
    hp_prev_y: f32,
    shelf_state: f32,
}

impl Default for LufsState {
    fn default() -> Self {
        Self {
            short_blocks: VecDeque::with_capacity(40),
            long_blocks: VecDeque::with_capacity(300),
            block_energy: 0.0,
            block_samples: 0,
            last_block: Instant::now(),
            hp_prev_x: 0.0,
            hp_prev_y: 0.0,
            shelf_state: 0.0,
        }
    }
}

impl LufsState {
    /// Rough ITU-R BS.1770 style weighting: high-pass plus a presence shelf.
    fn k_weight(&mut self, sample: f32) -> f32 {
        let highpassed = 0.985 * (self.hp_prev_y + sample - self.hp_prev_x);
        self.hp_prev_x = sample;
        self.hp_prev_y = highpassed;
        self.shelf_state += 0.08 * (highpassed - self.shelf_state);
        highpassed + 0.35 * self.shelf_state
    }

    fn push(&mut self, sample: f32) {
        let weighted = self.k_weight(sample);
        self.block_energy += weighted as f64 * weighted as f64;
        self.block_samples += 1;
    }

    fn snapshot(&mut self) -> LufsData {
        if self.block_samples > 0 {
            let mean = self.block_energy / self.block_samples as f64;
            self.short_blocks.push_back(mean as f32);
            self.long_blocks.push_back(mean as f32);
            if self.short_blocks.len() > 40 {
                self.short_blocks.pop_front();
            }
            if self.long_blocks.len() > 300 {
                self.long_blocks.pop_front();
            }
            self.block_energy = 0.0;
            self.block_samples = 0;
            self.last_block = Instant::now();
        }

        let mean_db = |blocks: &VecDeque<f32>| -> f32 {
            if blocks.is_empty() {
                return -70.0;
            }
            let sum: f64 = blocks.iter().map(|v| *v as f64).sum();
            (-0.691 + 10.0 * (sum / blocks.len() as f64).max(1e-12).log10()) as f32
        };

        let momentary = mean_db(&self.short_blocks);
        let short_term = mean_db(&self.short_blocks);
        let integrated = mean_db(&self.long_blocks);

        // Loudness range is approximated from the spread of recent 400 ms blocks.
        let range = if self.long_blocks.len() > 2 {
            let mut sorted: Vec<f32> = self
                .long_blocks
                .iter()
                .filter_map(|v| {
                    let db = -0.691 + 10.0 * (*v as f64).max(1e-12).log10();
                    if db > -70.0 { Some(db as f32) } else { None }
                })
                .collect();
            if sorted.len() > 2 {
                sorted.sort_by(|a, b| a.total_cmp(b));
                let low = (sorted.len() as f32 * 0.1) as usize;
                let high = sorted.len().saturating_sub(1 + low);
                (sorted[high] - sorted[low]).clamp(0.0, 40.0)
            } else {
                0.0
            }
        } else {
            0.0
        };

        LufsData {
            momentary,
            short_term,
            integrated,
            range,
        }
    }
}

struct AnalyzerState {
    fft_size: usize,
    fft: Arc<dyn Fft<f32>>,
    window: Vec<f32>,
    fft_history: VecDeque<f32>,
    smooth_db: Vec<f32>,
    peak_db: Vec<f32>,
    wave_l: VecDeque<f32>,
    wave_r: VecDeque<f32>,
    vu: VuState,
    lufs: LufsState,
    smoothing: f32,
}

impl AnalyzerState {
    fn new(fft_size: usize, smoothing: f32) -> Self {
        let mut state = Self {
            fft_size: 0,
            fft: FftPlanner::<f32>::new().plan_fft_forward(2),
            window: Vec::new(),
            fft_history: VecDeque::with_capacity(fft_size),
            smooth_db: Vec::new(),
            peak_db: Vec::new(),
            wave_l: VecDeque::with_capacity(WAVE_SAMPLES),
            wave_r: VecDeque::with_capacity(WAVE_SAMPLES),
            vu: VuState::default(),
            lufs: LufsState::default(),
            smoothing,
        };
        state.configure(fft_size, smoothing);
        state
    }

    fn configure(&mut self, fft_size: usize, smoothing: f32) {
        let fft_size = fft_size.clamp(1024, 16384).next_power_of_two();
        if self.fft_size != fft_size {
            self.fft = FftPlanner::<f32>::new().plan_fft_forward(fft_size);
            self.window = (0..fft_size)
                .map(|i| {
                    0.5 - 0.5 * (std::f32::consts::TAU * i as f32 / (fft_size - 1) as f32).cos()
                })
                .collect();
            self.fft_history = VecDeque::with_capacity(fft_size);
            self.smooth_db = vec![MIN_DB; fft_size / 2];
            self.peak_db = vec![MIN_DB; fft_size / 2];
            self.fft_size = fft_size;
        }
        self.smoothing = smoothing.clamp(0.0, 0.98);
    }

    fn push_samples(&mut self, samples: &[f32]) -> (f32, f32, f32, f32) {
        let mut sum_l = 0.0f64;
        let mut sum_r = 0.0f64;
        let mut peak_l = 0.0f32;
        let mut peak_r = 0.0f32;
        let mut count = 0usize;

        for pair in samples.chunks_exact(2) {
            let left = pair[0];
            let right = pair[1];
            sum_l += left as f64 * left as f64;
            sum_r += right as f64 * right as f64;
            peak_l = peak_l.max(left.abs());
            peak_r = peak_r.max(right.abs());
            count += 1;

            if self.wave_l.len() >= WAVE_SAMPLES {
                self.wave_l.pop_front();
                self.wave_r.pop_front();
            }
            self.wave_l.push_back(left);
            self.wave_r.push_back(right);

            let mono = (left + right) * 0.5;
            if self.fft_history.len() >= self.fft_size {
                self.fft_history.pop_front();
            }
            self.fft_history.push_back(mono);
            self.lufs.push(mono);
        }

        if count == 0 {
            return (0.0, 0.0, 0.0, 0.0);
        }

        let rms_l = (sum_l / count as f64).sqrt() as f32;
        let rms_r = (sum_r / count as f64).sqrt() as f32;
        (rms_l, rms_r, peak_l, peak_r)
    }

    fn spectrum(&self, sample_rate: u32) -> (Vec<f32>, Vec<f32>) {
        let bin_count = self.fft_size / 2;
        let nyquist = sample_rate.max(2) as f32 * 0.5;
        let mut spectrum = Vec::with_capacity(SPECTRUM_BANDS);
        let mut peaks = Vec::with_capacity(SPECTRUM_BANDS);

        for band in 0..SPECTRUM_BANDS {
            let low_hz = 20.0 * (nyquist / 20.0).powf(band as f32 / SPECTRUM_BANDS as f32);
            let high_hz = 20.0 * (nyquist / 20.0).powf((band + 1) as f32 / SPECTRUM_BANDS as f32);
            let low_bin = ((low_hz / nyquist) * bin_count as f32) as usize;
            let high_bin = (((high_hz / nyquist) * bin_count as f32) as usize).max(low_bin + 1);
            let end_bin = high_bin.min(bin_count).max(low_bin + 1);

            let mut max_db = MIN_DB;
            for value in self.smooth_db[low_bin.min(bin_count - 1)..end_bin].iter() {
                if *value > max_db {
                    max_db = *value;
                }
            }
            spectrum.push(clamp01((max_db - MIN_DB) / (MAX_DB - MIN_DB)));
            let peak = self.peak_db[low_bin.min(bin_count - 1)];
            peaks.push(clamp01((peak - MIN_DB) / (MAX_DB - MIN_DB)));
        }

        (spectrum, peaks)
    }

    fn run_fft(&mut self) {
        let fft_size = self.fft_size;
        if self.fft_history.len() < fft_size {
            return;
        }
        let mut buffer = vec![Complex::new(0.0f32, 0.0f32); fft_size];
        for (index, sample) in self.fft_history.iter().rev().take(fft_size).enumerate() {
            buffer[index] = Complex::new(sample * self.window[index], 0.0);
        }
        self.fft.process(&mut buffer);

        let scale = 2.0 / fft_size as f32;
        for index in 0..self.fft_size / 2 {
            let magnitude = buffer[index].re.hypot(buffer[index].im) * scale;
            let db = to_db(magnitude).max(MIN_DB);
            let previous = self.smooth_db[index];
            self.smooth_db[index] = previous * self.smoothing + db * (1.0 - self.smoothing);
            self.peak_db[index] = db.max(self.peak_db[index] * 0.994);
        }
    }

    fn pitch(&self, sample_rate: u32) -> f32 {
        let needed = WAVE_SAMPLES.min(self.fft_history.len());
        if needed < 512 {
            return 0.0;
        }
        let step = 4usize;
        let mut data = Vec::with_capacity(needed / step);
        for sample in self.fft_history.iter().rev().take(needed).step_by(step) {
            data.push(*sample);
        }
        if data.len() < 256 {
            return 0.0;
        }
        let energy: f64 = data.iter().map(|v| *v as f64 * *v as f64).sum();
        if energy < 1e-5 {
            return 0.0;
        }

        let max_lag = (data.len() / 3).min(320);
        let min_lag = 8;
        let mut best_lag = 0usize;
        let mut best_correlation = 0.0f64;
        for lag in min_lag..max_lag {
            let mut correlation = 0.0f64;
            for i in 0..data.len() - lag {
                correlation += data[i] as f64 * data[i + lag] as f64;
            }
            correlation /= (data.len() - lag) as f64;
            if correlation > best_correlation {
                best_correlation = correlation;
                best_lag = lag;
            }
        }

        if best_lag == 0 || best_correlation < energy / data.len() as f64 * 0.35 {
            return 0.0;
        }
        sample_rate as f32 / (best_lag * step) as f32
    }

    fn trigger(&self) -> f32 {
        let len = self.wave_l.len();
        if len < 32 {
            return 0.5;
        }
        let search_end = (len / 3).max(64);
        let values: Vec<f32> = self.wave_l.iter().copied().collect();
        for index in 1..search_end {
            if values[index - 1] <= 0.0 && values[index] > 0.0 {
                return index as f32 / len as f32;
            }
        }
        0.0
    }

    fn vectorscope(&self) -> Vec<f32> {
        let len = self.wave_l.len();
        if len == 0 {
            return vec![0.0; VECTOR_POINTS * 2];
        }
        let mut points = Vec::with_capacity(VECTOR_POINTS * 2);
        for index in 0..VECTOR_POINTS {
            let sample_index = len - 1 - (index * len / VECTOR_POINTS);
            let left = self.wave_l[sample_index] * 1.35;
            let right = self.wave_r[sample_index] * 1.35;
            points.push(left.clamp(-1.0, 1.0));
            points.push(right.clamp(-1.0, 1.0));
        }
        points
    }

    fn waveform(&self) -> Vec<f32> {
        let len = self.wave_l.len();
        let count = len.min(WAVE_EMIT_SAMPLES);
        let start = len - count;
        let mut samples = vec![0.0; count * 2];
        for index in 0..count {
            samples[index * 2] = self.wave_l[start + index];
            samples[index * 2 + 1] = self.wave_r[start + index];
        }
        samples
    }
}

/// Owns sample taps and produces analysis frames for the frontend.
pub struct VisualizerEngine {
    shared_state: SharedAudioState,
    settings: Mutex<VisualizerSettings>,
    tapped: Mutex<VecDeque<f32>>,
    state: Mutex<AnalyzerState>,
    sample_rate: AtomicU32,
}

impl VisualizerEngine {
    pub fn new(shared_state: SharedAudioState) -> Self {
        let settings = VisualizerSettings::default();
        Self {
            shared_state,
            sample_rate: AtomicU32::new(48_000),
            settings: Mutex::new(settings.clone()),
            tapped: Mutex::new(VecDeque::with_capacity(MAX_TAPPED_SAMPLES)),
            state: Mutex::new(AnalyzerState::new(
                settings.fft_size,
                settings.spectrum_smoothing,
            )),
        }
    }

    pub fn spawn(self: Arc<Self>) {
        thread::spawn(move || {
            loop {
                thread::sleep(FRAME_INTERVAL);
                if !self.settings.lock().map(|s| s.enabled).unwrap_or(false) {
                    continue;
                }
                // Hold the last frame while paused. Drain anything already tapped so a
                // pause at a frame boundary still gets its final update.
                let has_samples = self.tapped.lock().map(|t| !t.is_empty()).unwrap_or(false);
                if !has_samples && !self.shared_state.get_state().playing {
                    continue;
                }
                if let Some(frame) = self.analyze() {
                    self.shared_state
                        .emit_event(PlaybackEvent::VisualizerData(frame));
                }
            }
        });
    }

    pub fn set_enabled(&self, enabled: bool) {
        if let Ok(mut settings) = self.settings.lock() {
            settings.enabled = enabled;
        }
        if !enabled {
            self.reset();
        }
    }

    pub fn set_fft_size(&self, fft_size: usize) {
        if let Ok(mut settings) = self.settings.lock() {
            settings.fft_size = fft_size.clamp(1024, 16384) as usize;
            let size = settings.fft_size;
            let smoothing = settings.spectrum_smoothing;
            if let Ok(mut state) = self.state.lock() {
                state.configure(size, smoothing);
            }
        }
    }

    pub fn set_spectrum_smoothing(&self, smoothing: f32) {
        if let Ok(mut settings) = self.settings.lock() {
            settings.spectrum_smoothing = smoothing.clamp(0.0, 0.98);
            let value = settings.spectrum_smoothing;
            if let Ok(mut state) = self.state.lock() {
                state.configure(settings.fft_size, value);
            }
        }
    }

    pub fn get_settings(&self) -> VisualizerSettings {
        self.settings.lock().map(|s| s.clone()).unwrap_or_default()
    }

    pub fn set_sample_rate(&self, sample_rate: u32) {
        if sample_rate > 0 {
            self.sample_rate.store(sample_rate, Ordering::Relaxed);
        }
    }

    pub fn reset(&self) {
        if let Ok(mut tapped) = self.tapped.lock() {
            tapped.clear();
        }
        if let Ok(mut state) = self.state.lock() {
            let settings = self.get_settings();
            *state = AnalyzerState::new(settings.fft_size, settings.spectrum_smoothing);
        }
    }

    /// Called from the CPAL callback. Must stay cheap and non-blocking.
    pub fn push_samples(&self, samples: &[f32]) {
        if !self.settings.lock().map(|s| s.enabled).unwrap_or(false) {
            return;
        }
        // The output callback keeps running while paused and emits silence. Ignore
        // those buffers so the renderer retains its last visualizer frame.
        if !self.shared_state.get_state().playing {
            return;
        }
        if let Ok(mut tapped) = self.tapped.lock() {
            let overflow = tapped.len() + samples.len();
            if overflow > MAX_TAPPED_SAMPLES {
                let drain = (overflow - MAX_TAPPED_SAMPLES).min(tapped.len());
                tapped.drain(..drain);
            }
            tapped.extend(samples.iter().copied());
        }
    }

    fn analyze(&self) -> Option<VisualizerFrame> {
        let sample_rate = self.sample_rate.load(Ordering::Relaxed);
        let chunk: Vec<f32> = {
            let mut tapped = self.tapped.lock().unwrap_or_else(|e| e.into_inner());
            let take = tapped.len().min(MAX_SAMPLES_PER_FRAME);
            tapped.drain(..take).collect()
        };
        if chunk.is_empty() {
            return None;
        }

        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let (rms_l, rms_r, peak_l, peak_r) = state.push_samples(&chunk);
        state.run_fft();

        let vu = state.vu.update(rms_l, rms_r, peak_l, peak_r);
        let lufs = state.lufs.snapshot();
        let (spectrum, spectrum_peaks) = state.spectrum(sample_rate);

        Some(VisualizerFrame {
            sample_rate,
            timestamp_ms: now_ms(),
            spectrum,
            spectrum_peaks,
            waveform: state.waveform(),
            vectorscope: state.vectorscope(),
            vu,
            lufs,
            pitch_hz: state.pitch(sample_rate),
            trigger: state.trigger(),
        })
    }
}
