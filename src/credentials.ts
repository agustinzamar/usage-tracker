// Safe credential file handling.
//
// These files are owned by the respective CLIs. We must never: store tokens in
// our DB/logs; clobber concurrent CLI writes; or drop fields the CLI added.
//
// Compare-before-write: when rotating a token we re-read the live file and only
// write if it still equals what we loaded. This is best-effort (the CLI stores
// provide no real CAS), but it prevents overwriting a token the CLI rotated in
// the meantime. Unknown JSON fields are preserved by spreading the parsed object.

import { mkdirSync, readFileSync, renameSync, writeFileSync, chmodSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { log } from "./log.js";

export function readTextIfPresent(path: string): string | null {
  try {
    return readFileSync(resolve(path), "utf8");
  } catch {
    return null;
  }
}

export function readJsonIfPresent(path: string): unknown | null {
  const text = readTextIfPresent(path);
  if (text === null) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

// Write atomically: temp file with 0600, then rename onto target. The temp and
// target end up 0600 (the rename preserves the temp's mode).
export function writeJsonFile(path: string, value: unknown): void {
  const abs = resolve(path);
  mkdirSync(dirname(abs), { recursive: true, mode: 0o700 });
  const tmp = `${abs}.${process.pid}.tmp`;
  const text = JSON.stringify(value, null, 2);
  writeFileSync(tmp, text, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, abs);
  try {
    chmodSync(abs, 0o600);
  } catch {
    /* best effort */
  }
}

export interface SafeUpdateResult {
  written: boolean;
  reason?: "missing" | "concurrent-change";
}

// Apply `transform` to the parsed JSON and write back, but ONLY if the live file
// still matches `beforeText` (what we based our change on). `beforeText` may be
// null when we intend to create a new file.
export function safeUpdateCredentialJson(
  path: string,
  transform: (current: any) => any,
  beforeText: string | null,
): SafeUpdateResult {
  const live = readTextIfPresent(path);
  if (live !== beforeText) {
    log.warn(`credential file changed concurrently, skipping write: ${path}`);
    return { written: false, reason: "concurrent-change" };
  }
  const current = beforeText === null ? {} : safeParse(beforeText);
  const updated = transform(current);
  writeJsonFile(path, updated);
  return { written: true };
}

function safeParse(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}
