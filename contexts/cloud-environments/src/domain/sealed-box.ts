import { z } from "zod";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Base64url encoding of a 32-byte raw X25519 public key (43 chars without padding). */
export const INGRESS_PUBLIC_KEY_PATTERN: RegExp = /^[A-Za-z0-9_-]{43}$/;

export function isIngressPublicKey(value: unknown): value is string {
  return typeof value === "string" && INGRESS_PUBLIC_KEY_PATTERN.test(value);
}

export const sealedWebhookBoxSchema: z.ZodObject<{
  version: z.ZodLiteral<1>;
  epk: z.ZodString;
  ciphertext: z.ZodString;
}> = z.object({
  version: z.literal(1),
  epk: z.string().regex(INGRESS_PUBLIC_KEY_PATTERN),
  ciphertext: z.string().regex(/^[A-Za-z0-9_-]{22,}$/),
});
export type SealedWebhookBox = z.infer<typeof sealedWebhookBoxSchema>;

export const webhookPlaintextEnvelopeSchema: z.ZodObject<{
  method: z.ZodString;
  path: z.ZodString;
  query: z.ZodString;
  headers: z.ZodRecord<z.ZodString, z.ZodString>;
  bodyBase64: z.ZodString;
  receivedAt: z.ZodNumber;
}> = z.object({
  method: z.string().min(1).max(16),
  path: z.string().min(1).max(512),
  query: z.string().max(4096),
  headers: z.record(z.string(), z.string()),
  bodyBase64: z.string(),
  receivedAt: z.number().int().nonnegative(),
});
export type WebhookPlaintextEnvelope = z.infer<typeof webhookPlaintextEnvelopeSchema>;

export interface IngressKeyPair {
  publicKey: string;
  privateKey: CryptoKey;
}

export function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, offset + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function decodeBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const padded = value.replaceAll("-", "+").replaceAll("_", "/");
  const mod = padded.length % 4;
  const base64 = mod === 0 ? padded : `${padded}${"=".repeat(4 - mod)}`;
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, offset + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export async function sha256Hex(input: string | Uint8Array<ArrayBuffer>): Promise<string> {
  const bytes = typeof input === "string" ? encoder.encode(input) : input;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  let hex = "";
  for (const byte of digest) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  let total = 0;
  for (const part of parts) total += part.length;
  const result = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

interface GeneratedKeyPair {
  readonly publicKey: CryptoKey;
  readonly privateKey: CryptoKey;
}

function isCryptoKeyPair(value: unknown): value is GeneratedKeyPair {
  return (
    typeof value === "object" && value !== null && "publicKey" in value && "privateKey" in value
  );
}

async function exportRawPublicKey(key: CryptoKey): Promise<Uint8Array<ArrayBuffer>> {
  const exported: unknown = await crypto.subtle.exportKey("raw", key);
  if (!(exported instanceof ArrayBuffer)) {
    throw new Error("Expected raw ArrayBuffer when exporting X25519 public key.");
  }
  return new Uint8Array(exported);
}

/** Generates an X25519 key pair for sealing inbound webhooks directly to a Bot's Environment. */
export async function generateIngressKeyPair(): Promise<IngressKeyPair> {
  const generated = await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"]);
  if (!isCryptoKeyPair(generated)) {
    throw new Error("X25519 key generation did not produce a key pair.");
  }
  const rawPublic = await exportRawPublicKey(generated.publicKey);
  if (rawPublic.length !== 32) {
    throw new Error(`Expected 32-byte X25519 public key, received ${rawPublic.length} bytes.`);
  }
  return {
    publicKey: encodeBase64Url(rawPublic),
    privateKey: generated.privateKey,
  };
}

async function deriveBoxKeyAndIv(input: {
  privateKey: CryptoKey;
  peerPublicKeyBytes: Uint8Array<ArrayBuffer>;
  ephemeralPublicBytes: Uint8Array<ArrayBuffer>;
  recipientPublicBytes: Uint8Array<ArrayBuffer>;
  routeId: string;
}): Promise<{ aesKey: CryptoKey; iv: Uint8Array<ArrayBuffer>; aad: Uint8Array<ArrayBuffer> }> {
  const peerKey = await crypto.subtle.importKey(
    "raw",
    input.peerPublicKeyBytes,
    { name: "X25519" },
    false,
    [],
  );
  // Separate variable avoids excess-property mismatch with @cloudflare/workers-types' mangled `$public` field.
  const deriveAlgorithm = { name: "X25519", public: peerKey };
  const sharedSecret = await crypto.subtle.deriveBits(deriveAlgorithm, input.privateKey, 256);
  const ikm = await crypto.subtle.importKey("raw", sharedSecret, "HKDF", false, ["deriveBits"]);
  const salt = concatBytes(input.ephemeralPublicBytes, input.recipientPublicBytes);
  const info = encoder.encode(`Sigo webhook sealed-box v1\0${input.routeId}`);
  const derived = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt, info },
      ikm,
      (32 + 12) * 8,
    ),
  );
  const keyBytes = derived.slice(0, 32);
  const iv = derived.slice(32, 44);
  const aesKey = await crypto.subtle.importKey("raw", keyBytes, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
  const aad = concatBytes(
    new Uint8Array([1]),
    input.ephemeralPublicBytes,
    input.recipientPublicBytes,
    encoder.encode(input.routeId),
  );
  return { aesKey, iv, aad };
}

