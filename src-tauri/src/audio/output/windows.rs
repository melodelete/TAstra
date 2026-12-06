//! WASAPI exclusive-mode output. Ownership is verified by successfully
//! initializing `IAudioClient` in `AUDCLNT_SHAREMODE_EXCLUSIVE`.

use std::ptr;
use std::slice;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, mpsc};
use std::thread;
use std::time::Duration;

use anyhow::{Context, Result, anyhow, bail};
use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
use windows::Win32::Foundation::S_OK;
use windows::Win32::Media::Audio::{
    AUDCLNT_SHAREMODE_EXCLUSIVE, DEVICE_STATE_ACTIVE, IAudioClient, IAudioRenderClient, IMMDevice,
    IMMDeviceCollection, IMMDeviceEnumerator, MMDeviceEnumerator, eMultimedia, eRender,
};
use windows::Win32::Media::KernelStreaming::{KSDATAFORMAT_SUBTYPE_PCM, WAVE_FORMAT_EXTENSIBLE};
use windows::Win32::Media::Multimedia::KSDATAFORMAT_SUBTYPE_IEEE_FLOAT;
use windows::Win32::System::Com::{
    CLSCTX_ALL, COINIT_MULTITHREADED, CoInitializeEx, CoUninitialize, STGM_READ,
};
use windows::Win32::System::Variant::VT_LPWSTR;
use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;

use super::{
    NativeBackend, NativeOutputStatus, NativeThreadOutput, OutputConfig, OutputHandle,
    OutputParams, OutputSink, PcmRenderer, SourceFormat, WireFormat, report_native_error,
    update_status, write_native_samples,
};
use crate::audio::state::PlaybackOutputMode;
use crate::audio::state::SharedAudioState;
use std::sync::Mutex;

#[derive(Clone, Copy)]
struct Candidate {
    sample_rate: u32,
    channels: u16,
    valid_bits: u16,
    container_bits: u16,
    float: bool,
    wire: WireFormat,
}

pub(super) fn open(params: OutputParams) -> Result<OutputHandle> {
    let stop = Arc::new(AtomicBool::new(false));
    let (ready_tx, ready_rx) = mpsc::sync_channel(1);

    let thread_stop = stop.clone();
    let thread = thread::spawn(move || {
        let com = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        if com.is_err() {
            let _ = ready_tx.send(Err(anyhow!("Could not initialize COM for WASAPI: {com:?}")));
            return;
        }

        let result = render_loop(params, thread_stop, &ready_tx);
        if let Err(error) = result {
            let _ = ready_tx.send(Err(error));
        }
        unsafe { CoUninitialize() };
    });

    let ready = ready_rx
        .recv()
        .context("WASAPI render thread stopped before initialization")??;

    Ok(OutputHandle {
        sink: OutputSink::Wasapi(NativeThreadOutput {
            stop,
            thread: Some(thread),
        }),
        status: ready.status,
        config: ready.config,
        device_id: ready.device_id,
    })
}

struct ReadyOutput {
    status: Arc<Mutex<NativeOutputStatus>>,
    config: OutputConfig,
    device_id: String,
}

