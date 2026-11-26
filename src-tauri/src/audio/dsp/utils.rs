//! Core DSP utilities: FFT, Biquad filters, FIR filters, pitch detection, trigger finding

use std::f32::consts::PI;
use std::f64::consts::PI as PI_F64;

/// Simple FFT implementation (Cooley-Tukey radix-2)
pub struct FFT {
    size: usize,
    twiddles: Vec<Complex32>,
    buffer: Vec<Complex32>,
    scratch: Vec<Complex32>,
}

#[derive(Clone, Copy, Debug)]
pub struct Complex32 {
    pub re: f32,
    pub im: f32,
}

impl Complex32 {
    pub fn new(re: f32, im: f32) -> Self {
        Self { re, im }
    }
    pub fn conjugate(self) -> Self {
        Self { re: self.re, im: -self.im }
    }
    pub fn magnitude(self) -> f32 {
        (self.re * self.re + self.im * self.im).sqrt()
    }
}

impl std::ops::Add for Complex32 {
    type Output = Self;
    fn add(self, other: Self) -> Self {
        Self { re: self.re + other.re, im: self.im + other.im }
    }
}

impl std::ops::Sub for Complex32 {
    type Output = Self;
    fn sub(self, other: Self) -> Self {
        Self { re: self.re - other.re, im: self.im - other.im }
    }
}

impl std::ops::Mul for Complex32 {
    type Output = Self;
    fn mul(self, other: Self) -> Self {
        Self {
            re: self.re * other.re - self.im * other.im,
            im: self.re * other.im + self.im * other.re,
        }
    }
}

impl FFT {
    pub fn new(size: usize) -> Self {
        assert!(size.is_power_of_two(), "FFT size must be a power of two");
        let mut twiddles = Vec::with_capacity(size / 2);
        for i in 0..size / 2 {
            let angle = -2.0 * PI * i as f32 / size as f32;
            twiddles.push(Complex32::new(angle.cos(), angle.sin()));
        }
        Self {
            size,
            twiddles,
            buffer: vec![Complex32::new(0.0, 0.0); size],
            scratch: vec![Complex32::new(0.0, 0.0); size],
        }
    }

    pub fn size(&self) -> usize {
        self.size
    }

    fn bit_reverse(&self, data: &mut [Complex32]) {
        let n = self.size;
        for i in 1..n {
            let mut bit = n >> 1;
            let mut j = 0;
            while j & bit != 0 {
                j ^= bit;
                bit >>= 1;
            }
            j ^= bit;
            if i < j {
                data.swap(i, j);
            }
        }
    }

    fn transform(&self, data: &mut [Complex32], inverse: bool) {
        self.bit_reverse(data);

        let mut len = 2;
        while len <= self.size {
            let half_len = len / 2;
            let step = self.size / len;
            for i in (0..self.size).step_by(len) {
                for j in 0..half_len {
                    let twiddle = if inverse {
                        self.twiddles[j * step].conjugate()
                    } else {
                        self.twiddles[j * step]
                    };
                    let t = twiddle * data[i + j + half_len];
                    data[i + j + half_len] = data[i + j] - t;
                    data[i + j] = data[i + j] + t;
                }
            }
            len *= 2;
        }

        if inverse {
            let scale = 1.0 / self.size as f32;
            for x in data.iter_mut() {
                x.re *= scale;
                x.im *= scale;
            }
        }
    }

    /// Forward FFT: real input -> complex output
    pub fn forward(&mut self, input: &[f32], output: &mut [Complex32]) {
        assert!(input.len() >= self.size);
        assert!(output.len() >= self.size);

        for i in 0..self.size {
            self.buffer[i] = Complex32::new(input[i], 0.0);
        }
        self.transform(&mut self.buffer, false);
        output.copy_from_slice(&self.buffer);
    }

