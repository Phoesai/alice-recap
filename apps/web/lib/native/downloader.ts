export type ShareIntentPayload = {
  url: string | null;
  rawText: string | null;
};

export type AliceShareIntentPluginInterface = {
  getInitialShare: () => Promise<ShareIntentPayload>;
  addListener?: (
    eventName: "shareReceived",
    listenerFunc: (event: ShareIntentPayload) => void,
  ) => Promise<{ remove: () => Promise<void> }>;
};

export type DownloadEngine = "stream-relay" | "ytdlp-android";

export type TtsFallbackMode = "edge-strict" | "edge-then-gemini";

export type DownloadRequest = {
  url: string;
  engine?: DownloadEngine;
  relayBaseUrl?: string;
};

type WindowWithShareIntent = Window & {
  Capacitor?: {
    Plugins?: {
      AliceShareIntent?: AliceShareIntentPluginInterface;
    };
  };
};

export function getAliceShareIntentPlugin(): AliceShareIntentPluginInterface | null {
  if (typeof window === "undefined") return null;
  return (window as WindowWithShareIntent).Capacitor?.Plugins?.AliceShareIntent ?? null;
}

export async function consumeInitialShareIntent(): Promise<ShareIntentPayload | null> {
  const plugin = getAliceShareIntentPlugin();
  if (!plugin) return null;
  const payload = await plugin.getInitialShare();
  if (!payload?.url && !payload?.rawText) return null;
  return payload;
}

/**
 * Resolves the recommended downloader flags for on-device yt-dlp (com.yausername.youtubedl_android)
 * matching Sub Studio's verified YtDlpBridge configuration.
 */
export function buildYtDlpArgs(url: string): string[] {
  const lower = url.toLowerCase();
  const args = [
    "--no-playlist",
    "--no-check-certificates",
    "-S",
    "vcodec:h264,acodec:aac",
    "--merge-output-format",
    "mp4",
    "--remux-video",
    "mp4",
    "--continue",
    "--retries",
    "4",
    "--fragment-retries",
    "4",
    "--retry-sleep",
    "1",
    "--socket-timeout",
    "30",
    "--newline",
  ];

  // Rednote / XHS links require explicit Accept-Language header
  if (lower.includes("xhslink.com") || lower.includes("rednote.com")) {
    args.push(
      "--add-header",
      "Accept-Language:en-US,en;q=0.9,zh-CN;q=0.8",
    );
  }

  return args;
}

/**
 * Executes TTS synthesis with selectable policy:
 * - "edge-strict": fail immediately if Edge TTS fails
 * - "edge-then-gemini": automatically fall back to Gemini TTS on Edge error
 */
export async function synthesizeWithFallbackPolicy<T>(opts: {
  mode: TtsFallbackMode;
  edgeSynthesize: () => Promise<T>;
  geminiSynthesize: () => Promise<T>;
}): Promise<{ result: T; provider: "edge" | "gemini"; fellBack: boolean }> {
  try {
    const result = await opts.edgeSynthesize();
    return { result, provider: "edge", fellBack: false };
  } catch (err) {
    if (opts.mode === "edge-strict") {
      throw err;
    }
    const result = await opts.geminiSynthesize();
    return { result, provider: "gemini", fellBack: true };
  }
}
