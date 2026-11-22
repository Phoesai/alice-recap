"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { type Locale } from "@alice/core/i18n";
import { dictionary } from "@/lib/i18n";
import { IconCheck, IconFilm, IconScissors, IconSparkles } from "./Icons";

type SplitPart = {
  index: number;
  startSec: number;
  endSec: number;
  url: string;
  sizeBytes: number;
  filename: string;
};

function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

function pickSupportedMime(): { mime: string; ext: string } {
  if (typeof MediaRecorder === "undefined") {
    return { mime: "video/webm", ext: "webm" };
  }
  const candidates = [
    { mime: "video/mp4;codecs=avc1.42E01E,mp4a.40.2", ext: "mp4" },
    { mime: "video/mp4", ext: "mp4" },
    { mime: "video/webm;codecs=vp9,opus", ext: "webm" },
    { mime: "video/webm;codecs=vp8,opus", ext: "webm" },
    { mime: "video/webm", ext: "webm" },
  ];
  for (const c of candidates) {
    if (MediaRecorder.isTypeSupported(c.mime)) return c;
  }
  return { mime: "", ext: "webm" };
}

export function VideoSplitter({ locale }: { locale: Locale }) {
  const t = dictionary(locale);
  const [file, setFile] = useState<File | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [durationSec, setDurationSec] = useState<number>(0);
  const [partSec, setPartSec] = useState<number>(60);
  const [partBadge, setPartBadge] = useState(true);
  const [verticalFrame, setVerticalFrame] = useState(false);

  const [running, setRunning] = useState(false);
  const [statusText, setStatusText] = useState("");
  const [progressPct, setProgressPct] = useState(0);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [parts, setParts] = useState<SplitPart[]>([]);

  const cancelRef = useRef(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    return () => {
      if (videoUrl) URL.revokeObjectURL(videoUrl);
    };
  }, [videoUrl]);

  useEffect(() => {
    return () => {
      for (const p of parts) URL.revokeObjectURL(p.url);
    };
  }, [parts]);

  const plannedParts = useMemo(() => {
    if (!durationSec || durationSec <= 0) return [];
    const len = Math.max(10, Math.min(600, partSec || 60));
    const out: Array<{ index: number; startSec: number; endSec: number }> = [];
    let cursor = 0;
    let idx = 1;
    while (cursor < durationSec - 0.25 && idx <= 60) {
      const end = Math.min(durationSec, cursor + len);
      out.push({ index: idx, startSec: cursor, endSec: end });
      cursor = end;
      idx += 1;
    }
    return out;
  }, [durationSec, partSec]);

  function handleSelectFile(f: File | null) {
    if (!f) return;
    setErrorText(null);
    setParts((prev) => {
      prev.forEach((p) => URL.revokeObjectURL(p.url));
      return [];
    });
    if (videoUrl) URL.revokeObjectURL(videoUrl);
    const url = URL.createObjectURL(f);
    setFile(f);
    setVideoUrl(url);
    setDurationSec(0);
  }

  async function handleStartSplit() {
    if (!file || !videoUrl || plannedParts.length === 0) return;
    if (typeof MediaRecorder === "undefined") {
      setErrorText("Browser MediaRecorder is unavailable on this device.");
      return;
    }

    cancelRef.current = false;
    setRunning(true);
    setErrorText(null);
    setProgressPct(0);
    setParts((prev) => {
      prev.forEach((p) => URL.revokeObjectURL(p.url));
      return [];
    });

    const { mime, ext } = pickSupportedMime();
    const baseName = file.name.replace(/\.[^.]+$/, "") || "video";

    const workVideo = document.createElement("video");
    workVideo.src = videoUrl;
    workVideo.playsInline = true;
    workVideo.crossOrigin = "anonymous";
    workVideo.muted = false;

    try {
      await new Promise<void>((resolve, reject) => {
        workVideo.onloadedmetadata = () => resolve();
        workVideo.onerror = () => reject(new Error("Could not decode video file"));
      });

      const srcW = workVideo.videoWidth || 1280;
      const srcH = workVideo.videoHeight || 720;
      const canvas = document.createElement("canvas");
      if (verticalFrame) {
        canvas.width = 720;
        canvas.height = 1280;
      } else {
        const scale = Math.min(1, 1280 / Math.max(srcW, srcH));
        canvas.width = Math.max(2, Math.round((srcW * scale) / 2) * 2);
        canvas.height = Math.max(2, Math.round((srcH * scale) / 2) * 2);
      }

      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas 2D unavailable");

      let audioCtx: AudioContext | null = null;
      let dest: MediaStreamAudioDestinationNode | null = null;
      try {
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        audioCtx = new AudioCtx();
        const source = audioCtx.createMediaElementSource(workVideo);
        dest = audioCtx.createMediaStreamDestination();
        source.connect(dest);
      } catch {
        // Fallback: video-only stream if browser blocks audio routing
      }

      const totalParts = plannedParts.length;
      const results: SplitPart[] = [];

      for (let i = 0; i < totalParts; i += 1) {
        if (cancelRef.current) break;
        const plan = plannedParts[i]!;
        setStatusText(
          locale === "my"
            ? `အပိုင်း (${plan.index} / ${totalParts}) ဖြတ်တောက်နေသည် — ${formatClock(plan.startSec)} မှ ${formatClock(plan.endSec)}`
            : `Recording Part ${plan.index} / ${totalParts} (${formatClock(plan.startSec)} - ${formatClock(plan.endSec)})`,
        );

        workVideo.currentTime = plan.startSec;
        await new Promise<void>((resolve) => {
          workVideo.onseeked = () => resolve();
        });

        const canvasStream = canvas.captureStream(30);
        const tracks: MediaStreamTrack[] = [...canvasStream.getVideoTracks()];
        if (dest) {
          for (const at of dest.stream.getAudioTracks()) tracks.push(at);
        }
        const combinedStream = new MediaStream(tracks);
        const recorder = new MediaRecorder(
          combinedStream,
          mime ? { mimeType: mime, videoBitsPerSecond: 2_600_000 } : { videoBitsPerSecond: 2_600_000 },
        );
        const chunks: BlobPart[] = [];
        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) chunks.push(ev.data);
        };

        const stopped = new Promise<void>((resolve) => {
          recorder.onstop = () => resolve();
        });

        let rafId = 0;
        const drawFrame = () => {
          if (verticalFrame) {
            ctx.fillStyle = "#09090d";
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.save();
            ctx.filter = "blur(24px) brightness(0.45)";
            ctx.drawImage(workVideo, 0, 0, canvas.width, canvas.height);
            ctx.restore();

            const clipW = canvas.width;
            const clipH = Math.round(clipW * (srcH / srcW));
            const clipY = Math.round((canvas.height - clipH) / 2);
            ctx.drawImage(workVideo, 0, clipY, clipW, clipH);
          } else {
            ctx.drawImage(workVideo, 0, 0, canvas.width, canvas.height);
          }

          if (partBadge) {
            ctx.save();
            ctx.fillStyle = "rgba(0, 0, 0, 0.68)";
            ctx.fillRect(24, 24, 150, 42);
            ctx.fillStyle = "#fde047";
            ctx.font = "bold 20px sans-serif";
            ctx.textBaseline = "middle";
            ctx.fillText(`Part ${plan.index}`, 44, 46);
            ctx.restore();
          }

          const segDur = Math.max(0.1, plan.endSec - plan.startSec);
          const partRatio = Math.min(1, Math.max(0, (workVideo.currentTime - plan.startSec) / segDur));
          setProgressPct(Math.round(((i + partRatio) / totalParts) * 100));

          if (!cancelRef.current && !workVideo.paused && workVideo.currentTime < plan.endSec) {
            rafId = requestAnimationFrame(drawFrame);
          }
        };

        if (audioCtx && audioCtx.state === "suspended") {
          await audioCtx.resume();
        }
        recorder.start(250);
        await workVideo.play();
        rafId = requestAnimationFrame(drawFrame);

        await new Promise<void>((resolve) => {
          const tick = setInterval(() => {
            if (cancelRef.current || workVideo.ended || workVideo.currentTime >= plan.endSec) {
              clearInterval(tick);
              resolve();
            }
          }, 100);
        });

        cancelAnimationFrame(rafId);
        workVideo.pause();
        if (recorder.state !== "inactive") recorder.stop();
        await stopped;

        if (cancelRef.current) break;
        const blob = new Blob(chunks, { type: mime || "video/webm" });
        const partUrl = URL.createObjectURL(blob);
        const entry: SplitPart = {
          index: plan.index,
          startSec: plan.startSec,
          endSec: plan.endSec,
          url: partUrl,
          sizeBytes: blob.size,
          filename: `${baseName}-part-${String(plan.index).padStart(2, "0")}.${ext}`,
        };
        results.push(entry);
        setParts([...results]);
      }

      if (audioCtx) {
        await audioCtx.close().catch(() => undefined);
      }

      if (!cancelRef.current) {
        setProgressPct(100);
        setStatusText(
          locale === "my"
            ? `ပြီးဆုံးပါပြီ — အပိုင်း ${results.length} ခု ဒေါင်းလုဒ်ရယူနိုင်ပါပြီ`
            : `Done — ${results.length} ready-to-post parts generated locally!`,
        );
      }
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : "Split failed");
    } finally {
      workVideo.pause();
      setRunning(false);
    }
  }

  return (
    <div className="space-y-6">
      <section className="studio-card space-y-5 p-6 sm:p-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/35 bg-emerald-500/15 px-3 py-1 text-[11px] font-semibold text-emerald-200">
              <IconCheck className="h-3.5 w-3.5" />
              {t["splitter.zeroUploadBadge"]}
            </span>
            <h1 className="text-2xl font-bold tracking-tight text-white">{t["splitter.title"]}</h1>
            <p className="max-w-2xl text-sm text-white/65">{t["splitter.subtitle"]}</p>
          </div>
          <a href="/studio" className="studio-btn-secondary !text-xs">
            <IconSparkles className="h-3.5 w-3.5 text-rose-400" />
            <span>{t["nav.studio"]}</span>
          </a>
        </div>

        <div className="grid gap-5 lg:grid-cols-[1.2fr_1fr]">
          <div className="space-y-4">
            <label className="block cursor-pointer rounded-2xl border border-dashed border-white/20 bg-black/35 p-5 text-center transition hover:border-rose-500/50">
              <IconFilm className="mx-auto h-7 w-7 text-rose-400" />
              <p className="mt-2 text-sm font-medium text-white">
                {file ? file.name : t["splitter.selectFile"]}
              </p>
              <p className="mt-1 text-xs text-white/50">
                MP4 / MOV / MKV / WebM · 100% browser processing (0 credits)
              </p>
              <input
                type="file"
                accept="video/*"
                disabled={running}
                onChange={(e) => handleSelectFile(e.target.files?.[0] ?? null)}
                className="sr-only"
              />
            </label>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5 text-xs">
                <span className="font-medium text-white/70">{t["splitter.partSeconds"]}</span>
                <div className="flex flex-wrap gap-1.5">
                  {[60, 90, 120, 180].map((sec) => (
                    <button
                      key={sec}
                      type="button"
                      disabled={running}
                      onClick={() => setPartSec(sec)}
                      className={`rounded-lg border px-2.5 py-1.5 font-medium transition ${
                        partSec === sec
                          ? "border-rose-500 bg-rose-500/20 text-white"
                          : "border-white/10 bg-black/35 text-white/65 hover:border-white/25"
                      }`}
                    >
                      {sec === 60 ? "60s Reels" : `${sec}s`}
                    </button>
                  ))}
                  <input
                    type="number"
                    min={10}
                    max={600}
                    disabled={running}
                    value={partSec}
                    onChange={(e) => setPartSec(Math.max(10, Math.min(600, Number(e.target.value) || 60)))}
                    className="studio-input !w-20 !py-1"
                  />
                </div>
              </div>

              <div className="space-y-2 pt-1 text-xs">
                <label className="flex items-center gap-2 text-white/85">
                  <input
                    type="checkbox"
                    checked={verticalFrame}
                    disabled={running}
                    onChange={(e) => setVerticalFrame(e.target.checked)}
                    className="h-4 w-4 accent-rose-500"
                  />
                  <span>9:16 Blur Frame (FB Reels / TikTok)</span>
                </label>
                <label className="flex items-center gap-2 text-white/85">
                  <input
                    type="checkbox"
                    checked={partBadge}
                    disabled={running}
                    onChange={(e) => setPartBadge(e.target.checked)}
                    className="h-4 w-4 accent-rose-500"
                  />
                  <span>Overlay &ldquo;Part 1, Part 2...&rdquo; badge</span>
                </label>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {!running ? (
                <button
                  type="button"
                  disabled={!file || plannedParts.length === 0}
                  onClick={() => void handleStartSplit()}
                  className="studio-btn-primary"
                >
                  <IconScissors className="h-4 w-4" />
                  <span>
                    {t["splitter.startSplit"]} ({plannedParts.length} {t["splitter.partsCount"]})
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    cancelRef.current = true;
                  }}
                  className="studio-btn-secondary border-rose-500/40 text-rose-200"
                >
                  {t["common.cancel"]}
                </button>
              )}
              {durationSec > 0 ? (
                <span className="text-xs text-white/60">
                  Duration: <strong className="text-white">{formatClock(durationSec)}</strong>
                </span>
              ) : null}
            </div>

            {running || statusText ? (
              <div className="studio-subcard space-y-2 p-3.5 text-xs">
                <div className="flex items-center justify-between text-white/80">
                  <span>{statusText}</span>
                  <span className="tabular-nums font-semibold">{progressPct}%</span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
                  <div
                    className="h-full bg-gradient-to-r from-rose-500 to-amber-400 transition-all"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              </div>
            ) : null}

            {errorText ? <p className="text-xs text-rose-300">{errorText}</p> : null}
          </div>

          <div className="studio-subcard flex flex-col justify-between p-4">
            <div className="aspect-video w-full overflow-hidden rounded-xl border border-white/10 bg-black">
              {videoUrl ? (
                <video
                  ref={videoRef}
                  src={videoUrl}
                  controls
                  onLoadedMetadata={(e) => setDurationSec(e.currentTarget.duration || 0)}
                  className="h-full w-full object-contain"
                />
              ) : (
                <div className="flex h-full items-center justify-center text-xs text-white/40">
                  Select a local video to preview & split
                </div>
              )}
            </div>
            <p className="mt-2 text-[11px] text-white/50">
              {t["splitter.browserNote"]}
            </p>
          </div>
        </div>
      </section>

      {parts.length > 0 ? (
        <section className="studio-card space-y-3 p-6">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-white/70">
            Generated Parts ({parts.length})
          </h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {parts.map((part) => (
              <div key={part.index} className="studio-subcard space-y-2.5 p-3.5 text-xs">
                <div className="flex items-center justify-between">
                  <strong className="text-white">Part {part.index}</strong>
                  <span className="text-white/55">
                    {formatClock(part.startSec)} – {formatClock(part.endSec)}
                  </span>
                </div>
                <video src={part.url} controls className="aspect-video w-full rounded-lg bg-black" />
                <a
                  href={part.url}
                  download={part.filename}
                  className="studio-btn-primary !w-full !py-1.5 !text-xs"
                >
                  Download Part {part.index} ({(part.sizeBytes / (1024 * 1024)).toFixed(1)} MB)
                </a>
              </div>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
