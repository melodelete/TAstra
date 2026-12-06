use super::*;

use super::*;

fn settings(eq_enabled: bool, preamp_db: f32, limiter_enabled: bool) -> NativeDspSettings {
    NativeDspSettings {
        eq_enabled,
        preamp_db,
        limiter_enabled,
        bands: Vec::new(),
        spatial: NativeSpatialSettings::default(),
        ..NativeDspSettings::default()
    }
}

#[test]
fn standard_path_bypasses_pcm_when_eq_is_disabled() {
    let mut processor = NativeDspProcessor::new();
    processor.set_settings(settings(false, 6.0, true));

    let mut chunk = vec![0.25_f32; 4];
    processor.process(&mut chunk, 2, 48_000, 0.4, false, false);

    assert!(
        chunk
            .iter()
            .all(|sample| (*sample - 0.25).abs() < f32::EPSILON)
    );
}

#[test]
fn standard_path_applies_preamp_without_applying_volume_twice() {
    let mut processor = NativeDspProcessor::new();
    processor.set_settings(settings(true, 6.0, false));

    let mut chunk = vec![0.1_f32; 2];
    processor.process(&mut chunk, 2, 48_000, 0.25, false, false);

    let expected = 0.1 * 10.0_f32.powf(6.0 / 20.0);
    assert!((chunk[0] - expected).abs() < 1e-5);
    assert!((chunk[1] - expected).abs() < 1e-5);
}

#[test]
fn standard_path_applies_spatial_when_eq_is_disabled() {
    let mut processor = NativeDspProcessor::new();
    let mut dsp_settings = settings(false, 0.0, false);
    dsp_settings.spatial = NativeSpatialSettings {
        enabled: true,
        width: 0.0,
        crossfeed: 0.0,
    };
    processor.set_settings(dsp_settings);

    let mut chunk = vec![1.0_f32, 0.0];
    processor.process(&mut chunk, 2, 48_000, 1.0, false, false);

    assert!((chunk[0] - 0.5).abs() < 1e-6);
    assert!((chunk[1] - 0.5).abs() < 1e-6);
}

#[test]
fn crossfade_mixes_incoming_with_equal_power() {
    let (incoming_tx, incoming_rx) = bounded(4);
    incoming_tx.send(vec![1.0_f32; 8]).unwrap();
    let mut mixer = CrossfadeMixer::new(incoming_rx, 1.0, 4, 2);

    let mut outgoing = vec![1.0_f32; 8];
    assert!(mixer.mix_outgoing(&mut outgoing));

    // Four frames at 4 Hz complete a one-second fade. The first frame is
    // entirely outgoing and the last is mostly incoming.
    assert!((outgoing[0] - 1.0).abs() < 1e-6);
    assert!((outgoing[1] - 1.0).abs() < 1e-6);
    let last_out = (3.0 * std::f32::consts::FRAC_PI_2 / 4.0).cos();
    let last_in = (3.0 * std::f32::consts::FRAC_PI_2 / 4.0).sin();
    assert!((outgoing[6] - (last_out + last_in)).abs() < 1e-6);
    assert!((outgoing[7] - (last_out + last_in)).abs() < 1e-6);
    assert!(last_out < last_in);
}

#[test]
fn crossfade_forwards_incoming_after_the_outgoing_track_ends() {
    let (incoming_tx, incoming_rx) = bounded(4);
    incoming_tx.send(vec![1.0_f32; 8]).unwrap();
    drop(incoming_tx);
    let mut mixer = CrossfadeMixer::new(incoming_rx, 0.5, 4, 2);

    let mut outgoing = vec![0.0_f32; 4];
    assert!(mixer.mix_outgoing(&mut outgoing));

    let first_forward = mixer.forward(1).expect("incoming chunk");
    assert_eq!(first_forward.len(), 2);
    assert!(
        first_forward
            .iter()
            .all(|sample| (*sample - 1.0).abs() < 1e-6)
    );

    let final_forward = mixer.forward(1).expect("incoming tail");
    assert_eq!(final_forward.len(), 2);
    assert!(
        final_forward
            .iter()
            .all(|sample| (*sample - 1.0).abs() < 1e-6)
    );
    assert!(mixer.forward(1).is_none());
}

#[test]
fn crossfade_chains_the_next_transition_without_cutting_off_the_current_source() {
    let (first_tx, first_rx) = bounded(2);
    first_tx.send(vec![1.0_f32; 8]).unwrap();
    drop(first_tx);
    let mut mixer = CrossfadeMixer::new(first_rx, 1.0, 4, 2);

    let mut outgoing = vec![0.0_f32; 8];
    assert!(mixer.mix_outgoing(&mut outgoing));

    let (next_tx, next_rx) = bounded(4);
    next_tx.send(vec![0.5_f32; 16]).unwrap();
    drop(next_tx);
    mixer.start_next(next_rx, 1.0, 4);

    let transition = mixer.forward(4).expect("transition chunk");
    assert_eq!(transition.len(), 8);
    assert!(transition[0].abs() < 1e-6);
    let last_in = (3.0 * std::f32::consts::FRAC_PI_2 / 4.0).sin() * 0.5;
    assert!((transition[6] - last_in).abs() < 1e-6);

    let promoted = mixer.forward(4).expect("promoted source");
    assert_eq!(promoted.len(), 8);
    assert!(promoted.iter().all(|sample| (*sample - 0.5).abs() < 1e-6));
    assert!((mixer.advance_position(4) - 2.0).abs() < 1e-6);
}

#[test]
fn replay_gain_uses_track_or_album_and_caps_at_peak() {
    let gain = ReplayGain {
        track_gain_db: Some(-6.0206),
        album_gain_db: Some(12.0),
        track_peak: Some(0.5),
        album_peak: Some(0.5),
    };
    assert!((replay_gain_linear(gain, NormalizationMode::Track) - 0.5).abs() < 1e-4);
    // Album gain +12 dB would clip a 0.5 peak, so gain is capped at 2x.
    assert!((replay_gain_linear(gain, NormalizationMode::Album) - 2.0).abs() < 1e-4);

    let peak_limited = ReplayGain {
        track_gain_db: Some(6.0206),
        track_peak: Some(0.8),
        ..ReplayGain::default()
    };
    assert!((replay_gain_linear(peak_limited, NormalizationMode::Track) - 1.25).abs() < 1e-4);

    let untagged = ReplayGain::default();
    assert_eq!(replay_gain_linear(untagged, NormalizationMode::Track), 1.0);
}

#[test]
fn replay_gain_without_a_peak_only_attenuates() {
    let boost = ReplayGain {
        track_gain_db: Some(6.0),
        ..ReplayGain::default()
    };
    assert_eq!(replay_gain_linear(boost, NormalizationMode::Track), 1.0);

    let cut = ReplayGain {
        track_gain_db: Some(-6.0),
        ..ReplayGain::default()
    };
    assert!((replay_gain_linear(cut, NormalizationMode::Track) - 0.501).abs() < 0.01);
}

#[test]
fn exclusive_path_applies_volume_and_limiter() {
    let mut processor = NativeDspProcessor::new();
    processor.set_settings(settings(false, 0.0, false));

    let mut chunk = vec![0.5_f32; 2];
    processor.process(&mut chunk, 2, 48_000, 0.5, true, true);
    assert!((chunk[0] - 0.25).abs() < 1e-5);

    processor.set_settings(settings(false, 0.0, true));
    let mut chunk = vec![1.0_f32; 2];
    processor.process(&mut chunk, 2, 48_000, 1.0, true, true);
    assert!(chunk[0] < 1.0);
    assert!(chunk[0] > 0.89);
}