    /// Forward FFT returning magnitudes (only first half)
    pub fn forward_magnitudes(&mut self, input: &[f32], magnitudes: &mut [f32]) {
        assert!(magnitudes.len() >= self.size / 2);
        self.forward(input, &mut self.scratch);
        let scale = 2.0 / self.size as f32;
        for i in 0..self.size / 2 {
            magnitudes[i] = self.scratch[i].magnitude() * scale;
        }
    }

    /// Inverse FFT: complex input -> real output
    pub fn inverse(&mut self, input: &[Complex32], output: &mut [f32]) {
        assert!(input.len() >= self.size);
        assert!(output.len() >= self.size);
        self.buffer.copy_from_slice(input);
        self.transform(&mut self.buffer, true);
        for i in 0..self.size {
            output[i] = self.buffer[i].re;
        }
    }
}

/// Biquad filter for lowpass/highpass/bandpass/shelf
pub struct BiquadFilter {
    b0: f32,
    b1: f32,
    b2: f32,
    a1: f32,
    a2: f32,
    x1: f32,
    x2: f32,
    y1: f32,
    y2: f32,
}

impl BiquadFilter {
    pub fn new() -> Self {
        Self {
            b0: 1.0, b1: 0.0, b2: 0.0,
            a1: 0.0, a2: 0.0,
            x1: 0.0, x2: 0.0,
            y1: 0.0, y2: 0.0,
        }
    }

    pub fn set_lowpass(&mut self, frequency: f32, sample_rate: f32, q: f32) {
        let omega = 2.0 * PI * frequency / sample_rate;
        let sin_omega = omega.sin();
        let cos_omega = omega.cos();
        let alpha = sin_omega / (2.0 * q);

        let a0 = 1.0 + alpha;
        self.b0 = (1.0 - cos_omega) / 2.0 / a0;
        self.b1 = (1.0 - cos_omega) / a0;
        self.b2 = (1.0 - cos_omega) / 2.0 / a0;
        self.a1 = -2.0 * cos_omega / a0;
        self.a2 = (1.0 - alpha) / a0;
        self.reset();
    }

    pub fn set_highpass(&mut self, frequency: f32, sample_rate: f32, q: f32) {
        let omega = 2.0 * PI * frequency / sample_rate;
        let sin_omega = omega.sin();
        let cos_omega = omega.cos();
        let alpha = sin_omega / (2.0 * q);

        let a0 = 1.0 + alpha;
        self.b0 = (1.0 + cos_omega) / 2.0 / a0;
        self.b1 = -(1.0 + cos_omega) / a0;
        self.b2 = (1.0 + cos_omega) / 2.0 / a0;
        self.a1 = -2.0 * cos_omega / a0;
        self.a2 = (1.0 - alpha) / a0;
        self.reset();
    }

    pub fn set_bandpass(&mut self, frequency: f32, sample_rate: f32, q: f32) {
        let omega = 2.0 * PI * frequency / sample_rate;
        let sin_omega = omega.sin();
        let cos_omega = omega.cos();
        let alpha = sin_omega / (2.0 * q);

        let a0 = 1.0 + alpha;
        self.b0 = alpha / a0;
        self.b1 = 0.0;
        self.b2 = -alpha / a0;
        self.a1 = -2.0 * cos_omega / a0;
        self.a2 = (1.0 - alpha) / a0;
        self.reset();
    }

    pub fn set_high_shelf(&mut self, frequency: f32, sample_rate: f32, gain_db: f32, q: f32) {
        let a = 10.0_f32.powf(gain_db / 40.0);
        let omega = 2.0 * PI * frequency / sample_rate;
        let sin_omega = omega.sin();
        let cos_omega = omega.cos();
        let alpha = sin_omega / (2.0 * q);
        let sqrt_a = a.sqrt();

        let a0 = (a + 1.0) - (a - 1.0) * cos_omega + 2.0 * sqrt_a * alpha;
        self.b0 = a * ((a + 1.0) + (a - 1.0) * cos_omega + 2.0 * sqrt_a * alpha) / a0;
        self.b1 = -2.0 * a * ((a - 1.0) + (a + 1.0) * cos_omega) / a0;
        self.b2 = a * ((a + 1.0) + (a - 1.0) * cos_omega - 2.0 * sqrt_a * alpha) / a0;
        self.a1 = 2.0 * ((a - 1.0) - (a + 1.0) * cos_omega) / a0;
        self.a2 = ((a + 1.0) - (a - 1.0) * cos_omega - 2.0 * sqrt_a * alpha) / a0;
        self.reset();
    }

