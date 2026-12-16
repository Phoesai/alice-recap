"use client";

import { useEffect, useState } from "react";

type WakeLockSentinelLike = {
  released?: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: "release", listener: () => void, options?: { once?: boolean }) => void;
};
type WakeLockNavigator = Navigator & {
  wakeLock?: { request: (type: "screen") => Promise<WakeLockSentinelLike> };
};
type WakeLockDocument = Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;
type WakeLockEnvironment = { navigator?: WakeLockNavigator; document?: WakeLockDocument };

/** A small controller makes browser lifecycle behavior independently testable. */
export function createScreenWakeLockController(
  active: boolean,
  environment: WakeLockEnvironment,
  onActiveChange: (active: boolean) => void = () => {},
) {
  const supported = Boolean(environment.navigator?.wakeLock?.request);
  let stopped = false;
  let sentinel: WakeLockSentinelLike | null = null;
  let pendingRequest = false;

  const acquire = async () => {
    const wakeLock = environment.navigator?.wakeLock;
    if (!active || stopped || !wakeLock || pendingRequest || (sentinel && !sentinel.released)) return;
    pendingRequest = true;
    try {
      const nextSentinel = await wakeLock.request("screen");
      if (stopped || !active) {
        await nextSentinel.release().catch(() => {});
        return;
      }
      sentinel = nextSentinel;
      onActiveChange(true);
      nextSentinel.addEventListener?.("release", () => {
        if (sentinel === nextSentinel) {
          sentinel = null;
          onActiveChange(false);
        }
      }, { once: true });
    } catch {
      // Wake Lock can be denied by permissions policy, battery saver, or browser state.
      sentinel = null;
      onActiveChange(false);
    } finally {
      pendingRequest = false;
    }
  };

  const handleVisibilityChange = () => {
    if (environment.document?.visibilityState === "visible") void acquire();
  };

  if (active && supported) {
    environment.document?.addEventListener("visibilitychange", handleVisibilityChange);
    void acquire();
  }

  return {
    isSupported: supported,
    dispose() {
      if (stopped) return;
      stopped = true;
      environment.document?.removeEventListener("visibilitychange", handleVisibilityChange);
      const current = sentinel;
      sentinel = null;
      onActiveChange(false);
      if (current && !current.released) void current.release().catch(() => {});
    },
  };
}

export function useScreenWakeLock(active: boolean): { isSupported: boolean; isActive: boolean } {
  const [isSupported, setIsSupported] = useState(false);
  const [isActive, setIsActive] = useState(false);

  useEffect(() => {
    const environment: WakeLockEnvironment = {
      navigator: typeof navigator === "undefined" ? undefined : navigator as WakeLockNavigator,
      document: typeof document === "undefined" ? undefined : document,
    };
    const controller = createScreenWakeLockController(active, environment, setIsActive);
    setIsSupported(controller.isSupported);
    if (!active) setIsActive(false);
    return () => controller.dispose();
  }, [active]);

  return { isSupported, isActive };
}
