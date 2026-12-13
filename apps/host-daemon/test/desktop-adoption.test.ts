import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  CONNECTOR_MIGRATIONS,
  createConnectorStore,
  createConnectorVault,
  loadOrCreateVaultMasterKey,
} from "@sigo/connectors/server";
import { loadEnvironmentId, loadRelayIdentity } from "@sigo/environment/server";
import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";
import { expect, test } from "vitest";

import { startHostDaemon } from "../src/daemon.ts";

test("managed startup waits for the Desktop holder and retries adoption after vault validation fails", async () => {
  const stateDirectory = mkdtempSync(join(tmpdir(), "sigo-adoption-"));
  const options = { stateDirectory, coreSockets: [join(stateDirectory, "missing")], port: 0 };
  const desktop = await startHostDaemon({ ...options, host: "desktop" });
  if (desktop.kind !== "started") throw new Error("Could not start legacy Desktop hosting.");
  const startManaged = () =>
    startHostDaemon({ ...options, host: "cli", adoptDesktopState: true, lazyBotRuntime: true });
  const marker = join(stateDirectory, "desktop-adoption-v1");
  const keyPath = join(stateDirectory, "connectors-vault.key");
  try {
    const environmentId = loadEnvironmentId(stateDirectory);
    const { publicKey } = await loadRelayIdentity(stateDirectory);
    let sqlite = openNodeSqliteStore(join(stateDirectory, "bots.sqlite"));
    runNamespaceMigrations(sqlite, [CONNECTOR_MIGRATIONS]);
    const { connection } = createConnectorStore({
      sqlite,
      environmentId,
      vault: createConnectorVault(loadOrCreateVaultMasterKey(stateDirectory)),
    }).upsertConnection({
      connectorId: "github",
      kind: "first_party",
      displayName: "Fixture GitHub",
      externalAccountId: "fixture",
      externalAccountLabel: "Fixture",
      apiBaseUrl: "https://example.test",
      scopes: [],
      status: "active",
      secret: { accessToken: "fixture-credential" },
      now: 1,
    });
    sqlite.close();
    const original = readFileSync(keyPath);
    expect(await startManaged()).toMatchObject({
      kind: "already_running",
      holder: { host: "desktop" },
    });
    expect(existsSync(marker)).toBe(false);
    await desktop.hostDaemon.stop();

    const identity = join(stateDirectory, "environment.sqlite");
    const savedIdentity = join(stateDirectory, "identity-backup");
    renameSync(identity, savedIdentity);
    try {
      await expect(startManaged()).rejects.toThrow("Connector vault adoption failed");
      expect(existsSync(marker)).toBe(false);
    } finally {
      renameSync(savedIdentity, identity);
    }

    writeFileSync(keyPath, Buffer.alloc(32, 1).toString("base64url"));
    await expect(startManaged()).rejects.toThrow("Connector vault adoption failed");
    expect(existsSync(marker)).toBe(false);
    writeFileSync(keyPath, original);
    for (let i = 0; i < 2; i++) {
      const managed = await startManaged();
      if (managed.kind !== "started") throw new Error("Could not start managed hosting.");
      try {
        expect(existsSync(marker)).toBe(true);
        expect(loadEnvironmentId(stateDirectory)).toBe(environmentId);
        expect((await loadRelayIdentity(stateDirectory)).publicKey).toBe(publicKey);
        sqlite = openNodeSqliteStore(join(stateDirectory, "bots.sqlite"));
        try {
          const connectors = createConnectorStore({
            sqlite,
            environmentId,
            vault: createConnectorVault(loadOrCreateVaultMasterKey(stateDirectory)),
          });
          expect(connectors.listConnections()).toHaveLength(1);
          expect(connectors.getDecryptedSecret(connection.id)).toEqual({
            accessToken: "fixture-credential",
          });
        } finally {
          sqlite.close();
        }
      } finally {
        await managed.hostDaemon.stop();
      }
    }
  } finally {
    await desktop.hostDaemon.stop();
    rmSync(stateDirectory, { recursive: true, force: true });
  }
});
