import { randomBytes } from "node:crypto";

import type { SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";

import { maskApiKey, type ModelCredentialSummary } from "../contract.ts";
import { openEnvelope, sealEnvelope } from "./envelope-crypto.ts";
import {
  credentialAad,
  credentialRowSchema,
  mapCredentialRow,
  type UpsertCredentialStoreInput,
} from "./model-access-store-helpers.ts";

export interface CredentialMethods {
  listCredentials(executor?: SqliteExecutor): ModelCredentialSummary[];
  getCredential(id: string, executor?: SqliteExecutor): ModelCredentialSummary | undefined;
  upsertCredential(
    input: UpsertCredentialStoreInput,
    executor?: SqliteExecutor,
  ): ModelCredentialSummary;
  deleteCredential(id: string, executor?: SqliteExecutor): boolean;
  readDecryptedSecret(id: string, executor?: SqliteExecutor): string | undefined;
  markCredentialRejected(id: string, executor?: SqliteExecutor): boolean;
}

export function createCredentialMethods(
  sqlite: SqliteStore,
  environmentId: string,
  masterKey: Uint8Array,
): CredentialMethods {
  function execOf(executor?: SqliteExecutor): SqliteExecutor {
    return executor ?? sqlite;
  }

  return {
    listCredentials(executor) {
      const rows = execOf(executor).all(
        "SELECT * FROM model_credentials WHERE environment_id = ? ORDER BY updated_at DESC, id ASC",
        environmentId,
      );
      return rows.map((row) => mapCredentialRow(row));
    },

    getCredential(id, executor) {
      const row = execOf(executor).get(
        "SELECT * FROM model_credentials WHERE id = ? AND environment_id = ?",
        id,
        environmentId,
      );
      return row ? mapCredentialRow(row) : undefined;
    },

    upsertCredential(input, executor) {
      const exec = execOf(executor);
      const id = input.id ?? `cred_${randomBytes(6).toString("hex")}`;
      const existing = exec.get(
        "SELECT created_at FROM model_credentials WHERE id = ? AND environment_id = ?",
        id,
        environmentId,
      );
      const existingCreatedAt = existing?.["created_at"];
      const createdAt = typeof existingCreatedAt === "number" ? existingCreatedAt : input.now;
      const keyHint = maskApiKey(input.apiKey);
      const encrypted = sealEnvelope(input.apiKey, masterKey, credentialAad(environmentId, id));

      exec.run(
        `INSERT INTO model_credentials (
          id, environment_id, label, provider, mode, base_url, model_id,
          key_hint, encrypted_key_json, verified_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          label = excluded.label,
          provider = excluded.provider,
          mode = excluded.mode,
          base_url = excluded.base_url,
          model_id = excluded.model_id,
          key_hint = excluded.key_hint,
          encrypted_key_json = excluded.encrypted_key_json,
          verified_at = excluded.verified_at,
          updated_at = excluded.updated_at`,
        id,
        environmentId,
        input.label,
        input.provider,
        input.mode,
        input.baseUrl ?? null,
        input.modelId,
        keyHint,
        encrypted,
        input.verifiedAt,
        createdAt,
        input.now,
      );
      const row = exec.get("SELECT * FROM model_credentials WHERE id = ?", id);
      if (!row) throw new Error(`Failed to persist model credential "${id}".`);
      return mapCredentialRow(row);
    },

    deleteCredential(id, executor) {
      const res = execOf(executor).run(
        "DELETE FROM model_credentials WHERE id = ? AND environment_id = ?",
        id,
        environmentId,
      );
      return res.changes > 0;
    },

    readDecryptedSecret(id, executor) {
      const row = execOf(executor).get(
        "SELECT * FROM model_credentials WHERE id = ? AND environment_id = ?",
        id,
        environmentId,
      );
      if (!row) return undefined;
      const parsed = credentialRowSchema.parse(row);
      return openEnvelope(parsed.encrypted_key_json, masterKey, credentialAad(environmentId, id));
    },

    markCredentialRejected(id, executor) {
      return (
        execOf(executor).run(
          "UPDATE model_credentials SET verified_at = NULL WHERE id = ? AND environment_id = ?",
          id,
          environmentId,
        ).changes > 0
      );
    },
  };
}
