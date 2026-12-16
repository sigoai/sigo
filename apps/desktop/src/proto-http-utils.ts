/** Maximum JSON body bytes accepted by local owner control-plane routes (matches Host daemon). */
export const MAX_LOCAL_API_BODY_BYTES = 4096;

/** Parses an optional UTF-8 JSON request body, treating absent/empty bodies as `{}`. */
export function parseJsonBody(
  body: Uint8Array | undefined,
): { ok: true; value: unknown } | { ok: false } {
  if (!body || body.byteLength === 0) return { ok: true, value: {} };
  try {
    return { ok: true, value: JSON.parse(new TextDecoder().decode(body)) as unknown };
  } catch {
    return { ok: false };
  }
}
