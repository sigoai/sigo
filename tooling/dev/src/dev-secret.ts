import { randomBytes } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";

import { z } from "zod";

// Persistent Local owner secret for `pnpm dev` (gitignored `.scratch/dev/state/`):
// reusing the same 32-byte secret across `pnpm dev` restarts keeps existing browser cookies valid
// so developers can refresh a pinned local tab instead of reopening a fresh token URL every time.
// Production `sigo start` does not use this module and continues to rotate its secret on every launch.

export const DEV_LOCAL_SECRET_FILE = "dev-local-secret";

/** Must match `LocalOwnerAuth` secret format: 32 random bytes encoded as 43 base64url characters. */
const devSecretSchema = z
  .string()
  .length(43)
  .regex(/^[A-Za-z0-9_-]+$/);

function readPersistedSecret(file: string): string | undefined {
  let raw: string;
  try {
    raw = readFileSync(file, "utf8").trim();
  } catch {
    // Missing or unreadable file: caller generates and persists a fresh secret.
    return undefined;
  }
  const parsed = devSecretSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

function writeSecretAtomically(file: string, secret: string): void {
  const temporary = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  const descriptor = openSync(temporary, "wx", 0o600);
  try {
    writeSync(descriptor, `${secret}\n`, null, "utf8");
  } catch (error: unknown) {
    closeSync(descriptor);
    try {
      unlinkSync(temporary);
    } catch {
      // Best-effort cleanup of temp file after a failed write.
    }
    throw error;
  }
  closeSync(descriptor);
  try {
    renameSync(temporary, file);
  } catch (error: unknown) {
    try {
      unlinkSync(temporary);
    } catch {
      // Best-effort cleanup of temp file after a failed rename.
    }
    throw error;
  }
}

/**
 * Load the persisted dev Local owner secret from `stateDirectory`, or create and atomically persist
 * a new `0600` secret when missing or corrupt.
 */
export function loadOrCreateDevSecret(stateDirectory: string): string {
  mkdirSync(stateDirectory, { recursive: true, mode: 0o700 });
  const file = join(stateDirectory, DEV_LOCAL_SECRET_FILE);
  const existing = readPersistedSecret(file);
  if (existing !== undefined) return existing;
  const created = randomBytes(32).toString("base64url");
  writeSecretAtomically(file, created);
  return created;
}
