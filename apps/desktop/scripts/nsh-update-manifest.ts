/**
 * Signed NSH Desktop update manifest (`latest.json` + `latest.json.sig`) and Sigo-owned signed
 * minimum-version policy (`minimum-version.json`) schemas and Ed25519 signing/verification helpers
 * (ADR-0087 section 7).
 */
import {
  createPrivateKey,
  createPublicKey,
  sign as cryptoSign,
  verify as cryptoVerify,
} from "node:crypto";

import { z } from "zod";

export const NSH_DESKTOP_APP_ID = "sh.sigo.desktop";
export const NSH_MACOS_ARM64_PLATFORM = "macos-aarch64";
export const NSH_UPDATER_SIGNATURE_CONTEXT = Buffer.from("nsh-updater-manifest\0", "utf8");

const SEMVER_PATTERN = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const CANONICAL_RFC3339_UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/** Formats Unix milliseconds as a canonical `sigo-release` timestamp (`YYYY-MM-DDTHH:MM:SSZ`). */
export function formatCanonicalUtcTimestamp(unixMs: number): string {
  return new Date(unixMs).toISOString().replace(/\.\d{3}Z$/, "Z");
}

export const semverSchema = z
  .string()
  .regex(SEMVER_PATTERN, "Expected strict major.minor.patch semver.")
  .refine((value) => value !== "0.0.0", "Version must be greater than 0.0.0.");

export const nshPlatformAssetSchema = z.strictObject({
  url: z
    .string()
    .min(1)
    .refine((value) => !value.endsWith(".nshpkg"), "OTA .nshpkg assets are forbidden."),
  sha256: z.string().regex(SHA256_PATTERN, "Expected 64-char lowercase hex sha256.").optional(),
  size: z.number().int().positive().optional(),
});

export const nshManifestSchema = z.strictObject({
  id: z.literal(NSH_DESKTOP_APP_ID),
  version: semverSchema,
  notes: z.string().optional(),
  releaseNotesUrl: z.string().url().optional(),
  platforms: z.strictObject({
    "macos-aarch64": nshPlatformAssetSchema,
  }),
});

export type NshManifest = z.infer<typeof nshManifestSchema>;

export const desktopMinimumVersionSchema = z.strictObject({
  schemaVersion: z.literal(1),
  channel: z.string().regex(/^[a-zA-Z0-9_-]+$/),
  minimumVersion: semverSchema,
  publishedAt: z
    .string()
    .regex(CANONICAL_RFC3339_UTC_PATTERN, "Expected canonical YYYY-MM-DDTHH:MM:SSZ timestamp."),
  expiresAt: z
    .string()
    .regex(CANONICAL_RFC3339_UTC_PATTERN, "Expected canonical YYYY-MM-DDTHH:MM:SSZ timestamp."),
  downloadUrl: z.string().url(),
  releaseNotesUrl: z.string().url().optional(),
  reason: z.string().optional(),
});

export type DesktopMinimumVersion = z.infer<typeof desktopMinimumVersionSchema>;

export const signedManifestEnvelopeSchema = z.strictObject({
  payload: z.string().min(1),
  signature: z.string().length(86),
});

export type SignedManifestEnvelope = z.infer<typeof signedManifestEnvelopeSchema>;

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

function loadEd25519PrivateKey(pkcs8Base64: string) {
  const der = Buffer.from(pkcs8Base64.trim(), "base64");
  return createPrivateKey({ key: der, format: "der", type: "pkcs8" });
}

export function decodeEd25519PublicKeyPin(publicKeyPin: string): Buffer {
  const trimmed = publicKeyPin.trim();
  const raw =
    trimmed.length === 43
      ? Buffer.from(trimmed, "base64url")
      : trimmed.length === 44
        ? Buffer.from(trimmed, "base64")
        : Buffer.alloc(0);
  if (raw.length !== 32) {
    throw new Error("Ed25519 public key pin must be 43 base64url or 44 base64 characters.");
  }
  return raw;
}

