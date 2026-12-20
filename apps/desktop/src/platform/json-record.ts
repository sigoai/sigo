/**
 * Runtime guards for untyped JSON payloads returned by native bridge calls.
 *
 * Bridge methods that return JSON strings must narrow `JSON.parse` output through these guards
 * instead of `as T` casts so malformed payloads degrade to safe defaults.
 */

/** Returns `true` when `value` is a non-null, non-array JSON object. */
export function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Parses `raw` as JSON and returns the top-level object, or an empty record when the payload is
 * not a JSON object. Throws only on syntactically invalid JSON.
 */
export function parseJsonRecord(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  return isJsonRecord(parsed) ? parsed : {};
}
