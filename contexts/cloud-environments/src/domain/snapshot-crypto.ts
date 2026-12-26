import { z } from "zod";

import { decodeBase64Url, encodeBase64Url } from "./sealed-box.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const PAYLOAD_VERSION = 1;
const IV_BYTES = 12;
const KEY_BYTES = 32;

/** Base64url encoding of a 32-byte AES-256 symmetric snapshot / migration key (43 chars). */
export const SNAPSHOT_KEY_PATTERN: RegExp = /^[A-Za-z0-9_-]{43}$/;

export const snapshotKeyMaterialSchema: z.ZodObject<{
  keyId: z.ZodString;
  keyBase64Url: z.ZodString;
}> = z.object({
  keyId: z.string().min(1).max(128),
  keyBase64Url: z.string().regex(SNAPSHOT_KEY_PATTERN),
});
export type SnapshotKeyMaterial = z.infer<typeof snapshotKeyMaterialSchema>;

/** Generates a random 256-bit AES-GCM key and opaque `keyId` for E2E snapshots or migration bundles. */
export function generateSnapshotKey(): SnapshotKeyMaterial {
  const keyBytes = new Uint8Array(KEY_BYTES);
  const idBytes = new Uint8Array(8);
  crypto.getRandomValues(keyBytes);
  crypto.getRandomValues(idBytes);
  return {
    keyId: `skey_${encodeBase64Url(idBytes)}`,
    keyBase64Url: encodeBase64Url(keyBytes),
  };
}

export function botPresenceSnapshotAad(environmentId: string, snapshotSeq: number): string {
  return `Sigo bot-presence v1\0${environmentId}\0${snapshotSeq}`;
}

export function botReadSnapshotAad(
  environmentId: string,
  botId: string,
  snapshotSeq: number,
): string {
  return `Sigo bot-read-snapshot v1\0${environmentId}\0${botId}\0${snapshotSeq}`;
}

export function botArchivePageAad(environmentId: string, botId: string, pageId: string): string {
  return `Sigo bot-archive-page v1\0${environmentId}\0${botId}\0${pageId}`;
}

export function botMigrationBundleAad(
  migrationId: string,
  sourceEnvironmentId: string,
  targetEnvironmentId: string,
  botId: string,
): string {
  return `Sigo bot-migration-bundle v1\0${migrationId}\0${sourceEnvironmentId}\0${targetEnvironmentId}\0${botId}`;
}

export function botMigrationSnapshotAad(
  environmentId: string,
  botId: string,
  snapshotSeq: number,
): string {
  return `Sigo bot-migration-snapshot v1\0${environmentId}\0${botId}\0${snapshotSeq}`;
}

/**
 * What a device presents to the Service to read snapshots of `environmentId`. Only a holder of the
 * current key can derive it, and Trusted devices alone receive that key over the Secure channel, so
 * it proves device trust without telling the Service the key. Matches `snapshot_read_token` in Rust.
 */
export async function snapshotReadToken(
  keyBase64Url: string,
  environmentId: string,
): Promise<string> {
  if (!SNAPSHOT_KEY_PATTERN.test(keyBase64Url)) {
    throw new Error("Invalid 256-bit E2E key format.");
  }
  const key = await crypto.subtle.importKey(
    "raw",
    decodeBase64Url(keyBase64Url),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const tag = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(`Sigo snapshot read v1\0${environmentId}`),
  );
  return encodeBase64Url(new Uint8Array(tag));
}

async function importAesKey(
  keyBase64Url: string,
  usage: "encrypt" | "decrypt",
): Promise<CryptoKey> {
  if (!SNAPSHOT_KEY_PATTERN.test(keyBase64Url)) {
    throw new Error("Invalid 256-bit E2E key format.");
  }
  const raw = decodeBase64Url(keyBase64Url);
  if (raw.byteLength !== KEY_BYTES) {
    throw new Error(`Expected ${KEY_BYTES}-byte AES key, received ${raw.byteLength} bytes.`);
  }
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, [usage]);
}

/**
 * Encrypts a JSON-serializable payload with AES-256-GCM bound to the caller's AAD context.
 * Output format: base64url(`version (1 byte)` || `iv (12 bytes)` || `ciphertext + auth tag`).
 */
export async function encryptE2eJson(input: {
  readonly keyBase64Url: string;
  readonly aad: string;
  readonly payload: unknown;
}): Promise<string> {
  const key = await importAesKey(input.keyBase64Url, "encrypt");
  const iv = new Uint8Array(IV_BYTES);
  crypto.getRandomValues(iv);
  const plaintext = encoder.encode(JSON.stringify(input.payload));
  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: encoder.encode(input.aad) },
      key,
      plaintext,
    ),
  );
  const packed = new Uint8Array(1 + IV_BYTES + encrypted.byteLength);
  packed[0] = PAYLOAD_VERSION;
  packed.set(iv, 1);
  packed.set(encrypted, 1 + IV_BYTES);
  return encodeBase64Url(packed);
}

/**
 * Decrypts and JSON-parses an AES-256-GCM E2E ciphertext created by `encryptE2eJson`.
 * Fails closed on wrong key, modified ciphertext, invalid version, or mismatched AAD.
 */
export async function decryptE2eJson(input: {
  readonly keyBase64Url: string;
  readonly aad: string;
  readonly ciphertext: string;
}): Promise<unknown> {
  const key = await importAesKey(input.keyBase64Url, "decrypt");
  const packed = decodeBase64Url(input.ciphertext);
  if (packed.byteLength < 1 + IV_BYTES + 16) {
    throw new Error("Encrypted E2E payload is truncated.");
  }
  if (packed[0] !== PAYLOAD_VERSION) {
    throw new Error(`Unsupported E2E payload version: ${packed[0]}.`);
  }
  const iv = packed.slice(1, 1 + IV_BYTES);
  const body = packed.slice(1 + IV_BYTES);
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(input.aad) },
    key,
    body,
  );
  return JSON.parse(decoder.decode(plaintext));
}
