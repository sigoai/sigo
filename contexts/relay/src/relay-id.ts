/** Lowercase UUID, as environment IDs, tickets, and link generations are written. */
export const RELAY_ID: RegExp = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isRelayId(value: unknown): value is string {
  return typeof value === "string" && RELAY_ID.test(value);
}
