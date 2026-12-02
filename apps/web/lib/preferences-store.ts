import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  DEFAULT_APP_PREFERENCES,
  normalizeAppPreferences,
  type AppPreferences,
} from "@alice/core/theme";

export const LOCAL_PREFERENCES_RELATIVE_PATH = path.join(".storage", "local-preferences.json");

export function getLocalPreferencesFilePath(): string {
  const cwd = process.cwd();
  const repoRoot =
    path.basename(cwd) === "web" && path.basename(path.dirname(cwd)) === "apps"
      ? path.resolve(cwd, "..", "..")
      : cwd;
  return path.join(repoRoot, LOCAL_PREFERENCES_RELATIVE_PATH);
}

export async function readLocalPreferences(): Promise<AppPreferences> {
  try {
    const raw = await readFile(getLocalPreferencesFilePath(), "utf8");
    return normalizeAppPreferences(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_APP_PREFERENCES };
  }
}

export async function writeLocalPreferences(preferences: AppPreferences): Promise<void> {
  const filePath = getLocalPreferencesFilePath();
  const directory = path.dirname(filePath);
  await mkdir(directory, { recursive: true });
  const tempPath = `${filePath}.${process.pid}.tmp`;
  await writeFile(tempPath, `${JSON.stringify(normalizeAppPreferences(preferences), null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await rename(tempPath, filePath);
}
