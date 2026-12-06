use super::*;
use symphonia::core::audio::sample::{i24, u24};
use symphonia::core::codecs::audio::AudioDecoder;
use symphonia::core::packet::Packet;

pub(super) struct DecodeThreadParams {
    pub(super) format: Box<dyn FormatReader>,
    pub(super) decoder: Box<dyn AudioDecoder>,
    pub(super) track_id: u32,
    pub(super) audio_tx: Sender<AudioChunk>,
    pub(super) playing: Arc<AtomicBool>,
    pub(super) thread_path: String,
    pub(super) next_track_path: Arc<Mutex<Option<String>>>,
    pub(super) shared_state: SharedAudioState,
    pub(super) position_frames: Arc<Mutex<u64>>,
    pub(super) resampler: Option<SincFixedIn<f32>>,
    pub(super) resample_ratio: f64,
    pub(super) out_channels: usize,
    pub(super) stereo_upmix: bool,
    pub(super) my_generation: u64,
    pub(super) track_generation: Arc<Mutex<u64>>,
    pub(super) normalization_gain: f32,
    pub(super) dsp_processor: Arc<Mutex<NativeDspProcessor>>,
    pub(super) dsp_volume: SharedVolume,
    pub(super) crossfade: Arc<Mutex<Option<CrossfadeMixer>>>,
    pub(super) source_mode: bool,
    pub(super) native_dsp: bool,
    pub(super) dsp_applies_volume: bool,
    pub(super) in_rate: u32,
    pub(super) out_rate: u32,
}

pub(super) fn spawn(params: DecodeThreadParams) {
    thread::spawn(move || DecodeState::new(params).run());
}

struct DecodeState {
    format: Box<dyn FormatReader>,
    decoder: Box<dyn AudioDecoder>,
    track_id: u32,
    audio_tx: Sender<AudioChunk>,
    playing: Arc<AtomicBool>,
    thread_path: String,
    next_track_path: Arc<Mutex<Option<String>>>,
    shared_state: SharedAudioState,
    position_frames: Arc<Mutex<u64>>,
    resampler: Option<SincFixedIn<f32>>,
    resample_ratio: f64,
    out_channels: usize,
    stereo_upmix: bool,
    my_generation: u64,
    track_generation: Arc<Mutex<u64>>,
    normalization_gain: f32,
    dsp_processor: Arc<Mutex<NativeDspProcessor>>,
    dsp_volume: SharedVolume,
    crossfade: Arc<Mutex<Option<CrossfadeMixer>>>,
    source_mode: bool,
    native_dsp: bool,
    dsp_applies_volume: bool,
    in_rate: u32,
    out_rate: u32,
    output_buffer: Vec<f32>,
    packets_decoded: u64,
    chunks_sent: u64,
    last_position_emit: Instant,
}

impl DecodeState {
    fn new(params: DecodeThreadParams) -> Self {
        let output_buffer_len = (CHUNK_SIZE as f64 * params.resample_ratio).ceil() as usize + 512;
        Self {
            format: params.format,
            decoder: params.decoder,
            track_id: params.track_id,
            audio_tx: params.audio_tx,
            playing: params.playing,
            thread_path: params.thread_path,
            next_track_path: params.next_track_path,
            shared_state: params.shared_state,
            position_frames: params.position_frames,
            resampler: params.resampler,
            resample_ratio: params.resample_ratio,
            out_channels: params.out_channels,
            stereo_upmix: params.stereo_upmix,
            my_generation: params.my_generation,
            track_generation: params.track_generation,
            normalization_gain: params.normalization_gain,
            dsp_processor: params.dsp_processor,
            dsp_volume: params.dsp_volume,
            crossfade: params.crossfade,
            source_mode: params.source_mode,
            native_dsp: params.native_dsp,
            dsp_applies_volume: params.dsp_applies_volume,
            in_rate: params.in_rate,
            out_rate: params.out_rate,
            output_buffer: vec![0.0f32; output_buffer_len * params.out_channels],
            packets_decoded: 0,
            chunks_sent: 0,
            last_position_emit: Instant::now(),
        }
    }

