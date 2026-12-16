import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as corePkg from "@alice/core";
import { readAndSplitSrtFile, rewriteSplitSrtFile } from "../../packages/pipeline/src/subtitle-split-fs";

describe("@alice/pipeline subtitle-split-fs", () => {
  it("keeps node:fs SRT helpers out of @alice/core barrel and splits SRT files safely on disk", async () => {
    expect("readAndSplitSrtFile" in corePkg).toBe(false);
    expect("rewriteSplitSrtFile" in corePkg).toBe(false);

    const dir = await mkdtemp(path.join(os.tmpdir(), "alice-subsplit-"));
    try {
      const srtPath = path.join(dir, "sample.srt");
      const rawSrt = [
        "1",
        "00:00:01,000 --> 00:00:06,000",
        "ကျွန်တော်တို့ရဲ့ စနစ်တစ်ခုလုံးဟာ နှစ်ပေါင်းများစွာ ကြာအောင် ပျက်စီးနေခဲ့တာကို စုံစမ်းတွေ့ရှိခဲ့ပါတယ်။",
        "",
      ].join("\n");
      await writeFile(srtPath, rawSrt, "utf8");

      const preview = await readAndSplitSrtFile(srtPath);
      expect(preview).toContain("00:00:01,000 -->");

      const result = await rewriteSplitSrtFile(srtPath);
      expect(result.backupWritten).toBe(true);
      expect(result.cueCount).toBeGreaterThanOrEqual(2);
      const orig = await readFile(`${srtPath}.orig`, "utf8");
      expect(orig).toBe(rawSrt);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
