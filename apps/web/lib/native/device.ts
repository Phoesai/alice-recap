export type NativeDeviceInfo = {
  deviceId: string;
  platform: "android";
  model: string;
  sdkInt: number;
};

export type AliceDevicePluginInterface = {
  getDeviceInfo: () => Promise<NativeDeviceInfo>;
};

type WindowWithAliceDevice = Window & {
  Capacitor?: {
    Plugins?: {
      AliceDevice?: AliceDevicePluginInterface;
    };
  };
};

export const MAX_LICENSE_DEVICES = 2;

export function getAliceDevicePlugin(): AliceDevicePluginInterface | null {
  if (typeof window === "undefined") return null;
  return (window as WindowWithAliceDevice).Capacitor?.Plugins?.AliceDevice ?? null;
}

export async function getNativeDeviceInfo(): Promise<NativeDeviceInfo | null> {
  const plugin = getAliceDevicePlugin();
  if (!plugin) return null;
  return plugin.getDeviceInfo();
}

/**
 * Pure helper validating whether a device ID can be activated under the
 * 2-Device Lock policy (PASS_30D / LIFETIME).
 */
export function evaluateDeviceLock(opts: {
  registeredDeviceIds: string[];
  currentDeviceId: string;
  maxDevices?: number;
}): { allowed: boolean; alreadyRegistered: boolean; reason: "OK" | "ALREADY_REGISTERED" | "DEVICE_LIMIT_REACHED" } {
  const max = opts.maxDevices ?? MAX_LICENSE_DEVICES;
  if (opts.registeredDeviceIds.includes(opts.currentDeviceId)) {
    return { allowed: true, alreadyRegistered: true, reason: "ALREADY_REGISTERED" };
  }
  if (opts.registeredDeviceIds.length < max) {
    return { allowed: true, alreadyRegistered: false, reason: "OK" };
  }
  return { allowed: false, alreadyRegistered: false, reason: "DEVICE_LIMIT_REACHED" };
}