    fn run(mut self) {
        eprintln!(
            "[DECODER-THREAD] Starting decoding thread, my_generation={}",
            self.my_generation
        );
        let next_path = self
            .next_track_path
            .lock()
            .expect("audio mutex poisoned")
            .take();

        loop {
            // Check if we should stop - use generation check only (playing flag
            // is shared and causes races).
            let current_gen = *self.track_generation.lock().expect("audio mutex poisoned");
            if self.my_generation != current_gen {
                eprintln!(
                    "[DECODER-THREAD] Generation mismatch: my_gen={}, current_gen={}, stopping decoder thread",
                    self.my_generation, current_gen
                );
                return;
            }

            // Pause gates the decoder itself. Without this the decoder keeps
            // consuming packets and advancing the published position while the
            // output renders silence, so resuming skips ahead by the pause time.
            if !self.playing.load(Ordering::Acquire) {
                thread::sleep(Duration::from_millis(20));
                continue;
            }

            // Once the overlap completes, this decoder stops producing its
            // own PCM; the forwarding path below carries the incoming track.
            {
                let mixer = self.crossfade.lock().expect("audio mutex poisoned");
                if mixer.as_ref().is_some_and(|mix| mix.finished) {
                    break;
                }
            }

            let packet = match self.format.next_packet() {
                Ok(Some(pkt)) => pkt,
                Ok(None) => {
                    eprintln!("[DECODER-THREAD] End of stream (no more packets)");
                    break;
                }
                Err(e) => {
                    eprintln!("[DECODER-THREAD] next_packet error: {:?}", e);
                    thread::sleep(Duration::from_millis(1));
                    continue;
                }
            };

            if packet.track_id != self.track_id {
                eprintln!(
                    "[DECODER-THREAD] Skipping packet for wrong track: {} != {}",
                    packet.track_id, self.track_id
                );
                continue;
            }

            if !self.process_packet(&packet) {
                break;
            }
        }

        if !self.forward_remaining() {
            return;
        }
        self.publish_track_ended(next_path);
    }

    fn process_packet(&mut self, packet: &Packet) -> bool {
        let Some((input_channels, frames)) = self.decode_to_input(packet) else {
            return true;
        };

        // Map the source layout (mono/stereo/5.1/7.1) onto the output
        // layout once per packet. Direct truncation used to drop the
        // center, LFE, and surround channels.
        let mapper = if self.stereo_upmix {
            ChannelMapper::with_stereo_upmix(input_channels.len(), self.out_channels)
        } else {
            ChannelMapper::new(input_channels.len(), self.out_channels)
        };
        let mut source_channels = mapper.map_planar(&input_channels, frames);
        if self.normalization_gain != 1.0 {
            for channel in source_channels.iter_mut() {
                for sample in channel.iter_mut() {
                    *sample = (*sample * self.normalization_gain).clamp(-1.0, 1.0);
                }
            }
        }

        let keep_running = self.send_source_frames(&source_channels, frames);
        self.emit_position(frames, self.in_rate);
        keep_running
    }

    fn decode_to_input(&mut self, packet: &Packet) -> Option<(Vec<Vec<f32>>, usize)> {
        let decoded = match self.decoder.decode(packet) {
            Ok(buf) => {
                self.packets_decoded += 1;
                buf
            }
            Err(e) => {
                eprintln!("[DECODER] Decode error: {:?}", e);
                return None;
            }
        };

        let frames = decoded.frames();
        let spec = decoded.spec();
        let channels_decoded = spec.channels().count();
        // Determine if planar by checking if plane(1) exists (interleaved only
        // has plane(0)).
        let is_planar = match &decoded {
            GenericAudioBufferRef::U8(b) => b.plane(1).is_some(),
            GenericAudioBufferRef::U16(b) => b.plane(1).is_some(),
            GenericAudioBufferRef::U24(b) => b.plane(1).is_some(),
            GenericAudioBufferRef::U32(b) => b.plane(1).is_some(),
            GenericAudioBufferRef::S8(b) => b.plane(1).is_some(),
            GenericAudioBufferRef::S16(b) => b.plane(1).is_some(),
            GenericAudioBufferRef::S24(b) => b.plane(1).is_some(),
            GenericAudioBufferRef::S32(b) => b.plane(1).is_some(),
            GenericAudioBufferRef::F32(b) => b.plane(1).is_some(),
            GenericAudioBufferRef::F64(b) => b.plane(1).is_some(),
        };

        let mut input_channels = vec![vec![0.0f32; frames]; channels_decoded];
        macro_rules! extract {
            ($buf:expr, $convert:expr) => {{
                if is_planar {
                    for ch in 0..channels_decoded {
                        if let Some(plane) = $buf.plane(ch) {
                            for (i, &sample) in plane.iter().enumerate() {
                                if i < frames {
                                    input_channels[ch][i] = $convert(sample);
                                }
                            }
                        }
                    }
                } else if let Some(plane) = $buf.plane(0) {
                    for (i, &sample) in plane.iter().enumerate() {
                        let frame_idx = i / channels_decoded;
                        let ch_idx = i % channels_decoded;
                        if frame_idx < frames && ch_idx < channels_decoded {
                            input_channels[ch_idx][frame_idx] = $convert(sample);
                        }
                    }
                }
            }};
        }

        match decoded {
            GenericAudioBufferRef::U8(buf) => {
                extract!(buf, |s| s as f32 / 255.0);
            }
            GenericAudioBufferRef::U16(buf) => {
                extract!(buf, |s| s as f32 / 65535.0);
            }
            GenericAudioBufferRef::U24(buf) => {
                extract!(buf, |s: u24| s.0 as f32 / 16777215.0);
            }
            GenericAudioBufferRef::U32(buf) => {
                extract!(buf, |s| s as f32 / 4294967295.0);
            }
            GenericAudioBufferRef::S8(buf) => {
                extract!(buf, |s| s as f32 / 127.0);
            }
            GenericAudioBufferRef::S16(buf) => {
                extract!(buf, |s| s as f32 / 32767.0);
            }
            GenericAudioBufferRef::S24(buf) => {
                extract!(buf, |s: i24| s.0 as f32 / 8388607.0);
            }
            GenericAudioBufferRef::S32(buf) => {
                extract!(buf, |s| s as f32 / 2147483647.0);
            }
            GenericAudioBufferRef::F32(buf) => {
                extract!(buf, |s| s);
            }
            GenericAudioBufferRef::F64(buf) => {
                extract!(buf, |s| s as f32);
            }
        }

        Some((input_channels, frames))
    }

