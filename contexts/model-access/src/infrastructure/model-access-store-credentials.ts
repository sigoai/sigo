import { randomBytes } from "node:crypto";

import type { SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";

import {
  extractKeyLast4,
  modelCredentialStatusSchema,
  type ByokProviderId,
  type ModelCredentialStatus,
  type ModelCredentialSummary,
  type ModelProviderProtocol,
  type ModelSlotTarget,
  type ProviderEndpointRegion,
} from "../contract.ts";
import { openEnvelope, sealEnvelope } from "./envelope-crypto.ts";
import {
  ProviderCredentialConflictError,
  credentialAad,
  isSqliteUniqueConstraintError,
  mapCredentialRow,
  parseBotModelRow,
  parseCredentialEncryptedKey,
} from "./model-access-store-rows.ts";

export interface SaveCredentialStoreInput {
  readonly id?: string | undefined;
  readonly provider: ByokProviderId;
  readonly mode: "byok_api" | "custom_https";
  readonly apiKey: string;
  readonly baseUrl?: string | undefined;
  readonly status?: ModelCredentialStatus | undefined;
  readonly checkedAt?: number | null | undefined;
  readonly region?: ProviderEndpointRegion | undefined;
  readonly protocol?: ModelProviderProtocol | undefined;
  readonly now: number;
}

export interface ReplaceCredentialSecretStoreInput {
  readonly id: string;
  readonly apiKey: string;
  readonly status: ModelCredentialStatus;
  readonly checkedAt: number;
  readonly region?: ProviderEndpointRegion | undefined;
  readonly now: number;
}

export interface UpdateCredentialCheckStatusStoreInput {
  readonly id: string;
  readonly status: ModelCredentialStatus;
  readonly checkedAt: number;
  readonly region?: ProviderEndpointRegion | undefined;
  readonly now: number;
}

export type DisconnectCredentialStoreResult =
  | { readonly kind: "not_found" }
  | { readonly kind: "in_use"; readonly botIds: readonly string[] }
  | { readonly kind: "disconnected"; readonly updatedBotIds: readonly string[] };

export interface CredentialStoreMethods {
  listCredentials(executor?: SqliteExecutor): ModelCredentialSummary[];
  getCredential(id: string, executor?: SqliteExecutor): ModelCredentialSummary | undefined;
  saveCredential(
    input: SaveCredentialStoreInput,
    executor?: SqliteExecutor,
  ): ModelCredentialSummary;
  /** Atomically replace an existing credential's encrypted key and verification metadata. */
  replaceCredentialSecret(
    input: ReplaceCredentialSecretStoreInput,
    executor?: SqliteExecutor,
  ): ModelCredentialSummary | undefined;
  /** Update status and check timestamps after a live recheck without modifying the secret. */
  updateCredentialCheckStatus(
    input: UpdateCredentialCheckStatusStoreInput,
    executor?: SqliteExecutor,
  ): ModelCredentialSummary | undefined;
  /**
   * Atomically rewire affected Bot models to `replacement` (when provided) and delete the
   * credential in a single SQLite transaction. Returns `in_use` if Bots use it without a replacement.
   */
  disconnectCredential(input: {
    readonly credentialId: string;
    readonly replacement?: ModelSlotTarget | undefined;
    readonly now: number;
  }): DisconnectCredentialStoreResult;
  readDecryptedSecret(id: string, executor?: SqliteExecutor): string | undefined;
  /** Update a saved credential's health status and check timestamp (ADR-0070). */
  updateCredentialStatus(
    id: string,
    status: ModelCredentialStatus,
    checkedAt?: number | null,
    executor?: SqliteExecutor,
  ): { readonly updated: boolean; readonly changed: boolean };
  /** Mark a saved credential as rejected by its provider; saving it again clears the mark. */
  markCredentialRejected(id: string, executor?: SqliteExecutor): boolean;
}

export function createCredentialStoreMethods(
  sqlite: SqliteStore,
  environmentId: string,
  masterKey: Uint8Array,
): CredentialStoreMethods {
  function execOf(executor?: SqliteExecutor): SqliteExecutor {
    return executor ?? sqlite;
  }

  function updateCredentialStatus(
    id: string,
    status: ModelCredentialStatus,
    checkedAt?: number | null,
    executor?: SqliteExecutor,
  ): { readonly updated: boolean; readonly changed: boolean } {
    const exec = execOf(executor);
    const existing = exec.get(
      "SELECT status, checked_at, updated_at FROM model_credentials WHERE id = ? AND environment_id = ?",
      id,
      environmentId,
    );
    if (!existing) return { updated: false, changed: false };
    const previousStatus = modelCredentialStatusSchema.parse(existing["status"]);
    const previousCheckedAt =
      typeof existing["checked_at"] === "number" ? existing["checked_at"] : null;
    const previousUpdatedAt =
      typeof existing["updated_at"] === "number" ? existing["updated_at"] : Date.now();
    const nextCheckedAt = checkedAt === undefined ? previousCheckedAt : checkedAt;
    const nextUpdatedAt = nextCheckedAt ?? previousUpdatedAt;
    const changed = previousStatus !== status;

    const res = exec.run(
      "UPDATE model_credentials SET status = ?, checked_at = ?, updated_at = ? WHERE id = ? AND environment_id = ?",
      status,
      nextCheckedAt,
      nextUpdatedAt,
      id,
      environmentId,
    );
    return { updated: res.changes > 0, changed: res.changes > 0 && changed };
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

    saveCredential(input, executor) {
      const exec = execOf(executor);
      const id = input.id ?? `cred_${randomBytes(6).toString("hex")}`;
      const existing = exec.get(
        "SELECT created_at FROM model_credentials WHERE id = ? AND environment_id = ?",
        id,
        environmentId,
      );
      const existingCreatedAt = existing?.["created_at"];
      const createdAt = typeof existingCreatedAt === "number" ? existingCreatedAt : input.now;
      const keyLast4 = extractKeyLast4(input.apiKey);
      const status: ModelCredentialStatus = input.status ?? "ok";
      const checkedAt = input.checkedAt !== undefined ? input.checkedAt : input.now;
      const encrypted = sealEnvelope(input.apiKey, masterKey, credentialAad(environmentId, id));

      try {
        exec.run(
          `INSERT INTO model_credentials (
          id, environment_id, provider, mode, base_url,
          key_last4, status, checked_at, region, protocol,
          encrypted_key_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          provider = excluded.provider,
          mode = excluded.mode,
          base_url = excluded.base_url,
          key_last4 = excluded.key_last4,
          status = excluded.status,
          checked_at = excluded.checked_at,
          region = excluded.region,
          protocol = excluded.protocol,
          encrypted_key_json = excluded.encrypted_key_json,
          updated_at = excluded.updated_at`,
          id,
          environmentId,
          input.provider,
          input.mode,
          input.baseUrl ?? null,
          keyLast4,
          status,
          checkedAt,
          input.region ?? null,
          input.protocol ?? null,
          encrypted,
          createdAt,
          input.now,
        );
      } catch (error: unknown) {
        if (isSqliteUniqueConstraintError(error)) {
          throw new ProviderCredentialConflictError(input.provider);
        }
        throw error;
      }
      const row = exec.get("SELECT * FROM model_credentials WHERE id = ?", id);
      if (!row) throw new Error(`Failed to persist model credential "${id}".`);
      return mapCredentialRow(row);
    },

    replaceCredentialSecret(input, executor) {
      const exec = execOf(executor);
      const existing = exec.get(
        "SELECT region FROM model_credentials WHERE id = ? AND environment_id = ?",
        input.id,
        environmentId,
      );
      if (!existing) return undefined;
      const keyLast4 = extractKeyLast4(input.apiKey);
      const encrypted = sealEnvelope(
        input.apiKey,
        masterKey,
        credentialAad(environmentId, input.id),
      );
      const nextRegion =
        input.region !== undefined
          ? input.region
          : typeof existing["region"] === "string"
            ? existing["region"]
            : null;
      exec.run(
        `UPDATE model_credentials
         SET key_last4 = ?,
             status = ?,
             checked_at = ?,
             region = ?,
             encrypted_key_json = ?,
             updated_at = ?
         WHERE id = ? AND environment_id = ?`,
        keyLast4,
        input.status,
        input.checkedAt,
        nextRegion,
        encrypted,
        input.now,
        input.id,
        environmentId,
      );
      const row = exec.get(
        "SELECT * FROM model_credentials WHERE id = ? AND environment_id = ?",
        input.id,
        environmentId,
      );
      return row ? mapCredentialRow(row) : undefined;
    },

    updateCredentialCheckStatus(input, executor) {
      const exec = execOf(executor);
      const existing = exec.get(
        "SELECT region FROM model_credentials WHERE id = ? AND environment_id = ?",
        input.id,
        environmentId,
      );
      if (!existing) return undefined;
      const nextRegion =
        input.region !== undefined
          ? input.region
          : typeof existing["region"] === "string"
            ? existing["region"]
            : null;
      exec.run(
        `UPDATE model_credentials
         SET status = ?,
             checked_at = ?,
             region = ?,
             updated_at = ?
         WHERE id = ? AND environment_id = ?`,
        input.status,
        input.checkedAt,
        nextRegion,
        input.now,
        input.id,
        environmentId,
      );
      const row = exec.get(
        "SELECT * FROM model_credentials WHERE id = ? AND environment_id = ?",
        input.id,
        environmentId,
      );
      return row ? mapCredentialRow(row) : undefined;
    },

    disconnectCredential(input) {
      return sqlite.transaction((tx): DisconnectCredentialStoreResult => {
        const existing = tx.get(
          "SELECT id FROM model_credentials WHERE id = ? AND environment_id = ?",
          input.credentialId,
          environmentId,
        );
        if (!existing) return { kind: "not_found" };

        const rawRows = tx.all("SELECT * FROM model_bot_models ORDER BY bot_id ASC");
        const affected: Array<{
          readonly botId: string;
          readonly brain: ModelSlotTarget;
          readonly routineOverride: ModelSlotTarget | undefined;
        }> = [];

        for (const rawRow of rawRows) {
          const parsed = parseBotModelRow(rawRow);
          const usesInBrain = parsed.brain.credentialId === input.credentialId;
          const usesInRoutine = parsed.routineOverride?.credentialId === input.credentialId;
          if (usesInBrain || usesInRoutine) {
            affected.push({
              botId: parsed.botId,
              brain: parsed.brain,
              routineOverride: parsed.routineOverride,
            });
          }
        }

        if (affected.length > 0 && input.replacement === undefined) {
          return { kind: "in_use", botIds: affected.map((item) => item.botId) };
        }

        const updatedBotIds: string[] = [];
        if (input.replacement !== undefined) {
          for (const item of affected) {
            const nextBrain =
              item.brain.credentialId === input.credentialId ? input.replacement : item.brain;
            const nextRoutine =
              item.routineOverride?.credentialId === input.credentialId
                ? input.replacement
                : item.routineOverride;
            tx.run(
              `UPDATE model_bot_models
               SET brain_json = ?,
                   routine_cheap_json = ?,
                   updated_at = ?
               WHERE bot_id = ?`,
              JSON.stringify(nextBrain),
              nextRoutine === undefined ? null : JSON.stringify(nextRoutine),
              input.now,
              item.botId,
            );
            updatedBotIds.push(item.botId);
          }
        }

        tx.run(
          "DELETE FROM model_credentials WHERE id = ? AND environment_id = ?",
          input.credentialId,
          environmentId,
        );
        return { kind: "disconnected", updatedBotIds };
      });
    },

    readDecryptedSecret(id, executor) {
      const row = execOf(executor).get(
        "SELECT * FROM model_credentials WHERE id = ? AND environment_id = ?",
        id,
        environmentId,
      );
      if (!row) return undefined;
      return openEnvelope(
        parseCredentialEncryptedKey(row),
        masterKey,
        credentialAad(environmentId, id),
      );
    },

    updateCredentialStatus,

    markCredentialRejected(id, executor) {
      return updateCredentialStatus(id, "invalid_key", undefined, executor).updated;
    },
  };
}