/**
 * Seals raw webhook headers and body in Worker memory using an ephemeral X25519 key pair,
 * HKDF-SHA-256, and AES-256-GCM bound to the recipient's `ingressPublicKey` and `routeId`.
 */
export async function sealWebhookPayload(input: {
  ingressPublicKey: string;
  routeId: string;
  payload: WebhookPlaintextEnvelope;
}): Promise<SealedWebhookBox> {
  if (!isIngressPublicKey(input.ingressPublicKey)) {
    throw new Error("Invalid X25519 ingress public key.");
  }
  const recipientPublicBytes = decodeBase64Url(input.ingressPublicKey);
  if (recipientPublicBytes.length !== 32) {
    throw new Error("Invalid X25519 public key length.");
  }
  const ephemeral = await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"]);
  if (!isCryptoKeyPair(ephemeral)) {
    throw new Error("X25519 ephemeral key generation failed.");
  }
  const ephemeralPublicBytes = await exportRawPublicKey(ephemeral.publicKey);
  const { aesKey, iv, aad } = await deriveBoxKeyAndIv({
    privateKey: ephemeral.privateKey,
    peerPublicKeyBytes: recipientPublicBytes,
    ephemeralPublicBytes,
    recipientPublicBytes,
    routeId: input.routeId,
  });
  const plaintextBytes = encoder.encode(JSON.stringify(input.payload));
  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: aad },
      aesKey,
      plaintextBytes,
    ),
  );
  return {
    version: 1,
    epk: encodeBase64Url(ephemeralPublicBytes),
    ciphertext: encodeBase64Url(encrypted),
  };
}

/** Unseals a webhook box inside the owning Host daemon environment using its X25519 private key. */
export async function openWebhookPayload(input: {
  privateKey: CryptoKey;
  ingressPublicKey: string;
  routeId: string;
  box: SealedWebhookBox;
}): Promise<WebhookPlaintextEnvelope> {
  const parsedBox = sealedWebhookBoxSchema.parse(input.box);
  const ephemeralPublicBytes = decodeBase64Url(parsedBox.epk);
  const recipientPublicBytes = decodeBase64Url(input.ingressPublicKey);
  if (ephemeralPublicBytes.length !== 32 || recipientPublicBytes.length !== 32) {
    throw new Error("Invalid X25519 key length in sealed webhook box.");
  }
  const { aesKey, iv, aad } = await deriveBoxKeyAndIv({
    privateKey: input.privateKey,
    peerPublicKeyBytes: ephemeralPublicBytes,
    ephemeralPublicBytes,
    recipientPublicBytes,
    routeId: input.routeId,
  });
  const decrypted = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv, additionalData: aad },
    aesKey,
    decodeBase64Url(parsedBox.ciphertext),
  );
  const parsedJson: unknown = JSON.parse(decoder.decode(decrypted));
  return webhookPlaintextEnvelopeSchema.parse(parsedJson);
}
