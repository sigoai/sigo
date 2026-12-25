import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, sign, type KeyObject } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { accountTokenSchema } from "@sigo/accounts/contract";
import { RELAY_V2_MAX_FRAME, MAX_RELAY_CHANNELS } from "@sigo/relay/contract";
import { decodeProtectedHeader } from "jose";
import { afterEach, describe, test } from "vitest";
import { z } from "zod";

import {
  createTestAccount,
  seedSigningKey,
  signWithTestKey,
  type TestAccount,
} from "./accounts.ts";
import { link, readLinkTag } from "./environments.ts";
import { created } from "./personal-access-tokens.ts";
import { startService, type TestService } from "./service.ts";

// Seam 1: Host daemon connects to EnvironmentRelay by signing the Relay challenge with the environment private key; "My computers" shows online status, latency, and last seen from this.
// The browser connects to the same environment with an account JWT (verified locally via JWKS). All requests go through the Worker fetch entrypoint against D1 with committed migrations.

const WEB = "https://web.test";
const RELAY_PROTOCOL = "sigo-v2";

interface TestEnvironment {
  id: string;
  publicKey: string;
  signingKey: KeyObject;
}

function createEnvironment(): TestEnvironment {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const raw = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x ?? "", "base64url"),
    Buffer.from(jwk.y ?? "", "base64url"),
  ]);
  return { id: randomUUID(), publicKey: raw.toString("base64url"), signingKey: privateKey };
}

