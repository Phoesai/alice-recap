export type LocalPickedVideo = {
  path: string;
  name: string;
  sizeBytes: number;
  durationSeconds: number;
  width: number;
  height: number;
};

export type MediaStoreSaveResult = {
  uri: string;
  displayName: string;
  relativePath: string;
};

export type ShareExportResult = {
  sharedUri: string;
};

export type AliceDocumentsPluginInterface = {
  pickLocalVideo: () => Promise<LocalPickedVideo>;
  saveToMediaStore: (options: {
    sourcePath: string;
    displayName?: string;
    mimeType?: string;
  }) => Promise<MediaStoreSaveResult>;
  shareExport: (options: {
    sourcePath: string;
    mimeType?: string;
    title?: string;
  }) => Promise<ShareExportResult>;
  getCacheSize: () => Promise<{ bytes: number }>;
  clearCache: () => Promise<{ freedBytes: number }>;
};

type WindowWithAliceDocuments = Window & {
  Capacitor?: {
    isNativePlatform?: () => boolean;
    getPlatform?: () => string;
    Plugins?: {
      AliceDocuments?: AliceDocumentsPluginInterface;
    };
  };
};

export function getAliceDocumentsPlugin(): AliceDocumentsPluginInterface | null {
  if (typeof window === "undefined") return null;
  return (window as WindowWithAliceDocuments).Capacitor?.Plugins?.AliceDocuments ?? null;
}

export function isLocalDocumentsBridgeAvailable(): boolean {
  return getAliceDocumentsPlugin() !== null;
}

export async function pickLocalVideoNative(): Promise<LocalPickedVideo> {
  const plugin = getAliceDocumentsPlugin();
  if (!plugin) throw new Error("AliceDocuments native plugin is not available");
  return plugin.pickLocalVideo();
}

export async function saveExportToMediaStore(options: {
  sourcePath: string;
  displayName?: string;
  mimeType?: string;
}): Promise<MediaStoreSaveResult> {
  const plugin = getAliceDocumentsPlugin();
  if (!plugin) throw new Error("AliceDocuments native plugin is not available");
  return plugin.saveToMediaStore(options);
}

export async function shareExportNative(options: {
  sourcePath: string;
  mimeType?: string;
  title?: string;
}): Promise<ShareExportResult> {
  const plugin = getAliceFFmpegSafe();
  if (!plugin) throw new Error("AliceDocuments native plugin is not available");
  return plugin.shareExport(options);
}

function getAliceFFmpegSafe(): AliceDocumentsPluginInterface | null {
  return getAliceDocumentsPlugin();
}

export async function getNativeCacheSizeBytes(): Promise<number> {
  const plugin = getAliceDocumentsPlugin();
  if (!plugin) return 0;
  const res = await plugin.getCacheSize();
  return res.bytes;
}

export async function clearNativeCache(): Promise<number> {
  const plugin = getAliceDocumentsPlugin();
  if (!plugin) return 0;
  const res = await plugin.clearCache();
  return res.freedBytes;
}
