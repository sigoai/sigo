// Personal access token format (ADR-0048): `sigo_pat_` + 30 base62 random characters + 6 base62 CRC32 checksum characters.
// Pure WebCrypto-only helpers shared by the service, the `sigo` CLI, and the desktop main process; re-exported from `./contract`.
// The checksum lets clients and secret scanners reject typos and random strings before any network request.

export const PERSONAL_ACCESS_TOKEN_PREFIX = "sigo_pat_";
const RANDOM_LENGTH = 30;
const CHECKSUM_LENGTH = 6;
/** Visible characters after the prefix in the masked list entry (`sigo_pat_` + 4). */
const DISPLAY_RANDOM_LENGTH = 4;
export const PERSONAL_ACCESS_TOKEN_LENGTH: number =
  PERSONAL_ACCESS_TOKEN_PREFIX.length + RANDOM_LENGTH + CHECKSUM_LENGTH;

/** Exact token shape; `scan-staged.sh` uses the same expression without anchors. */
export const PERSONAL_ACCESS_TOKEN_PATTERN: RegExp = /^sigo_pat_[A-Za-z0-9]{36}$/;

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
/** Largest multiple of 62 below 256: bytes at or above it are rejected to avoid modulo bias. */
const UNBIASED_BYTE_LIMIT = 248;

export type PersonalAccessTokenParseResult =
  | { ok: true; displayPrefix: string }
  | { ok: false; error: "malformed" | "checksum" };

const CRC32_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

function crc32(text: string): number {
  let crc = 0xffffffff;
  for (let index = 0; index < text.length; index++)
    crc = (CRC32_TABLE[(crc ^ text.charCodeAt(index)) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Fixed-width base62 encoding of the CRC32 of the random part (62^6 > 2^32). */
function checksum(random: string): string {
  let value = crc32(random);
  let encoded = "";
  for (let index = 0; index < CHECKSUM_LENGTH; index++) {
    encoded = BASE62.charAt(value % 62) + encoded;
    value = Math.floor(value / 62);
  }
  return encoded;
}

function randomBase62(length: number): string {
  let result = "";
  while (result.length < length) {
    for (const byte of crypto.getRandomValues(new Uint8Array(length))) {
      if (byte >= UNBIASED_BYTE_LIMIT) continue;
      result += BASE62.charAt(byte % 62);
      if (result.length === length) break;
    }
  }
  return result;
}

/** Generates a new token. The caller shows it once and stores only `hashPersonalAccessToken`. */
export function generatePersonalAccessToken(): string {
  const random = randomBase62(RANDOM_LENGTH);
  return PERSONAL_ACCESS_TOKEN_PREFIX + random + checksum(random);
}

/** Validates shape and checksum locally; never contacts a service. */
export function parsePersonalAccessToken(raw: string): PersonalAccessTokenParseResult {
  if (!PERSONAL_ACCESS_TOKEN_PATTERN.test(raw)) return { ok: false, error: "malformed" };
  const body = raw.slice(PERSONAL_ACCESS_TOKEN_PREFIX.length);
  const random = body.slice(0, RANDOM_LENGTH);
  if (checksum(random) !== body.slice(RANDOM_LENGTH)) return { ok: false, error: "checksum" };
  return {
    ok: true,
    displayPrefix: PERSONAL_ACCESS_TOKEN_PREFIX + random.slice(0, DISPLAY_RANDOM_LENGTH),
  };
}

/** Whether an `Authorization: Bearer` value should be routed to the personal access token branch. */
export function isPersonalAccessTokenBearer(value: string): boolean {
  return value.startsWith(PERSONAL_ACCESS_TOKEN_PREFIX);
}

/** Lowercase SHA-256 hex digest: the only form the service stores (high-entropy secret, no slow hash needed). */
export async function hashPersonalAccessToken(raw: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * How a client reads the HTTP status of `get-session` sent with a personal access token. 401 means the token is unusable
 * (malformed, unknown, expired, revoked, or from another Service); 429 means this IP sent too many unusable tokens and the
 * token itself may be fine, so callers say "retry in a minute" instead of "invalid". Anything else is a Service failure.
 */
export type PersonalAccessTokenSessionStatus =
  | "ok"
  | "token_rejected"
  | "rate_limited"
  | "service_error";

export function personalAccessTokenSessionStatus(status: number): PersonalAccessTokenSessionStatus {
  if (status === 401) return "token_rejected";
  if (status === 429) return "rate_limited";
  return status >= 200 && status < 300 ? "ok" : "service_error";
}

/** Tokens expiring within this many days get a warning so automation can rotate them in time. */
export const PERSONAL_ACCESS_TOKEN_EXPIRY_WARNING_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Whole days left (rounded up, at least 1) when a token expires within the warning window; undefined for No expiry
 * (`null`) or a later expiry. Shared by `sigo login --token` and Desktop agent mode so both warn the same way.
 */
export function personalAccessTokenExpiryWarning(
  expiresAt: number | null,
  now: number,
): { days: number } | undefined {
  if (expiresAt === null || expiresAt - now > PERSONAL_ACCESS_TOKEN_EXPIRY_WARNING_DAYS * DAY_MS)
    return undefined;
  return { days: Math.max(1, Math.ceil((expiresAt - now) / DAY_MS)) };
}
