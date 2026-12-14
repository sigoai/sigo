import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";
import { afterEach, describe, expect, it } from "vitest";

import {
  MODEL_ACCESS_NAMESPACE,
  MODEL_ACCESS_TABLE_PREFIX,
  codingPlanTarget,
} from "../contract.ts";
import { BOTS_TABLE_STUB } from "./bots-table-stub.test-support.ts";
import { loadOrCreateMasterKey, openEnvelope, sealEnvelope } from "./envelope-crypto.ts";
import { MODEL_ACCESS_MIGRATIONS } from "./migrations.ts";
import { ProviderCredentialConflictError, createModelAccessStore } from "./model-access-store.ts";

describe("model-access migrations, envelope encryption, and store", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function setupStore() {
    const dir = mkdtempSync(join(tmpdir(), "sigo-model-store-"));
    dirs.push(dir);
    const sqlite = openNodeSqliteStore(join(dir, "bots.sqlite"), { privateDir: true });
    runNamespaceMigrations(sqlite, [BOTS_TABLE_STUB, MODEL_ACCESS_MIGRATIONS]);
    const masterKey = loadOrCreateMasterKey(dir);
    const store = createModelAccessStore(sqlite, "env-local-1", masterKey);
    return { dir, sqlite, masterKey, store };
  }

  it("applies model_* namespace migrations cleanly and enforces prefix discipline", () => {
    const { sqlite } = setupStore();
    try {
      expect(MODEL_ACCESS_MIGRATIONS.namespace).toBe(MODEL_ACCESS_NAMESPACE);
      expect(MODEL_ACCESS_MIGRATIONS.prefix).toBe(MODEL_ACCESS_TABLE_PREFIX);
      const tables = sqlite.all(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'model_%' ORDER BY name",
      );
      expect(tables.map((row) => row["name"])).toEqual([
        "model_bot_models",
        "model_credentials",
        "model_host_runtimes",
        "model_quota_queue",
        "model_quota_windows",
      ]);
    } finally {
      sqlite.close();
    }
  });

  it("persists host runtime discovery with absolute path, version, and login status", () => {
    const { sqlite, store } = setupStore();
    try {
      store.saveCliDetections([
        {
          id: "codex",
          binary: "codex",
          displayName: "Codex",
          detected: true,
          status: "sign_in_required",
          executablePath: "/opt/homebrew/bin/codex",
          version: "codex-cli 0.175.0",
          brainAdapterKind: "codex-app-server",
          codingRunCommand: "codex",
          updatedAt: 10,
        },
        {
          id: "antigravity",
          binary: "agy",
          displayName: "Antigravity",
          detected: false,
          status: "not_found",
          brainAdapterKind: "antigravity-acp",
          codingRunCommand: "agy",
          updatedAt: 10,
        },
      ]);
      store.saveCliDetections([
        {
          id: "codex",
          binary: "codex",
          displayName: "Codex",
          detected: true,
          status: "ready",
          executablePath: "/opt/homebrew/bin/codex",
          version: "codex-cli 0.176.0",
          brainAdapterKind: "codex-app-server",
          codingRunCommand: "codex",
          updatedAt: 20,
        },
      ]);

      expect(store.listCliDetections()).toEqual([
        {
          id: "antigravity",
          binary: "agy",
          displayName: "Antigravity",
          detected: false,
          status: "not_found",
          brainAdapterKind: "antigravity-acp",
          codingRunCommand: "agy",
          updatedAt: 10,
        },
        {
          id: "codex",
          binary: "codex",
          displayName: "Codex",
          detected: true,
          status: "ready",
          executablePath: "/opt/homebrew/bin/codex",
          version: "codex-cli 0.176.0",
          brainAdapterKind: "codex-app-server",
          codingRunCommand: "codex",
          updatedAt: 20,
        },
      ]);
    } finally {
      sqlite.close();
    }
  });

  it("envelope-encrypts credentials at rest so plaintext never appears in bots.sqlite", () => {
    const { sqlite, store, masterKey } = setupStore();
    try {
      const secretApiKey = "sk-ant-secret-key-9876543210-abcdef";
      const saved = store.saveCredential({
        id: "cred-anthropic",
        provider: "anthropic",
        mode: "byok_api",
        apiKey: secretApiKey,
        status: "ok",
        checkedAt: 1_700_000_000_000,
        now: 1_700_000_000_000,
      });

      expect(saved.keyLast4).toBe("cdef");
      expect("apiKey" in saved).toBe(false);
      expect("modelId" in saved).toBe(false);
      expect("label" in saved).toBe(false);
      expect("verifiedAt" in saved).toBe(false);
      expect("keyHint" in saved).toBe(false);

      // Raw database row must hold only ciphertext, never the plaintext secret.
      const rawRow = sqlite.get(
        "SELECT encrypted_key_json FROM model_credentials WHERE id = ?",
        "cred-anthropic",
      );
      const encryptedJson = rawRow?.["encrypted_key_json"];
      expect(typeof encryptedJson).toBe("string");
      expect(encryptedJson).not.toContain(secretApiKey);

      // Decrypting with the environment master key recovers the exact key; wrong AAD fails closed.
      expect(store.readDecryptedSecret("cred-anthropic")).toBe(secretApiKey);
      expect(() =>
        openEnvelope(String(encryptedJson), masterKey, "sigo:model-credential:v1:wrong-env:x"),
      ).toThrow(/authenticate|unsupported|bad decrypt/i);

      // Fresh seal uses unique random DEK + IVs.
      const envA = sealEnvelope("secret", masterKey, "aad-1");
      const envB = sealEnvelope("secret", masterKey, "aad-1");
      expect(envA).not.toBe(envB);
      expect(openEnvelope(envA, masterKey, "aad-1")).toBe("secret");
    } finally {
      sqlite.close();
    }
  });

  it("stores the Bot model per Bot and coalesces quota events in place", () => {
    const { sqlite, store } = setupStore();
    try {
      const saved = store.upsertBotModel({
        botId: "bot_1",
        brain: {
          mode: "subscription_cli",
          provider: "claude-agent-sdk",
          modelId: "claude-sonnet-4-5",
          cliKind: "claude-code",
        },
        routineCheap: {
          mode: "byok_api",
          provider: "openai",
          modelId: "gpt-4o-mini",
          credentialId: "cred-openai",
        },
        now: 1_000,
      });
      expect(saved.botId).toBe("bot_1");
      expect(store.getBotModel("bot_1")?.routineCheap.modelId).toBe("gpt-4o-mini");
      expect(store.deleteBotModel("bot_1")).toBe(true);
      expect(store.getBotModel("bot_1")).toBeUndefined();

      // Repeated events with identical (subscriptionKey, targetKey, source, entityKey) coalesce in place.
      const first = store.enqueueQuotaEvent({
        subscriptionKey: "cli:claude-code",
        targetKey: "task:bot_1:task_41",
        botId: "bot_1",
        taskId: "task_41",
        source: "github_webhook",
        entityKey: "pr#41",
        payload: { commit: "aaa" },
        now: 2_000,
      });
      const second = store.enqueueQuotaEvent({
        subscriptionKey: "cli:claude-code",
        targetKey: "task:bot_1:task_41",
        botId: "bot_1",
        taskId: "task_41",
        source: "github_webhook",
        entityKey: "pr#41",
        payload: { commit: "bbb" },
        now: 3_000,
      });

      expect(first.eventCount).toBe(1);
      expect(second.eventCount).toBe(2);
      expect(second.firstSeenAt).toBe(2_000);
      expect(second.lastSeenAt).toBe(3_000);
      expect(second.latestPayload).toEqual({ commit: "bbb" });
      expect(store.listQueuedEvents("cli:claude-code")).toHaveLength(1);
    } finally {
      sqlite.close();
    }
  });

  it("migrates the environment default Bot model into every Bot without its own and drops it", () => {
    const dir = mkdtempSync(join(tmpdir(), "sigo-model-store-"));
    dirs.push(dir);
    const sqlite = openNodeSqliteStore(join(dir, "bots.sqlite"), { privateDir: true });
    try {
      const beforeBotModels = {
        ...MODEL_ACCESS_MIGRATIONS,
        migrations: MODEL_ACCESS_MIGRATIONS.migrations.filter((m) => m.version <= 2),
      };
      runNamespaceMigrations(sqlite, [BOTS_TABLE_STUB, beforeBotModels]);
      const codex = JSON.stringify({
        mode: "subscription_cli",
        provider: "codex-app-server",
        modelId: "gpt-5-codex",
        cliKind: "codex",
      });
      const claude = JSON.stringify({
        mode: "subscription_cli",
        provider: "claude-agent-sdk",
        modelId: "claude-sonnet-4-5",
        cliKind: "claude-code",
      });
      sqlite.run("INSERT INTO bot_bots (id) VALUES ('bot_a'), ('bot_b')");
      sqlite.run(
        `INSERT INTO model_slots (scope_id, brain_json, routine_cheap_json, default_coding_cli, updated_at)
         VALUES ('environment', ?, ?, 'codex', 10), ('bot_b', ?, ?, 'claude-code', 20)`,
        codex,
        codex,
        claude,
        claude,
      );

      runNamespaceMigrations(sqlite, [BOTS_TABLE_STUB, MODEL_ACCESS_MIGRATIONS]);

      const store = createModelAccessStore(sqlite, "env-local-1", loadOrCreateMasterKey(dir));
      expect(store.listBotModels().map((model) => [model.botId, model.brain.cliKind])).toEqual([
        ["bot_a", "codex"],
        ["bot_b", "claude-code"],
      ]);
      expect(store.getBotModel("environment")).toBeUndefined();
    } finally {
      sqlite.close();
    }
  });
  it("lets every Bot's Routines follow its Bot model: any Routine model stored before the change is cleared", () => {
    const dir = mkdtempSync(join(tmpdir(), "sigo-model-store-"));
    dirs.push(dir);
    const sqlite = openNodeSqliteStore(join(dir, "bots.sqlite"), { privateDir: true });
    try {
      const beforeFollowing = {
        ...MODEL_ACCESS_MIGRATIONS,
        migrations: MODEL_ACCESS_MIGRATIONS.migrations.filter((m) => m.version <= 3),
      };
      runNamespaceMigrations(sqlite, [BOTS_TABLE_STUB, beforeFollowing]);
      const codex = JSON.stringify(codingPlanTarget("codex"));
      const claude = JSON.stringify(codingPlanTarget("claude-code"));
      // There was never a Routine model UI, so a stored Routine model that differs from the Bot
      // model is the silent default (for example Claude Code), not the owner's choice.
      sqlite.run(
        `INSERT INTO model_bot_models (bot_id, brain_json, routine_cheap_json, updated_at)
         VALUES ('bot_copy', ?, ?, 10), ('bot_silent_default', ?, ?, 20)`,
        codex,
        codex,
        codex,
        claude,
      );

      runNamespaceMigrations(sqlite, [BOTS_TABLE_STUB, MODEL_ACCESS_MIGRATIONS]);

      const store = createModelAccessStore(sqlite, "env-local-1", loadOrCreateMasterKey(dir));
      expect(store.getRoutineModelOverride("bot_copy")).toBeUndefined();
      expect(store.getRoutineModelOverride("bot_silent_default")).toBeUndefined();
      expect(store.getBotModel("bot_silent_default")?.routineCheap.cliKind).toBe("codex");
      store.upsertBotModel({ botId: "bot_copy", brain: codingPlanTarget("claude-code"), now: 30 });
      expect(store.getBotModel("bot_copy")?.routineCheap.cliKind).toBe("claude-code");
    } finally {
      sqlite.close();
    }
  });

  it("clears Routine models stored by a build that already ran the Routine-follows migration", () => {
    const dir = mkdtempSync(join(tmpdir(), "sigo-model-store-"));
    dirs.push(dir);
    const sqlite = openNodeSqliteStore(join(dir, "bots.sqlite"), { privateDir: true });
    try {
      const afterHostedRemoval = {
        ...MODEL_ACCESS_MIGRATIONS,
        migrations: MODEL_ACCESS_MIGRATIONS.migrations.filter((m) => m.version <= 5),
      };
      runNamespaceMigrations(sqlite, [BOTS_TABLE_STUB, afterHostedRemoval]);
      const codex = JSON.stringify(codingPlanTarget("codex"));
      const claude = JSON.stringify(codingPlanTarget("claude-code"));
      sqlite.run(
        `INSERT INTO model_bot_models (bot_id, brain_json, routine_cheap_json, updated_at)
         VALUES ('bot_kept_by_v4', ?, ?, 10)`,
        codex,
        claude,
      );

      runNamespaceMigrations(sqlite, [BOTS_TABLE_STUB, MODEL_ACCESS_MIGRATIONS]);

      const store = createModelAccessStore(sqlite, "env-local-1", loadOrCreateMasterKey(dir));
      expect(store.getRoutineModelOverride("bot_kept_by_v4")).toBeUndefined();
      expect(store.getBotModel("bot_kept_by_v4")?.routineCheap.cliKind).toBe("codex");
    } finally {
      sqlite.close();
    }
  });

  it("drops Hosted selections: a Bot on Hosted reads as No model and a Hosted Routine model follows the Bot model", () => {
    const dir = mkdtempSync(join(tmpdir(), "sigo-model-store-"));
    dirs.push(dir);
    const sqlite = openNodeSqliteStore(join(dir, "bots.sqlite"), { privateDir: true });
    try {
      const beforeHostedRemoval = {
        ...MODEL_ACCESS_MIGRATIONS,
        migrations: MODEL_ACCESS_MIGRATIONS.migrations.filter((m) => m.version <= 4),
      };
      runNamespaceMigrations(sqlite, [BOTS_TABLE_STUB, beforeHostedRemoval]);
      const hosted = JSON.stringify({
        mode: "hosted",
        provider: "sigo-hosted",
        modelId: "sigo-brain-default",
      });
      const codex = JSON.stringify(codingPlanTarget("codex"));
      sqlite.run(
        `INSERT INTO model_bot_models (bot_id, brain_json, routine_cheap_json, updated_at)
         VALUES ('bot_hosted', ?, NULL, 10), ('bot_hosted_routine', ?, ?, 20)`,
        hosted,
        codex,
        hosted,
      );

      runNamespaceMigrations(sqlite, [BOTS_TABLE_STUB, MODEL_ACCESS_MIGRATIONS]);

      const store = createModelAccessStore(sqlite, "env-local-1", loadOrCreateMasterKey(dir));
      expect(store.getBotModel("bot_hosted")).toBeUndefined();
      expect(store.getRoutineModelOverride("bot_hosted_routine")).toBeUndefined();
      expect(store.getBotModel("bot_hosted_routine")?.routineCheap.cliKind).toBe("codex");
    } finally {
      sqlite.close();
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

  it("enforces at most one credential per listed provider per environment while allowing multiple custom endpoints", () => {
    const { sqlite, store, masterKey } = setupStore();
    try {
      const firstAnthropic = store.saveCredential({
        id: "cred-ant-1",
        provider: "anthropic",
        mode: "byok_api",
        apiKey: "sk-ant-first-1111",
        checkedAt: 1_000,
        now: 1_000,
      });
      expect(firstAnthropic.keyLast4).toBe("1111");
      expect(firstAnthropic.status).toBe("ok");

      // Updating the same credential ID in place succeeds.
      const updated = store.saveCredential({
        id: "cred-ant-1",
        provider: "anthropic",
        mode: "byok_api",
        apiKey: "sk-ant-replaced-2222",
        checkedAt: 2_000,
        now: 2_000,
      });
      expect(updated.keyLast4).toBe("2222");

      // Inserting a second listed-provider credential in the same environment violates the partial unique index.
      expect(() =>
        store.saveCredential({
          id: "cred-ant-2",
          provider: "anthropic",
          mode: "byok_api",
          apiKey: "sk-ant-second-3333",
          checkedAt: 3_000,
          now: 3_000,
        }),
      ).toThrow(ProviderCredentialConflictError);

      // A different environment can store its own credential for the same listed provider.
      const otherEnvStore = createModelAccessStore(sqlite, "env-local-2", masterKey);
      expect(
        otherEnvStore.saveCredential({
          id: "cred-ant-env2",
          provider: "anthropic",
          mode: "byok_api",
          apiKey: "sk-ant-env2-4444",
          checkedAt: 3_000,
          now: 3_000,
        }).id,
      ).toBe("cred-ant-env2");

      // Multiple custom endpoints in the same environment are allowed.
      const custom1 = store.saveCredential({
        id: "cred-custom-1",
        provider: "custom",
        mode: "custom_https",
        baseUrl: "https://ollama.example.com/v1",
        apiKey: "sk-custom-1111",
        protocol: "openai-completions",
        checkedAt: 4_000,
        now: 4_000,
      });
      const custom2 = store.saveCredential({
        id: "cred-custom-2",
        provider: "custom",
        mode: "custom_https",
        baseUrl: "https://proxy.example.com",
        apiKey: "sk-custom-2222",
        protocol: "anthropic-messages",
        checkedAt: 5_000,
        now: 5_000,
      });
      expect([custom1.protocol, custom2.protocol]).toEqual([
        "openai-completions",
        "anthropic-messages",
      ]);
      expect(store.listCredentials().filter((c) => c.provider === "custom")).toHaveLength(2);
    } finally {
      sqlite.close();
    }
  });
});