export function deriveEd25519PublicKeyBase64Url(pkcs8Base64: string): string {
  const privateKey = loadEd25519PrivateKey(pkcs8Base64);
  const spki = createPublicKey(privateKey).export({ format: "der", type: "spki" });
  const raw = Buffer.from(spki).subarray(spki.length - 32);
  return raw.toString("base64url");
}

/**
 * Signs raw `latest.json` bytes with `nsh-updater`'s exact domain-separated Ed25519 signature,
 * returning standard base64 (`latest.json.sig`).
 */
export function signNshManifestBytes(manifestBytes: Uint8Array, pkcs8Base64: string): string {
  const privateKey = loadEd25519PrivateKey(pkcs8Base64);
  const framed = Buffer.concat([NSH_UPDATER_SIGNATURE_CONTEXT, Buffer.from(manifestBytes)]);
  return cryptoSign(null, framed, privateKey).toString("base64");
}

/**
 * Verifies raw `latest.json` bytes against `latest.json.sig` (standard base64) and a pinned
 * 32-byte Ed25519 public key (43-char base64url or 44-char base64).
 */
export function verifyNshManifestBytes(
  manifestBytes: Uint8Array,
  signatureBase64: string,
  publicKeyPin: string,
): NshManifest {
  const rawPub = decodeEd25519PublicKeyPin(publicKeyPin);
  const spki = Buffer.concat([ED25519_SPKI_PREFIX, rawPub]);
  const publicKey = createPublicKey({ key: spki, format: "der", type: "spki" });
  const sigBytes = Buffer.from(signatureBase64.trim(), "base64");
  if (sigBytes.length !== 64) {
    throw new Error("Invalid NSH manifest signature length.");
  }
  const framed = Buffer.concat([NSH_UPDATER_SIGNATURE_CONTEXT, Buffer.from(manifestBytes)]);
  if (!cryptoVerify(null, framed, publicKey, sigBytes)) {
    throw new Error("NSH manifest Ed25519 signature verification failed.");
  }
  const parsed: unknown = JSON.parse(Buffer.from(manifestBytes).toString("utf8"));
  return nshManifestSchema.parse(parsed);
}

/**
 * Signs a Sigo-owned `DesktopMinimumVersion` policy into a `sigo-release` `SignedManifestEnvelope`
 * (`{ payload: base64url, signature: base64url }`).
 */
export function signMinimumVersionPolicy(
  policy: DesktopMinimumVersion,
  pkcs8Base64: string,
): SignedManifestEnvelope {
  const validated = desktopMinimumVersionSchema.parse(policy);
  const payloadBytes = Buffer.from(JSON.stringify(validated), "utf8");
  const privateKey = loadEd25519PrivateKey(pkcs8Base64);
  const signature = cryptoSign(null, payloadBytes, privateKey);
  return signedManifestEnvelopeSchema.parse({
    payload: payloadBytes.toString("base64url"),
    signature: signature.toString("base64url"),
  });
}

/**
 * Verifies a signed `minimum-version.json` envelope against a pinned Ed25519 public key.
 */
export function verifyMinimumVersionEnvelope(
  envelope: SignedManifestEnvelope,
  publicKeyPin: string,
): DesktopMinimumVersion {
  const checked = signedManifestEnvelopeSchema.parse(envelope);
  const rawPub = decodeEd25519PublicKeyPin(publicKeyPin);
  const spki = Buffer.concat([ED25519_SPKI_PREFIX, rawPub]);
  const publicKey = createPublicKey({ key: spki, format: "der", type: "spki" });
  const payloadBytes = Buffer.from(checked.payload, "base64url");
  const sigBytes = Buffer.from(checked.signature, "base64url");
  if (sigBytes.length !== 64 || !cryptoVerify(null, payloadBytes, publicKey, sigBytes)) {
    throw new Error("Minimum-version policy Ed25519 signature verification failed.");
  }
  const parsed: unknown = JSON.parse(payloadBytes.toString("utf8"));
  return desktopMinimumVersionSchema.parse(parsed);
}
