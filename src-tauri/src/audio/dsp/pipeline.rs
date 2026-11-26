use crate::audio::dsp::visualizers::{
    SpectrumAnalyzer, SpectrumConfig, SpectrumFrame,
    VUMeter, VUMeterSnapshot,
    Oscilloscope, OscilloscopeConfig, OscilloscopeResult,
    Vectorscope, VectorscopeFrame,
    MultibandSplitter, MultibandSample,
};
use crate::audio::dsp::utils::Complex32;
use std::sync::Arc;

/// Configuration for the entire visualizer pipeline
#[derive(Debug, Clone)]
pub struct PipelineConfig {
    pub spectrum_config: SpectrumConfig,
    pub osc_config: OscilloscopeConfig,
    pub multiband_config: MultibandSplitter,
    // Add other configs here (Vectorscope, VU)
}

/// Status of the pipeline (e.g., initialized, running, paused, error)
#[derive(Debug, Clone)]
pub enum PipelineStatus {
    Idle,
    Running,
    Paused,
    Error(String),
}

/// The main pipeline structure
pub struct ProcessedAudioPipeline {
    pub config: PipelineConfig,
    pub status: PipelineStatus,
    // Components
    pub spectrum: SpectrumAnalyzer,
    pub oscilloscope: Oscilloscope,
    pub multiband_splitter: MultibandSplitter,
    pub vectorscope: Vectorscope,
    pub vu_meter: VUMeter,

    // State for reporting (last processed data)
    pub last_spectrum: SpectrumFrame,
    pub last_osc_result: OscilloscopeResult,
    pub last_vu_snapshot: VUMeterSnapshot,
}

impl ProcessedAudioPipeline {
    pub fn new(config: PipelineConfig) -> Self {
        ProcessedAudioPipeline {
            config,
            status: PipelineStatus::Idle,
            spectrum: SpectrumAnalyzer::new(config.spectrum_config.clone()),
            oscilloscope: Oscilloscope::new(config.osc_config.clone()),
            multiband_splitter: config.multiband_config.clone(),
            vectorscope: Vectorscope,
            vu_meter: VUMeter,
            last_spectrum: vec![],
            last_osc_result: OscilloscopeResult { waveform: vec![], current_time_ms: 0.0 },
            last_vu_snapshot: VUMeterSnapshot { rms_db: -120.0, peak_db: -120.0 },
        }
    }

    /// Process a single chunk of audio data and return all visualizer outputs.
    /// Returns None if the pipeline is not running or is paused.
    pub fn process_chunk(&mut self, chunk: &[f32]) -> Option<VisualizerOutputs> {
        if matches!(self.status, PipelineStatus::Idle | PipelineStatus::Paused) {
            return None;
        }

        // 1. VU Meter (quick analysis)
        let vu_snapshot = Self::vu_meter.analyze_chunk(chunk);

        // 2. Spectrum Analyzer (FFT heavy)
        let spectrum_frame = self.spectrum.process_chunk(chunk);

        // 3. Oscilloscope (time-domain update)
        let osc_result = self.oscilloscope.update_sample(chunk[0]); // Assuming mono or using first channel sample

        // 4. Multiband Splitter
        let multiband_samples = self.multiband_splitter.process_chunk(chunk);

        // 5. Vectorscope (requires FFT frame)
        let vectorscope_frame = self.vectorscope.process_fft_frame(&spectrum_frame);

        // Update internal state
        self.last_spectrum = spectrum_frame;
        self.last_osc_result = osc_result;
        self.last_vu_snapshot = vu_snapshot;

        Some(VisualizerOutputs {
            spectrum: self.last_spectrum.clone(),
            osc: self.last_osc_result.clone(),
            vu: self.last_vu_snapshot.clone(),
            multiband: multiband_samples,
            vectorscope: vectorscope_frame,
        })
    }
}

/// All data required by the frontend for a single processed audio chunk
#[derive(Debug, Clone)]
pub struct VisualizerOutputs {
    pub spectrum: SpectrumFrame,
    pub osc: OscilloscopeResult,
    pub vu: VUMeterSnapshot,
    pub multiband: Vec<MultibandSample>,
    pub vectorscope: VectorscopeFrame,
}