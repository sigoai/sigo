import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { daemonStartupFailureSchema, type DaemonStartupFailure } from "@sigo/environment/contract";
import { z } from "zod";

const HEALTH_FILE = "daemon-health.json";
const MAX_HEALTH_BYTES = 64 * 1024;

const healthSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("serving"), schemaVersion: z.literal(1) }),
  daemonStartupFailureSchema.extend({
    outcome: z.literal("failed"),
    schemaVersion: z.literal(1),
  }),
]);

function readPrivateFile(path: string): string | undefined {
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stats = fstatSync(file);
    const trusted =
      stats.isFile() &&
      stats.uid === process.geteuid?.() &&
      (stats.mode & 0o077) === 0 &&
      stats.size <= MAX_HEALTH_BYTES;
    return trusted ? readFileSync(file, "utf8") : undefined;
  } finally {
    closeSync(file);
  }
}

/**
 * Read the startup failure that the Host daemon recorded in its state directory (ADR-0068). Returns undefined
 * when the last start succeeded, or when the file is missing, malformed, or not private to this user.
 */
export function readDaemonStartupFailure(stateDirectory: string): DaemonStartupFailure | undefined {
  try {
    const raw = readPrivateFile(join(stateDirectory, HEALTH_FILE));
    if (raw === undefined) return undefined;
    const health = healthSchema.parse(JSON.parse(raw));
    if (health.outcome !== "failed") return undefined;
    return daemonStartupFailureSchema.parse(health);
  } catch {
    // A diagnostic only: without a readable record the connection reports its own failure reason.
    return undefined;
  }
}
