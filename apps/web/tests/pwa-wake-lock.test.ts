import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createScreenWakeLockController } from "@/lib/pwa/use-screen-wake-lock";

describe("PWA manifest and wake lock", () => {
  it("ships a valid install manifest with canonical ALICE Recap metadata", () => {
    const manifestPath = path.resolve(process.cwd(), "apps/web/public/manifest.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
      id: string; name: string; short_name: string; start_url: string; display: string;
      background_color: string; theme_color: string; icons: Array<{ src: string; sizes: string; type: string }>;
    };
    expect(manifest).toMatchObject({
      id: "/",
      name: "ALICE Recap",
      short_name: "ALICE",
      start_url: "/hub",
      display: "standalone",
      background_color: "#0b0d12",
      theme_color: "#e11d48",
    });
    expect(manifest.icons.length).toBeGreaterThanOrEqual(2);
    for (const icon of manifest.icons) {
      const iconPath = icon.src.slice(1);
      const staticAsset = path.resolve(process.cwd(), "apps/web/public", iconPath);
      const appIconRoute = path.resolve(process.cwd(), "apps/web/app", iconPath);
      expect(fs.existsSync(staticAsset) || fs.existsSync(appIconRoute)).toBe(true);
    }
    const layout = fs.readFileSync(path.resolve(process.cwd(), "apps/web/app/layout.tsx"), "utf8");
    expect(layout).toContain('manifest: "/manifest.json"');
    expect(layout).toContain("appleWebApp:");
  });

  it("acquires when active and releases on cleanup", async () => {
    const listeners = new Map<string, () => void>();
    const release = vi.fn(async () => {});
    const request = vi.fn(async () => ({ released: false, release, addEventListener: vi.fn() }));
    let active = false;
    const controller = createScreenWakeLockController(true, {
      navigator: { wakeLock: { request } } as never,
      document: { visibilityState: "visible", addEventListener: (name: string, handler: EventListenerOrEventListenerObject) => listeners.set(name, handler as () => void), removeEventListener: (name: string) => listeners.delete(name) } as never,
    }, (value) => { active = value; });
    await vi.waitFor(() => expect(request).toHaveBeenCalledWith("screen"));
    expect(controller.isSupported).toBe(true);
    expect(active).toBe(true);
    controller.dispose();
    expect(release).toHaveBeenCalledOnce();
    expect(active).toBe(false);
    expect(listeners.has("visibilitychange")).toBe(false);
  });

  it("safely no-ops without navigator.wakeLock", () => {
    const onChange = vi.fn();
    const controller = createScreenWakeLockController(true, { navigator: {} as never });
    expect(controller.isSupported).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
    expect(() => controller.dispose()).not.toThrow();
  });

  it("reacquires after visibility returns and disposes the current sentinel", async () => {
    let visibility: (() => void) | undefined;
    const release = vi.fn(async () => {});
    const request = vi.fn(async () => ({ released: false, release, addEventListener: vi.fn() }));
    const document = {
      visibilityState: "visible",
      addEventListener: (_name: string, handler: EventListenerOrEventListenerObject) => { visibility = handler as () => void; },
      removeEventListener: () => { visibility = undefined; },
    };
    const controller = createScreenWakeLockController(true, { navigator: { wakeLock: { request } } as never, document: document as never });
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    // Simulate the browser releasing the lock while the page is hidden.
    const firstSentinel = await request.mock.results[0]!.value;
    firstSentinel.released = true;
    document.visibilityState = "visible";
    visibility?.();
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    controller.dispose();
    expect(release).toHaveBeenCalled();
  });
});
