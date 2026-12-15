import { z } from "zod";

export { generateSortKeyBetween, generateTrailingSortKey } from "@sigo/workspaces/contract";

// RFC 9562 UUIDv7 Document IDs, 48-bit random shortIds (last 12 hex digits) (ADR-0069).

export const documentIdSchema: z.ZodType<string> = z.uuid();
export const documentShortIdSchema: z.ZodType<string> = z.string().regex(/^[0-9a-f]{12}$/);
export const documentSortKeySchema: z.ZodType<string> = z.string().min(1).max(256);

function byteHex(byte: number): string {
  return byte.toString(16).padStart(2, "0");
}

/**
 * Generates an RFC 9562 UUIDv7 using `crypto.getRandomValues`.
 * The first 48 bits carry the Unix millisecond timestamp; the trailing 48 bits (`rand_b`)
 * are cryptographically random so multiple Documents created in the same millisecond get unique `shortId`s.
 */
export function createDocumentId(now: number = Date.now()): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const ts = BigInt(Math.max(0, Math.trunc(now)));
  bytes[0] = Number((ts >> 40n) & 0xffn);
  bytes[1] = Number((ts >> 32n) & 0xffn);
  bytes[2] = Number((ts >> 24n) & 0xffn);
  bytes[3] = Number((ts >> 16n) & 0xffn);
  bytes[4] = Number((ts >> 8n) & 0xffn);
  bytes[5] = Number(ts & 0xffn);
  // Version 7 (0111xxxx) and RFC 4122/9562 variant (10xxxxxx).
  bytes[6] = 0x70 | (bytes[6]! & 0x0f);
  bytes[8] = 0x80 | (bytes[8]! & 0x3f);

  const hex = Array.from(bytes, byteHex).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Derives a Document's canonical 12-hex-character `shortId` from the trailing 48 random bits
 * of its UUIDv7 `id` (ADR-0069).
 */
export function documentShortIdFromId(id: string): string {
  const compact = id.replaceAll("-", "").toLowerCase();
  if (compact.length !== 32 || !/^[0-9a-f]{32}$/.test(compact)) {
    throw new Error(`Invalid Document UUID: ${id}`);
  }
  return compact.slice(-12);
}
