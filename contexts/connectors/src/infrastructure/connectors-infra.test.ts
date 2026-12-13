import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { freezeMcpManifest } from "../domain/mcp-manifest.ts";
import { CONNECTOR_MIGRATIONS } from "./migrations.ts";
import { createConnectorStore } from "./store.ts";
import { createConnectorVault, loadOrCreateVaultMasterKey } from "./vault.ts";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-connectors-infra-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("Envelope-encrypted connector vault", () => {
  test("persists 0600 master key, uses unique per-record DEKs, and fails closed on tampering or AAD mismatch", () => {
    const key1 = loadOrCreateVaultMasterKey(root);
    const key2 = loadOrCreateVaultMasterKey(root);
    expect(key1.equals(key2)).toBe(true);
    expect(key1.byteLength).toBe(32);

    const keyMode = statSync(join(root, "connectors-vault.key")).mode & 0o777;
    expect(keyMode).toBe(0o600);

    const vault = createConnectorVault(key1);
    const aad = "env-1:conn_1:github";
    const secret = JSON.stringify({ accessToken: "secret_token_alpha_999" });

    const envA = vault.encrypt(secret, aad);
    const envB = vault.encrypt(secret, aad);
    expect(envA.secretCiphertext).not.toBe(envB.secretCiphertext);
    expect(envA.wrappedDek).not.toBe(envB.wrappedDek);
    expect(envA.secretCiphertext).not.toContain("secret_token_alpha_999");

    expect(vault.decrypt(envA, aad)).toBe(secret);
    const authenticationFailure = /unable to authenticate|bad decrypt/i;
    expect(() => vault.decrypt(envA, "env-1:conn_2:github")).toThrow(authenticationFailure);
    const tamperedBytes = Buffer.from(envA.secretCiphertext, "base64url");
    expect(tamperedBytes.byteLength).toBeGreaterThan(0);
    tamperedBytes[0] = (tamperedBytes[0] ?? 0) ^ 0xff;
    expect(() =>
      vault.decrypt({ ...envA, secretCiphertext: tamperedBytes.toString("base64url") }, aad),
    ).toThrow(authenticationFailure);
  });
});

