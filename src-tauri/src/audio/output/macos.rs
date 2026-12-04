//! CoreAudio HAL hog-mode output. CPAL still supplies the IO proc after this
//! module has taken and verified device ownership for the process.

use std::ffi::c_void;
use std::mem::{size_of, MaybeUninit};
use std::ptr;

use anyhow::{anyhow, bail, Context, Result};
use cpal::traits::DeviceTrait;
use core_foundation_sys::base::CFIndex;
use core_foundation_sys::string::{CFStringGetCString, CFStringRef};
use coreaudio_sys as ca;

use crate::audio::state::PlaybackOutputMode;
use super::{
    build_cpal_stream_for_format, select_cpal_config, select_cpal_device, update_status,
    NativeBackend, NativeOutputStatus, OutputHandle, OutputParams, OutputSink, PcmRenderer,
    SharedOutput, WireFormat,
};
use std::sync::Arc;

const K_CFSTRING_ENCODING_UTF8: u32 = 0x0800_0100;

pub(super) fn open(params: OutputParams) -> Result<OutputHandle> {
    let requested_format = params.desired.map(|format| format.label());
    let strict = params.strict_format && params.mode == PlaybackOutputMode::BitPerfect;
    let device = select_cpal_device(params.device_id.as_deref())?;
    let device_id = device
        .name()
        .context("Could not read output device name")?;

    let selected = select_cpal_config(&device, params.desired, strict)?;

    // Hog mode must be acquired before the stream/IO proc is created.
    let audio_device = core_audio_device_id(Some(&device_id))?;
    let hog = HogGuard::acquire(audio_device)?;

    // CPAL's stream format is not necessarily the hardware's physical format.
    // Read the physical format while hog mode is held so the status cannot
    // claim bit-perfect delivery through a hidden HAL conversion.
    let physical = physical_format(audio_device)?;
    if strict {
        let source = params.desired.ok_or_else(|| {
            anyhow!("Bit-perfect playback requires the source format to be known")
        })?;
        verify_physical_format(&physical, source)?;
    }

    let renderer = PcmRenderer::new(
        params.audio_rx,
        selected.channels as usize,
        true,
        params.volume,
        params.playing.clone(),
        params.flush_epoch.clone(),
        params.visualizer,
    );
    let stream = match build_cpal_stream_for_format(
        &device,
        &selected.config,
        selected.sample_format,
        renderer,
    ) {
        Ok(stream) => stream,
        Err(error) => {
            drop(hog);
            return Err(error);
        }
    };

    if let Err(error) = hog.verify() {
        drop(stream);
        return Err(error.context(
            "CoreAudio lost hog mode before the output stream could start",
        ));
    }

    let format = asbd_wire_format(&physical)?;
    let wire_format = format!(
        "{} Hz / {} ch / {}",
        physical.mSampleRate as u32, physical.mChannelsPerFrame, format,
    );
    let status = Arc::new(std::sync::Mutex::new(NativeOutputStatus {
        backend: NativeBackend::CoreAudio,
        device_id: Some(device_id.clone()),
        requested_format,
        wire_format: Some(wire_format),
        exclusive_requested: true,
        exclusive_reserved: true,
        stream_initialized: true,
        bit_perfect_active: params.mode == PlaybackOutputMode::BitPerfect,
        error: None,
    }));

    let release_status = status.clone();
    let mut hog = hog;
    let release: Box<dyn FnOnce() + Send> = Box::new(move || {
        if let Err(error) = hog.release() {
            update_status(&release_status, |status| {
                status.error = Some(format!("Could not release CoreAudio hog mode: {error}"));
            });
        }
    });

    Ok(OutputHandle {
        sink: OutputSink::Shared(SharedOutput {
            stream: Some(stream),
            release_ownership: Some(release),
        }),
        status,
        // The decoder must match the stream CPAL actually opened. In
        // bit-perfect mode this equals the physical format (verified above);
        // the processed path may negotiate a virtual multichannel stream.
        config: super::OutputConfig {
            sample_rate: selected.config.sample_rate.0,
            channels: selected.channels,
            format,
        },
        device_id,
    })
}

fn physical_format(device: ca::AudioDeviceID) -> Result<ca::AudioStreamBasicDescription> {
    let streams: Vec<ca::AudioStreamID> = get_property_vec(
        device,
        ca::kAudioDevicePropertyStreams,
        ca::kAudioDevicePropertyScopeOutput,
    )?;
    let stream = streams.first().ok_or_else(|| {
        anyhow!("CoreAudio output device {} has no output stream", device)
    })?;
    get_property::<ca::AudioStreamBasicDescription>(
        *stream,
        ca::kAudioStreamPropertyPhysicalFormat,
        ca::kAudioObjectPropertyScopeGlobal,
    )
}

