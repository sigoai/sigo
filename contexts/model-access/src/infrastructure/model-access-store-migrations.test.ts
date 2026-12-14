import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";
import { afterEach, describe, expect, it } from "vitest";

import { MODEL_ACCESS_NAMESPACE } from "../contract.ts";
import { BOTS_TABLE_STUB } from "./bots-table-stub.test-support.ts";
import { loadOrCreateMasterKey, sealEnvelope } from "./envelope-crypto.ts";
import { MODEL_ACCESS_MIGRATIONS } from "./migrations.ts";
import { ProviderCredentialConflictError, createModelAccessStore } from "./model-access-store.ts";

describe("model-access credential schema migrations (v6 -> v8)", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("migrates v6 credentials to v7: copies modelId into slots, merges duplicate listed providers, marks pending verification, and is repeatable", () => {
    const dir = mkdtempSync(join(tmpdir(), "sigo-model-v7-"));
    dirs.push(dir);
    const sqlite = openNodeSqliteStore(join(dir, "bots.sqlite"), { privateDir: true });
    try {
      const throughV6 = {
        ...MODEL_ACCESS_MIGRATIONS,
        migrations: MODEL_ACCESS_MIGRATIONS.migrations.filter((m) => m.version <= 6),
      };
      runNamespaceMigrations(sqlite, [BOTS_TABLE_STUB, throughV6]);
      const masterKey = loadOrCreateMasterKey(dir);

      const insertCred = (row: {
        id: string;
        env: string;
        label: string;
        provider: string;
        mode: string;
        baseUrl: string | null;
        modelId: string;
        keyHint: string;
        verifiedAt: number | null;
        updatedAt: number;
      }) => {
        sqlite.run(
          `INSERT INTO model_credentials (
            id, environment_id, label, provider, mode, base_url, model_id,
            key_hint, encrypted_key_json, verified_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          row.id,
          row.env,
          row.label,
          row.provider,
          row.mode,
          row.baseUrl,
          row.modelId,
          row.keyHint,
          sealEnvelope(
            `secret-${row.id}`,
            masterKey,
            `sigo:model-credential:v1:${row.env}:${row.id}`,
          ),
          row.verifiedAt,
          100,
          row.updatedAt,
        );
      };

      // Two duplicate Anthropic credentials on env-1: cred_ant_recent has newer verified_at so it wins,
      // even though cred_ant_older has a newer updated_at.
      insertCred({
        id: "cred_ant_older",
        env: "env-1",
        label: "Older Anthropic",
        provider: "anthropic",
        mode: "byok_api",
        baseUrl: null,
        modelId: "claude-opus-4-1",
        keyHint: "sk-a...1111",
        verifiedAt: 1_000,
        updatedAt: 5_000,
      });
      insertCred({
        id: "cred_ant_recent",
        env: "env-1",
        label: "Recent Anthropic",
        provider: "anthropic",
        mode: "byok_api",
        baseUrl: null,
        modelId: "claude-sonnet-4-5",
        keyHint: "sk-a...2222",
        verifiedAt: 2_000,
        updatedAt: 3_000,
      });
      // Rejected OpenAI credential (verified_at IS NULL) on env-1.
      insertCred({
        id: "cred_oai_rejected",
        env: "env-1",
        label: "Rejected OpenAI",
        provider: "openai",
        mode: "byok_api",
        baseUrl: null,
        modelId: "gpt-4o",
        keyHint: "sk-p...3333",
        verifiedAt: null,
        updatedAt: 1_500,
      });
      // Two custom endpoints on env-1: BOTH must survive (custom allows multiple per environment).
      insertCred({
        id: "cred_custom_1",
        env: "env-1",
        label: "Custom 1",
        provider: "custom",
        mode: "custom_https",
        baseUrl: "https://gw1.example.com/v1",
        modelId: "llama3.3:70b",
        keyHint: "sk-c...4444",
        verifiedAt: 1_000,
        updatedAt: 1_000,
      });
      insertCred({
        id: "cred_custom_2",
        env: "env-1",
        label: "Custom 2",
        provider: "custom",
        mode: "custom_https",
        baseUrl: "https://gw2.example.com/v1",
        modelId: "qwen2.5-coder:32b",
        keyHint: "sk-c...5555",
        verifiedAt: 1_200,
        updatedAt: 1_200,
      });
      // Another environment with its own Anthropic credential must stay isolated.
      insertCred({
        id: "cred_env2_ant",
        env: "env-2",
        label: "Env 2 Anthropic",
        provider: "anthropic",
        mode: "byok_api",
        baseUrl: null,
        modelId: "claude-haiku-4-5",
        keyHint: "sk-a...6666",
        verifiedAt: 900,
        updatedAt: 900,
      });

      // Bot A pointed to cred_ant_older (with stale modelId on slot) and a custom routine override.
      sqlite.run(
        `INSERT INTO model_bot_models (bot_id, brain_json, routine_cheap_json, updated_at)
         VALUES (?, ?, ?, 500), (?, ?, NULL, 600)`,
        "bot_a",
        JSON.stringify({
          mode: "byok_api",
          provider: "anthropic",
          modelId: "stale-model-id",
          credentialId: "cred_ant_older",
        }),
        JSON.stringify({
          mode: "byok_api",
          provider: "anthropic",
          modelId: "stale-routine-model",
          credentialId: "cred_ant_older",
        }),
        "bot_b",
        JSON.stringify({
          mode: "byok_api",
          provider: "anthropic",
          modelId: "another-stale-model",
          credentialId: "cred_ant_recent",
        }),
      );

      // Run v7 + v8 migrations end-to-end from v6.
      runNamespaceMigrations(sqlite, [BOTS_TABLE_STUB, MODEL_ACCESS_MIGRATIONS]);

      const storeEnv1 = createModelAccessStore(sqlite, "env-1", masterKey);
      const storeEnv2 = createModelAccessStore(sqlite, "env-2", masterKey);

      // Duplicate Anthropic collapsed to cred_ant_recent; custom_1 & custom_2 both kept; env-2 kept.
      const env1Creds = storeEnv1.listCredentials();
      expect(env1Creds.map((c) => c.id).sort()).toEqual([
        "cred_ant_recent",
        "cred_custom_1",
        "cred_custom_2",
        "cred_oai_rejected",
      ]);
      expect(storeEnv2.listCredentials().map((c) => c.id)).toEqual(["cred_env2_ant"]);

      // Migrated credentials are marked pending verification (`unverified`), or `invalid_key` if previously rejected.
      const keptAnt = storeEnv1.getCredential("cred_ant_recent");
      expect(keptAnt).toMatchObject({
        status: "unverified",
        checkedAt: 2_000,
        keyLast4: "2222",
      });
      const rejectedOai = storeEnv1.getCredential("cred_oai_rejected");
      expect(rejectedOai).toMatchObject({
        status: "invalid_key",
        checkedAt: null,
        keyLast4: "3333",
      });
      const custom1 = storeEnv1.getCredential("cred_custom_1");
      expect(custom1).toMatchObject({
        status: "unverified",
        protocol: "openai-completions",
        keyLast4: "4444",
      });

      // Bot A preserved cred_ant_older's model_id ("claude-opus-4-1") while rewiring credentialId to cred_ant_recent!
      const botA = storeEnv1.getBotModel("bot_a");
      expect(botA?.brain).toEqual({
        mode: "byok_api",
        provider: "anthropic",
        modelId: "claude-opus-4-1",
        credentialId: "cred_ant_recent",
      });
      expect(botA?.routineCheap).toEqual({
        mode: "byok_api",
        provider: "anthropic",
        modelId: "claude-opus-4-1",
        credentialId: "cred_ant_recent",
      });
      // Bot B got cred_ant_recent's model_id ("claude-sonnet-4-5") and still points to cred_ant_recent.
      expect(storeEnv1.getBotModel("bot_b")?.brain).toEqual({
        mode: "byok_api",
        provider: "anthropic",
        modelId: "claude-sonnet-4-5",
        credentialId: "cred_ant_recent",
      });

      // Repeatability: running namespace migrations again is a clean no-op.
      const secondRun = runNamespaceMigrations(sqlite, [BOTS_TABLE_STUB, MODEL_ACCESS_MIGRATIONS]);
      expect(secondRun.applied).toEqual([]);
    } finally {
      sqlite.close();
    }
  });

  it("migrates v7 credentials to v8: drops legacy columns while preserving rows, secrets, metadata, and partial unique index", () => {
    const dir = mkdtempSync(join(tmpdir(), "sigo-model-v8-"));
    dirs.push(dir);
    const sqlite = openNodeSqliteStore(join(dir, "bots.sqlite"), { privateDir: true });
    try {
      const throughV7 = {
        ...MODEL_ACCESS_MIGRATIONS,
        migrations: MODEL_ACCESS_MIGRATIONS.migrations.filter((m) => m.version <= 7),
      };
      runNamespaceMigrations(sqlite, [BOTS_TABLE_STUB, throughV7]);
      const masterKey = loadOrCreateMasterKey(dir);

      const insertV7Row = (row: {
        id: string;
        env: string;
        label: string;
        provider: string;
        mode: string;
        baseUrl: string | null;
        modelId: string;
        keyHint: string;
        keyLast4: string;
        status: string;
        checkedAt: number | null;
        region: string | null;
        protocol: string | null;
        verifiedAt: number | null;
        createdAt: number;
        updatedAt: number;
      }) => {
        sqlite.run(
          `INSERT INTO model_credentials (
            id, environment_id, label, provider, mode, base_url, model_id,
            key_hint, key_last4, status, checked_at, region, protocol,
            encrypted_key_json, verified_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          row.id,
          row.env,
          row.label,
          row.provider,
          row.mode,
          row.baseUrl,
          row.modelId,
          row.keyHint,
          row.keyLast4,
          row.status,
          row.checkedAt,
          row.region,
          row.protocol,
          sealEnvelope(
            `secret-${row.id}`,
            masterKey,
            `sigo:model-credential:v1:${row.env}:${row.id}`,
          ),
          row.verifiedAt,
          row.createdAt,
          row.updatedAt,
        );
      };

      insertV7Row({
        id: "cred_kimi_cn",
        env: "env-1",
        label: "Kimi",
        provider: "kimi",
        mode: "byok_api",
        baseUrl: null,
        modelId: "kimi-k2.5",
        keyHint: "sk-k...7788",
        keyLast4: "7788",
        status: "ok",
        checkedAt: 10_000,
        region: "cn",
        protocol: "openai-completions",
        verifiedAt: 10_000,
        createdAt: 9_000,
        updatedAt: 10_000,
      });
      insertV7Row({
        id: "cred_oai_bad",
        env: "env-1",
        label: "OpenAI",
        provider: "openai",
        mode: "byok_api",
        baseUrl: null,
        modelId: "gpt-5.4",
        keyHint: "sk-p...1122",
        keyLast4: "1122",
        status: "invalid_key",
        checkedAt: 11_000,
        region: null,
        protocol: "openai-completions",
        verifiedAt: null,
        createdAt: 8_000,
        updatedAt: 11_000,
      });
      insertV7Row({
        id: "cred_ds_nocredit",
        env: "env-1",
        label: "DeepSeek",
        provider: "deepseek",
        mode: "byok_api",
        baseUrl: null,
        modelId: "deepseek-chat",
        keyHint: "sk-d...3344",
        keyLast4: "3344",
        status: "out_of_credit",
        checkedAt: 12_000,
        region: null,
        protocol: "openai-completions",
        verifiedAt: 9_500,
        createdAt: 8_500,
        updatedAt: 12_000,
      });
      insertV7Row({
        id: "cred_custom_anth",
        env: "env-1",
        label: "gw.internal",
        provider: "custom",
        mode: "custom_https",
        baseUrl: "https://gw.internal/v1",
        modelId: "claude-gw-sonnet",
        keyHint: "sk-g...5566",
        keyLast4: "5566",
        status: "ok",
        checkedAt: 13_000,
        region: null,
        protocol: "anthropic-messages",
        verifiedAt: 13_000,
        createdAt: 9_500,
        updatedAt: 13_000,
      });

      // Apply v8 migration.
      const appliedV8 = runNamespaceMigrations(sqlite, [BOTS_TABLE_STUB, MODEL_ACCESS_MIGRATIONS]);
      expect(appliedV8.applied).toEqual([
        {
          namespace: MODEL_ACCESS_NAMESPACE,
          version: 8,
          name: "drop_legacy_credential_columns",
        },
      ]);

      // Legacy columns are gone; canonical v8 columns remain.
      const columns = sqlite
        .all("PRAGMA table_info(model_credentials)")
        .map((row) => String(row["name"]))
        .sort();
      expect(columns).toEqual([
        "base_url",
        "checked_at",
        "created_at",
        "encrypted_key_json",
        "environment_id",
        "id",
        "key_last4",
        "mode",
        "protocol",
        "provider",
        "region",
        "status",
        "updated_at",
      ]);

      // All rows, metadata, and encrypted secrets survive intact.
      const store = createModelAccessStore(sqlite, "env-1", masterKey);
      expect(store.getCredential("cred_kimi_cn")).toEqual({
        id: "cred_kimi_cn",
        environmentId: "env-1",
        provider: "kimi",
        mode: "byok_api",
        keyLast4: "7788",
        status: "ok",
        checkedAt: 10_000,
        region: "cn",
        protocol: "openai-completions",
        createdAt: 9_000,
        updatedAt: 10_000,
      });
      expect(store.readDecryptedSecret("cred_kimi_cn")).toBe("secret-cred_kimi_cn");
      expect(store.getCredential("cred_oai_bad")).toMatchObject({
        status: "invalid_key",
        checkedAt: 11_000,
        keyLast4: "1122",
      });
      expect(store.getCredential("cred_ds_nocredit")).toMatchObject({
        status: "out_of_credit",
        checkedAt: 12_000,
        keyLast4: "3344",
      });
      expect(store.getCredential("cred_custom_anth")).toMatchObject({
        baseUrl: "https://gw.internal/v1",
        protocol: "anthropic-messages",
        keyLast4: "5566",
      });

      // Partial unique index `model_credentials_env_provider_uniq` is preserved after table rebuild.
      expect(() =>
        store.saveCredential({
          id: "cred_kimi_dup",
          provider: "kimi",
          mode: "byok_api",
          apiKey: "sk-kimi-dup-9999",
          now: 20_000,
        }),
      ).toThrow(ProviderCredentialConflictError);

      // Re-running v8 migration is safe and idempotent.
      sqlite.run(
        "DELETE FROM schema_migrations WHERE namespace = ? AND version = 8",
        MODEL_ACCESS_NAMESPACE,
      );
      const rerun = runNamespaceMigrations(sqlite, [BOTS_TABLE_STUB, MODEL_ACCESS_MIGRATIONS]);
      expect(rerun.applied).toEqual([
        {
          namespace: MODEL_ACCESS_NAMESPACE,
          version: 8,
          name: "drop_legacy_credential_columns",
        },
      ]);
      expect(store.listCredentials()).toHaveLength(4);
      expect(store.readDecryptedSecret("cred_custom_anth")).toBe("secret-cred_custom_anth");
    } finally {
      sqlite.close();
    }
  });
});
