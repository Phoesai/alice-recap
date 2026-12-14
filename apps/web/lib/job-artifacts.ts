export type JobArtifactAvailability = {
  hasVideo: boolean;
  hasAudio: boolean;
  hasSrt: boolean;
  hasThumb: boolean;
  hasPostKit: boolean;
  hasScript?: boolean;
  splitPartCount?: number;
};

export function availableArtifactLabels(artifacts: JobArtifactAvailability): string[] {
  return [
    artifacts.hasVideo ? "MP4" : null,
    artifacts.hasAudio ? "Narration WAV" : null,
    artifacts.hasSrt ? "SRT" : null,
    artifacts.hasScript ? "Script TXT" : null,
    artifacts.hasThumb ? "Thumbnail" : null,
    artifacts.hasPostKit ? "PostKit" : null,
    artifacts.splitPartCount ? `${artifacts.splitPartCount} split part(s)` : null,
  ].filter((label): label is string => Boolean(label));
}

export function rendererLabel(engine?: string | null, renderPath?: string | null): string | null {
  return engine || renderPath ? `Renderer: ${engine ?? renderPath}` : null;
}
