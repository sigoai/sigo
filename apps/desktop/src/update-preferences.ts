import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { z } from "zod";

import { semverSchema } from "./update-manifest.ts";

/** Local Desktop update preferences stored inside Electron's `userData` directory (never `$SIGO_STATE_DIR`). */
export const UPDATE_PREFERENCES_FILENAME = "update-preferences.json";

export const storedUpdatePreferencesSchema = z.object({
  autoDownload: z.boolean(),
  dismissedVersion: semverSchema.optional(),
});

export interface UpdatePreferences {
  readonly autoDownload: boolean;
  readonly dismissedVersion?: string;
}

export const DEFAULT_UPDATE_PREFERENCES: UpdatePreferences = {
  autoDownload: true,
};

/** Reads persisted Desktop update preferences from disk; falls back to defaults when missing or corrupt. */
export function readUpdatePreferences(filePath: string): UpdatePreferences {
  try {
    const parsed = storedUpdatePreferencesSchema.safeParse(
      JSON.parse(readFileSync(filePath, "utf8")),
    );
    if (!parsed.success) return { ...DEFAULT_UPDATE_PREFERENCES };
    return {
      autoDownload: parsed.data.autoDownload,
      ...(parsed.data.dismissedVersion !== undefined && {
        dismissedVersion: parsed.data.dismissedVersion,
      }),
    };
  } catch {
    // Missing or unreadable preferences file: fall back to safe defaults.
    return { ...DEFAULT_UPDATE_PREFERENCES };
  }
}

/** Persists Desktop update preferences with mode 0600 inside Electron `userData`. */
export function writeUpdatePreferences(filePath: string, preferences: UpdatePreferences): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const payload = {
    autoDownload: preferences.autoDownload,
    ...(preferences.dismissedVersion !== undefined && {
      dismissedVersion: preferences.dismissedVersion,
    }),
  };
  writeFileSync(filePath, JSON.stringify(payload), { mode: 0o600 });
  if (process.platform !== "win32") {
    chmodSync(filePath, 0o600);
  }
}
