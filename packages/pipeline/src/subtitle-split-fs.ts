/**
 * subtitle-split.node.ts — OPTIONAL filesystem helpers for `subtitle-split`.
 *
 * The core module (`./subtitle-split`) is pure and isomorphic. This sibling is
 * the only place that touches `node:fs/promises`, so browser/edge bundles that
 * import the core never pull in Node built-ins.
 *
 * Compatibility: Node.js >= 20, TypeScript ^5.7.
 *
 * Do not import this file from client components.
 */

import { readFile, rename, writeFile } from 'node:fs/promises';

import {
  splitSrtDocument,
  type SplitSubtitleOptions,
} from '@alice/core';

export interface SplitSrtFileResult {
  /** Absolute or given path that now holds the split SRT. */
  path: string;
  /** Number of cues in the output document. */
  cueCount: number;
  /** True when a backup of the original was written. */
  backupWritten: boolean;
}

/**
 * Read an SRT file, apply the WYSIWYG splitter, and return the new document
 * text without touching disk.
 */
export async function readAndSplitSrtFile(
  inputPath: string,
  options?: SplitSubtitleOptions,
): Promise<string> {
  const raw = await readFile(inputPath, 'utf-8');
  return splitSrtDocument(raw, options);
}

/**
 * Split an SRT file and write the result.
 *
 * Writes to a temp file in the same directory then renames, so a crash mid-write
 * cannot leave a truncated SRT behind. When `outputPath` is omitted the input is
 * rewritten in place and, if `backupSuffix` is set (default `.orig`), the
 * original is preserved next to it.
 */
export async function rewriteSplitSrtFile(
  inputPath: string,
  options?: SplitSubtitleOptions & {
    outputPath?: string;
    backupSuffix?: string | null;
  },
): Promise<SplitSrtFileResult> {
  const outputPath = options?.outputPath ?? inputPath;
  const split = await readAndSplitSrtFile(inputPath, options);
  const cueCount = split.split(/\r?\n\r?\n+/).filter((b) => b.trim().length > 0).length;

  let backupWritten = false;
  if (outputPath === inputPath && options?.backupSuffix !== null) {
    const suffix = options?.backupSuffix ?? '.orig';
    if (suffix) {
      const raw = await readFile(inputPath, 'utf-8');
      await writeFile(`${inputPath}${suffix}`, raw, 'utf-8');
      backupWritten = true;
    }
  }

  const tmpPath = `${outputPath}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(tmpPath, split, 'utf-8');
  await rename(tmpPath, outputPath);

  return { path: outputPath, cueCount, backupWritten };
}
