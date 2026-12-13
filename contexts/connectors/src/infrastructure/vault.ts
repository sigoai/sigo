import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const VAULT_KEY_FILE = "connectors-vault.key";
const KEY_BYTES = 32;
const IV_BYTES = 12;

/** Envelope-encrypted credential blob stored inside `conn_connections`. */
export interface EncryptedSecretEnvelope {
  readonly keyVersion: number;
  readonly wrappedDek: string;
  readonly dekIv: string;
  readonly dekTag: string;
  readonly secretCiphertext: string;
  readonly secretIv: string;
  readonly secretTag: string;
}

/** Local AES-256-GCM envelope encryption vault for connector tokens and API credentials. */
export interface ConnectorVault {
  encrypt(plaintext: string, aad: string): EncryptedSecretEnvelope;
  decrypt(envelope: EncryptedSecretEnvelope, aad: string): string;
}

/**
 * Load or create the environment-local 256-bit Key Encryption Key (KEK) stored at
 * `$SIGO_STATE_DIR/connectors-vault.key` (`0600`). Never leaves the host Environment.
 */
export function loadOrCreateVaultMasterKey(stateDirectory: string): Buffer {
  mkdirSync(stateDirectory, { recursive: true, mode: 0o700 });
  const keyPath = join(stateDirectory, VAULT_KEY_FILE);
  const stored = readVaultMasterKey(stateDirectory);
  if (stored) return stored;
  const key = randomBytes(KEY_BYTES);
  writeFileSync(keyPath, `${key.toString("base64url")}\n`, { mode: 0o600 });
  chmodSync(keyPath, 0o600);
  return key;
}

export function readVaultMasterKey(stateDirectory: string): Buffer | undefined {
  let raw: string;
  try {
    raw = readFileSync(join(stateDirectory, VAULT_KEY_FILE), "utf8").trim();
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
  const decoded = Buffer.from(raw, "base64url");
  if (decoded.byteLength !== KEY_BYTES || decoded.toString("base64url") !== raw)
    throw new Error("Invalid connector vault master key.");
  return decoded;
}

/** Construct an AES-256-GCM envelope-encryption vault wrapping a fresh per-record DEK with the local KEK. */
export function createConnectorVault(masterKey: Buffer): ConnectorVault {
  if (masterKey.byteLength !== KEY_BYTES) {
    throw new Error(`Connector vault master key must be ${KEY_BYTES} bytes.`);
  }

  return {
    encrypt(plaintext: string, aad: string): EncryptedSecretEnvelope {
      const aadBytes = Buffer.from(aad, "utf8");
      const dek = randomBytes(KEY_BYTES);

      const secretIv = randomBytes(IV_BYTES);
      const dataCipher = createCipheriv("aes-256-gcm", dek, secretIv);
      dataCipher.setAAD(aadBytes);
      const secretCiphertext = Buffer.concat([
        dataCipher.update(plaintext, "utf8"),
        dataCipher.final(),
      ]);
      const secretTag = dataCipher.getAuthTag();

      const dekIv = randomBytes(IV_BYTES);
      const wrapCipher = createCipheriv("aes-256-gcm", masterKey, dekIv);
      wrapCipher.setAAD(aadBytes);
      const wrappedDek = Buffer.concat([wrapCipher.update(dek), wrapCipher.final()]);
      const dekTag = wrapCipher.getAuthTag();

      // Zero ephemeral DEK buffer after wrapping.
      dek.fill(0);

      return {
        keyVersion: 1,
        wrappedDek: wrappedDek.toString("base64url"),
        dekIv: dekIv.toString("base64url"),
        dekTag: dekTag.toString("base64url"),
        secretCiphertext: secretCiphertext.toString("base64url"),
        secretIv: secretIv.toString("base64url"),
        secretTag: secretTag.toString("base64url"),
      };
    },

    decrypt(envelope: EncryptedSecretEnvelope, aad: string): string {
      const aadBytes = Buffer.from(aad, "utf8");
      const wrapDecipher = createDecipheriv(
        "aes-256-gcm",
        masterKey,
        Buffer.from(envelope.dekIv, "base64url"),
      );
      wrapDecipher.setAAD(aadBytes);
      wrapDecipher.setAuthTag(Buffer.from(envelope.dekTag, "base64url"));
      const dek = Buffer.concat([
        wrapDecipher.update(Buffer.from(envelope.wrappedDek, "base64url")),
        wrapDecipher.final(),
      ]);

      try {
        const dataDecipher = createDecipheriv(
          "aes-256-gcm",
          dek,
          Buffer.from(envelope.secretIv, "base64url"),
        );
        dataDecipher.setAAD(aadBytes);
        dataDecipher.setAuthTag(Buffer.from(envelope.secretTag, "base64url"));
        const plaintext = Buffer.concat([
          dataDecipher.update(Buffer.from(envelope.secretCiphertext, "base64url")),
          dataDecipher.final(),
        ]);
        return plaintext.toString("utf8");
      } finally {
        dek.fill(0);
      }
    },
  };
}
