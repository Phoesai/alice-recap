"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { type Locale } from "@alice/core/i18n";
import { dictionary, translate } from "@/lib/i18n";
import { IconCheck, IconFilm, IconScissors, IconSparkles } from "./Icons";

type SplitPart = {
  index: number;
  startSec: number;
  endSec: number;
  url: string;
  sizeBytes: number;
  filename: string;
};

const SEGMENT_COLORS = [
  "bg-[var(--alice-primary)]/15 border-[var(--alice-primary)]/40",
  "bg-[var(--alice-accent)]/20 border-[var(--alice-accent)]/55",
  "bg-[var(--alice-primary)]/15 border-[var(--alice-primary)]/40",
  "bg-[var(--alice-primary)]/15 border-[var(--alice-primary)]/40",
  "bg-[var(--alice-primary)]/15 border-[var(--alice-primary)]/40",
  "bg-indigo-500/75 border-indigo-300/60",
];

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
  const [currentTimeSec, setCurrentTimeSec] = useState<number>(0);

  const [splitMode, setSplitMode] = useState<"auto" | "cuts">("auto");
  const [partMinutes, setPartMinutes] = useState<number>(1);
  const [cutPoints, setCutPoints] = useState<number[]>([]);

  const [partBadge, setPartBadge] = useState(true);
  const [verticalFrame, setVerticalFrame] = useState(false);

  const [running, setRunning] = useState(false);
  const [statusText, setStatusText] = useState("");
  const [progressPct, setProgressPct] = useState(0);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [audioWarning, setAudioWarning] = useState<string | null>(null);
  const [outputFormat, setOutputFormat] = useState("WebM");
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
    if (splitMode === "cuts") {
      const sorted = [...cutPoints]
        .filter((c) => c > 1 && c < durationSec - 1)
        .sort((a, b) => a - b);
      const unique: number[] = [];
      for (const c of sorted) {
        if (unique.length === 0 || c - unique[unique.length - 1]! >= 1.5) {
          unique.push(c);
        }
      }
      const boundaries = [0, ...unique, durationSec];
      const out: Array<{ index: number; startSec: number; endSec: number }> = [];
      for (let i = 0; i < boundaries.length - 1; i += 1) {
        out.push({
          index: i + 1,
          startSec: boundaries[i]!,
          endSec: boundaries[i + 1]!,
        });
      }
      return out;
    }

    const lenSec = Math.max(15, Math.min(1800, Math.round((partMinutes || 1) * 60)));
    const out: Array<{ index: number; startSec: number; endSec: number }> = [];
    let cursor = 0;
    let idx = 1;
    while (cursor < durationSec - 0.25 && idx <= 60) {
      const end = Math.min(durationSec, cursor + lenSec);
      out.push({ index: idx, startSec: cursor, endSec: end });
      cursor = end;
      idx += 1;
    }
    return out;
  }, [cutPoints, durationSec, partMinutes, splitMode]);

  const activePart = useMemo(() => {
    return (
      plannedParts.find(
        (p) => currentTimeSec >= p.startSec && currentTimeSec < p.endSec,
      ) ?? plannedParts[0] ?? null
    );
  }, [currentTimeSec, plannedParts]);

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
    setCurrentTimeSec(0);
    setCutPoints([]);
  }

  function addCutAtTime(sec: number) {
    if (!durationSec || durationSec < 4) return;
    const clamped = Math.round(Math.max(1, Math.min(durationSec - 1, sec)));
    setCutPoints((prev) => {
      if (prev.some((c) => Math.abs(c - clamped) < 2)) return prev;
      return [...prev, clamped].sort((a, b) => a - b);
    });
    setSplitMode("cuts");
  }

  function removeCutAt(sec: number) {
    setCutPoints((prev) => prev.filter((c) => c !== sec));
  }

  function seekPreviewTo(sec: number) {
    if (!videoRef.current) return;
    videoRef.current.currentTime = Math.max(0, Math.min(durationSec || sec, sec));
    setCurrentTimeSec(videoRef.current.currentTime);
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
    setAudioWarning(null);
    setProgressPct(0);
    setParts((prev) => {
      prev.forEach((p) => URL.revokeObjectURL(p.url));
      return [];
    });

    const { mime, ext } = pickSupportedMime();
    setOutputFormat(ext.toUpperCase());
    const omittedParts = durationSec > 0 && plannedParts.length === 60 && plannedParts[59]!.endSec < durationSec - 0.25;
    if (omittedParts) {
      setAudioWarning("This video exceeds the 60-part cap. The remaining duration will not be included in the split output.");
    }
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
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        audioCtx = new AudioCtx();
        const source = audioCtx.createMediaElementSource(workVideo);
        dest = audioCtx.createMediaStreamDestination();
        source.connect(dest);
      } catch {
        setAudioWarning("Audio capture could not be initialized. These parts will contain video only.");
        try { await audioCtx?.close(); } catch { /* best effort */ }
        audioCtx = null;
        dest = null;
      }

      const totalParts = plannedParts.length;
      const results: SplitPart[] = [];

      for (let i = 0; i < totalParts; i += 1) {
        if (cancelRef.current) break;
        const plan = plannedParts[i]!;
        setStatusText(
          locale === "my"
            ? `အပိုင်း (${i + 1} / ${totalParts}) ဖြတ်တောက်နေသည် — ${formatClock(plan.startSec)} မှ ${formatClock(plan.endSec)}`
            : `Recording Part ${i + 1} / ${totalParts} (${formatClock(plan.startSec)} - ${formatClock(plan.endSec)})`,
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
          mime
            ? { mimeType: mime, videoBitsPerSecond: 2_600_000 }
            : { videoBitsPerSecond: 2_600_000 },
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
    <div className="space-y-6 overflow-x-hidden">
      <section className="studio-card space-y-5 p-4 sm:p-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-3 py-1 text-[11px] font-semibold text-[var(--alice-link)]">
              <IconCheck className="h-3.5 w-3.5" />
              {t["splitter.zeroUploadBadge"]}
            </span>
            <h1 className="text-2xl font-bold tracking-tight text-brand-foreground">{t["splitter.title"]}</h1>
            <p className="max-w-2xl text-sm text-brand-muted">{t["splitter.subtitle"]}</p>
          </div>
          <a href="/studio" className="studio-btn-secondary !text-xs">
            <IconSparkles className="h-3.5 w-3.5 text-[var(--alice-link)]" />
            <span>{t["nav.studio"]}</span>
          </a>
        </div>

        <div className="grid min-w-0 items-start gap-6 lg:grid-cols-[1.05fr_1.15fr]">
          {/* Controls Column */}
          <div className="min-w-0 space-y-4">
            <label className="block cursor-pointer rounded-2xl border border-dashed border-white/20 bg-black/35 p-5 text-center transition hover:border-[var(--alice-primary)]/40">
              <IconFilm className="mx-auto h-7 w-7 text-[var(--alice-link)]" />
              <p className="mt-2 truncate text-sm font-medium text-brand-foreground">
                {file ? file.name : t["splitter.selectFile"]}
              </p>
              <p className="mt-1 text-xs text-brand-muted">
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

            {/* Split Mode Switcher: Auto Minutes vs Custom Cut Markers */}
            <div className="studio-subcard space-y-3 p-3.5">
              <div className="inline-flex rounded-xl border border-white/10 bg-black/40 p-1 text-xs">
                <button
                  type="button"
                  disabled={running}
                  onClick={() => setSplitMode("auto")}
                  className={`rounded-lg px-3 py-1.5 font-medium transition ${
                    splitMode === "auto" ? "bg-[var(--alice-primary)]/15 text-brand-foreground" : "text-brand-muted hover:text-brand-foreground"
                  }`}
                >
                  {t["splitter.modeAutoMin"]}
                </button>
                <button
                  type="button"
                  disabled={running}
                  onClick={() => setSplitMode("cuts")}
                  className={`rounded-lg px-3 py-1.5 font-medium transition ${
                    splitMode === "cuts" ? "bg-[var(--alice-primary)]/15 text-brand-foreground" : "text-brand-muted hover:text-brand-foreground"
                  }`}
                >
                  {t["splitter.modeCustomCuts"]}
                </button>
              </div>

              {splitMode === "auto" ? (
                <div className="space-y-2 text-xs">
                  <div className="flex items-center justify-between text-brand-muted">
                    <span className="font-medium">{t["splitter.partMinutes"]}</span>
                    <span className="font-mono text-brand-muted">
                      = {Math.round(partMinutes * 60)}s / part
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {[1, 1.5, 2, 3, 5].map((min) => (
                      <button
                        key={min}
                        type="button"
                        disabled={running}
                        onClick={() => setPartMinutes(min)}
                        className={`rounded-lg border px-2.5 py-1.5 font-medium transition ${
                          partMinutes === min
                            ? "border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 text-brand-foreground"
                            : "border-white/10 bg-black/35 text-brand-muted hover:border-white/25"
                        }`}
                      >
                        {min === 1 ? "1 min (Reels)" : `${min} min`}
                      </button>
                    ))}
                    <input
                      type="number"
                      min={0.25}
                      max={30}
                      step={0.25}
                      disabled={running}
                      value={partMinutes}
                      onChange={(e) =>
                        setPartMinutes(
                          Math.max(0.25, Math.min(30, Number(e.target.value) || 1)),
                        )
                      }
                      className="studio-input !w-20 !py-1"
                    />
                  </div>
                </div>
              ) : (
                <div className="space-y-2.5 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={running || !durationSec}
                      onClick={() => addCutAtTime(currentTimeSec)}
                      className="studio-btn-primary !px-3 !py-1.5 !text-xs"
                    >
                      <IconScissors className="h-3.5 w-3.5" />
                      <span>
                        {t["splitter.addCutHere"]} ({formatClock(currentTimeSec)})
                      </span>
                    </button>
                    {cutPoints.length > 0 ? (
                      <button
                        type="button"
                        disabled={running}
                        onClick={() => setCutPoints([])}
                        className="rounded-lg border border-white/15 px-2.5 py-1.5 text-brand-muted hover:text-brand-foreground"
                      >
                        {t["splitter.clearCuts"]}
                      </button>
                    ) : null}
                  </div>
                  <p className="text-[var(--alice-link)]">
                    {translate(locale, "splitter.cutsSummary", {
                      cuts: cutPoints.length,
                      parts: plannedParts.length,
                    })}
                  </p>
                  {cutPoints.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {cutPoints.map((c, idx) => (
                        <span
                          key={c}
                          className="inline-flex items-center gap-1.5 rounded-full border border-[var(--alice-primary)]/40 bg-[var(--alice-primary)]/15 px-2.5 py-1 text-[11px] text-[var(--alice-link)]"
                        >
                          <button type="button" onClick={() => seekPreviewTo(c)}>
                            ✂ Cut #{idx + 1} · {formatClock(c)}
                          </button>
                          <button
                            type="button"
                            onClick={() => removeCutAt(c)}
                            className="text-[var(--alice-link)] hover:text-brand-foreground"
                            aria-label="Remove cut"
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>
              )}

              <div className="space-y-2 border-t border-white/10 pt-2.5 text-xs">
                <label className="flex items-center gap-2 text-brand-muted">
                  <input
                    type="checkbox"
                    checked={verticalFrame}
                    disabled={running}
                    onChange={(e) => setVerticalFrame(e.target.checked)}
                    className="h-4 w-4 accent-rose-500"
                  />
                  <span>9:16 Blur Frame (FB Reels / TikTok)</span>
                </label>
                <label className="flex items-center gap-2 text-brand-muted">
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
                  className="studio-btn-secondary border-[var(--alice-primary)]/40 text-[var(--alice-link)]"
                >
                  {t["common.cancel"]}
                </button>
              )}
              {durationSec > 0 ? (
                <span className="text-xs text-brand-muted">
                  Duration: <strong className="text-brand-foreground">{formatClock(durationSec)}</strong>
                </span>
              ) : null}
            </div>

            {running || statusText ? (
              <div className="studio-subcard space-y-2 p-3.5 text-xs">
                <div className="flex items-center justify-between gap-2 text-brand-muted">
                  <span className="min-w-0 truncate">{statusText}</span>
                  <span className="shrink-0 tabular-nums font-semibold">{progressPct}%</span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
                  <div
                    className="h-full bg-gradient-to-r from-rose-500 to-amber-400 transition-all"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              </div>
            ) : null}

            {errorText ? <p role="alert" className="text-xs text-[var(--alice-link)]">{errorText}</p> : null}
            {audioWarning ? <p role="status" className="text-xs text-amber-200">{audioWarning}</p> : null}
          </div>

          {/* Interactive Editor Mockup + Visual Cut Timeline Column */}
          <div className="studio-subcard flex min-w-0 flex-col space-y-3.5 overflow-hidden p-4">
            <div className="flex items-center justify-between text-xs text-brand-muted">
              <span className="font-medium text-brand-muted">
                {verticalFrame ? "Editor Mockup · 9:16 Blur" : "Editor Preview & Timeline"}
              </span>
              {activePart ? (
                <span className="shrink-0 rounded bg-[var(--alice-accent)]/20 px-2 py-0.5 font-mono text-[11px] text-[var(--alice-link)]">
                  Part {activePart.index} · {formatClock(activePart.startSec)}–
                  {formatClock(activePart.endSec)}
                </span>
              ) : null}
            </div>

            <div className="flex justify-center rounded-xl border border-white/10 bg-black p-2">
              {videoUrl ? (
                <div
                  className={`relative overflow-hidden rounded-xl bg-black ${
                    verticalFrame ? "aspect-[9/16] w-full max-w-[235px]" : "aspect-video w-full"
                  }`}
                >
                  {verticalFrame ? (
                    <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-slate-900 via-rose-950/35 to-slate-900" />
                  ) : null}
                  <video
                    ref={videoRef}
                    src={videoUrl}
                    controls
                    onLoadedMetadata={(e) => setDurationSec(e.currentTarget.duration || 0)}
                    onTimeUpdate={(e) => setCurrentTimeSec(e.currentTarget.currentTime || 0)}
                    className={`relative z-10 h-full w-full object-contain ${
                      verticalFrame ? "my-auto" : ""
                    }`}
                  />
                  {partBadge && activePart ? (
                    <div className="pointer-events-none absolute left-2.5 top-2.5 z-20 rounded bg-black/75 px-2 py-0.5 text-xs font-bold text-yellow-300">
                      Part {activePart.index}
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className="flex aspect-video w-full items-center justify-center text-xs text-brand-muted">
                  Select a local video to preview, mark cuts & split
                </div>
              )}
            </div>

            {/* Visual Timeline Track showing output parts & cut lines (mobile scrollable) */}
            {durationSec > 0 && plannedParts.length > 0 ? (
              <div className="min-w-0 space-y-2">
                <div className="flex items-center justify-between text-[11px] text-brand-muted">
                  <span>
                    Timeline ({plannedParts.length} {t["splitter.partsCount"]})
                  </span>
                  <span>{formatClock(currentTimeSec)} / {formatClock(durationSec)}</span>
                </div>
                <div className="max-w-full overflow-x-auto pb-1">
                  <div
                    onClick={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                      const target = pct * durationSec;
                      seekPreviewTo(target);
                      if (splitMode === "cuts") {
                        addCutAtTime(target);
                      }
                    }}
                    title={
                      splitMode === "cuts"
                        ? "Click timeline to add a cut marker"
                        : "Click timeline to preview part"
                    }
                    className="relative flex h-11 min-w-full cursor-pointer overflow-hidden rounded-lg border border-white/15 bg-black/60"
                    style={{
                      width: plannedParts.length > 5 ? `${plannedParts.length * 64}px` : "100%",
                    }}
                  >
                    {plannedParts.map((part, idx) => {
                      const widthPct = ((part.endSec - part.startSec) / durationSec) * 100;
                      const colorCls = SEGMENT_COLORS[idx % SEGMENT_COLORS.length]!;
                      const isCurrent = activePart?.index === part.index;
                      return (
                        <div
                          key={part.index}
                          style={{ width: `${widthPct}%`, minWidth: "52px" }}
                          className={`flex shrink-0 items-center justify-center border-r border-black/80 text-xs font-semibold text-brand-foreground transition ${colorCls} ${
                            isCurrent ? "brightness-110" : "opacity-75 hover:opacity-100"
                          }`}
                        >
                          <span className="truncate px-1">P{part.index}</span>
                        </div>
                      );
                    })}

                    {/* Playhead bar */}
                    <div
                      className="pointer-events-none absolute inset-y-0 z-10 w-0.5 bg-white shadow-[0_0_6px_#fff]"
                      style={{ left: `${Math.min(100, (currentTimeSec / durationSec) * 100)}%` }}
                    />
                  </div>
                </div>
                <div className="flex max-w-full gap-1.5 overflow-x-auto pb-1">
                  {plannedParts.map((part) => (
                    <button
                      key={part.index}
                      type="button"
                      onClick={() => seekPreviewTo(part.startSec)}
                      className={`shrink-0 whitespace-nowrap rounded-md border px-2.5 py-1 text-[11px] transition ${
                        activePart?.index === part.index
                          ? "border-[var(--alice-accent)]/55 bg-[var(--alice-accent)]/20 text-[var(--alice-link)]"
                          : "border-white/10 bg-black/40 text-brand-muted hover:text-white"
                      }`}
                    >
                      Part {part.index}: {formatClock(part.startSec)}–{formatClock(part.endSec)}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            <p className="text-[11px] text-brand-muted">{t["splitter.browserNote"]}</p>
          </div>
        </div>
      </section>

      {parts.length > 0 ? (
        <section className="studio-card space-y-3 p-4 sm:p-6">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-brand-muted">
            Generated Parts ({parts.length}) · {outputFormat}
          </h2>
          {audioWarning ? <p role="status" className="rounded-lg border border-amber-400/40 bg-amber-500/10 px-3 py-2 text-xs text-brand-foreground">{audioWarning}</p> : null}
          <p className="text-xs text-brand-muted">Container format: {outputFormat}</p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {parts.map((part) => (
              <div key={part.index} className="studio-subcard space-y-2.5 p-3.5 text-xs">
                <div className="flex items-center justify-between">
                  <strong className="text-brand-foreground">Part {part.index}</strong>
                  <span className="text-brand-muted">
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
