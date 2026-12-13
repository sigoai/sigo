import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  CONNECTOR_MIGRATIONS,
  createConnectorStore,
  createConnectorVault,
  loadOrCreateVaultMasterKey,
} from "@sigo/connectors/server";
import { loadEnvironmentId } from "@sigo/environment/server";
import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";
import { expect, test } from "vitest";

import { startHostDaemon } from "../src/daemon.ts";

test("a connector credential the vault cannot read leaves the Host daemon serving", async () => {
  const stateDirectory = mkdtempSync(join(tmpdir(), "sigo-quarantine-"));
  const options = {
    stateDirectory,
    coreSockets: [join(stateDirectory, "missing")],
    port: 0,
    host: "cli" as const,
  };
  try {
    const environmentId = loadEnvironmentId(stateDirectory);
    const databasePath = join(stateDirectory, "bots.sqlite");
    let sqlite = openNodeSqliteStore(databasePath);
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
    // Replace the vault key so the stored credential can no longer be decrypted.
    writeFileSync(
      join(stateDirectory, "connectors-vault.key"),
      Buffer.alloc(32, 1).toString("base64url"),
    );

    const started = await startHostDaemon(options);
    if (started.kind !== "started") throw new Error("The Host daemon did not start.");
    try {
      sqlite = openNodeSqliteStore(databasePath);
      try {
        const store = createConnectorStore({
          sqlite,
          environmentId,
          vault: createConnectorVault(loadOrCreateVaultMasterKey(stateDirectory)),
        });
        expect(store.getConnection(connection.id)).toMatchObject({ status: "reauth_required" });
      } finally {
        sqlite.close();
      }
    } finally {
      await started.hostDaemon.stop();
    }
  } finally {
    rmSync(stateDirectory, { recursive: true, force: true });
  }
});
