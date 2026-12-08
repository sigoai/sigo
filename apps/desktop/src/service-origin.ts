import { readFileSync, rmSync, writeFileSync } from "node:fs";

import { readRelayOrigin } from "@sigo/relay/contract";
import { z } from "zod";

/** Per-install custom Account Service override stored inside Electron's `userData` directory. */
export const SERVICE_ORIGIN_FILENAME = "service-origin.json";

export const storedServiceOriginSchema = z.object({
  service: z.string(),
});

/** Reads a persisted custom Service origin from disk; returns undefined when missing, corrupt, or invalid. */
export function readServiceOverride(filePath: string): URL | undefined {
  try {
    const parsed = storedServiceOriginSchema.safeParse(JSON.parse(readFileSync(filePath, "utf8")));
    return parsed.success ? readRelayOrigin(parsed.data.service) : undefined;
  } catch {
    // Missing or unreadable override file: fall back to the official default service.
    return undefined;
  }
}

/** Persists a validated custom Service origin with mode 0600. */
export function writeServiceOverride(filePath: string, service: URL): void {
  writeFileSync(filePath, JSON.stringify({ service: service.origin }), { mode: 0o600 });
}

/** Removes any custom Service override so Desktop uses its official default service. */
export function clearServiceOverride(filePath: string): void {
  rmSync(filePath, { force: true });
}
