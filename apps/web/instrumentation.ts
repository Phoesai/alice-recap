export async function register() {
  if (
    process.env.NEXT_RUNTIME === "nodejs" &&
    process.env.NEXT_PHASE !== "phase-production-build"
  ) {
    const { isCloudflareWorkerRuntime, validateProductionSecrets } = await import("@/lib/env");
    // Worker bindings are request-scoped; validate them inside env() after the
    // OpenNext request context is available rather than at isolate startup.
    if (!isCloudflareWorkerRuntime()) validateProductionSecrets();
  }
}
