//! Channel-layout conversion for decoded PCM.
//!
//! The decoder produces interleaved f32 at the output device's channel count.
//! This module is the single place that maps a source layout onto that output
//! layout, so multichannel sources are folded down instead of silently losing
//! their center/surround channels, and stereo sources are not spread across
//! every surround speaker.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Role {
    Mono,
    Left,
    Right,
    Center,
    Lfe,
    SideLeft,
    SideRight,
    BackLeft,
    BackRight,
    BackCenter,
}

/// Channel order follows the FLAC/WAVE convention for common layouts.
fn roles(channels: usize) -> Vec<Role> {
    match channels {
        1 => vec![Role::Mono],
        2 => vec![Role::Left, Role::Right],
        3 => vec![Role::Left, Role::Right, Role::Center],
        4 => vec![Role::Left, Role::Right, Role::SideLeft, Role::SideRight],
        5 => vec![
            Role::Left,
            Role::Right,
            Role::Center,
            Role::SideLeft,
            Role::SideRight,
        ],
        6 => vec![
            Role::Left,
            Role::Right,
            Role::Center,
            Role::Lfe,
            Role::SideLeft,
            Role::SideRight,
        ],
        7 => vec![
            Role::Left,
            Role::Right,
            Role::Center,
            Role::Lfe,
            Role::BackCenter,
            Role::SideLeft,
            Role::SideRight,
        ],
        8 => vec![
            Role::Left,
            Role::Right,
            Role::Center,
            Role::Lfe,
            Role::SideLeft,
            Role::SideRight,
            Role::BackLeft,
            Role::BackRight,
        ],
        _ => Vec::new(),
    }
}

fn has(roles: &[Role], role: Role) -> bool {
    roles.contains(&role)
}

/// Gain applied when a source channel has no dedicated destination channel.
/// This keeps missing center/LFE/surround content audible in the remaining
/// speakers instead of dropping it.
fn fold_gain(source: Role, target: Role, targets: &[Role]) -> f32 {
    match target {
        Role::Mono => match source {
            Role::Mono => 1.0,
            Role::Left | Role::Right | Role::Center | Role::SideLeft | Role::SideRight => 0.5,
            Role::Lfe => 0.25,
            Role::BackLeft | Role::BackRight | Role::BackCenter => 0.35,
        },
        Role::Left => match source {
            Role::Left => 1.0,
            Role::Mono => 0.707_106_77,
            Role::Center if !has(targets, Role::Center) => 0.707_106_77,
            Role::Lfe if !has(targets, Role::Lfe) => 0.5,
            Role::SideLeft if !has(targets, Role::SideLeft) => 0.707_106_77,
            Role::BackLeft
                if !has(targets, Role::BackLeft) && !has(targets, Role::SideLeft) =>
            {
                0.5
            }
            Role::BackCenter
                if !has(targets, Role::BackCenter) && !has(targets, Role::SideLeft) =>
            {
                0.5
            }
            _ => 0.0,
        },
        Role::Right => match source {
            Role::Right => 1.0,
            Role::Mono => 0.707_106_77,
            Role::Center if !has(targets, Role::Center) => 0.707_106_77,
            Role::Lfe if !has(targets, Role::Lfe) => 0.5,
            Role::SideRight if !has(targets, Role::SideRight) => 0.707_106_77,
            Role::BackRight
                if !has(targets, Role::BackRight) && !has(targets, Role::SideRight) =>
            {
                0.5
            }
            Role::BackCenter
                if !has(targets, Role::BackCenter) && !has(targets, Role::SideRight) =>
            {
                0.5
            }
            _ => 0.0,
        },
        Role::Center => match source {
            Role::Center => 1.0,
            _ => 0.0,
        },
        Role::Lfe => match source {
            Role::Lfe => 1.0,
            _ => 0.0,
        },
        Role::SideLeft => match source {
            Role::SideLeft => 1.0,
            Role::BackLeft if !has(targets, Role::BackLeft) => 0.707_106_77,
            Role::BackCenter if !has(targets, Role::BackCenter) => 0.5,
            _ => 0.0,
        },
        Role::SideRight => match source {
            Role::SideRight => 1.0,
            Role::BackRight if !has(targets, Role::BackRight) => 0.707_106_77,
            Role::BackCenter if !has(targets, Role::BackCenter) => 0.5,
            _ => 0.0,
        },
        Role::BackLeft => match source {
            Role::BackLeft => 1.0,
            _ => 0.0,
        },
        Role::BackRight => match source {
            Role::BackRight => 1.0,
            _ => 0.0,
        },
        Role::BackCenter => match source {
            Role::BackCenter => 1.0,
            _ => 0.0,
        },
    }
}

