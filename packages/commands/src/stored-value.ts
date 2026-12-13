// Helpers shared by the device-local Palette memory and Favorites models.

/** Locale-independent id order so ties break identically on every device. */
export function compareIds(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** JSON.parse that maps corrupt storage to `null` so callers fall back to an empty model. */
export function parseStoredJson(raw: string | null): unknown {
  if (raw === null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    // Corrupt storage is treated as a missing value.
    return null;
  }
}