fn render_loop(
    params: OutputParams,
    stop: Arc<AtomicBool>,
    ready_tx: &mpsc::SyncSender<Result<ReadyOutput>>,
) -> Result<()> {
    let device = select_device(params.device_id.as_deref())?;
    let device_id = device_id_label(&device)?;
    let client: IAudioClient = unsafe { device.Activate(CLSCTX_ALL, None) }
        .context("Could not activate the WASAPI audio client")?;

    let candidates = build_candidates(params.desired, params.strict_format);
    let selected = candidates
        .into_iter()
        .find(|candidate| unsafe {
            let format = wave_format(*candidate);
            client.IsFormatSupported(AUDCLNT_SHAREMODE_EXCLUSIVE, &format.Format, None) == S_OK
        })
        .ok_or_else(|| {
            anyhow!("WASAPI exclusive mode rejected every lossless format for the requested source")
        })?;

    let format = wave_format(selected);
    let wire_format = selected.wire;
    let requested_format = params.desired.map(|format| format.label());
    let label = format!(
        "{} Hz / {} ch / {}",
        selected.sample_rate, selected.channels, wire_format
    );

    unsafe {
        client.Initialize(
            AUDCLNT_SHAREMODE_EXCLUSIVE,
            0,
            1_000_000,
            0,
            &format.Format,
            None,
        )
    }
    .context("Could not initialize the WASAPI exclusive stream")?;

    let render_client: IAudioRenderClient =
        unsafe { client.GetService() }.context("Could not open the WASAPI render client")?;
    let buffer_size = unsafe { client.GetBufferSize() }? as usize;
    let block_align = (selected.channels * selected.container_bits / 8) as usize;
    let bit_perfect_active = params.mode == PlaybackOutputMode::BitPerfect;

    let status = Arc::new(Mutex::new(NativeOutputStatus {
        backend: NativeBackend::Wasapi,
        device_id: Some(device_id.clone()),
        requested_format,
        wire_format: Some(label),
        exclusive_requested: true,
        exclusive_reserved: true,
        stream_initialized: true,
        bit_perfect_active: false,
        error: None,
    }));

    let _ = ready_tx.send(Ok(ReadyOutput {
        status: status.clone(),
        config: OutputConfig {
            sample_rate: selected.sample_rate,
            channels: selected.channels,
            format: wire_format,
        },
        device_id: device_id.clone(),
    }));

    let mut renderer = PcmRenderer::new(
        params.audio_rx,
        selected.channels as usize,
        true,
        params.volume,
        params.playing.clone(),
        params.flush_epoch.clone(),
        params.visualizer,
    );
    let shared_state = params.shared_state;

    if let Err(error) = prime_and_start(
        &client,
        &render_client,
        buffer_size,
        block_align,
        wire_format,
        &mut renderer,
    ) {
        report_native_error(&status, &shared_state, &error.to_string());
        let _ = unsafe { client.Stop() };
        return Err(error);
    }

    update_status(&status, |status| {
        status.bit_perfect_active = bit_perfect_active;
    });

    let mut scratch = vec![0.0f32; 512 * selected.channels as usize];
    let mut bytes = vec![0u8; 512 * block_align];

    loop {
        if stop.load(Ordering::Relaxed) {
            break;
        }

        let padding = unsafe { client.GetCurrentPadding() }? as usize;
        if padding >= buffer_size {
            thread::sleep(Duration::from_millis(1));
            continue;
        }

        let frames = (buffer_size - padding).min(512);
        let needed = frames * selected.channels as usize;
        if scratch.len() < needed {
            scratch.resize(needed, 0.0);
        }
        if bytes.len() < frames * block_align {
            bytes.resize(frames * block_align, 0);
        }
        renderer.render(&mut scratch[..needed]);
        write_native_samples(
            &scratch[..needed],
            wire_format,
            &mut bytes[..frames * block_align],
        );

        let data = unsafe { render_client.GetBuffer(frames as u32) }?;
        unsafe {
            ptr::copy_nonoverlapping(bytes.as_ptr(), data, frames * block_align);
        }
        if let Err(error) = unsafe { render_client.ReleaseBuffer(frames as u32, 0) } {
            report_native_error(
                &status,
                &shared_state,
                &format!("WASAPI render error: {error}"),
            );
            break;
        }
    }

    let _ = unsafe { client.Stop() };
    Ok(())
}

fn prime_and_start(
    client: &IAudioClient,
    render_client: &IAudioRenderClient,
    buffer_size: usize,
    block_align: usize,
    format: WireFormat,
    renderer: &mut PcmRenderer,
) -> Result<()> {
    let samples = vec![0.0f32; buffer_size * block_align / bytes_per_sample(format)];
    let mut bytes = vec![0u8; buffer_size * block_align];
    renderer.render(&mut samples[..]);
    write_native_samples(&samples, format, &mut bytes);

    let data = unsafe { render_client.GetBuffer(buffer_size as u32)? };
    unsafe {
        ptr::copy_nonoverlapping(bytes.as_ptr(), data, bytes.len());
    }
    unsafe { render_client.ReleaseBuffer(buffer_size as u32, 0)? };
    unsafe { client.Start()? };
    Ok(())
}

fn bytes_per_sample(format: WireFormat) -> usize {
    match format {
        WireFormat::I16 => 2,
        WireFormat::I24 => 3,
        WireFormat::F32 | WireFormat::I24In32 | WireFormat::I32 => 4,
    }
}

fn build_candidates(desired: Option<SourceFormat>, strict: bool) -> Vec<Candidate> {
    let mut candidates = Vec::new();
    let Some(source) = desired else {
        candidates.push(Candidate {
            sample_rate: 48_000,
            channels: 2,
            valid_bits: 32,
            container_bits: 32,
            float: true,
            wire: WireFormat::F32,
        });
        return candidates;
    };

    let rates = if strict {
        vec![source.sample_rate]
    } else {
        vec![source.sample_rate, 48_000, 44_100]
    };
    let channels = if strict {
        vec![source.channels]
    } else {
        vec![source.channels, 2]
    };

    for rate in rates {
        for channel_count in channels.iter().copied() {
            match source.bits_per_sample {
                bits if bits <= 16 => {
                    candidates.push(integer_candidate(
                        rate,
                        channel_count,
                        16,
                        16,
                        WireFormat::I16,
                    ));
                    candidates.push(float_candidate(rate, channel_count, WireFormat::F32));
                }
                bits if bits <= 24 => {
                    candidates.push(integer_candidate(
                        rate,
                        channel_count,
                        24,
                        32,
                        WireFormat::I24In32,
                    ));
                    candidates.push(float_candidate(rate, channel_count, WireFormat::F32));
                    if !strict {
                        candidates.push(integer_candidate(
                            rate,
                            channel_count,
                            16,
                            16,
                            WireFormat::I16,
                        ));
                    }
                }
                _ => {
                    candidates.push(integer_candidate(
                        rate,
                        channel_count,
                        32,
                        32,
                        WireFormat::I32,
                    ));
                    if !strict {
                        candidates.push(float_candidate(rate, channel_count, WireFormat::F32));
                    }
                }
            }
        }
    }

    candidates
}

