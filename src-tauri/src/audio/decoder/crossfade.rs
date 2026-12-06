use super::*;

/// Frame-aligned equal-power overlap between two decoded sources. The first
/// overlap is mixed into the outgoing decoder's PCM before DSP; after that, the
/// same mixer forwards the current source while mixing in each next one.
pub(super) struct CrossfadeMixer {
    current_rx: Receiver<AudioChunk>,
    next_rx: Option<Receiver<AudioChunk>>,
    duration_frames: u32,
    channels: usize,
    fade_frames: u32,
    position_frames: u64,
    current_pending: VecDeque<f32>,
    next_pending: VecDeque<f32>,
    current_done: bool,
    next_done: bool,
    /// The current source has reached full gain after the first overlap.
    pub(super) finished: bool,
}

impl CrossfadeMixer {
    pub(super) fn new(
        current_rx: Receiver<AudioChunk>,
        duration_sec: f64,
        sample_rate: u32,
        channels: usize,
    ) -> Self {
        Self {
            current_rx,
            next_rx: None,
            duration_frames: ((duration_sec.max(0.0) * sample_rate as f64).round() as u32).max(1),
            channels: channels.max(1),
            fade_frames: 0,
            position_frames: 0,
            current_pending: VecDeque::new(),
            next_pending: VecDeque::new(),
            current_done: false,
            next_done: false,
            finished: false,
        }
    }

    fn gains(&self) -> (f32, f32) {
        let t = (self.fade_frames as f32 / self.duration_frames as f32).min(1.0);
        (
            (t * std::f32::consts::FRAC_PI_2).cos(),
            (t * std::f32::consts::FRAC_PI_2).sin(),
        )
    }

    fn top_up_try(
        rx: &Receiver<AudioChunk>,
        pending: &mut VecDeque<f32>,
        done: &mut bool,
        needed: usize,
    ) {
        while pending.len() < needed && !*done {
            match rx.try_recv() {
                Ok(chunk) => pending.extend(chunk),
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => *done = true,
            }
        }
    }

    fn top_up_wait(
        rx: &Receiver<AudioChunk>,
        pending: &mut VecDeque<f32>,
        done: &mut bool,
        needed: usize,
    ) {
        while pending.len() < needed && !*done {
            match rx.recv_timeout(Duration::from_millis(50)) {
                Ok(chunk) => pending.extend(chunk),
                Err(RecvTimeoutError::Timeout) => continue,
                Err(RecvTimeoutError::Disconnected) => *done = true,
            }
        }
    }

    /// Start fading a new incoming source in against the current source.
    pub(super) fn start_next(
        &mut self,
        next_rx: Receiver<AudioChunk>,
        duration_sec: f64,
        sample_rate: u32,
    ) {
        debug_assert!(self.finished);
        self.next_rx = Some(next_rx);
        self.next_pending.clear();
        self.next_done = false;
        self.duration_frames = ((duration_sec.max(0.0) * sample_rate as f64).round() as u32).max(1);
        self.fade_frames = 0;
        self.position_frames = 0;
    }

    fn promote_next(&mut self) {
        if let Some(next_rx) = self.next_rx.take() {
            self.current_rx = next_rx;
            self.current_pending = std::mem::take(&mut self.next_pending);
            self.current_done = self.next_done;
            self.next_done = false;
            self.fade_frames = 0;
            self.finished = true;
        }
    }

    /// Mix the incoming source into the outgoing chunk. Returns true once the
    /// fade is complete and the outgoing decoder can stop decoding its own PCM.
    pub(super) fn mix_outgoing(&mut self, chunk: &mut [f32]) -> bool {
        if self.finished {
            // Once the fade is over the outgoing source is silent; keep
            // forwarding incoming PCM until the decode loop exits.
            Self::top_up_try(
                &self.current_rx,
                &mut self.current_pending,
                &mut self.current_done,
                chunk.len(),
            );
            for sample in chunk.iter_mut() {
                *sample = self.current_pending.pop_front().unwrap_or(0.0);
            }
            self.position_frames += (chunk.len() / self.channels) as u64;
            return true;
        }
        let frames = chunk.len() / self.channels;
        if frames == 0 {
            return false;
        }
        Self::top_up_try(
            &self.current_rx,
            &mut self.current_pending,
            &mut self.current_done,
            chunk.len(),
        );

        for frame in 0..frames {
            let (out_gain, in_gain) = self.gains();
            for channel in 0..self.channels {
                let index = frame * self.channels + channel;
                let incoming = self.current_pending.pop_front().unwrap_or(0.0);
                chunk[index] = chunk[index] * out_gain + incoming * in_gain;
            }
            self.fade_frames += 1;
            self.position_frames += 1;
        }
        self.finished = self.fade_frames >= self.duration_frames;
        self.finished
    }

    /// Produce a chunk after the outgoing source has ended. The current source
    /// continues at its fade gain, or mixes against the next source if one has
    /// been prepared.
    pub(super) fn forward(&mut self, max_frames: usize) -> Option<AudioChunk> {
        let wanted = max_frames * self.channels;
        Self::top_up_wait(
            &self.current_rx,
            &mut self.current_pending,
            &mut self.current_done,
            wanted,
        );
        if self.next_rx.is_some() {
            if let Some(next_rx) = self.next_rx.as_ref() {
                Self::top_up_wait(next_rx, &mut self.next_pending, &mut self.next_done, wanted);
            }
        }

        let has_next = self.next_rx.is_some();
        let current_available = self.current_pending.len() / self.channels;
        let next_available = self.next_pending.len() / self.channels;
        let available = if has_next {
            current_available.max(next_available)
        } else {
            current_available
        };
        let frames = available.min(max_frames);
        if frames == 0 {
            return None;
        }

        let mut chunk = Vec::with_capacity(frames * self.channels);
        for _ in 0..frames {
            let has_next = self.next_rx.is_some();
            let (out_gain, in_gain) = if has_next {
                self.gains()
            } else if self.finished {
                (1.0, 0.0)
            } else {
                let (_, in_gain) = self.gains();
                (in_gain, 0.0)
            };
            for _ in 0..self.channels {
                let current = self.current_pending.pop_front().unwrap_or(0.0);
                let next = if has_next {
                    self.next_pending.pop_front().unwrap_or(0.0)
                } else {
                    0.0
                };
                chunk.push(current * out_gain + next * in_gain);
            }

            self.position_frames += 1;
            if has_next {
                self.fade_frames += 1;
                if self.fade_frames >= self.duration_frames {
                    self.promote_next();
                }
            } else if !self.finished {
                self.fade_frames += 1;
                if self.fade_frames >= self.duration_frames {
                    self.finished = true;
                }
            }
        }
        Some(chunk)
    }

    pub(super) fn advance_position(&self, sample_rate: u32) -> f64 {
        self.position_frames as f64 / sample_rate.max(1) as f64
    }
}