    fn send_source_frames(&mut self, source_channels: &[Vec<f32>], frames: usize) -> bool {
        // Process ALL frames from the decoded packet in CHUNK_SIZE chunks.
        // Volume is applied in the CPAL callback for real-time control.
        let mut frames_processed = 0;
        while frames_processed < frames {
            let remaining = frames - frames_processed;
            let chunk_frames = remaining.min(CHUNK_SIZE);

            let chunk = if let Some(resampler) = self.resampler.as_mut() {
                // For upsampling, we need more output buffer space:
                // chunk_frames * ratio.
                let max_output_frames =
                    ((chunk_frames as f64 * self.resample_ratio).ceil() as usize + 32)
                        .max(CHUNK_SIZE);
                let input_refs: Vec<&[f32]> = source_channels
                    .iter()
                    .map(|v| &v[frames_processed..frames_processed + chunk_frames])
                    .collect();
                let mut output_channels = vec![vec![0.0f32; max_output_frames]; self.out_channels];
                let mut output_refs: Vec<&mut [f32]> = output_channels
                    .iter_mut()
                    .map(|v| v.as_mut_slice())
                    .collect();

                let (frames_in_consumed, frames_out) =
                    match resampler.process_into_buffer(&input_refs, &mut output_refs, None) {
                        Ok(result) => result,
                        Err(e) => {
                            eprintln!("[DECODER] Resampler error: {:?}", e);
                            return true;
                        }
                    };

                for frame in 0..frames_out {
                    for ch in 0..self.out_channels {
                        self.output_buffer[frame * self.out_channels + ch] =
                            output_channels[ch][frame];
                    }
                }

                // Advance by actual input frames consumed.
                frames_processed += frames_in_consumed;

                let send_len = frames_out * self.out_channels;
                self.output_buffer[..send_len].to_vec()
            } else {
                // Direct copy when the source already matches the output.
                for frame in 0..chunk_frames {
                    for ch in 0..self.out_channels {
                        self.output_buffer[frame * self.out_channels + ch] =
                            source_channels[ch][frames_processed + frame];
                    }
                }
                frames_processed += chunk_frames;
                let send_len = chunk_frames * self.out_channels;
                self.output_buffer[..send_len].to_vec()
            };

            if !self.emit_chunk(chunk) {
                return false;
            }
        }

        true
    }

    fn emit_chunk(&mut self, mut chunk: AudioChunk) -> bool {
        {
            let mut mixer = self.crossfade.lock().expect("audio mutex poisoned");
            if let Some(mix) = mixer.as_mut() {
                mix.mix_outgoing(&mut chunk);
            }
        }
        if self.native_dsp {
            let volume = *self.dsp_volume.lock().expect("audio mutex poisoned");
            self.dsp_processor
                .lock()
                .expect("audio mutex poisoned")
                .process(
                    &mut chunk,
                    self.out_channels,
                    self.out_rate,
                    volume,
                    self.dsp_applies_volume,
                    self.dsp_applies_volume,
                );
        }

        // Check if this decoder thread is still the current one.
        let current_gen = *self.track_generation.lock().expect("audio mutex poisoned");
        if self.my_generation != current_gen {
            eprintln!(
                "[DECODER-THREAD] Generation mismatch: my_gen={}, current_gen={}, stopping decoder thread",
                self.my_generation, current_gen
            );
            return false;
        }

        match self.audio_tx.send(chunk) {
            Ok(_) => {
                self.chunks_sent += 1;
                if self.chunks_sent % 100 == 0 {
                    eprintln!(
                        "[DECODER-THREAD] Sent {} chunks, frames_processed={}",
                        self.chunks_sent, self.chunks_sent
                    );
                }
                true
            }
            Err(e) => {
                eprintln!("[DECODER] Channel disconnected: {:?}", e);
                false
            }
        }
    }

