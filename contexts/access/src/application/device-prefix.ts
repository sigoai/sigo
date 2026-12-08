// Look up items locally (`sigo devices ...`) by device ID prefix: requires at least MIN_DEVICE_PREFIX hex digits.

/** Minimum number of hex digits required when matching a device locally by prefix. */
export const MIN_DEVICE_PREFIX = 8;

/** Find the unique match in `items` by prefix; treats too-short or non-hex prefixes as not_found. */
export function matchDevicePrefix<T>(
  items: readonly T[],
  prefix: string,
  deviceId: (item: T) => string,
): { match: T } | "not_found" | "ambiguous" {
  const normalized = prefix.toLowerCase();
  if (!new RegExp(`^[0-9a-f]{${MIN_DEVICE_PREFIX},64}$`).test(normalized)) return "not_found";
  const matches = items.filter((item) => deviceId(item).startsWith(normalized));
  if (matches.length > 1) return "ambiguous";
  const [match] = matches;
  return match === undefined ? "not_found" : { match };
}
