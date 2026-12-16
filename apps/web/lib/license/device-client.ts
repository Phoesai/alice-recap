export const DEVICE_STORAGE_KEY = "alice.device.id.v1";
export function getBrowserDeviceId(storage?: Pick<Storage, "getItem" | "setItem"> | null): string {
  if (typeof window === "undefined" && storage === undefined) return "";
  try {
    const target = storage === undefined ? window.localStorage : storage;
    if (!target) return "";
    let id = target.getItem(DEVICE_STORAGE_KEY);
    if (!id) {
      id = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `dev-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      target.setItem(DEVICE_STORAGE_KEY, id);
    }
    return id;
  } catch {
    return "";
  }
}
