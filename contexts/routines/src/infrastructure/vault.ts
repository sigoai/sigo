import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

const VAULT_KEY_FILENAME = "routines-vault.key";

const encryptedEnvelopeSchema = z.object({
  v: z.literal(1),
  iv: z.string().min(1),
  tag: z.string().min(1),
  ct: z.string().min(1),
});

/** AES-256-GCM envelope vault encrypting webhook X25519 private keys and optional HMAC secrets locally. */
export interface RoutineVault {
  encrypt(plaintext: string): string;
  decrypt(envelopeJson: string): string;
}

/**
 * Load or generate the 256-bit environment-local vault master key (`$SIGO_STATE_DIR/routines-vault.key`, `0600`).
 * This key never leaves the host Environment.
 */
export function loadOrCreateRoutineVaultKey(stateDirectory: string): Uint8Array {
  mkdirSync(stateDirectory, { recursive: true, mode: 0o700 });
  const keyPath = join(stateDirectory, VAULT_KEY_FILENAME);
  if (existsSync(keyPath)) {
    const raw = readFileSync(keyPath);
    if (raw.length === 32) return new Uint8Array(raw);
    const decoded = Buffer.from(raw.toString("utf8").trim(), "base64url");
    if (decoded.length === 32) return new Uint8Array(decoded);
    throw new Error("Corrupted routines-vault.key length.");
  }
  const key = randomBytes(32);
  writeFileSync(keyPath, key, { mode: 0o600 });
  chmodSync(keyPath, 0o600);
  return new Uint8Array(key);
}

/** Construct an AES-256-GCM `RoutineVault` from a 32-byte master key. */
export function createRoutineVault(masterKey: Uint8Array): RoutineVault {
  if (masterKey.length !== 32) {
    throw new Error(`RoutineVault requires a 32-byte key (received ${masterKey.length}).`);
  }
  const keyBuf = Buffer.from(masterKey);

  return {
    encrypt(plaintext: string): string {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", keyBuf, iv);
      const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      const tag = cipher.getAuthTag();
      return JSON.stringify({
        v: 1,
        iv: iv.toString("base64url"),
        tag: tag.toString("base64url"),
        ct: encrypted.toString("base64url"),
      });
    },

    decrypt(envelopeJson: string): string {
      const parsed = encryptedEnvelopeSchema.parse(JSON.parse(envelopeJson));
      const iv = Buffer.from(parsed.iv, "base64url");
      const tag = Buffer.from(parsed.tag, "base64url");
      const ct = Buffer.from(parsed.ct, "base64url");
      const decipher = createDecipheriv("aes-256-gcm", keyBuf, iv);
      decipher.setAuthTag(tag);
      const decrypted = Buffer.concat([decipher.update(ct), decipher.final()]);
      return decrypted.toString("utf8");
    },
  };
}
