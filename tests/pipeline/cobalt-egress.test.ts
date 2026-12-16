import { describe, expect, it } from "vitest";
import { isSafeCobaltHttpsUrl } from "../../packages/pipeline/src/media";

describe("Cobalt egress URL policy", () => {
  it("accepts only credential-free HTTPS public endpoints", () => {
    expect(isSafeCobaltHttpsUrl("https://cobalt.example/api/")).toBe(true);
    expect(isSafeCobaltHttpsUrl("https://cdn.example/video.mp4?token=abc")).toBe(true);

    for (const url of [
      "http://cobalt.example/api",
      "file:///etc/passwd",
      "https://user:secret@cobalt.example/api",
      "https://localhost/api",
      "https://127.0.0.1/api",
      "https://169.254.169.254/latest/meta-data/",
      "https://168.63.129.16/metadata",
      "https://[fd00::1]/api",
      "https://[2001:db8::1]/api",
      "not-a-url",
    ]) {
      expect(isSafeCobaltHttpsUrl(url), url).toBe(false);
    }
  });
});