/// Matrix gains used when spreading stereo across a surround layout. Front
/// channels are trimmed 3 dB and the surround channels carry the side signal
/// (`L-R`), which keeps mono content centered instead of smeared.
fn stereo_upmix_gain(source: Role, target: Role) -> f32 {
    match target {
        Role::Left => match source {
            Role::Left => 0.707_106_77,
            _ => 0.0,
        },
        Role::Right => match source {
            Role::Right => 0.707_106_77,
            _ => 0.0,
        },
        Role::Center => match source {
            Role::Left | Role::Right => 0.5,
            _ => 0.0,
        },
        Role::SideLeft => match source {
            Role::Left => 0.5,
            Role::Right => -0.5,
            _ => 0.0,
        },
        Role::SideRight => match source {
            Role::Left => -0.5,
            Role::Right => 0.5,
            _ => 0.0,
        },
        Role::BackLeft => match source {
            Role::Left => 0.25,
            Role::Right => -0.25,
            _ => 0.0,
        },
        Role::BackRight => match source {
            Role::Left => -0.25,
            Role::Right => 0.25,
            _ => 0.0,
        },
        _ => 0.0,
    }
}

/// Maps planar or interleaved PCM between channel counts/layouts.
#[derive(Clone, Debug)]
pub struct ChannelMapper {
    source_channels: usize,
    target_channels: usize,
    matrix: Vec<f32>,
}

impl ChannelMapper {
    pub fn new(source_channels: usize, target_channels: usize) -> Self {
        Self::build(source_channels, target_channels, false)
    }

    /// Upmix stereo onto a wider output layout. Multichannel sources keep
    /// their existing mapping.
    pub fn with_stereo_upmix(source_channels: usize, target_channels: usize) -> Self {
        Self::build(source_channels, target_channels, true)
    }

    fn build(source_channels: usize, target_channels: usize, stereo_upmix: bool) -> Self {
        let source_channels = source_channels.max(1);
        let target_channels = target_channels.max(1);
        let source_roles = roles(source_channels);
        let target_roles = roles(target_channels);
        let upmix = stereo_upmix && source_channels == 2 && target_channels > 2;

        // Uncommon layouts keep index identity; common 1–8 channel layouts use
        // the role matrix above.
        let matrix = if source_roles.is_empty() || target_roles.is_empty() {
            let mut matrix = vec![0.0; target_channels * source_channels];
            for (target, row) in matrix.chunks_exact_mut(source_channels).enumerate() {
                if target < source_channels {
                    row[target] = 1.0;
                }
            }
            matrix
        } else {
            let mut matrix = vec![0.0; target_channels * source_channels];
            for (target_index, target_role) in target_roles.iter().enumerate() {
                for (source_index, source_role) in source_roles.iter().enumerate() {
                    matrix[target_index * source_channels + source_index] = if upmix {
                        stereo_upmix_gain(*source_role, *target_role)
                    } else {
                        fold_gain(*source_role, *target_role, &target_roles)
                    };
                }
            }
            matrix
        };

        Self {
            source_channels,
            target_channels,
            matrix,
        }
    }

    pub fn map_planar(&self, input: &[Vec<f32>], frames: usize) -> Vec<Vec<f32>> {
        let mut output = vec![vec![0.0f32; frames]; self.target_channels];
        for (target_index, target) in output.iter_mut().enumerate() {
            let row = &self.matrix[target_index * self.source_channels
                ..(target_index + 1) * self.source_channels];
            for (source_index, gain) in row.iter().copied().enumerate() {
                if gain == 0.0 {
                    continue;
                }
                let Some(source) = input.get(source_index) else {
                    continue;
                };
                for (target_sample, source_sample) in
                    target.iter_mut().zip(source.iter().take(frames))
                {
                    *target_sample += source_sample * gain;
                }
            }
        }
        output
    }