    pub fn set_low_shelf(&mut self, frequency: f32, sample_rate: f32, gain_db: f32, q: f32) {
        let a = 10.0_f32.powf(gain_db / 40.0);
        let omega = 2.0 * PI * frequency / sample_rate;
        let sin_omega = omega.sin();
        let cos_omega = omega.cos();
        let alpha = sin_omega / (2.0 * q);
        let sqrt_a = a.sqrt();

        let a0 = (a + 1.0) + (a - 1.0) * cos_omega + 2.0 * sqrt_a * alpha;
        self.b0 = a * ((a + 1.0) - (a - 1.0) * cos_omega + 2.0 * sqrt_a * alpha) / a0;
        self.b1 = 2.0 * a * ((a - 1.0) - (a + 1.0) * cos_omega) / a0;
        self.b2 = a * ((a + 1.0) - (a - 1.0) * cos_omega - 2.0 * sqrt_a * alpha) / a0;
        self.a1 = -2.0 * ((a - 1.0) + (a + 1.0) * cos_omega) / a0;
        self.a2 = ((a + 1.0) + (a - 1.0) * cos_omega - 2.0 * sqrt_a * alpha) / a0;
        self.reset();
    }

    pub fn set_peaking(&mut self, frequency: f32, sample_rate: f32, gain_db: f32, q: f32) {
        let a = 10.0_f32.powf(gain_db / 40.0);
        let omega = 2.0 * PI * frequency / sample_rate;
        let sin_omega = omega.sin();
        let cos_omega = omega.cos();
        let alpha = sin_omega / (2.0 * q);

        let a0 = 1.0 + alpha / a;
        self.b0 = (1.0 + alpha * a) / a0;
        self.b1 = -2.0 * cos_omega / a0;
        self.b2 = (1.0 - alpha * a) / a0;
        self.a1 = -2.0 * cos_omega / a0;
        self.a2 = (1.0 - alpha / a) / a0;
        self.reset();
    }

    #[inline]
    pub fn process(&mut self, input: f32) -> f32 {
        let output = self.b0 * input + self.b1 * self.x1 + self.b2 * self.x2
            - self.a1 * self.y1 - self.a2 * self.y2;
        self.x2 = self.x1;
        self.x1 = input;
        self.y2 = self.y1;
        self.y1 = output;

        // Denormal protection
        if self.y1.abs() < 1e-20 { self.y1 = 0.0; }
        if self.y2.abs() < 1e-20 { self.y2 = 0.0; }

        output
    }

    pub fn reset(&mut self) {
        self.x1 = 0.0; self.x2 = 0.0;
        self.y1 = 0.0; self.y2 = 0.0;
    }

    /// Process entire buffer (bidirectional for zero phase delay)
    pub fn process_buffer(&mut self, input: &[f32], output: &mut [f32], bidirectional: bool) {
        self.reset();
        for (i, &sample) in input.iter().enumerate() {
            output[i] = self.process(sample);
        }
        if bidirectional {
            self.reset();
            for i in (0..output.len()).rev() {
                output[i] = self.process(output[i]);
            }
        }
    }
}

impl Default for BiquadFilter {
    fn default() -> Self {
        Self::new()
    }
}

/// Linear-phase FIR filter for stable trigger detection
pub struct FIRFilter {
    coeffs: Vec<f32>,
    delay: Vec<f32>,
    idx: usize,
    order: usize,
}

