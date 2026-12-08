import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

const KEY_BYTES = 32;
const IV_BYTES = 12;
const MASTER_KEY_FILENAME = "model-master.key";

const envelopeSchema = z.object({
  v: z.literal(1),
  alg: z.literal("aes-256-gcm"),
  wrappedDek: z.string().min(1),
  dekIv: z.string().min(1),
  dekTag: z.string().min(1),
  ciphertext: z.string().min(1),
  iv: z.string().min(1),
  tag: z.string().min(1),
});

function assertMasterKey(key: Uint8Array): void {
  if (key.byteLength !== KEY_BYTES) {
    throw new Error(`Model access master key must be ${KEY_BYTES} bytes.`);
  }
}

/**
 * Load or atomically generate the environment-scoped 256-bit KEK stored in `$SIGO_STATE_DIR/model-master.key` (`0600`).
 */
export function loadOrCreateMasterKey(stateDirectory: string): Buffer {
  mkdirSync(stateDirectory, { recursive: true, mode: 0o700 });
  try {
    chmodSync(stateDirectory, 0o700);
  } catch {
    // Best-effort permission hardening on platforms with restricted chmod semantics.
  }
  const keyPath = join(stateDirectory, MASTER_KEY_FILENAME);
  if (existsSync(keyPath)) {
    const raw = readFileSync(keyPath, "utf8").trim();
    const decoded = Buffer.from(raw, "base64url");
    if (decoded.byteLength !== KEY_BYTES) {
      throw new Error("Stored model-master.key has invalid byte length.");
    }
    return decoded;
  }

  const generated = randomBytes(KEY_BYTES);
  const tempPath = `${keyPath}.${randomBytes(6).toString("hex")}.tmp`;
  writeFileSync(tempPath, `${generated.toString("base64url")}\n`, { mode: 0o600 });
  renameSync(tempPath, keyPath);
  try {
    chmodSync(keyPath, 0o600);
  } catch {
    // Best-effort permission hardening on platforms with restricted chmod semantics.
  }
  return generated;
}

/**
 * Envelope-encrypt a plaintext secret with a fresh 256-bit DEK wrapped by the environment master key (AES-256-GCM + AAD).
 */
export function sealEnvelope(plaintext: string, masterKey: Uint8Array, aad: string): string {
  assertMasterKey(masterKey);
  const dek = randomBytes(KEY_BYTES);
  const dekIv = randomBytes(IV_BYTES);
  const dataIv = randomBytes(IV_BYTES);

  const dekCipher = createCipheriv("aes-256-gcm", masterKey, dekIv);
  dekCipher.setAAD(Buffer.from(`dek:${aad}`, "utf8"));
  const wrappedDek = Buffer.concat([dekCipher.update(dek), dekCipher.final()]);
  const dekTag = dekCipher.getAuthTag();

  const dataCipher = createCipheriv("aes-256-gcm", dek, dataIv);
  dataCipher.setAAD(Buffer.from(`data:${aad}`, "utf8"));
  const ciphertext = Buffer.concat([
    dataCipher.update(Buffer.from(plaintext, "utf8")),
    dataCipher.final(),
  ]);
  const tag = dataCipher.getAuthTag();

  return JSON.stringify({
    v: 1,
    alg: "aes-256-gcm",
    wrappedDek: wrappedDek.toString("base64url"),
    dekIv: dekIv.toString("base64url"),
    dekTag: dekTag.toString("base64url"),
    ciphertext: ciphertext.toString("base64url"),
    iv: dataIv.toString("base64url"),
    tag: tag.toString("base64url"),
  });
}

/**
 * Decrypt an envelope-encrypted secret using the environment master key and expected AAD. Fails closed on tampering.
 */
export function openEnvelope(envelopeJson: string, masterKey: Uint8Array, aad: string): string {
  assertMasterKey(masterKey);
  const parsed = envelopeSchema.parse(JSON.parse(envelopeJson));

  const dekDecipher = createDecipheriv(
    "aes-256-gcm",
    masterKey,
    Buffer.from(parsed.dekIv, "base64url"),
  );
  dekDecipher.setAAD(Buffer.from(`dek:${aad}`, "utf8"));
  dekDecipher.setAuthTag(Buffer.from(parsed.dekTag, "base64url"));
  const dek = Buffer.concat([
    dekDecipher.update(Buffer.from(parsed.wrappedDek, "base64url")),
    dekDecipher.final(),
  ]);

  const dataDecipher = createDecipheriv("aes-256-gcm", dek, Buffer.from(parsed.iv, "base64url"));
  dataDecipher.setAAD(Buffer.from(`data:${aad}`, "utf8"));
  dataDecipher.setAuthTag(Buffer.from(parsed.tag, "base64url"));
  const plaintext = Buffer.concat([
    dataDecipher.update(Buffer.from(parsed.ciphertext, "base64url")),
    dataDecipher.final(),
  ]);
  return plaintext.toString("utf8");
}