    pub fn map_interleaved(&self, input: &[f32], output: &mut [f32]) {
        let frames = (input.len() / self.source_channels)
            .min(output.len() / self.target_channels);
        for frame in 0..frames {
            for target_index in 0..self.target_channels {
                let row = &self.matrix[target_index * self.source_channels
                    ..(target_index + 1) * self.source_channels];
                let mut sample = 0.0f32;
                for (source_index, gain) in row.iter().copied().enumerate() {
                    if gain != 0.0 {
                        sample += input[frame * self.source_channels + source_index] * gain;
                    }
                }
                output[frame * self.target_channels + target_index] = sample;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn close(actual: f32, expected: f32) {
        assert!(
            (actual - expected).abs() < 1e-5,
            "expected {expected}, got {actual}"
        );
    }

    #[test]
    fn five_one_folds_center_lfe_and_surrounds_into_stereo() {
        let mapper = ChannelMapper::new(6, 2);
        let left = 0.1;
        let right = 0.2;
        let center = 0.3;
        let lfe = 0.4;
        let side_left = 0.5;
        let side_right = 0.6;
        let output = mapper.map_planar(
            &[
                vec![left],
                vec![right],
                vec![center],
                vec![lfe],
                vec![side_left],
                vec![side_right],
            ],
            1,
        );

        let surround = 0.707_106_77;
        close(output[0][0], left + center * surround + lfe * 0.5 + side_left * surround);
        close(output[1][0], right + center * surround + lfe * 0.5 + side_right * surround);
    }

    #[test]
    fn same_layout_is_identity() {
        let mapper = ChannelMapper::new(6, 6);
        let input: Vec<Vec<f32>> = (0..6).map(|channel| vec![channel as f32]).collect();
        let output = mapper.map_planar(&input, 1);
        for (channel, samples) in output.iter().enumerate() {
            close(samples[0], channel as f32);
        }
    }

    #[test]
    fn stereo_to_surround_keeps_fronts_and_silences_the_rest() {
        let mapper = ChannelMapper::new(2, 6);
        let output = mapper.map_planar(&[vec![0.4], vec![-0.2]], 1);
        close(output[0][0], 0.4);
        close(output[1][0], -0.2);
        for samples in output.iter().skip(2) {
            close(samples[0], 0.0);
        }
    }

    #[test]
    fn stereo_upmix_fills_center_and_surrounds_with_side_signal() {
        let mapper = ChannelMapper::with_stereo_upmix(2, 6);
        let output = mapper.map_planar(&[vec![0.8], vec![-0.2]], 1);

        close(output[0][0], 0.8 * 0.707_106_77);
        close(output[1][0], -0.2 * 0.707_106_77);
        close(output[2][0], 0.3);
        close(output[3][0], 0.0); // LFE is left to bass management
        close(output[4][0], 0.5);
        close(output[5][0], -0.5);
    }

    #[test]
    fn stereo_upmix_drives_back_speakers_at_lower_gain() {
        let mapper = ChannelMapper::with_stereo_upmix(2, 8);
        let output = mapper.map_planar(&[vec![0.6], vec![0.2]], 1);

        close(output[4][0], 0.2); // side left
        close(output[5][0], -0.2); // side right
        close(output[6][0], 0.1); // back left
        close(output[7][0], -0.1); // back right
    }

    #[test]
    fn stereo_upmix_leaves_mono_and_multichannel_sources_unchanged() {
        let mono = ChannelMapper::with_stereo_upmix(1, 6).map_planar(&[vec![0.8]], 1);
        close(mono[0][0], 0.8 * 0.707_106_77);
        close(mono[1][0], 0.8 * 0.707_106_77);
        for samples in mono.iter().skip(2) {
            close(samples[0], 0.0);
        }

        let surround = ChannelMapper::with_stereo_upmix(6, 6);
        let input: Vec<Vec<f32>> = (0..6).map(|channel| vec![channel as f32]).collect();
        let output = surround.map_planar(&input, 1);
        for (channel, samples) in output.iter().enumerate() {
            close(samples[0], channel as f32);
        }
    }

    #[test]
    fn mono_to_stereo_uses_equal_power() {
        let mapper = ChannelMapper::new(1, 2);
        let output = mapper.map_planar(&[vec![0.8]], 1);
        close(output[0][0], 0.8 * 0.707_106_77);
        close(output[1][0], 0.8 * 0.707_106_77);
    }

    #[test]
    fn seven_one_folds_back_channels_into_five_one_sides() {
        let mapper = ChannelMapper::new(8, 6);
        let mut input = vec![vec![0.0f32]; 8];
        input[0][0] = 0.1;
        input[1][0] = 0.2;
        input[4][0] = 0.3; // side left
        input[5][0] = 0.4; // side right
        input[6][0] = 0.5; // back left
        input[7][0] = 0.6; // back right
        let output = mapper.map_planar(&input, 1);

        close(output[0][0], 0.1);
        close(output[1][0], 0.2);
        close(output[4][0], 0.3 + 0.5 * 0.707_106_77);
        close(output[5][0], 0.4 + 0.6 * 0.707_106_77);
    }

    #[test]
    fn interleaved_mapping_matches_planar_mapping() {
        let mapper = ChannelMapper::new(6, 2);
        let mut input = vec![0.0f32; 12];
        for frame in 0..2 {
            for channel in 0..6 {
                input[frame * 6 + channel] = (channel + 1) as f32 * 0.1;
            }
        }
        let mut output = vec![0.0f32; 4];
        mapper.map_interleaved(&input, &mut output);

        let planar: Vec<Vec<f32>> = (0..6)
            .map(|channel| (0..2).map(|frame| input[frame * 6 + channel]).collect())
            .collect();
        let mapped = mapper.map_planar(&planar, 2);
        for frame in 0..2 {
            close(output[frame * 2], mapped[0][frame]);
            close(output[frame * 2 + 1], mapped[1][frame]);
        }
    }
}
