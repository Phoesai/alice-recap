import { describe, expect, it } from "vitest";
import { availableArtifactLabels, rendererLabel } from "../lib/job-artifacts";

describe("completion artifact attribution", () => {
  it("lists only artifacts that actually exist and never assumes DONE means MP4", () => {
    expect(availableArtifactLabels({
      hasVideo: false,
      hasAudio: false,
      hasSrt: true,
      hasThumb: false,
      hasPostKit: true,
      hasScript: true,
    })).toEqual(["SRT", "Script TXT", "PostKit"]);
  });

  it("includes narration and split parts when available, and names the renderer", () => {
    expect(availableArtifactLabels({
      hasVideo: true,
      hasAudio: true,
      hasSrt: false,
      hasThumb: false,
      hasPostKit: false,
      splitPartCount: 2,
    })).toEqual(["MP4", "Narration WAV", "2 split part(s)"]);
    expect(rendererLabel("ffmpeg-server", "server")).toBe("Renderer: ffmpeg-server");
    expect(rendererLabel(null, null)).toBeNull();
  });
});