/// Standard WAVEFORMATEXTENSIBLE speaker masks. Unknown layouts leave the
/// mask unspecified so WASAPI can reject the format instead of guessing.
fn channel_mask(channels: u16) -> u32 {
    match channels {
        1 => 0x4,   // front center
        2 => 0x3,   // front left + front right
        3 => 0x7,   // front left + front right + front center
        4 => 0x33,  // front + back
        5 => 0x37,  // front + center + back
        6 => 0x3f,  // 5.1
        8 => 0x63f, // 7.1
        _ => 0,
    }
}

fn integer_candidate(
    sample_rate: u32,
    channels: u16,
    valid_bits: u16,
    container_bits: u16,
    wire: WireFormat,
) -> Candidate {
    Candidate {
        sample_rate,
        channels,
        valid_bits,
        container_bits,
        float: false,
        wire,
    }
}

fn float_candidate(sample_rate: u32, channels: u16, wire: WireFormat) -> Candidate {
    Candidate {
        sample_rate,
        channels,
        valid_bits: 32,
        container_bits: 32,
        float: true,
        wire,
    }
}

fn wave_format(candidate: Candidate) -> windows::Win32::Media::Audio::WAVEFORMATEXTENSIBLE {
    let block_align = candidate.channels * candidate.container_bits / 8;
    let mut format = windows::Win32::Media::Audio::WAVEFORMATEXTENSIBLE::default();
    format.Format.wFormatTag = WAVE_FORMAT_EXTENSIBLE as u16;
    format.Format.nChannels = candidate.channels;
    format.Format.nSamplesPerSec = candidate.sample_rate;
    format.Format.nAvgBytesPerSec = candidate.sample_rate * block_align as u32;
    format.Format.nBlockAlign = block_align;
    format.Format.wBitsPerSample = candidate.container_bits;
    format.Format.cbSize = 22;
    // SAFETY: `Samples` is a union of 16-bit fields; writing the valid-bits
    // variant initializes the bytes that WASAPI reads for this format.
    unsafe { format.Samples.wValidBitsPerSample = candidate.valid_bits };
    format.dwChannelMask = channel_mask(candidate.channels);
    format.SubFormat = if candidate.float {
        KSDATAFORMAT_SUBTYPE_IEEE_FLOAT
    } else {
        KSDATAFORMAT_SUBTYPE_PCM
    };
    format
}

fn select_device(id: Option<&str>) -> Result<IMMDevice> {
    let enumerator: IMMDeviceEnumerator = unsafe {
        windows::Win32::System::Com::CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
    }
    .context("Could not create the WASAPI device enumerator")?;

    if let Some(id) = id {
        let collection: IMMDeviceCollection =
            unsafe { enumerator.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE) }?;
        let count = unsafe { collection.GetCount() }?;
        for index in 0..count {
            let device = unsafe { collection.Item(index) }?;
            if device_id_label(&device)?.eq_ignore_ascii_case(id)
                || endpoint_id(&device)?.eq_ignore_ascii_case(id)
            {
                return Ok(device);
            }
        }
        bail!("WASAPI output device not found: {id}");
    }

    unsafe { enumerator.GetDefaultAudioEndpoint(eRender, eMultimedia) }
        .context("No default WASAPI render device found")
}

fn endpoint_id(device: &IMMDevice) -> Result<String> {
    let wide = unsafe { device.GetId() }?;
    let ptr = wide.0;
    if ptr.is_null() {
        bail!("WASAPI returned an empty endpoint id");
    }
    let mut len = 0usize;
    while unsafe { *ptr.add(len) } != 0 {
        len += 1;
    }
    Ok(String::from_utf16_lossy(unsafe {
        slice::from_raw_parts(ptr, len)
    }))
}

fn device_id_label(device: &IMMDevice) -> Result<String> {
    let endpoint = endpoint_id(device)?;
    let property_store: IPropertyStore = unsafe { device.OpenPropertyStore(STGM_READ) }
        .context("Could not open the WASAPI device property store")?;
    let value = unsafe { property_store.GetValue(&PKEY_Device_FriendlyName) }?;
    // SAFETY: the discriminating `vt` field is read before the matching
    // `pwszVal` union arm, as required by PROPVARIANT.
    let raw = unsafe { &value.Anonymous.Anonymous };
    if raw.vt != VT_LPWSTR {
        return Ok(endpoint);
    }
    let ptr = unsafe { raw.Anonymous.pwszVal.0 };
    if ptr.is_null() {
        return Ok(endpoint);
    }
    let mut len = 0usize;
    while unsafe { *ptr.add(len) } != 0 {
        len += 1;
    }
    Ok(String::from_utf16_lossy(unsafe {
        slice::from_raw_parts(ptr, len)
    }))
}
