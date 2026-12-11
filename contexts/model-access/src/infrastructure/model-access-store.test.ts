import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";
import { afterEach, describe, expect, it } from "vitest";

import { MODEL_ACCESS_NAMESPACE, MODEL_ACCESS_TABLE_PREFIX } from "../contract.ts";
import { loadOrCreateMasterKey, openEnvelope, sealEnvelope } from "./envelope-crypto.ts";
import { MODEL_ACCESS_MIGRATIONS } from "./migrations.ts";
import { createModelAccessStore } from "./model-access-store.ts";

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
    runNamespaceMigrations(sqlite, [MODEL_ACCESS_MIGRATIONS]);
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
        "model_credentials",
        "model_host_runtimes",
        "model_quota_queue",
        "model_quota_windows",
        "model_slots",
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
      const saved = store.upsertCredential({
        id: "cred-anthropic",
        label: "Personal Anthropic",
        provider: "anthropic",
        mode: "byok_api",
        apiKey: secretApiKey,
        modelId: "claude-sonnet-4-5",
        verifiedAt: 1_700_000_000_000,
        now: 1_700_000_000_000,
      });

      expect(saved.keyHint).toBe("sk-a...cdef");
      expect("apiKey" in saved).toBe(false);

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
      ).toThrow(/authenticate|unsupported/i);

      // Fresh seal uses unique random DEK + IVs.
      const envA = sealEnvelope("secret", masterKey, "aad-1");
      const envB = sealEnvelope("secret", masterKey, "aad-1");
      expect(envA).not.toBe(envB);
      expect(openEnvelope(envA, masterKey, "aad-1")).toBe("secret");
    } finally {
      sqlite.close();
    }
  });

  it("stores environment and per-Bot ModelSlotConfig and coalesces quota events in place", () => {
    const { sqlite, store } = setupStore();
    try {
      const envSlots = store.upsertSlots({
        scopeId: "environment",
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
        defaultCodingCli: "claude-code",
        now: 1_000,
      });
      expect(envSlots.scopeId).toBe("environment");
      expect(store.getSlots("environment")?.routineCheap.modelId).toBe("gpt-4o-mini");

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
});
