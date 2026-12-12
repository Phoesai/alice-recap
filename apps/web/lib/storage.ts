import { runtimeEnv } from "@/lib/env";
import { setStorageEnvProvider } from "@alice/pipeline/storage";

// Storage operations consult request-bound OpenNext bindings on Workers.
setStorageEnvProvider(runtimeEnv);

export {
  clearTempStorageCache, createScopedTempDir, ensureLocalInputFile, getActiveStorageDriver,
  getStorageConfig, logActiveStorageDriver, normalizeStorageRelPath, resolveSafeStoragePath,
  resolveStorageRoot, resolveTempStorageRoot, resolveTempWorkPath, storage,
  type StorageAdapter, type StorageConfig, type StorageDriver, type StorageFileStat,
  type StorageListedItem, type StorageReadStreamResult,
} from "@alice/pipeline/storage";
