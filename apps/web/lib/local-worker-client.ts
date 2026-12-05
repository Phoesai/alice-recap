export type ComputeTarget = "cloud" | "local_pc";

export type LocalWorkerCapabilities = {
  ok: boolean;
  mode: "cloud" | "local-pc";
  hostname: string;
  hasYtDlp: boolean;
  hasFfmpeg: boolean;
  hasGpuNvenc: boolean;
};

export type LocalWorkerProbeResult = {
  reachable: boolean;
  latencyMs: number;
  capabilities: LocalWorkerCapabilities | null;
};

const COMPUTE_TARGET_KEY = "alice_compute_target_v1";
const LOCAL_WORKER_URL_KEY = "alice_local_worker_url_v1";

export function getDefaultComputeTarget(): ComputeTarget {
  if (typeof window === "undefined") return "cloud";
  const host = window.location.hostname;
  return host === "localhost" || host === "127.0.0.1" || host === "::1"
    ? "local_pc"
    : "cloud";
}

export function loadComputeTarget(): ComputeTarget {
  if (typeof window === "undefined") return "cloud";
  try {
    const raw = window.localStorage.getItem(COMPUTE_TARGET_KEY);
    if (raw === "cloud" || raw === "local_pc") return raw;
  } catch {
    // ignore
  }
  return getDefaultComputeTarget();
}

export function saveComputeTarget(target: ComputeTarget): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(COMPUTE_TARGET_KEY, target);
  } catch {
    // ignore
  }
}

export function loadLocalWorkerUrl(): string {
  if (typeof window === "undefined") return "http://localhost:3000";
  try {
    const raw = window.localStorage.getItem(LOCAL_WORKER_URL_KEY);
    if (raw && raw.trim()) return raw.trim();
  } catch {
    // ignore
  }
  return "http://localhost:3000";
}

export function saveLocalWorkerUrl(url: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LOCAL_WORKER_URL_KEY, url.trim() || "http://localhost:3000");
  } catch {
    // ignore
  }
}

export async function probeLocalWorker(url: string): Promise<LocalWorkerProbeResult> {
  const cleanUrl = (url.trim() || "http://localhost:3000").replace(/\/+$/, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4_000);
  const startedAt = Date.now();
  try {
    const res = await fetch(`${cleanUrl}/api/worker/local-health`, {
      method: "GET",
      signal: controller.signal,
    });
    const latencyMs = Math.max(1, Date.now() - startedAt);
    if (!res.ok) {
      return { reachable: false, latencyMs, capabilities: null };
    }
    const data = (await res.json()) as LocalWorkerCapabilities;
    return {
      reachable: Boolean(data?.ok),
      latencyMs,
      capabilities: data,
    };
  } catch {
    return {
      reachable: false,
      latencyMs: Math.max(1, Date.now() - startedAt),
      capabilities: null,
    };
  } finally {
    clearTimeout(timer);
  }
}
