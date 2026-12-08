/**
 * Per-provider circuit breaker (plan §14.2):
 * 5 failures in 5 min -> OPEN for 10 min.
 */
export type BreakerStatus = "CLOSED" | "OPEN" | "HALF_OPEN";

export type BreakerSnapshot = {
  provider: string;
  state: BreakerStatus;
  failuresInWindow: number;
  openedUntil: number | null;
};

type ProviderState = {
  failures: number[];
  openedUntil: number | null;
};

const WINDOW_MS = 5 * 60 * 1000;
const OPEN_DURATION_MS = 10 * 60 * 1000;
const FAILURE_THRESHOLD = 5;

export class CircuitBreaker {
  private readonly providers = new Map<string, ProviderState>();
  private readonly windowMs: number;
  private readonly openDurationMs: number;
  private readonly threshold: number;
  private readonly nowFn: () => number;

  constructor(opts?: {
    windowMs?: number;
    openDurationMs?: number;
    threshold?: number;
    nowFn?: () => number;
  }) {
    this.windowMs = opts?.windowMs ?? WINDOW_MS;
    this.openDurationMs = opts?.openDurationMs ?? OPEN_DURATION_MS;
    this.threshold = opts?.threshold ?? FAILURE_THRESHOLD;
    this.nowFn = opts?.nowFn ?? Date.now;
  }

  private getOrCreate(provider: string): ProviderState {
    let state = this.providers.get(provider);
    if (!state) {
      state = { failures: [], openedUntil: null };
      this.providers.set(provider, state);
    }
    return state;
  }

  private prune(state: ProviderState, now: number): void {
    const cutoff = now - this.windowMs;
    state.failures = state.failures.filter((ts) => ts > cutoff);
  }

  canRequest(provider: string): boolean {
    const now = this.nowFn();
    const state = this.getOrCreate(provider);
    if (state.openedUntil !== null) {
      if (now < state.openedUntil) return false;
      // Cooldown elapsed -> allow half-open probe
      return true;
    }
    return true;
  }

  recordSuccess(provider: string): void {
    const state = this.getOrCreate(provider);
    state.failures = [];
    state.openedUntil = null;
  }

  recordFailure(provider: string): { opened: boolean } {
    const now = this.nowFn();
    const state = this.getOrCreate(provider);
    this.prune(state, now);
    state.failures.push(now);

    if (state.openedUntil !== null && now >= state.openedUntil) {
      // Half-open probe failed -> re-open immediately
      state.openedUntil = now + this.openDurationMs;
      return { opened: true };
    }

    if (state.failures.length >= this.threshold) {
      state.openedUntil = now + this.openDurationMs;
      return { opened: true };
    }

    return { opened: false };
  }

  /**
   * Immediately open the breaker for `provider`, regardless of the failure count.
   * Used for deterministic upstream failures (geo-block 400, insufficient
   * balance 402, rejected key) where retrying can never succeed.
   */
  trip(provider: string, durationMs?: number): void {
    const now = this.nowFn();
    const state = this.getOrCreate(provider);
    state.openedUntil = now + Math.max(0, durationMs ?? this.openDurationMs);
  }

  snapshot(): BreakerSnapshot[] {
    const now = this.nowFn();
    const list: BreakerSnapshot[] = [];
    for (const [provider, state] of this.providers) {
      this.prune(state, now);
      let status: BreakerStatus = "CLOSED";
      if (state.openedUntil !== null) {
        status = now < state.openedUntil ? "OPEN" : "HALF_OPEN";
      }
      list.push({
        provider,
        state: status,
        failuresInWindow: state.failures.length,
        openedUntil: state.openedUntil,
      });
    }
    return list;
  }

  reset(provider?: string): void {
    if (provider) {
      this.providers.delete(provider);
    } else {
      this.providers.clear();
    }
  }
}

export const providerBreaker = new CircuitBreaker();