/** Link to account: insert directly into environment_links, matching the post-`sigo login` state (linking flow is covered by SIGO-37 tests). */
async function linkTo(service: TestService, account: TestAccount, environment: TestEnvironment) {
  await (
    await service.d1()
  )
    .prepare(
      "INSERT INTO environment_links (environment_id, account_id, public_key, name, linked_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(environment.id, account.accountId, environment.publicKey, "vps-tokyo", Date.now())
    .run();
}

/** Challenge signature payload written as a literal per spec rather than reusing the implementation. */
function answer(environment: TestEnvironment, nonce: string, signer = environment.signingKey) {
  return sign("sha256", Buffer.from(`Sigo relay v2 host\0${environment.id}\0${nonce}`), {
    key: signer,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
}

interface Socket {
  messages: string[];
  closed: Promise<{ code: number; reason: string }>;
  next(): Promise<string>;
  send(message: string | Uint8Array<ArrayBuffer>): void;
  close(): void;
}

function canDisconnectLink(
  stub: object,
): stub is { disconnectLink(id: string, generation: string): Promise<void> } {
  return typeof Reflect.get(stub, "disconnectLink") === "function";
}

async function openSocket(
  service: TestService,
  path: string,
  protocols: string[],
): Promise<{ status: number; socket?: Socket }> {
  const response = await service.dispatchRelay(path, {
    headers: {
      Upgrade: "websocket",
      "Sec-WebSocket-Protocol": protocols.join(", "),
      Origin: WEB,
    },
  });
  const ws = response.webSocket;
  if (response.status !== 101 || !ws) return { status: response.status };
  const messages: string[] = [];
  const waiters: ((message: string) => void)[] = [];
  ws.addEventListener("message", ({ data }) => {
    const text = typeof data === "string" ? data : new TextDecoder().decode(data);
    const waiter = waiters.shift();
    if (waiter) waiter(text);
    else messages.push(text);
  });
  const closed = new Promise<{ code: number; reason: string }>((resolve) =>
    ws.addEventListener("close", ({ code, reason }) => resolve({ code, reason })),
  );
  ws.accept();
  return {
    status: 101,
    socket: {
      messages,
      closed,
      next: () => {
        const queued = messages.shift();
        if (queued !== undefined) return Promise.resolve(queued);
        return new Promise((resolve) => waiters.push(resolve));
      },
      send: (message) => ws.send(message),
      close: () => ws.close(1000),
    },
  };
}

function hostDaemonPath(environment: TestEnvironment, key = environment.publicKey) {
  return `/v2/environments/${environment.id}/host?key=${key}`;
}

/** Full connect: read challenge, sign it, and wait for Relay confirmation. */
async function connect(service: TestService, environment: TestEnvironment) {
  const { status, socket } = await openSocket(service, hostDaemonPath(environment), [
    RELAY_PROTOCOL,
  ]);
  assert.equal(status, 101);
  assert.ok(socket);
  const challenge = await socket.next();
  assert.match(challenge, /^challenge [A-Za-z0-9_-]{43}$/);
  socket.send("proof " + answer(environment, challenge.slice("challenge ".length)));
  assert.equal(await socket.next(), "ready");
  return socket;
}

async function pairClient(
  service: TestService,
  environment: TestEnvironment,
  host: Socket,
  token: string,
) {
  const path = `/v2/environments/${environment.id}`;
  const pending = openSocket(service, path + "/client", [RELAY_PROTOCOL, token]);
  let offer = await host.next();
  while (offer.startsWith("pool ")) offer = await host.next();
  assert.match(offer, /^dial [0-9a-f-]{36}$/);
  const { socket: data } = await openSocket(service, `${path}/data?ticket=${offer.slice(5)}`, [
    RELAY_PROTOCOL,
  ]);
  assert.ok(data);
  const { status, socket: client } = await pending;
  assert.equal(status, 101);
  assert.ok(client);
  assert.equal(await data.next(), "paired");
  assert.equal(await client.next(), "paired");
  return { client, data };
}

interface ListedEnvironment {
  id: string;
  online: boolean;
  latencyMs: number | null;
  lastSeenAt: string | null;
}

async function listed(service: TestService, account: TestAccount): Promise<ListedEnvironment[]> {
  const response = await service.fetch("/v1/account/environments", {
    headers: { Origin: WEB, Authorization: `Bearer ${account.sessionToken}` },
  });
  assert.equal(response.status, 200);
  const body = (await response.json()) as { environments: ListedEnvironment[] };
  return body.environments;
}

async function accountJwt(service: TestService, account: TestAccount) {
  const response = await service.fetch("/api/auth/token", {
    headers: { Authorization: `Bearer ${account.sessionToken}` },
  });
  assert.equal(response.status, 200);
  return accountTokenSchema.parse(await response.json()).token;
}

async function eventually<T>(read: () => Promise<T>, accept: (value: T) => boolean) {
  const deadline = Date.now() + 5000;
  let value = await read();
  while (!accept(value) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    value = await read();
  }
  return value;
}

describe("Host daemon authenticates to Relay with the Environment key", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  test("account deletion closes Relay sockets for active and pending links", async () => {
    service = await startService();
    const db = await service.d1();
    const owner = await createTestAccount(db);
    const other = await createTestAccount(db);
    const active = createEnvironment();
    const pending = createEnvironment();
    const kept = createEnvironment();
    for (const [account, environment] of [
      [owner, active],
      [owner, pending],
      [other, kept],
    ] as const) {
      assert.equal((await link(service, account, environment)).status, 200);
    }
    const activeSocket = await connect(service, active);
    const { socket: pendingProof } = await openSocket(service, hostDaemonPath(pending), [
      RELAY_PROTOCOL,
    ]);
    assert.ok(pendingProof);
    await pendingProof.next();
    // Exercise both directions of the fixture sockets before testing server-initiated closure.
    pendingProof.send("ping");
    assert.equal(await pendingProof.next(), "pong");
    const keptSocket = await connect(service, kept);
    const ownerJwt = await accountJwt(service, owner);
    const browserPath = `/v2/environments/${active.id}/client`;
    const { client: browser } = await pairClient(service, active, activeSocket, ownerJwt);
    browser.send("ping");
    assert.equal(await browser.next(), "pong");
    await db
      .prepare("UPDATE environment_links SET unlinking = 1 WHERE environment_id = ?")
      .bind(pending.id)
      .run();

    const deleted = await service.fetch("/api/auth/delete-user", {
      method: "POST",
      headers: {
        Origin: WEB,
        Authorization: `Bearer ${owner.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    assert.equal(deleted.status, 200);
    assert.equal((await openSocket(service, browserPath, [RELAY_PROTOCOL, ownerJwt])).status, 403);
    assert.equal((await openSocket(service, hostDaemonPath(active), [RELAY_PROTOCOL])).status, 404);
    assert.deepEqual(
      (await listed(service, other)).map(({ id, online }) => ({ id, online })),
      [{ id: kept.id, online: true }],
    );
    const closed = await Promise.all([activeSocket.closed, pendingProof.closed, browser.closed]);
    assert.deepEqual(
      closed,
      Array.from({ length: 3 }, () => ({ code: 1008, reason: "Computer unlinked" })),
    );
    keptSocket.close();
  });

  test("Relay admits a client with an Account JWT minted from a personal access token", async () => {
    service = await startService();
    const owner = await createTestAccount(await service.d1());
    const environment = createEnvironment();
    assert.equal((await link(service, owner, environment)).status, 200);
    const host = await connect(service, environment);
    const pat = await created(service, owner.sessionToken, { name: "CLI", expiresInDays: 7 });
    const jwt = await accountJwt(service, { ...owner, sessionToken: pat.token });
    const { client } = await pairClient(service, environment, host, jwt);
    client.send("ping");
    assert.equal(await client.next(), "pong");
  });

  test("a failed Relay cleanup blocks admission and resumes once Relay recovers without touching a replacement", async () => {
    service = await startService({
      relayCleanupUnavailable: true,
      bindings: { SIGO_ENVIRONMENT_QUOTA: "2" },
    });
    const db = await service.d1();
    const owner = await createTestAccount(db);
    const environment = createEnvironment();
    // An existing deployment's row lacks a generation column value.
    await linkTo(service, owner, environment);
    const tag = await readLinkTag(service, owner, environment.id);
    assert.match(tag, /^"legacy-\d+"$/);
    const jwt = await accountJwt(service, owner);
    const active = await connect(service, environment);
    const otherEnvironment = createEnvironment();
    assert.equal((await link(service, owner, otherEnvironment)).status, 200);
    await connect(service, otherEnvironment);
    assert.deepEqual(
      (await listed(service, owner)).map(({ id, online }) => ({ id, online })),
      [
        { id: environment.id, online: true },
        { id: otherEnvironment.id, online: true },
      ],
    );
    const path = `/v1/account/environments/${environment.id}`;
    const browserPath = `/v2/environments/${environment.id}/client`;
    const headers = { Authorization: `Bearer ${owner.sessionToken}`, "If-Match": tag };
    const unlink = () => service!.fetch(path, { method: "DELETE", headers });
    const { socket: pending } = await openSocket(service, hostDaemonPath(environment), [
      RELAY_PROTOCOL,
    ]);
    assert.ok(pending);
    const challenge = await pending.next();

    const failed = await unlink();
    assert.equal(failed.status, 503);
    assert.deepEqual(await failed.json(), { error: "unlink_pending" });
    const byId = new Map((await listed(service, owner)).map((row) => [row.id, row]));
    assert.equal(byId.size, 2);
    const unavailable = byId.get(environment.id);
    assert.ok(unavailable);
    const { online, latencyMs, lastSeenAt } = unavailable;
    assert.deepEqual(
      { online, latencyMs, lastSeenAt },
      {
        online: false,
        latencyMs: null,
        lastSeenAt: null,
      },
    );
    assert.equal(byId.get(otherEnvironment.id)?.online, true);
    assert.equal(typeof byId.get(otherEnvironment.id)?.latencyMs, "number");
    assert.equal((await link(service, owner, createEnvironment())).status, 403);
    assert.equal(await readLinkTag(service, owner, environment.id), tag);
    assert.equal((await link(service, owner, environment)).status, 409);
    assert.equal((await openSocket(service, browserPath, [RELAY_PROTOCOL, jwt])).status, 403);
    assert.equal(
      (await openSocket(service, hostDaemonPath(environment), [RELAY_PROTOCOL])).status,
      404,
    );
    pending.send("proof " + answer(environment, challenge.slice("challenge ".length)));
    assert.equal((await pending.closed).code, 1008);

    const deviceKey = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({
      format: "jwk",
    });
    const grant = await service.fetch(`${path}/grant`, {
      method: "POST",
      headers,
      body: JSON.stringify({ key: deviceKey }),
    });
    assert.equal(grant.status, 404);
    assert.deepEqual(await grant.json(), { error: "unknown_environment" });

    await service.reconfigure({});
    await active.closed;
    assert.deepEqual(
      (await Promise.all([unlink(), unlink()])).map((response) => response.status),
      [204, 204],
    );
    assert.equal((await unlink()).status, 204);
    assert.equal((await link(service, owner, environment)).status, 200);
    assert.notEqual(await readLinkTag(service, owner, environment.id), tag);
    const replacement = await connect(service, environment);
    assert.equal((await unlink()).status, 412);
    // An already queued RPC for the old generation can arrive after the replacement connects.
    const relay = await service.miniflare.getDurableObjectNamespace(
      "ENVIRONMENT_RELAY",
      "sigo-relay",
    );
    const object = relay.get(relay.idFromName(environment.id));
    assert.ok(canDisconnectLink(object));
    await object.disconnectLink(environment.id, tag.slice(1, -1));
    const live = await pairClient(service, environment, replacement, jwt);
    live.client.close();
    live.data.close();
    replacement.close();
  });

  test("an acknowledged Relay fence stays effective if marking D1 fails", async () => {
    service = await startService();
    const owner = await createTestAccount(await service.d1());
    const environment = createEnvironment();
    assert.equal((await link(service, owner, environment)).status, 200);
    const active = await connect(service, environment);
    const token = await accountJwt(service, owner);
    const db = await service.d1();
    await db
      .prepare(
        `CREATE TRIGGER fail_unlink BEFORE UPDATE OF unlinking ON environment_links
       BEGIN SELECT RAISE(ABORT, 'fixture rejected unlink'); END`,
      )
      .run();
    const remove = () =>
      service!.fetch(`/v1/account/environments/${environment.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${owner.sessionToken}`, "If-Match": tag },
      });
    const tag = await readLinkTag(service, owner, environment.id);
    assert.equal((await remove()).status, 503);
    assert.equal(await readLinkTag(service, owner, environment.id), tag);
    assert.equal(
      (
        await openSocket(service, `/v2/environments/${environment.id}/client`, [
          RELAY_PROTOCOL,
          token,
        ])
      ).status,
      403,
    );
    await db.prepare("DROP TRIGGER fail_unlink").run();
    assert.equal((await remove()).status, 204);
    assert.equal((await active.closed).code, 1008);
  });

  test("retries link publication with its existing generation after RelayControl recovers", async () => {
    service = await startService({ relayPublicationUnavailable: true });
    const owner = await createTestAccount(await service.d1());
    const environment = createEnvironment();
    assert.deepEqual(await link(service, owner, environment), {
      status: 503,
      body: { error: "link_pending" },
    });
    const generation = await readLinkTag(service, owner, environment.id);
    await service.reconfigure({});
    assert.equal((await link(service, owner, environment)).status, 200);
    assert.equal(await readLinkTag(service, owner, environment.id), generation);
    const jwt = await accountJwt(service, owner);
    const path = `/v2/environments/${environment.id}/client`;
    const { socket, status } = await openSocket(service, path, ["sigo-v2", jwt]);
    assert.equal(status, 101);
    assert.ok(socket);
    assert.deepEqual(await socket.closed, { code: 4404, reason: "environment_offline" });
  });

  test("retry after a failed final write leaves the closed generation unavailable", async () => {
    service = await startService();
    const db = await service.d1();
    const owner = await createTestAccount(db);
    const environment = createEnvironment();
    assert.equal((await link(service, owner, environment)).status, 200);
    const tag = await readLinkTag(service, owner, environment.id);
    const active = await connect(service, environment);
    const unlink = () =>
      service!.fetch(`/v1/account/environments/${environment.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${owner.sessionToken}`, "If-Match": tag },
      });
    await db
      .prepare(`CREATE TRIGGER block_unlink BEFORE DELETE ON environment_links
      BEGIN SELECT RAISE(ABORT, 'test final write failure'); END`)
      .run();
    assert.equal((await unlink()).status, 503);
    assert.deepEqual(await active.closed, { code: 1008, reason: "Computer unlinked" });
    assert.equal(await readLinkTag(service, owner, environment.id), tag);
    assert.equal(
      (await openSocket(service, hostDaemonPath(environment), [RELAY_PROTOCOL])).status,
      404,
    );
    await db.prepare("DROP TRIGGER block_unlink").run();
    assert.equal((await unlink()).status, 204);
    assert.equal((await unlink()).status, 204);
    assert.deepEqual(await listed(service, owner), []);
  });

  test("正确签名接入后「我的电脑」显示在线和延迟；断开后显示离线和上次在线", async () => {
    service = await startService();
    const account = await createTestAccount(await service.d1());
    const environment = createEnvironment();
    await linkTo(service, account, environment);

    const [never] = await listed(service, account);
    assert.deepEqual(
      {
        id: never?.id,
        online: never?.online,
        latencyMs: never?.latencyMs,
        lastSeenAt: never?.lastSeenAt,
      },
      { id: environment.id, online: false, latencyMs: null, lastSeenAt: null },
    );

    const socket = await connect(service, environment);
    const [online] = await listed(service, account);
    assert.equal(online?.online, true);
    assert.equal(typeof online?.latencyMs, "number");

    // Host daemon reports round-trip latency to Relay on heartbeats.
    socket.send("latency 37");
    const reported = await eventually(
      () => listed(service!, account),
      ([entry]) => entry?.latencyMs === 37,
    );
    assert.equal(reported[0]?.latencyMs, 37);

    socket.close();
    await socket.closed;
    const [offline] = await eventually(
      () => listed(service!, account),
      ([entry]) => entry !== undefined && !entry.online,
    );
    assert.equal(offline?.online, false);
    assert.equal(offline?.latencyMs, null);
    assert.ok(Math.abs(Date.parse(offline?.lastSeenAt ?? "") - Date.now()) < 60_000);
  });

  test("签名错误、签名者不是登记的密钥时中继关闭连接，环境保持离线", async () => {
    service = await startService();
    const account = await createTestAccount(await service.d1());
    const environment = createEnvironment();
    await linkTo(service, account, environment);

    for (const proof of [
      (nonce: string) =>
        answer(environment, nonce.slice(0, -1) + (nonce.endsWith("A") ? "B" : "A")),
      (nonce: string) => answer(environment, nonce, createEnvironment().signingKey),
      () => "A".repeat(86),
    ]) {
      const { socket } = await openSocket(service, hostDaemonPath(environment), [RELAY_PROTOCOL]);
      assert.ok(socket);
      const challenge = await socket.next();
      socket.send("proof " + proof(challenge.slice("challenge ".length)));
      assert.deepEqual(await socket.closed, { code: 1008, reason: "Invalid environment proof" });
      assert.equal((await listed(service, account))[0]?.online, false);
    }
  });

  test("未登记的环境和换了密钥的环境在升级前被拒", async () => {
    service = await startService();
    const account = await createTestAccount(await service.d1());
    const environment = createEnvironment();

    const unlinked = await openSocket(service, hostDaemonPath(environment), [RELAY_PROTOCOL]);
    assert.equal(unlinked.status, 404);

    await linkTo(service, account, environment);
    // Same environment ID with a new key (e.g. recreated state directory): cannot reconnect with the new key.
    const replaced = createEnvironment();
    const rekeyed = await openSocket(
      service,
      hostDaemonPath({ ...replaced, id: environment.id }, replaced.publicKey),
      [RELAY_PROTOCOL],
    );
    assert.equal(rekeyed.status, 409);
    assert.equal((await listed(service, account))[0]?.online, false);
  });

  test("a new Host daemon connection replaces the previous connection", async () => {
    service = await startService();
    const account = await createTestAccount(await service.d1());
    const environment = createEnvironment();
    await linkTo(service, account, environment);

    const first = await connect(service, environment);
    await connect(service, environment);
    assert.equal((await first.closed).code, 1012);
    assert.equal((await listed(service, account))[0]?.online, true);
  });
});

describe("浏览器用账号 JWT 接入环境", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  test("a rejected Relay upgrade does not initialize signing keys", async () => {
    service = await startService();
    const d1 = await service.d1();
    const origin = service.origin.origin;
    const environment = createEnvironment();
    const token = await signWithTestKey(
      { iss: origin, aud: origin, sub: randomUUID(), exp: Math.floor(Date.now() / 1_000) + 900 },
      "JWT",
    );
    const path = `/v2/environments/${environment.id}/client`;
    const keyCount = () => d1.prepare("SELECT count(*) AS n FROM signing_keys").first<number>("n");

    assert.equal(await keyCount(), 0);
    assert.equal((await openSocket(service, path, [RELAY_PROTOCOL, token])).status, 401);
    assert.equal(await keyCount(), 0);

    assert.equal((await service.fetch("/api/auth/jwks")).status, 200);
    assert.equal(await keyCount(), 1);
  });

  test("Relay honors the API's signing-key rotation across a restart", async () => {
    const persistRoot = mkdtempSync(join(tmpdir(), "sigo-relay-keys-"));
    try {
      service = await startService({ persistRoot });
      const d1 = await service.d1();
      await seedSigningKey(d1);
      const owner = await createTestAccount(d1);
      const environment = createEnvironment();
      await linkTo(service, owner, environment);
      const path = `/v2/environments/${environment.id}/client`;
      const original = await accountJwt(service, owner);
      const { kid } = decodeProtectedHeader(original);
      assert.ok(kid);

      await service.restart();
      const restartedDb = await service.d1();
      const jwksKeyIds = async () => {
        const response = await service!.fetch("/api/auth/jwks");
        assert.equal(response.status, 200);
        const { keys } = z
          .object({ keys: z.array(z.object({ kid: z.string() })) })
          .parse(await response.json());
        return keys.map((key) => key.kid).toSorted();
      };
      const upgrade = async (token: string, expected: number) => {
        const result = await openSocket(service!, path, [RELAY_PROTOCOL, token]);
        assert.equal(result.status, expected);
        if (result.socket) {
          assert.equal((await result.socket.closed).code, 4404);
          result.socket.close();
        }
      };
      assert.deepEqual(await jwksKeyIds(), [kid]);
      await upgrade(original, 101);

      // Replace the signing key while the original public key remains in the JWKS grace period.
      const expireKey = (timestamp: number) =>
        restartedDb
          .prepare("UPDATE signing_keys SET expires_at = ? WHERE id = ?")
          .bind(timestamp, kid)
          .run();
      await expireKey(Date.now() - 1_000);
      const current = await accountJwt(service, owner);
      const rotatedKid = decodeProtectedHeader(current).kid;
      assert.ok(rotatedKid);
      assert.notEqual(rotatedKid, kid);
      assert.deepEqual(await jwksKeyIds(), [kid, rotatedKid].toSorted());
      await upgrade(current, 101);
      await upgrade(original, 101);

      // The still-unexpired original JWT must stop working when its key leaves the public JWKS.
      await expireKey(Date.now() - 31 * 24 * 60 * 60 * 1_000);
      assert.deepEqual(await jwksKeyIds(), [rotatedKid]);
      await upgrade(original, 101); // A known key can remain in the bounded cache.
      await service.restart();
      await upgrade(original, 401);
      await upgrade(current, 101);
    } finally {
      await service?.dispose();
      service = undefined;
      rmSync(persistRoot, { recursive: true, force: true });
    }
  });

  test("Relay requires an Account JWT issued by the API origin", async () => {
    service = await startService();
    const d1 = await service.d1();
    await seedSigningKey(d1);
    const owner = await createTestAccount(d1);
    const environment = createEnvironment();
    await linkTo(service, owner, environment);
    const path = `/v2/environments/${environment.id}/client`;

    assert.equal((await openSocket(service, path, [RELAY_PROTOCOL])).status, 426);
    assert.equal((await openSocket(service, path, [RELAY_PROTOCOL, "invalid"])).status, 401);

    const origin = service.origin.origin;
    const now = Math.floor(Date.now() / 1_000);
    const claims = { iss: origin, aud: origin, sub: owner.accountId, exp: now + 900 };
    for (const { override, type } of [
      { override: { iss: "https://other.test" }, type: "JWT" },
      { override: { aud: "https://other.test" }, type: "JWT" },
      { override: { exp: now - 1 }, type: "JWT" },
      { override: {}, type: "sigo-grant+jwt" },
    ]) {
      const token = await signWithTestKey({ ...claims, ...override }, type);
      assert.equal((await openSocket(service, path, [RELAY_PROTOCOL, token])).status, 401);
    }
  });

  test("环境所属账号的 JWT 能开隧道；其他账号或篡改的 JWT 被拒", async () => {
    service = await startService();
    const d1 = await service.d1();
    await seedSigningKey(d1);
    const owner = await createTestAccount(d1);
    const other = await createTestAccount(d1);
    const environment = createEnvironment();
    await linkTo(service, owner, environment);
    const hostDaemon = await connect(service, environment);
    const path = `/v2/environments/${environment.id}/client`;

    const ownerJwt = await accountJwt(service, owner);
    const opened = await pairClient(service, environment, hostDaemon, ownerJwt);
    opened.client.close();

    const stranger = await openSocket(service, path, [
      RELAY_PROTOCOL,
      await accountJwt(service, other),
    ]);
    assert.equal(stranger.status, 403);
    // Mutate a character in the middle of the signature: the trailing character only uses the top 2 bits, so changing it may leave signature bytes unchanged (causing sporadic false passes).
    const at = ownerJwt.length - 20;
    const forged =
      ownerJwt.slice(0, at) + (ownerJwt[at] === "A" ? "B" : "A") + ownerJwt.slice(at + 1);
    assert.equal((await openSocket(service, path, [RELAY_PROTOCOL, forged])).status, 401);
  });

  test(
    "EnvironmentRelay bounds paired clients and rejects oversized carrier frames",
    { timeout: 90_000 },
    async () => {
      const activeService = await startService();
      service = activeService;
      const d1 = await activeService.d1();
      await seedSigningKey(d1);
      const owner = await createTestAccount(d1);
      const environment = createEnvironment();
      await linkTo(activeService, owner, environment);
      const host = await connect(activeService, environment);
      const path = `/v2/environments/${environment.id}/client`;
      const jwt = await accountJwt(activeService, owner);

      const pairs: Awaited<ReturnType<typeof pairClient>>[] = [];
      for (let index = 0; index < MAX_RELAY_CHANNELS; index += 1)
        pairs.push(await pairClient(activeService, environment, host, jwt));
      const overflow = await openSocket(service, path, [RELAY_PROTOCOL, jwt]);
      assert.equal((await overflow.socket?.closed)?.code, 4429);
      const first = pairs[0];
      assert.ok(first);
      first.client.send(new Uint8Array(RELAY_V2_MAX_FRAME + 1));
      assert.equal((await first.client.closed).code, 1008);
      await first.data.closed;
      const replacement = await pairClient(service, environment, host, jwt);
      replacement.client.close();
      for (const pair of pairs.slice(1)) pair.client.close();
      host.close();
    },
  );
});