impl FIRFilter {
    pub fn new() -> Self {
        Self {
            coeffs: Vec::new(),
            delay: Vec::new(),
            idx: 0,
            order: 0,
        }
    }

    /// Design Kaiser-windowed bandpass filter
    pub fn design_bandpass(&mut self, center_freq: f32, bandwidth: f32, sample_rate: f32, sidelobe_atten: f32) {
        // Kaiser beta from sidelobe attenuation
        let beta = if sidelobe_atten < 21.0 {
            0.0
        } else if sidelobe_atten < 50.0 {
            0.5842 * (sidelobe_atten - 21.0).powf(0.4) + 0.07886 * (sidelobe_atten - 21.0)
        } else {
            0.1102 * (sidelobe_atten - 8.7)
        };

        let wc1 = 2.0 * PI * (center_freq - bandwidth / 2.0) / sample_rate;
        let wc2 = 2.0 * PI * (center_freq + bandwidth / 2.0) / sample_rate;
        let wc1 = wc1.max(0.001);
        let wc2 = wc2.min(PI - 0.001);

        let delta_f = (wc2 - wc1) / PI;
        let mut order = ((sidelobe_atten - 8.0) / (2.285 * delta_f * PI)) as i32;
        order = order.clamp(1, 512);
        self.order = order as usize;

        let len = self.order + 1;
        let center_tap = len / 2;

        // Ideal bandpass impulse response
        let mut ideal = vec![0.0f32; len];
        for i in 0..len {
            if i == center_tap {
                ideal[i] = (wc2 - wc1) / PI;
            } else {
                let n = (i as i32 - center_tap as i32) as f32;
                ideal[i] = (wc2 * n).sin() - (wc1 * n).sin();
                ideal[i] /= PI * n;
            }
        }

        // Apply Kaiser window
        let window = Self::kaiser_window(len, beta);
        self.coeffs.resize(len, 0.0);
        for i in 0..len {
            self.coeffs[i] = ideal[i] * window[i];
        }

        // Normalize to unity gain at center frequency
        let center_omega = 2.0 * PI * center_freq / sample_rate;
        let mut response = 0.0f32;
        for i in 0..len {
            response += self.coeffs[i] * (center_omega * (i as f32 - center_tap as f32)).cos();
        }
        if response.abs() > 1e-6 {
            let scale = 1.0 / response;
            for coeff in &mut self.coeffs {
                *coeff *= scale;
            }
        }

        self.delay.resize(len, 0.0);
        self.idx = 0;
    }

    fn kaiser_window(length: usize, beta: f32) -> Vec<f32> {
        let mut window = vec![0.0f32; length];
        if length == 0 { return window; }
        let denom = Self::bessel_i0(beta as f64) as f32;
        let m = (length - 1) as f64;
        for n in 0..length {
            let ratio = if m == 0.0 { 0.0 } else { 2.0 * n as f64 / m - 1.0 };
            let val = Self::bessel_i0(beta as f64 * (1.0 - ratio * ratio).sqrt().max(0.0)) / denom as f64;
            window[n] = val as f32;
        }
        window
    }

    fn bessel_i0(x: f64) -> f64 {
        let ax = x.abs();
        if ax <= 3.75 {
            let y = (x / 3.75).powi(2);
            1.0 + y * (3.5156229 + y * (3.0899424 + y * (1.2067492 + y * (0.2659732 + y * (0.0360768 + y * 0.0045813)))))
        } else {
            let y = 3.75 / ax;
            (ax.exp() / ax.sqrt()) * (0.39894228 + y * (0.01328592 + y * (0.00225319 + y * (-0.00157565 + y * (0.00916281 + y * (-0.02057706 + y * (0.02635537 + y * (-0.01647633 + y * 0.00392377))))))))
        }
    }

