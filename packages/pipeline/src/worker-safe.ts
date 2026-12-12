/** Pure helpers safe to import in Cloudflare Workers (no Node built-ins). */
export type WorkerStorageDriver = "r2" | "local" | "misconfigured";

export function isInlineQueueMode(rawEnv: Record<string, string | undefined>): boolean {
  const flag = String(rawEnv.INLINE_QUEUE ?? "").trim().toLowerCase();
  if (["1", "true", "yes"].includes(flag)) return true;
  return !rawEnv.REDIS_URL?.trim();
}

export function getActiveStorageDriver(rawEnv: Record<string, string | undefined>): WorkerStorageDriver {
  const driver = (rawEnv.STORAGE_DRIVER ?? "").trim().toLowerCase();
  const bucket = (rawEnv.R2_BUCKET ?? rawEnv.S3_BUCKET ?? "").trim();
  const endpoint = (rawEnv.R2_ENDPOINT ?? rawEnv.S3_ENDPOINT ?? "").trim();
  const accessKey = (rawEnv.R2_ACCESS_KEY_ID ?? rawEnv.AWS_ACCESS_KEY_ID ?? "").trim();
  const secret = (rawEnv.R2_SECRET_ACCESS_KEY ?? rawEnv.AWS_SECRET_ACCESS_KEY ?? "").trim();
  const complete = Boolean(bucket && endpoint && accessKey && secret);
  if (driver === "r2" || driver === "s3") return complete ? "r2" : "misconfigured";
  return complete && driver !== "local" ? "r2" : "local";
}
