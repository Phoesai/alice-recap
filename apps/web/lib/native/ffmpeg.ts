export type NativeFFmpegProbeResult = {
  durationSeconds: number;
  format?: string;
  bitrate?: string;
  size?: string;
};

export type NativeFFmpegRenderOptions = {
  jobId: string;
  inputPath: string;
  outputPath: string;
  filterComplex?: string;
  audioPath?: string;
  preferHardwareEncoder?: boolean;
  durationSeconds?: number;
};

export type NativeFFmpegRenderResult = {
  jobId: string;
  outputPath: string;
  bytes: number;
  durationSeconds: number;
  engine: "native-android";
  encoder: "h264_mediacodec" | "libx264";
};

export type NativeFFmpegProgressEvent = {
  jobId: string;
  pct: number;
  detail: string;
};

export type AliceFFmpegPluginInterface = {
  probe: (options: { target: string }) => Promise<NativeFFmpegProbeResult>;
  render: (options: NativeFFmpegRenderOptions) => Promise<NativeFFmpegRenderResult>;
  cancel: (options?: { jobId?: string }) => Promise<{ cancelled: boolean }>;
  listBundledFonts: () => Promise<{ fonts: string[] }>;
  addListener?: (
    eventName: "renderProgress",
    listenerFunc: (event: NativeFFmpegProgressEvent) => void,
  ) => Promise<{ remove: () => Promise<void> }>;
};

type WindowWithAliceFFmpeg = Window & {
  Capacitor?: {
    isNativePlatform?: () => boolean;
    getPlatform?: () => string;
    Plugins?: {
      AliceFFmpeg?: AliceFFmpegPluginInterface;
    };
  };
};

export function getAliceFFmpegPlugin(): AliceFFmpegPluginInterface | null {
  if (typeof window === "undefined") return null;
  return (window as WindowWithAliceFFmpeg).Capacitor?.Plugins?.AliceFFmpeg ?? null;
}

export function isNativeFFmpegAvailable(): boolean {
  return getAliceFFmpegPlugin() !== null;
}

export async function probeMediaNative(target: string): Promise<NativeFFmpegProbeResult> {
  const plugin = getAliceFFmpegPlugin();
  if (!plugin) throw new Error("AliceFFmpeg native plugin is not available");
  return plugin.probe({ target });
}

export async function renderMediaNative(
  options: NativeFFmpegRenderOptions,
): Promise<NativeFFmpegRenderResult> {
  const plugin = getAliceFFmpegPlugin();
  if (!plugin) throw new Error("AliceFFmpeg native plugin is not available");
  return plugin.render(options);
}

export async function cancelNativeRender(jobId?: string): Promise<boolean> {
  const plugin = getAliceFFmpegPlugin();
  if (!plugin) return false;
  const res = await plugin.cancel(jobId ? { jobId } : undefined);
  return res.cancelled;
}

export async function listBundledMyanmarFontsNative(): Promise<string[]> {
  const plugin = getAliceFFmpegPlugin();
  if (!plugin) return [];
  const res = await plugin.listBundledFonts();
  return res.fonts;
}