    #[inline]
    pub fn process(&mut self, input: f32) -> f32 {
        if self.coeffs.is_empty() { return input; }

        let n_taps = self.coeffs.len();
        self.idx %= n_taps;
        self.delay[self.idx] = input;

        let mut out = 0.0;
        let first_len = n_taps - self.idx;

        // Process first segment [idx .. end]
        for i in 0..first_len {
            out += self.coeffs[i] * self.delay[self.idx + i];
        }
        // Process second segment [0 .. idx-1]
        for i in 0..self.idx {
            out += self.coeffs[first_len + i] * self.delay[i];
        }

        self.idx = (self.idx + 1) % n_taps;
        out
    }

    pub fn delay(&self) -> usize {
        self.order / 2
    }

    pub fn reset(&mut self) {
        self.delay.fill(0.0);
        self.idx = 0;
    }
}

impl Default for FIRFilter {
    fn default() -> Self {
        Self::new()
    }
}

/// Pitch detection using FFT
pub fn detect_pitch_fft(data: &[f32], sample_rate: f32, min_freq: f32, max_freq: f32) -> f32 {
    // Use power-of-2 FFT size
    let mut fft_size = 2048;
    if data.len() < fft_size {
        fft_size = 1024;
        if data.len() < fft_size {
            fft_size = 512;
        }
    }

    let mut fft = FFT::new(fft_size);
    let mut magnitudes = vec![0.0f32; fft_size / 2];

    // Apply Hann window and run FFT
    let mut windowed = vec![0.0f32; fft_size];
    let copy_len = data.len().min(fft_size);
    for i in 0..copy_len {
        let win = 0.5 * (1.0 - (2.0 * PI * i as f32 / fft_size as f32).cos());
        windowed[i] = data[i] * win;
    }
    fft.forward_magnitudes(&windowed, &mut magnitudes);

    // Find peak in frequency range
    let min_bin = (min_freq * fft_size as f32 / sample_rate).max(1.0) as usize;
    let max_bin = (max_freq * fft_size as f32 / sample_rate).min(fft_size as f32 / 2.0 - 1.0) as usize;

    if min_bin >= max_bin || min_bin >= magnitudes.len() {
        return 0.0;
    }

    let mut peak_mag = 0.0f32;
    let mut peak_bin = min_bin;
    for i in min_bin..=max_bin.min(magnitudes.len() - 1) {
        if magnitudes[i] > peak_mag {
            peak_mag = magnitudes[i];
            peak_bin = i;
        }
    }

    // Check if peak is significant
    if peak_mag < 1e-6 {
        return 0.0;
    }

    // Quadratic interpolation for sub-bin accuracy
    if peak_bin > 0 && peak_bin < fft_size / 2 - 1 {
        let y1 = magnitudes[peak_bin - 1];
        let y2 = magnitudes[peak_bin];
        let y3 = magnitudes[peak_bin + 1];
        let denom = y1 - 2.0 * y2 + y3;
        if denom.abs() > 1e-9 {
            let offset = 0.5 * (y1 - y3) / denom;
            let offset = offset.clamp(-0.5, 0.5);
            return (peak_bin as f32 + offset) * sample_rate / fft_size as f32;
        }
    }

    peak_bin as f32 * sample_rate / fft_size as f32
}

/// Find zero-crossing trigger point (sub-sample precision)
/// Searches backwards from target position to find the strongest rising zero crossing
pub fn find_trigger_point(data: &[f32], search_start: usize, search_end: usize) -> f32 {
    let search_start = search_start.max(1);
    let search_end = search_end.min(data.len());

    if search_start >= search_end {
        return -1.0;
    }

    // Find the zero crossing with the steepest positive slope
    let mut best_slope = 0.0f32;
    let mut best_idx = -1i32;

    for i in (search_start..search_end).rev() {
        let prev = data[i - 1];
        let curr = data[i];

        // Rising zero crossing: prev < 0 and curr >= 0
        if prev < 0.0 && curr >= 0.0 {
            let slope = curr - prev; // Always positive for rising crossing
            if slope > best_slope {
                best_slope = slope;
                best_idx = i as i32;
            }
        }
    }

    if best_idx < 0 {
        return -1.0;
    }

    // Linear interpolation for sub-sample precision
    let prev = data[best_idx as usize - 1];
    let curr = data[best_idx as usize];
    let t = -prev / (curr - prev);
    (best_idx - 1) as f32 + t
}

