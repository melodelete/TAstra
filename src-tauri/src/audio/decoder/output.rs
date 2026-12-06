use super::*;

/// List available output devices
pub fn list_output_devices() -> Result<Vec<OutputDevice>> {
    let host = cpal::default_host();
    let devices = host.output_devices()?;
    let default_device = host.default_output_device();
    let default_name = default_device.as_ref().and_then(|d| d.name().ok());

    let mut result = Vec::new();
    for device in devices {
        let name = device.name().unwrap_or_else(|_| "Unknown".to_string());
        let is_default = default_name.as_ref() == Some(&name);

        let mut sample_rates = Vec::new();
        let mut max_channels = 0;
        if let Ok(configs) = device.supported_output_configs() {
            for config in configs {
                max_channels = max_channels.max(config.channels());
                let min_rate = config.min_sample_rate().0;
                let max_rate = config.max_sample_rate().0;
                sample_rates.extend(min_rate..=max_rate);
            }
        }
        sample_rates.sort();
        sample_rates.dedup();

        result.push(OutputDevice {
            id: name.clone(),
            name,
            is_default,
            sample_rates,
            max_channels,
        });
    }

    Ok(result)
}