fn asbd_wire_format(format: &ca::AudioStreamBasicDescription) -> Result<WireFormat> {
    if format.mFormatID != ca::kAudioFormatLinearPCM {
        bail!(
            "CoreAudio physical format is not linear PCM (format id {})",
            format.mFormatID
        );
    }

    let flags = format.mFormatFlags;
    if flags & ca::kAudioFormatFlagIsFloat != 0 {
        if format.mBitsPerChannel == 32 {
            return Ok(WireFormat::F32);
        }
        bail!(
            "Unsupported CoreAudio float physical format: {}-bit",
            format.mBitsPerChannel
        );
    }

    if flags & ca::kAudioFormatFlagIsSignedInteger == 0 {
        bail!("CoreAudio physical format is not signed PCM");
    }

    let bytes_per_sample = format.mBytesPerFrame / format.mChannelsPerFrame.max(1);
    match (format.mBitsPerChannel, bytes_per_sample) {
        (16, _) => Ok(WireFormat::I16),
        (24, 3) => Ok(WireFormat::I24),
        (24, 4) => Ok(WireFormat::I24In32),
        (32, _) => Ok(WireFormat::I32),
        (bits, bytes) => bail!(
            "Unsupported CoreAudio integer physical format: {bits}-bit in {bytes} bytes"
        ),
    }
}

fn verify_physical_format(
    physical: &ca::AudioStreamBasicDescription,
    source: super::SourceFormat,
) -> Result<()> {
    if (physical.mSampleRate - source.sample_rate as f64).abs() > 0.5 {
        bail!(
            "Bit-perfect playback needs {} Hz, but the CoreAudio hardware physical format is {} Hz",
            source.sample_rate,
            physical.mSampleRate
        );
    }
    if physical.mChannelsPerFrame != source.channels as u32 {
        bail!(
            "Bit-perfect playback needs {} channels, but the CoreAudio hardware physical format has {}",
            source.channels,
            physical.mChannelsPerFrame
        );
    }

    let wire = asbd_wire_format(physical)?;
    let lossless = match wire {
        WireFormat::I16 => source.bits_per_sample <= 16,
        WireFormat::F32 | WireFormat::I24 | WireFormat::I24In32 => source.bits_per_sample <= 24,
        WireFormat::I32 => source.bits_per_sample <= 32,
    };
    if !lossless {
        bail!(
            "Bit-perfect playback needs a lossless {}-bit wire format, but CoreAudio hardware uses {}",
            source.bits_per_sample,
            wire
        );
    }

    Ok(())
}

struct HogGuard {
    device: ca::AudioDeviceID,
    pid: i32,
    released: bool,
}

impl HogGuard {
    fn acquire(device: ca::AudioDeviceID) -> Result<Self> {
        let pid = std::process::id() as i32;
        let address = ca::AudioObjectPropertyAddress {
            mSelector: ca::kAudioDevicePropertyHogMode,
            mScope: ca::kAudioObjectPropertyScopeGlobal,
            mElement: ca::kAudioObjectPropertyElementMain,
        };
        let status = unsafe {
            ca::AudioObjectSetPropertyData(
                device,
                &address,
                0,
                ptr::null(),
                size_of::<i32>() as u32,
                &pid as *const i32 as *const c_void,
            )
        };
        if status != ca::kAudioHardwareNoError as i32 {
            return Err(anyhow!(
                "CoreAudio refused hog mode on output device {} (OSStatus {})",
                device,
                status
            ));
        }

        let guard = Self {
            device,
            pid,
            released: false,
        };
        guard.verify()?;
        Ok(guard)
    }

    fn verify(&self) -> Result<()> {
        let owner: i32 = get_property(
            self.device,
            ca::kAudioDevicePropertyHogMode,
            ca::kAudioObjectPropertyScopeGlobal,
        )?;
        if owner != self.pid {
            bail!(
                "CoreAudio hog mode is owned by pid {} instead of TAstra ({})",
                owner,
                self.pid
            );
        }
        Ok(())
    }

    fn release(&mut self) -> Result<()> {
        if self.released {
            return Ok(());
        }
        let address = ca::AudioObjectPropertyAddress {
            mSelector: ca::kAudioDevicePropertyHogMode,
            mScope: ca::kAudioObjectPropertyScopeGlobal,
            mElement: ca::kAudioObjectPropertyElementMain,
        };
        let no_owner: i32 = -1;
        let status = unsafe {
            ca::AudioObjectSetPropertyData(
                self.device,
                &address,
                0,
                ptr::null(),
                size_of::<i32>() as u32,
                &no_owner as *const i32 as *const c_void,
            )
        };
        self.released = true;
        if status != ca::kAudioHardwareNoError as i32 {
            bail!("Could not release CoreAudio hog mode (OSStatus {status})");
        }
        Ok(())
    }
}