/// Calculate RMS
pub fn calculate_rms(data: &[f32]) -> f32 {
    if data.is_empty() { return 0.0; }
    let sum: f32 = data.iter().map(|x| x * x).sum();
    (sum / data.len() as f32).sqrt()
}

/// Convert dB to linear gain
pub fn db_to_linear(db: f32) -> f32 {
    10.0_f32.powf(db / 20.0)
}

/// Convert linear gain to dB
pub fn linear_to_db(linear: f32) -> f32 {
    20.0 * linear.max(1e-10).log10()
}

/// Apply Hann window
pub fn apply_hann_window(input: &[f32], output: &mut [f32]) {
    let n = input.len();
    if n <= 1 {
        if n == 1 { output[0] = input[0]; }
        return;
    }
    for i in 0..n {
        let window = 0.5 * (1.0 - (2.0 * PI * i as f32 / (n - 1) as f32).cos());
        output[i] = input[i] * window;
    }
}

/// Modified Bessel function of the first kind, order 0 (for FIR)
#[allow(dead_code)]
fn bessel_i0_f32(x: f32) -> f32 {
    let ax = x.abs();
    if ax <= 3.75 {
        let y = (x / 3.75).powi(2);
        1.0 + y * (3.5156229 + y * (3.0899424 + y * (1.2067492 + y * (0.2659732 + y * (0.0360768 + y * 0.0045813)))))
    } else {
        let y = 3.75 / ax;
        (ax.exp() / ax.sqrt()) * (0.39894228 + y * (0.01328592 + y * (0.00225319 + y * (-0.00157565 + y * (0.00916281 + y * (-0.02057706 + y * (0.02635537 + y * (-0.01647633 + y * 0.00392377))))))))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_fft_basic() {
        let mut fft = FFT::new(1024);
        let mut input = vec![0.0f32; 1024];
        input[0] = 1.0; // Impulse
        let mut output = vec![Complex32::new(0.0, 0.0); 1024];
        fft.forward(&input, &mut output);
        // All bins should have magnitude 1/1024
        for c in &output {
            assert!((c.magnitude() - 1.0/1024.0).abs() < 1e-5);
        }
    }

    #[test]
    fn test_biquad_lowpass() {
        let mut filter = BiquadFilter::new();
        filter.set_lowpass(1000.0, 48000.0, 0.707);
        // DC should pass through
        let out = filter.process(1.0);
        assert!((out - 1.0).abs() < 0.01);
        // High frequency should be attenuated
        let mut filter2 = BiquadFilter::new();
        filter2.set_lowpass(100.0, 48000.0, 0.707);
        let mut out = 0.0;
        for _ in 0..1000 { out = filter2.process(1.0); }
        assert!(out.abs() < 0.1);
    }

    #[test]
    fn test_pitch_detection() {
        let sample_rate = 48000.0;
        let freq = 440.0; // A4
        let mut data = vec![0.0f32; 2048];
        for i in 0..2048 {
            data[i] = (2.0 * PI * freq * i as f32 / sample_rate).sin();
        }
        let detected = detect_pitch_fft(&data, sample_rate, 40.0, 2000.0);
        assert!((detected - freq).abs() < 2.0);
    }

    #[test]
    fn test_trigger_point() {
        let mut data = vec![-1.0f32; 100];
        data[50] = 1.0; // Rising edge at 50
        data[51] = 1.0;
        let trigger = find_trigger_point(&data, 0, 100);
        assert!((trigger - 49.5).abs() < 0.1);
    }
}