import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { exportJWK, SignJWT, type JWTPayload } from "jose";
import { Miniflare } from "miniflare";
import { afterEach, describe, test } from "vitest";
import { unstable_getMiniflareWorkerOptions } from "wrangler";

// The Relay Worker on its own (ADR-0040): no API Worker is running, so every answer here comes from Relay alone.
// Its D1 database is migrated with the API's committed migrations, and test rows are inserted directly.

const SERVICE = "https://api.service.test";
const RELAY = "https://relay.service.test";
const WEB = "https://web.test";
const PROTOCOL = "sigo-v1";
const migrations = fileURLToPath(new URL("../../server/migrations", import.meta.url).href);
const script = fileURLToPath(new URL("../dist/index.js", import.meta.url).href);
const config = fileURLToPath(new URL("../wrangler.jsonc", import.meta.url).href);

let relay: Miniflare | undefined;
afterEach(async () => {
  await relay?.dispose();
  relay = undefined;
});

async function startRelay(bindings: Record<string, string> = {}) {
  const { workerOptions } = unstable_getMiniflareWorkerOptions(config);
  const worker = new Miniflare({
    ...workerOptions,
    modules: [{ type: "ESModule", path: script, contents: readFileSync(script) }],
    d1Databases: { DB: randomUUID() },
    bindings: { SIGO_SERVICE_ORIGIN: SERVICE, SIGO_WEB_ORIGIN: WEB, ...bindings },
  });
  relay = worker;
  const db = await worker.getD1Database("DB");
  for (const file of readdirSync(migrations)
    .filter((name) => name.endsWith(".sql"))
    .toSorted()) {
    const statements = readFileSync(join(migrations, file), "utf8")
      .split("--> statement-breakpoint")
      .map((statement) => statement.trim())
      .filter(Boolean);
    await db.batch(statements.map((statement) => db.prepare(statement)));
  }
  return { worker, db };
}

/** Publish an Ed25519 key the way the API stores it, and return a signer for Account JWTs. */
async function publishSigningKey(db: D1Like, expiresAt: number | null = null) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const kid = randomUUID();
  await db
    .prepare(
      "INSERT INTO signing_keys (id, public_key, private_key, alg, crv, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      kid,
      JSON.stringify(await exportJWK(publicKey)),
      "not-read-by-relay",
      "EdDSA",
      "Ed25519",
      Date.now(),
      expiresAt,
    )
    .run();
  return (claims: JWTPayload) =>
    new SignJWT(claims).setProtectedHeader({ alg: "EdDSA", kid }).sign(privateKey);
}

interface D1Like {
  prepare(query: string): { bind(...values: unknown[]): { run(): Promise<unknown> } };
}

async function linkEnvironment(db: D1Like, accountId: string) {
  const environmentId = randomUUID();
  await db
    .prepare(
      "INSERT INTO environment_links (environment_id, account_id, public_key, name, linked_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(environmentId, accountId, "A".repeat(87), "vps", Date.now())
    .run();
  return environmentId;
}

async function upgrade(worker: Miniflare, path: string, token: string, origin = WEB) {
  const response = await worker.dispatchFetch(new URL(path, RELAY).href, {
    headers: {
      Upgrade: "websocket",
      "Sec-WebSocket-Protocol": `${PROTOCOL}, ${token}`,
      Origin: origin,
    },
  });
  response.webSocket?.accept();
  response.webSocket?.close();
  return response.status;
}

describe("Relay Worker", () => {
  test("serves no Account or API route", async () => {
    const { worker } = await startRelay();
    for (const path of [
      "/.well-known/sigo",
      "/api/auth/jwks",
      "/v1/account/environments",
      "/v1/environment-link",
      "/v1/cloud/usage",
      "/oauth/callback",
      "/",
    ]) {
      const response = await worker.dispatchFetch(new URL(path, RELAY).href);
      await response.arrayBuffer();
      assert.equal(response.status, 404, path);
      assert.equal(response.headers.get("cross-origin-resource-policy"), "cross-origin", path);
    }
  });

  test("/version reports the deployed build and is never cached", async () => {
    const local = await startRelay();
    const dev = await local.worker.dispatchFetch(new URL("/version", RELAY).href);
    assert.equal(dev.headers.get("cache-control"), "no-store");
    assert.deepEqual(await dev.json(), { service: "sigo-relay", sha: "dev", release: "dev" });
    await local.worker.dispose();
    const { worker } = await startRelay({ SIGO_RELEASE_SHA: "abc123", SIGO_RELEASE: "r42" });
    const released = await worker.dispatchFetch(new URL("/version", RELAY).href);
    assert.deepEqual(await released.json(), {
      service: "sigo-relay",
      sha: "abc123",
      release: "r42",
    });
  });

  test("admits a browser with an Account JWT verified against the API's keys in D1", async () => {
    const { worker, db } = await startRelay();
    const sign = await publishSigningKey(db);
    const owner = randomUUID();
    const environmentId = await linkEnvironment(db, owner);
    const path = `/v1/environments/${environmentId}/browser`;
    const exp = Math.floor(Date.now() / 1_000) + 900;
    const token = await sign({ iss: SERVICE, aud: SERVICE, sub: owner, exp });

    // Admission passed; with no Host daemon online the Environment answers 503.
    assert.equal(await upgrade(worker, path, token), 503);
    assert.equal(await upgrade(worker, path, token, "https://evil.test"), 403);
    const stranger = await sign({ iss: SERVICE, aud: SERVICE, sub: randomUUID(), exp });
    assert.equal(await upgrade(worker, path, stranger), 403);
    const relayIssued = await sign({ iss: RELAY, aud: RELAY, sub: owner, exp });
    assert.equal(await upgrade(worker, path, relayIssued), 401);
  });

  test("rejects tokens whose key left the API's published key set", async () => {
    const { worker, db } = await startRelay();
    const retired = await publishSigningKey(db, Date.now() - 31 * 24 * 60 * 60 * 1_000);
    const owner = randomUUID();
    const environmentId = await linkEnvironment(db, owner);
    const token = await retired({
      iss: SERVICE,
      aud: SERVICE,
      sub: owner,
      exp: Math.floor(Date.now() / 1_000) + 900,
    });
    assert.equal(await upgrade(worker, `/v1/environments/${environmentId}/browser`, token), 401);
  });
});