    fn emit_position(&mut self, frames: usize, input_rate: u32) {
        // During a crossfade the mixer's frame count tracks the incoming
        // track, which is what the UI follows.
        let crossfade_position = {
            let mixer = self.crossfade.lock().expect("audio mutex poisoned");
            mixer
                .as_ref()
                .map(|mix| mix.advance_position(self.out_rate))
        };
        if let Some(pos_sec) = crossfade_position {
            if self.last_position_emit.elapsed() >= Duration::from_millis(100) {
                self.shared_state.update_state(|state| {
                    state.position_sec = pos_sec;
                });
                self.last_position_emit = Instant::now();
            }
        } else {
            *self.position_frames.lock().expect("audio mutex poisoned") += frames as u64;
            if self.last_position_emit.elapsed() >= Duration::from_millis(100) {
                let pos_sec = *self.position_frames.lock().expect("audio mutex poisoned") as f64
                    / input_rate as f64;
                // Once a crossfade has published the incoming track this
                // outgoing decoder no longer owns the displayed position.
                let owns_track = self
                    .shared_state
                    .get_state()
                    .track_path
                    .as_deref()
                    .is_some_and(|path| path == self.thread_path.as_str());
                if owns_track {
                    self.shared_state.update_state(|state| {
                        state.position_sec = pos_sec;
                    });
                }
                self.last_position_emit = Instant::now();
            }
        }
    }

    fn forward_remaining(&mut self) -> bool {
        // If the incoming source is still playing after this track's PCM
        // ends, keep its frames flowing through the real output channel.
        loop {
            let current_gen = *self.track_generation.lock().expect("audio mutex poisoned");
            if self.my_generation != current_gen {
                return false;
            }
            // Mirror the main loop so a pause freezes the forwarded track
            // instead of letting its position run on.
            if !self.playing.load(Ordering::Acquire) {
                thread::sleep(Duration::from_millis(20));
                continue;
            }
            let next_chunk = {
                let mut mixer = self.crossfade.lock().expect("audio mutex poisoned");
                match mixer.as_mut() {
                    Some(mix) => mix.forward(CHUNK_SIZE),
                    None => None,
                }
            };
            let Some(mut chunk) = next_chunk else {
                break;
            };
            if self.native_dsp {
                let volume = *self.dsp_volume.lock().expect("audio mutex poisoned");
                self.dsp_processor
                    .lock()
                    .expect("audio mutex poisoned")
                    .process(
                        &mut chunk,
                        self.out_channels,
                        self.out_rate,
                        volume,
                        self.dsp_applies_volume,
                        self.dsp_applies_volume,
                    );
            }
            if self.audio_tx.send(chunk).is_err() {
                break;
            }

            // The forwarded track is now authoritative for the UI. Keep its
            // position advancing so the frontend can arm the next overlap.
            if self.last_position_emit.elapsed() >= Duration::from_millis(100) {
                let pos_sec = {
                    let mixer = self.crossfade.lock().expect("audio mutex poisoned");
                    mixer
                        .as_ref()
                        .map(|mix| mix.advance_position(self.out_rate))
                        .unwrap_or(0.0)
                };
                self.shared_state.update_state(|state| {
                    state.position_sec = pos_sec;
                });
                self.last_position_emit = Instant::now();
            }
        }
        true
    }

    fn publish_track_ended(&mut self, next_path: Option<String>) {
        // A stale decoder thread must not publish track-ended state. When a
        // user switches songs, the old thread stops on the generation
        // mismatch and the new track owns playback state from then on.
        let current_gen = *self.track_generation.lock().expect("audio mutex poisoned");
        if self.my_generation != current_gen {
            eprintln!(
                "[DECODER-THREAD] Stale generation {} finished; current is {}. Keeping new track state.",
                self.my_generation, current_gen
            );
            return;
        }

        // A crossfade source is only a PCM feeder. The outgoing decoder
        // publishes TrackEnded once, after the last incoming source ends.
        if self.source_mode {
            return;
        }

        self.playing.store(false, Ordering::Release);
        let next_queued = next_path.is_some();
        self.shared_state.update_state(|state| {
            state.playing = false;
            state.position_sec = state.duration_sec;
            state.track_ended = true;
        });
        self.shared_state
            .emit_event(crate::audio::state::PlaybackEvent::TrackEnded { next_queued });
    }
}
