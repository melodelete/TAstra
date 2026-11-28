//! Small biquad EQ filters for the native DSP playback path.

const PI: f32 = std::f32::consts::PI;

/// RBJ biquad with lowpass/highpass/shelf/peaking coefficient setters.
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
            b0: 1.0,
            b1: 0.0,
            b2: 0.0,
            a1: 0.0,
            a2: 0.0,
            x1: 0.0,
            x2: 0.0,
            y1: 0.0,
            y2: 0.0,
        }
    }

    pub fn set_low_shelf(&mut self, frequency: f32, sample_rate: f32, gain_db: f32, q: f32) {
        let a = 10.0_f32.powf(gain_db / 40.0);
        let omega = 2.0 * PI * frequency / sample_rate.max(1.0);
        let sin_omega = omega.sin();
        let cos_omega = omega.cos();
        let alpha = sin_omega / (2.0 * q.max(0.0001));
        let sqrt_a = a.sqrt();

        let a0 = (a + 1.0) + (a - 1.0) * cos_omega + 2.0 * sqrt_a * alpha;
        self.b0 = a * ((a + 1.0) - (a - 1.0) * cos_omega + 2.0 * sqrt_a * alpha) / a0;
        self.b1 = 2.0 * a * ((a - 1.0) - (a + 1.0) * cos_omega) / a0;
        self.b2 = a * ((a + 1.0) - (a - 1.0) * cos_omega - 2.0 * sqrt_a * alpha) / a0;
        self.a1 = -2.0 * ((a - 1.0) + (a + 1.0) * cos_omega) / a0;
        self.a2 = ((a + 1.0) + (a - 1.0) * cos_omega - 2.0 * sqrt_a * alpha) / a0;
        self.reset();
    }

    pub fn set_high_shelf(&mut self, frequency: f32, sample_rate: f32, gain_db: f32, q: f32) {
        let a = 10.0_f32.powf(gain_db / 40.0);
        let omega = 2.0 * PI * frequency / sample_rate.max(1.0);
        let sin_omega = omega.sin();
        let cos_omega = omega.cos();
        let alpha = sin_omega / (2.0 * q.max(0.0001));
        let sqrt_a = a.sqrt();

        let a0 = (a + 1.0) - (a - 1.0) * cos_omega + 2.0 * sqrt_a * alpha;
        self.b0 = a * ((a + 1.0) + (a - 1.0) * cos_omega + 2.0 * sqrt_a * alpha) / a0;
        self.b1 = -2.0 * a * ((a - 1.0) + (a + 1.0) * cos_omega) / a0;
        self.b2 = a * ((a + 1.0) + (a - 1.0) * cos_omega - 2.0 * sqrt_a * alpha) / a0;
        self.a1 = 2.0 * ((a - 1.0) - (a + 1.0) * cos_omega) / a0;
        self.a2 = ((a + 1.0) - (a - 1.0) * cos_omega - 2.0 * sqrt_a * alpha) / a0;
        self.reset();
    }

    pub fn set_peaking(&mut self, frequency: f32, sample_rate: f32, gain_db: f32, q: f32) {
        let a = 10.0_f32.powf(gain_db / 40.0);
        let omega = 2.0 * PI * frequency / sample_rate.max(1.0);
        let sin_omega = omega.sin();
        let cos_omega = omega.cos();
        let alpha = sin_omega / (2.0 * q.max(0.0001));

        let a0 = 1.0 + alpha / a;
        self.b0 = (1.0 + alpha * a) / a0;
        self.b1 = -2.0 * cos_omega / a0;
        self.b2 = (1.0 - alpha * a) / a0;
        self.a1 = -2.0 * cos_omega / a0;
        self.a2 = (1.0 - alpha / a) / a0;
        self.reset();
    }

    pub fn set_high_pass(&mut self, frequency: f32, sample_rate: f32, q: f32) {
        let omega = 2.0 * PI * frequency / sample_rate.max(1.0);
        let cos_omega = omega.cos();
        let alpha = omega.sin() / (2.0 * q.max(0.0001));
        let a0 = 1.0 + alpha;

        self.b0 = ((1.0 + cos_omega) / 2.0) / a0;
        self.b1 = -(1.0 + cos_omega) / a0;
        self.b2 = ((1.0 + cos_omega) / 2.0) / a0;
        self.a1 = (-2.0 * cos_omega) / a0;
        self.a2 = (1.0 - alpha) / a0;
        self.reset();
    }

    pub fn set_low_pass(&mut self, frequency: f32, sample_rate: f32, q: f32) {
        let omega = 2.0 * PI * frequency / sample_rate.max(1.0);
        let cos_omega = omega.cos();
        let alpha = omega.sin() / (2.0 * q.max(0.0001));
        let a0 = 1.0 + alpha;

        self.b0 = ((1.0 - cos_omega) / 2.0) / a0;
        self.b1 = (1.0 - cos_omega) / a0;
        self.b2 = ((1.0 - cos_omega) / 2.0) / a0;
        self.a1 = (-2.0 * cos_omega) / a0;
        self.a2 = (1.0 - alpha) / a0;
        self.reset();
    }

    #[inline]
    pub fn process(&mut self, input: f32) -> f32 {
        let output = self.b0 * input + self.b1 * self.x1 + self.b2 * self.x2
            - self.a1 * self.y1
            - self.a2 * self.y2;
        self.x2 = self.x1;
        self.x1 = input;
        self.y2 = self.y1;
        self.y1 = output;

        if self.y1.abs() < 1e-20 {
            self.y1 = 0.0;
        }
        if self.y2.abs() < 1e-20 {
            self.y2 = 0.0;
        }
        output
    }

    fn reset(&mut self) {
        self.x1 = 0.0;
        self.x2 = 0.0;
        self.y1 = 0.0;
        self.y2 = 0.0;
    }
}

impl Default for BiquadFilter {
    fn default() -> Self {
        Self::new()
    }
}
