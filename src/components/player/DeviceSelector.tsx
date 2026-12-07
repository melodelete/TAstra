"use client";

import { useEffect } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Headphones,
  Speaker,
  Usb,
  Bluetooth,
  Check,
  Zap,
  Settings,
  ChevronRight,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useAudioStore } from "@/stores/useAudioStore";
import { useAudioControls } from "@/hooks/useAudioEvents";
import type { AudioDevice } from "@/types/audio";

interface DeviceSelectorProps {
  className?: string;
  variant?: "dropdown" | "list" | "card";
  showSampleRates?: boolean;
}

export function DeviceSelector({
  className,
  variant = "dropdown",
  showSampleRates = true,
}: DeviceSelectorProps) {
  const { devices, selectedDeviceId } = useAudioStore();
  const { loadDevices, changeDevice } = useAudioControls();

  useEffect(() => {
    loadDevices();
  }, [loadDevices]);

  const getDeviceIcon = (device: AudioDevice) => {
    const name = device.name.toLowerCase();
    if (name.includes("bluetooth") || name.includes("bt"))
      return <Bluetooth size={16} />;
    if (name.includes("usb") || name.includes("dac")) return <Usb size={16} />;
    if (name.includes("speaker") || name.includes("built-in"))
      return <Speaker size={16} />;
    return <Headphones size={16} />;
  };

  const getDeviceType = (device: AudioDevice) => {
    const name = device.name.toLowerCase();
    if (name.includes("bluetooth") || name.includes("bt")) return "Bluetooth";
    if (name.includes("usb") || name.includes("dac")) return "USB DAC";
    if (name.includes("hdmi") || name.includes("display")) return "HDMI";
    if (name.includes("speaker") || name.includes("built-in"))
      return "Built-in";
    return "Headphones";
  };

  if (variant === "dropdown") {
    return (
      <div className={cn("device-selector-dropdown relative", className)}>
        <button
          className="flex items-center gap-2 px-3 py-2 bg-background border border-border rounded-lg hover:bg-accent transition-colors"
          onClick={() => loadDevices()}
        >
          <Headphones size={16} />
          <span className="text-sm font-medium truncate max-w-[200px]">
            {devices.find((d) => d.id === selectedDeviceId)?.name ||
              "Select output device"}
          </span>
          <ChevronRight size={14} className="text-muted-foreground" />
        </button>

        <AnimatePresence>
          <motion.div
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="absolute top-full left-0 right-0 mt-1 bg-background border border-border rounded-lg shadow-lg overflow-hidden z-50 p-1"
          >
            {devices.map((device) => (
              <button
                key={device.id}
                className={cn(
                  "w-full px-3 py-2.5 text-left rounded transition-colors flex items-center gap-3",
                  selectedDeviceId === device.id
                    ? "bg-primary/10 text-primary"
                    : "hover:bg-accent",
                )}
                onClick={() => changeDevice(device.id)}
              >
                <div
                  className={cn(
                    "p-1.5 rounded",
                    selectedDeviceId === device.id
                      ? "bg-primary/20"
                      : "bg-muted",
                  )}
                >
                  {getDeviceIcon(device)}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-medium truncate">{device.name}</span>
                    {device.isDefault && (
                      <span className="px-1.5 py-0.5 text-[10px] font-mono bg-muted text-muted-foreground rounded">
                        Default
                      </span>
                    )}
                    {selectedDeviceId === device.id && (
                      <Check size={14} className="text-primary" />
                    )}
                  </div>
                  {showSampleRates && (
                    <div className="flex items-center gap-1 text-xs text-muted-foreground mt-0.5">
                      <span className="font-mono">{device.maxChannels}ch</span>
                      <span>•</span>
                      {device.sampleRates.slice(-4).map((sr) => (
                        <span
                          key={sr}
                          className="px-1 py-0.5 bg-muted rounded text-[10px] font-mono"
                        >
                          {sr / 1000}k
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </button>
            ))}

            {devices.length === 0 && (
              <div className="px-3 py-4 text-center text-muted-foreground text-sm">
                No audio devices found
              </div>
            )}
          </motion.div>
        </AnimatePresence>
      </div>
    );
  }

  if (variant === "list") {
    return (
      <div className={cn("device-selector-list space-y-2", className)}>
        <div className="flex items-center justify-between mb-2">
          <h3 className="font-medium">Audio Output</h3>
          <button
            className="text-sm text-primary hover:underline flex items-center gap-1"
            onClick={loadDevices}
          >
            <Settings size={14} />
            Refresh
          </button>
        </div>

        {devices.map((device) => (
          <motion.button
            key={device.id}
            initial={{ opacity: 0, x: -20 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ delay: devices.indexOf(device) * 0.05 }}
            className={cn(
              "w-full p-4 rounded-xl border transition-all",
              selectedDeviceId === device.id
                ? "bg-primary/5 border-primary/30 shadow-lg shadow-primary/10"
                : "bg-muted/30 border-border hover:bg-accent",
            )}
            onClick={() => changeDevice(device.id)}
          >
            <div className="flex items-center gap-4">
              <div
                className={cn(
                  "p-3 rounded-xl flex-shrink-0",
                  selectedDeviceId === device.id ? "bg-primary/20" : "bg-muted",
                )}
              >
                {getDeviceIcon(device)}
              </div>

              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-medium truncate">{device.name}</span>
                  <span
                    className={cn(
                      "px-2 py-0.5 text-[10px] font-mono rounded",
                      selectedDeviceId === device.id
                        ? "bg-primary/20 text-primary"
                        : "bg-muted text-muted-foreground",
                    )}
                  >
                    {getDeviceType(device)}
                  </span>
                  {device.isDefault && (
                    <span className="px-2 py-0.5 text-[10px] font-mono bg-blue-500/20 text-blue-400 rounded">
                      Default
                    </span>
                  )}
                </div>

                {showSampleRates && (
                  <div className="flex items-center gap-2 text-sm text-muted-foreground mt-1">
                    <span className="font-mono">
                      {device.maxChannels} channels
                    </span>
                    <span>•</span>
                    <span>
                      {device.sampleRates[0] / 1000}kHz –{" "}
                      {device.sampleRates[device.sampleRates.length - 1] / 1000}
                      kHz
                    </span>
                    {device.sampleRates.some((sr) => sr >= 96000) && (
                      <Zap
                        size={12}
                        className="text-amber-400"
                        aria-label="High-res capable"
                      />
                    )}
                  </div>
                )}
              </div>

              {selectedDeviceId === device.id && (
                <Check size={20} className="text-primary" />
              )}
            </div>
          </motion.button>
        ))}

        {devices.length === 0 && (
          <div className="text-center py-8 text-muted-foreground">
            <Headphones size={32} className="mx-auto mb-2 opacity-50" />
            <p>No audio output devices found</p>
            <button
              className="mt-2 text-primary hover:underline text-sm"
              onClick={loadDevices}
            >
              Refresh devices
            </button>
          </div>
        )}
      </div>
    );
  }

  // Card variant
  return (
    <div className={cn("device-selector-grid grid gap-3", className)}>
      {devices.map((device) => (
        <motion.button
          key={device.id}
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ delay: devices.indexOf(device) * 0.05 }}
          className={cn(
            "p-4 rounded-xl border transition-all relative overflow-hidden",
            selectedDeviceId === device.id
              ? "bg-primary/5 border-primary/30 shadow-lg shadow-primary/10"
              : "bg-muted/30 border-border hover:bg-accent",
          )}
          onClick={() => changeDevice(device.id)}
        >
          {selectedDeviceId === device.id && (
            <div className="absolute inset-0 bg-gradient-to-br from-primary/10 to-transparent" />
          )}

          <div className="relative flex flex-col items-center text-center gap-3">
            <div
              className={cn(
                "p-4 rounded-2xl",
                selectedDeviceId === device.id ? "bg-primary/20" : "bg-muted",
              )}
            >
              {getDeviceIcon(device)}
            </div>

            <div>
              <h4 className="font-medium truncate max-w-[160px]">
                {device.name}
              </h4>
              <span
                className={cn(
                  "px-2 py-0.5 text-[10px] font-mono rounded",
                  selectedDeviceId === device.id
                    ? "bg-primary/20 text-primary"
                    : "bg-muted text-muted-foreground",
                )}
              >
                {getDeviceType(device)}
              </span>
            </div>

            {showSampleRates && (
              <div className="flex flex-wrap justify-center gap-1 text-[10px] font-mono text-muted-foreground">
                {device.sampleRates.slice(-3).map((sr) => (
                  <span
                    key={sr}
                    className="px-1.5 py-0.5 bg-background/50 rounded"
                  >
                    {sr / 1000}k
                  </span>
                ))}
              </div>
            )}

            {selectedDeviceId === device.id && (
              <div className="absolute top-2 right-2">
                <Check size={16} className="text-primary" />
              </div>
            )}

            {device.isDefault && (
              <div className="absolute bottom-2 left-1/2 -translate-x-1/2">
                <span className="px-1.5 py-0.5 text-[10px] font-mono bg-blue-500/20 text-blue-400 rounded">
                  Default
                </span>
              </div>
            )}
          </div>
        </motion.button>
      ))}

      {devices.length === 0 && (
        <div className="col-span-full text-center py-12 text-muted-foreground border-2 border-dashed border-border rounded-xl">
          <Headphones size={48} className="mx-auto mb-3 opacity-30" />
          <p className="font-medium">No audio devices detected</p>
          <p className="text-sm mt-1">Connect a device and click refresh</p>
          <button
            className="mt-3 px-4 py-2 bg-primary text-primary-foreground rounded-lg hover:opacity-90"
            onClick={loadDevices}
          >
            Refresh Devices
          </button>
        </div>
      )}
    </div>
  );
}

/* Device Settings Page Component */
export function DeviceSettingsPage() {
  const { devices, selectedDeviceId } = useAudioStore();
  const { loadDevices } = useAudioControls();

  useEffect(() => {
    loadDevices();
  }, [loadDevices]);

  return (
    <div className="device-settings-page space-y-8">
      <div>
        <h1 className="text-3xl font-bold">Audio Output Devices</h1>
        <p className="text-muted-foreground mt-1">
          Select your playback device and configure sample rate settings
        </p>
      </div>

      <DeviceSelector variant="list" showSampleRates={true} />

      {/* Sample Rate Info */}
      {selectedDeviceId && (
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="bg-muted/30 border border-border rounded-xl p-6"
        >
          <h3 className="font-semibold mb-4 flex items-center gap-2">
            <Zap size={20} />
            Device Capabilities
          </h3>
          <p className="text-muted-foreground mb-4">
            TAstra reports the sample rates and channel count supported by the
            selected device.
          </p>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <InfoCard
              title="Current Device"
              value={
                devices.find((d) => d.id === selectedDeviceId)?.name || "None"
              }
            />
            <InfoCard
              title="Max Sample Rate"
              value={
                devices.find((d) => d.id === selectedDeviceId)?.sampleRates
                  .length
                  ? `${Math.max(...devices.find((d) => d.id === selectedDeviceId)!.sampleRates) / 1000}kHz`
                  : "Unknown"
              }
            />
            <InfoCard
              title="Channels"
              value={
                devices.find((d) => d.id === selectedDeviceId)?.maxChannels || 0
              }
              suffix="ch"
            />
          </div>
        </motion.div>
      )}
    </div>
  );
}

interface InfoCardProps {
  title: string;
  value: string | number;
  suffix?: string;
}

function InfoCard({ title, value, suffix }: InfoCardProps) {
  return (
    <div className="bg-background/50 rounded-lg p-4 border border-border">
      <p className="text-sm text-muted-foreground">{title}</p>
      <p className="text-2xl font-mono font-bold mt-1">
        {value}
        {suffix && (
          <span className="text-lg font-normal text-muted-foreground ml-1">
            {suffix}
          </span>
        )}
      </p>
    </div>
  );
}
