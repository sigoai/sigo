import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

/** Owner-only record of the managed Host daemon's latest start (ADR-0066). */
export const STARTUP_HEALTH_FILE = "daemon-health.json";

export interface StartupServing {
  readonly schemaVersion: 1;
  readonly outcome: "serving";
  readonly version: string;
  readonly since: number;
}
export interface StartupFailure {
  readonly schemaVersion: 1;
  readonly outcome: "failed";
  readonly version: string;
  readonly message: string;
  readonly consecutiveFailures: number;
  readonly firstFailureAt: number;
  readonly lastFailureAt: number;
}
export type StartupHealth = StartupServing | StartupFailure;

const startupHealthSchema: z.ZodType<StartupHealth> = z.discriminatedUnion("outcome", [
  z.strictObject({
    schemaVersion: z.literal(1),
    outcome: z.literal("serving"),
    version: z.string().max(64),
    since: z.number().int().nonnegative(),
  }),
  z.strictObject({
    schemaVersion: z.literal(1),
    outcome: z.literal("failed"),
    version: z.string().max(64),
    message: z.string().max(2_000),
    consecutiveFailures: z.number().int().positive(),
    firstFailureAt: z.number().int().nonnegative(),
    lastFailureAt: z.number().int().nonnegative(),
  }),
]);

/** Startup retries begin at launchd's default throttle and back off to five minutes. */
const FIRST_RETRY_MS = 10_000;
const MAX_RETRY_MS = 5 * 60_000;

/** Read the latest record, or undefined when none exists or it cannot be trusted. */
export function readStartupHealth(stateDirectory: string): StartupHealth | undefined {
  let raw: string;
  try {
    raw = readFileSync(join(stateDirectory, STARTUP_HEALTH_FILE), "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
  try {
    const parsed = startupHealthSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    // A truncated or foreign file carries no usable history; the next start rewrites it.
    return undefined;
  }
}

function writeStartupHealth(stateDirectory: string, health: StartupHealth): void {
  const target = join(stateDirectory, STARTUP_HEALTH_FILE);
  const staged = `${target}.${randomUUID()}`;
  try {
    writeFileSync(staged, JSON.stringify(health), { flag: "wx", mode: 0o600, flush: true });
    renameSync(staged, target);
  } finally {
    rmSync(staged, { force: true });
  }
}

/** Record a failed start and return the updated failure streak. */
export function recordStartupFailure(
  stateDirectory: string,
  { version, message, now }: { version: string; message: string; now: number },
): StartupFailure {
  const previous = readStartupHealth(stateDirectory);
  const streak = previous?.outcome === "failed" ? previous : undefined;
  const failure: StartupFailure = {
    schemaVersion: 1,
    outcome: "failed",
    version: version.slice(0, 64),
    message: message.slice(0, 2_000),
    consecutiveFailures: (streak?.consecutiveFailures ?? 0) + 1,
    firstFailureAt: streak?.firstFailureAt ?? now,
    lastFailureAt: now,
  };
  writeStartupHealth(stateDirectory, failure);
  return failure;
}

/** Record that the daemon serves, which ends any failure streak. */
export function recordStartupServing(
  stateDirectory: string,
  { version, now }: { version: string; now: number },
): void {
  writeStartupHealth(stateDirectory, {
    schemaVersion: 1,
    outcome: "serving",
    version: version.slice(0, 64),
    since: now,
  });
}

/**
 * Extra time a managed daemon waits before exiting after a failed start, so the service manager's
 * fixed restart throttle grows into an exponential backoff. The first failure retries promptly.
 */
export function startupRetryDelayMs(consecutiveFailures: number): number {
  if (consecutiveFailures <= 1) return 0;
  const exponent = Math.min(consecutiveFailures - 1, 16);
  return Math.min(FIRST_RETRY_MS * 2 ** exponent, MAX_RETRY_MS) - FIRST_RETRY_MS;
}