describe("Connector SQLite migrations and store", () => {
  test("encrypts credentials in bots.sqlite, updates on re-auth without duplicating, and isolates per-Bot grants", () => {
    const dbPath = join(root, "bots.sqlite");
    const sqlite = openNodeSqliteStore(dbPath, { privateDir: true });
    try {
      runNamespaceMigrations(sqlite, [CONNECTOR_MIGRATIONS]);
      const vault = createConnectorVault(loadOrCreateVaultMasterKey(root));
      const store = createConnectorStore({
        sqlite,
        vault,
        environmentId: "env-1",
      });

      const first = store.upsertConnection({
        connectorId: "github",
        kind: "first_party",
        displayName: "GitHub (@octocat)",
        externalAccountId: "gh-42",
        externalAccountLabel: "@octocat",
        apiBaseUrl: "https://api.github.com",
        scopes: ["repo"],
        status: "active",
        secret: { accessToken: "gho_super_secret_token_12345" },
        now: 1_000,
      });
      expect(first.updatedExisting).toBe(false);
      expect(first.connection.status).toBe("active");

      // Independent per-Bot grants over the shared environment connection.
      const grantA = store.setGrant({
        botId: "bot_a",
        connectionId: first.connection.id,
        level: "read",
        ownWriteAuto: false,
        now: 1_100,
      });
      const grantB = store.setGrant({
        botId: "bot_b",
        connectionId: first.connection.id,
        level: "write",
        ownWriteAuto: true,
        now: 1_200,
      });
      expect(grantA.level).toBe("read");
      expect(grantB.level).toBe("write");
      expect(grantB.ownWriteAuto).toBe(true);

      // Re-authorizing the same external account updates the existing connection rather than duplicating it.
      const reauth = store.upsertConnection({
        connectorId: "github",
        kind: "first_party",
        displayName: "GitHub (@octocat)",
        externalAccountId: "gh-42",
        externalAccountLabel: "@octocat",
        apiBaseUrl: "https://api.github.com",
        scopes: ["repo", "read:user"],
        status: "active",
        secret: { accessToken: "gho_rotated_token_67890" },
        now: 2_000,
      });
      expect(reauth.updatedExisting).toBe(true);
      expect(reauth.connection.id).toBe(first.connection.id);
      expect(store.listConnections()).toHaveLength(1);
      expect(store.getDecryptedSecret(first.connection.id)?.accessToken).toBe(
        "gho_rotated_token_67890",
      );
      // Existing per-Bot grants survive re-authorization intact.
      expect(store.getGrant("bot_a", first.connection.id)?.level).toBe("read");
      expect(store.getGrant("bot_b", first.connection.id)?.level).toBe("write");

      // Plaintext token must NEVER exist in the raw SQLite database file on disk.
      sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE);");
      const rawDb = readFileSync(dbPath);
      expect(rawDb.includes(Buffer.from("gho_rotated_token_67890"))).toBe(false);
      expect(rawDb.includes(Buffer.from("gho_super_secret_token_12345"))).toBe(false);

      // One-time OAuth state consumption rejects replay and expiry.
      store.saveOAuthState({
        state: "oauth_state_abcdef1234567890",
        connectorId: "github",
        botId: "bot_a",
        codeVerifier: "verifier_xyz",
        redirectUri: "https://relay.example.com/oauth/callback",
        returnTo: "http://127.0.0.1:4173/oauth/callback",
        apiBaseUrl: "https://api.github.com",
        oauthTokenUrl: "https://github.com/login/oauth/access_token",
        clientId: "sigo-client",
        scopes: ["repo"],
        grantLevel: "write",
        ownWriteAuto: true,
        expiresAt: 5_000,
        now: 2_500,
      });
      const consumed = store.consumeOAuthState("oauth_state_abcdef1234567890", 3_000);
      expect(consumed?.codeVerifier).toBe("verifier_xyz");
      expect(store.consumeOAuthState("oauth_state_abcdef1234567890", 3_100)).toBeUndefined();

      // Disconnect wipes secret and marks status disconnected.
      const disconnected = store.disconnectConnection(first.connection.id, 4_000);
      expect(disconnected?.status).toBe("disconnected");
      expect(store.getDecryptedSecret(first.connection.id)).toBeUndefined();

      // MCP frozen manifest roundtrip.
      const mcpConn = store.upsertConnection({
        connectorId: "mcp",
        kind: "mcp",
        displayName: "Docs MCP",
        externalAccountId: "https://mcp.example.com",
        externalAccountLabel: "https://mcp.example.com",
        apiBaseUrl: "https://mcp.example.com",
        mcpServerUrl: "https://mcp.example.com",
        scopes: [],
        status: "active",
        secret: { bearerToken: "mcp_bearer_999" },
        now: 4_500,
      });
      const frozen = freezeMcpManifest({
        connectionId: mcpConn.connection.id,
        serverUrl: "https://mcp.example.com",
        serverName: "Docs MCP",
        liveTools: [
          {
            name: "search",
            description: "Search docs",
            inputSchema: { type: "object", properties: { q: { type: "string" } } },
            readOnlyHint: true,
          },
        ],
        approvedBy: "This computer",
        now: 4_500,
      });
      store.saveMcpManifest(frozen, 4_500);
      const reloaded = store.getConnection(mcpConn.connection.id);
      expect(reloaded?.mcpManifest?.manifestHash).toBe(frozen.manifestHash);
      expect(reloaded?.mcpManifest?.tools[0]?.name).toBe("search");
    } finally {
      sqlite.close();
    }
  });

  test("quarantines only connections whose credentials the current vault key cannot read", () => {
    const sqlite = openNodeSqliteStore(join(root, "bots.sqlite"), { privateDir: true });
    try {
      runNamespaceMigrations(sqlite, [CONNECTOR_MIGRATIONS]);
      const connection = (store: ReturnType<typeof createConnectorStore>, id: string) =>
        store.upsertConnection({
          connectorId: id === "gh" ? "github" : "linear",
          kind: "first_party",
          displayName: id,
          externalAccountId: id,
          externalAccountLabel: id,
          apiBaseUrl: "https://example.test",
          scopes: [],
          status: "active",
          secret: { accessToken: `token-${id}` },
          now: 1_000,
        }).connection;
      const original = createConnectorVault(loadOrCreateVaultMasterKey(root));
      const before = createConnectorStore({ sqlite, vault: original, environmentId: "env-1" });
      const lost = connection(before, "gh");
      const ciphertext = sqlite.get(
        "SELECT secret_ciphertext FROM conn_connections WHERE id = ?",
        lost.id,
      );

      // A replaced key can no longer read the earlier record.
      const replaced = createConnectorVault(Buffer.alloc(32, 7));
      const after = createConnectorStore({ sqlite, vault: replaced, environmentId: "env-1" });
      const kept = connection(after, "lin");

      expect(after.quarantineUnreadableConnections(2_000)).toBe(1);
      expect(after.getConnection(lost.id)).toMatchObject({ status: "reauth_required" });
      expect(after.getConnection(kept.id)).toMatchObject({ status: "active" });
      expect(after.getDecryptedSecret(kept.id)).toEqual({ accessToken: "token-lin" });
      // The ciphertext stays so the original key can still recover it.
      expect(
        sqlite.get("SELECT secret_ciphertext FROM conn_connections WHERE id = ?", lost.id),
      ).toEqual(ciphertext);
      expect(before.getDecryptedSecret(lost.id)).toEqual({ accessToken: "token-gh" });
      // Quarantine is idempotent.
      expect(after.quarantineUnreadableConnections(3_000)).toBe(0);
    } finally {
      sqlite.close();
    }
  });
});