impl Drop for HogGuard {
    fn drop(&mut self) {
        let _ = self.release();
    }
}

unsafe impl Send for HogGuard {}

fn core_audio_device_id(name: Option<&str>) -> Result<ca::AudioDeviceID> {
    let default_id: ca::AudioDeviceID = get_property(
        ca::kAudioObjectSystemObject,
        ca::kAudioHardwarePropertyDefaultOutputDevice,
        ca::kAudioObjectPropertyScopeGlobal,
    )?;

    let Some(name) = name else {
        return Ok(default_id);
    };

    let devices: Vec<ca::AudioDeviceID> = get_property_vec(
        ca::kAudioObjectSystemObject,
        ca::kAudioHardwarePropertyDevices,
        ca::kAudioObjectPropertyScopeGlobal,
    )?;
    for device in devices {
        if device_name(device)
            .map(|device_name| device_name == name)
            .unwrap_or(false)
        {
            return Ok(device);
        }
    }

    Ok(default_id)
}

fn device_name(device: ca::AudioDeviceID) -> Result<String> {
    let name: CFStringRef = get_property(
        device,
        ca::kAudioDevicePropertyDeviceNameCFString,
        ca::kAudioObjectPropertyScopeGlobal,
    )?;
    if name.is_null() {
        bail!("CoreAudio returned an empty device name");
    }

    let mut buffer = [0i8; 512];
    let ok = unsafe {
        CFStringGetCString(
            name,
            buffer.as_mut_ptr(),
            buffer.len() as CFIndex,
            K_CFSTRING_ENCODING_UTF8,
        )
    };
    if ok == 0 {
        bail!("Could not convert the CoreAudio device name to UTF-8");
    }
    let bytes = unsafe { std::slice::from_raw_parts(buffer.as_ptr() as *const u8, buffer.len()) };
    let len = bytes.iter().position(|byte| *byte == 0).unwrap_or(bytes.len());
    Ok(String::from_utf8_lossy(&bytes[..len]).into_owned())
}

fn get_property<T>(object: ca::AudioObjectID, selector: u32, scope: u32) -> Result<T> {
    let address = ca::AudioObjectPropertyAddress {
        mSelector: selector,
        mScope: scope,
        mElement: ca::kAudioObjectPropertyElementMain,
    };
    let mut size = size_of::<T>() as u32;
    let mut value = MaybeUninit::<T>::uninit();
    let status = unsafe {
        ca::AudioObjectGetPropertyData(
            object,
            &address,
            0,
            ptr::null(),
            &mut size,
            value.as_mut_ptr() as *mut c_void,
        )
    };
    if status != ca::kAudioHardwareNoError as i32 {
        bail!("CoreAudio property {selector} read failed (OSStatus {status})");
    }
    if size as usize != size_of::<T>() {
        bail!(
            "CoreAudio property {selector} returned {} bytes, expected {}",
            size,
            size_of::<T>()
        );
    }
    Ok(unsafe { value.assume_init() })
}

fn get_property_vec<T>(object: ca::AudioObjectID, selector: u32, scope: u32) -> Result<Vec<T>> {
    let address = ca::AudioObjectPropertyAddress {
        mSelector: selector,
        mScope: scope,
        mElement: ca::kAudioObjectPropertyElementMain,
    };
    let mut size = 0u32;
    let status = unsafe {
        ca::AudioObjectGetPropertyDataSize(
            object,
            &address,
            0,
            ptr::null(),
            &mut size,
        )
    };
    if status != ca::kAudioHardwareNoError as i32 {
        bail!("CoreAudio property {selector} size read failed (OSStatus {status})");
    }
    if size == 0 || size as usize % size_of::<T>() != 0 {
        bail!("CoreAudio property {selector} returned an invalid size: {size}");
    }

    let count = size as usize / size_of::<T>();
    let mut values = Vec::<T>::with_capacity(count);
    let status = unsafe {
        ca::AudioObjectGetPropertyData(
            object,
            &address,
            0,
            ptr::null(),
            &mut size,
            values.as_mut_ptr() as *mut c_void,
        )
    };
    if status != ca::kAudioHardwareNoError as i32 {
        bail!("CoreAudio property {selector} read failed (OSStatus {status})");
    }
    unsafe { values.set_len(count) };
    Ok(values)
}
