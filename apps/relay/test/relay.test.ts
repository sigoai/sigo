import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, sign as signMessage } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { encodeEnvironmentKey } from "@sigo/relay-tunnel";
import { exportJWK, SignJWT, type JWTPayload } from "jose";
import { Miniflare, type MiniflareOptions } from "miniflare";
import { afterEach, describe, test, vi } from "vitest";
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

const instrumentedRelay = `
  import worker, { EnvironmentRelay as Relay } from "./index.js";

  let workerReads = 0;
  function observe(db, record) {
    function wrap(statement) {
      return {
        bind: (...args) => wrap(statement.bind(...args)),
        all: async () => {
          const rows = await statement.all();
          await record();
          return rows;
        },
        raw: async (...args) => {
          const rows = await statement.raw(...args);
          await record();
          return rows;
        },
      };
    }
    return { prepare: (query) => wrap(db.prepare(query)) };
  }
  export class EnvironmentRelay extends Relay {
    #storage;
    #paused = false;
    constructor(ctx, env) {
      super(ctx, { ...env, DB: observe(env.DB, async () => {
        this.#storage.kv.put("fixture-d1-reads", this.d1Reads() + 1);
        if (this.#paused) await env.D1_READ_GATE.fetch("https://fixture.test");
      }) });
      this.#storage = ctx.storage;
    }
    d1Reads() { return this.#storage.kv.get("fixture-d1-reads") ?? 0; }
    pauseD1() { this.#paused = true; }
  }
  export default {
    fetch(request, env, ctx) {
      if (new URL(request.url).pathname === "/__test/d1-reads") {
        return Response.json(workerReads);
      }
      return worker.fetch(request, { ...env, DB: observe(env.DB, () => workerReads++) }, ctx);
    },
  };
`;

async function startRelay(
  bindings: Record<string, string> = {},
  instrument = false,
  pauseRead: Promise<void> = Promise.resolve(),
) {
  const { workerOptions } = unstable_getMiniflareWorkerOptions(config);
  const options: MiniflareOptions = {
    ...workerOptions,
    name: "sigo-relay",
    modules: [
      ...(instrument
        ? [
            {
              type: "ESModule" as const,
              path: join(script, "../instrumented-relay.js"),
              contents: instrumentedRelay,
            },
          ]
        : []),
      { type: "ESModule", path: script, contents: readFileSync(script) },
    ],
    d1Databases: { DB: randomUUID() },
    bindings: { SIGO_SERVICE_ORIGIN: SERVICE, SIGO_WEB_ORIGIN: WEB, ...bindings },
    ...(instrument && {
      serviceBindings: {
        D1_READ_GATE: async () => {
          await pauseRead;
          return new Response();
        },
      },
    }),
  };
  const worker = new Miniflare(options);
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
  return { worker, db, restart: () => worker.setOptions(options) };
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

async function linkEnvironment(db: D1Like, accountId: string, publicKey = "A".repeat(87)) {
  const environmentId = randomUUID();
  await db
    .prepare(
      "INSERT INTO environment_links (environment_id, account_id, public_key, name, linked_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(environmentId, accountId, publicKey, "vps", Date.now())
    .run();
  return environmentId;
}

async function createHost(db: D1Like, owner: string) {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-65);
  const key = encodeEnvironmentKey(Uint8Array.from(raw).buffer);
  const id = await linkEnvironment(db, owner, key);
  return { key, id, privateKey };
}

async function linkClient(db: D1Like) {
  const owner = randomUUID();
  const sign = await publishSigningKey(db);
  const claims = {
    iss: SERVICE,
    aud: SERVICE,
    sub: owner,
    exp: Math.floor(Date.now() / 1_000) + 900,
  };
  return { owner, token: await sign(claims), claims };
}

interface ControlStub {
  d1Reads(): Promise<number>;
  publishLink(input: {
    accountId: string;
    publicKey: string;
    generation: string;
  }): Promise<boolean>;
  disconnectLink(environmentId: string, generation: string): Promise<void>;
  pauseD1(): Promise<void>;
}

async function getControl(worker: Miniflare, id: string): Promise<ControlStub> {
  const relays = await worker.getDurableObjectNamespace("ENVIRONMENT_RELAY");
  const stub = relays.getByName(id);
  assert.ok("d1Reads" in stub || typeof Reflect.get(stub, "d1Reads") === "function");
  return stub as unknown as ControlStub;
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

async function connect(worker: Miniflare, path: string, protocols = PROTOCOL) {
  const response = await requestSocket(worker, path, protocols);
  assert.equal(response.status, 101);
  assert.ok(response.webSocket);
  return response.webSocket;
}

function requestSocket(worker: Miniflare, path: string, protocols: string) {
  return worker.dispatchFetch(new URL(path, RELAY).href, {
    headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": protocols, Origin: WEB },
  });
}

async function closedClient(worker: Miniflare, path: string, token: string) {
  const client = await connect(worker, path + "/client", `sigo-v2, ${token}`);
  const closed = nextClose(client);
  client.accept();
  return closed;
}

function nextMessage(socket: Awaited<ReturnType<typeof connect>>) {
  return new Promise<string | ArrayBuffer>((resolve) => {
    socket.addEventListener(
      "message",
      ({ data }) => resolve(data instanceof Uint8Array ? Uint8Array.from(data).buffer : data),
      { once: true },
    );
  });
}

function sendAndRead(socket: Awaited<ReturnType<typeof connect>>, data: string | ArrayBuffer) {
  const reply = nextMessage(socket);
  socket.send(data);
  return reply;
}

function nextClose(socket: Awaited<ReturnType<typeof connect>>) {
  return new Promise<number>((resolve) => {
    socket.addEventListener("close", ({ code }) => resolve(code), { once: true });
  });
}

async function register(
  worker: Miniflare,
  { id, key, privateKey }: Awaited<ReturnType<typeof createHost>>,
  options: { v1?: boolean; standby?: boolean } = {},
) {
  const { v1, standby } = options;
  const route = v1 ? (standby ? "companion-standby" : "companion") : "host";
  const version = v1 ? 1 : 2;
  const control = await connect(
    worker,
    `/v${version}/environments/${id}/${route}?key=${key}${!v1 && standby ? "&standby=1" : ""}`,
    `sigo-v${version}`,
  );
  const start = nextMessage(control);
  const frames: string[] = [];
  control.addEventListener("message", ({ data }) => {
    if (typeof data === "string") frames.push(data);
  });
  control.accept();
  const challenge = await start;
  const prefix = standby ? "standby-challenge " : "challenge ";
  assert.ok(typeof challenge === "string" && challenge.startsWith(prefix));
  const audience = !v1 && standby ? "host-standby" : route;
  const payload = Buffer.from(
    `Sigo relay v${version} ${audience}\0${id}\0${challenge.slice(prefix.length)}`,
  );
  const proof = signMessage("sha256", payload, { key: privateKey, dsaEncoding: "ieee-p1363" });
  assert.equal(
    await sendAndRead(control, `proof ${proof.toString("base64url")}`),
    standby ? "standby-ready" : "ready",
  );
  return { control, frames };
}

describe("Relay Worker", () => {
  test("reports an offline Environment to a v2 client before any handshake", async () => {
    const { worker, db } = await startRelay();
    const sign = await publishSigningKey(db);
    const owner = randomUUID();
    const id = await linkEnvironment(db, owner);
    const token = await sign({
      iss: SERVICE,
      aud: SERVICE,
      sub: owner,
      exp: Math.floor(Date.now() / 1_000) + 900,
    });
    const client = await connect(worker, `/v2/environments/${id}/client`, `sigo-v2, ${token}`);
    const closed = nextClose(client);
    client.accept();
    assert.equal(await closed, 4404);
  });

  test("pairs a client using a pre-dialed socket and forwards opaque binary frames", async () => {
    const { worker, db } = await startRelay({}, true);
    const { owner, token } = await linkClient(db);
    const host = await createHost(db, owner);
    const { id } = host;
    const path = `/v2/environments/${id}`;
    assert.equal(await closedClient(worker, path, token), 4404);
    const relay = await getControl(worker, id);
    assert.equal(await relay.d1Reads(), 1, "cold link backfill makes one D1 query");
    const { frames } = await register(worker, host);
    await vi.waitFor(() => assert.equal(frames.length, 4));
    const [first, second] = frames.slice(2);
    assert.ok(typeof first === "string" && first.startsWith("pool "));
    assert.ok(typeof second === "string" && second.startsWith("pool "));
    const data = await connect(worker, `${path}/data?ticket=${first.slice(5)}`, "sigo-v2");
    const hostPaired = nextMessage(data);
    data.accept();
    const client = await connect(worker, `${path}/client`, `sigo-v2, ${token}`);
    const clientPaired = nextMessage(client);
    client.accept();
    assert.equal(await hostPaired, "paired");
    assert.equal(await clientPaired, "paired");
    const messages: unknown[] = [];
    data.addEventListener("message", ({ data: frame }) => messages.push(frame));
    client.send(Uint8Array.of(0x31, 0x00, 0xff).buffer);
    await vi.waitFor(() => assert.equal(messages.length, 2));
    const [received, receipt] = messages;
    assert.ok(received instanceof Uint8Array || received instanceof ArrayBuffer);
    const bytes = received instanceof Uint8Array ? received : new Uint8Array(received);
    assert.deepEqual([...bytes], [0x31, 0x00, 0xff]);
    assert.ok(typeof receipt === "string" && receipt.startsWith("receipt "));
    const acknowledged = nextMessage(client);
    data.send(receipt);
    assert.equal(await acknowledged, "received");
    const duplicate = nextClose(data);
    data.send(receipt);
    assert.equal(await duplicate, 1008);
    await vi.waitFor(() => assert.equal(frames.length, 5));
    assert.ok(frames.every((item) => !item.startsWith("dial ")));
    assert.equal(
      (await requestSocket(worker, `${path}/data?ticket=${first.slice(5)}`, "sigo-v2")).status,
      404,
    );
    assert.equal(await relay.d1Reads(), 1, "warm host, pool and client use the backfilled state");
    assert.equal(await (await worker.dispatchFetch(RELAY + "/__test/d1-reads")).json(), 1);
  });

  test("distinguishes a legacy host and limits parallel dials when the pool is empty", async () => {
    const { worker, db } = await startRelay({}, true);
    const { owner, token } = await linkClient(db);
    const host = await createHost(db, owner);
    const path = `/v2/environments/${host.id}`;
    const old = await register(worker, host, { v1: true });
    assert.equal(await closedClient(worker, path, token), 4406);
    const oldClosed = nextClose(old.control);
    const { frames } = await register(worker, host);
    assert.equal(await oldClosed, 1012);
    const waiting = Array.from({ length: 4 }, async () => {
      const client = await connect(worker, path + "/client", `sigo-v2, ${token}`);
      const result = new Promise<string | number>((resolve) => {
        client.addEventListener("message", ({ data }) => {
          if (typeof data === "string") resolve(data);
        });
        client.addEventListener("close", ({ code }) => resolve(code));
      });
      client.accept();
      return result;
    });
    const dials = () => frames.filter((frame) => frame.startsWith("dial "));
    await vi.waitFor(() => assert.equal(dials().length, 4));
    assert.equal(await closedClient(worker, path, token), 4429);
    const newest = dials().at(-1);
    assert.ok(newest);
    const data = await connect(worker, `${path}/data?ticket=${newest.slice(5)}`, "sigo-v2");
    const paired = nextMessage(data);
    data.accept();
    assert.equal(await paired, "paired");

    assert.equal(
      (await requestSocket(worker, `${path}/data?ticket=${newest.slice(5)}`, "sigo-v2")).status,
      404,
    );
    const outcomes = await Promise.all(waiting);
    assert.equal(outcomes.filter((item) => item === "paired").length, 1);
    assert.equal(outcomes.filter((item) => item === 4410).length, 3);

    const held = closedClient(worker, path, token);
    await vi.waitFor(() => assert.equal(dials().length, 5));
    const generation = await db
      .prepare(
        "SELECT 'legacy-' || linked_at AS generation FROM environment_links WHERE environment_id = ?",
      )
      .bind(host.id)
      .first<string>("generation");
    assert.ok(generation);
    await (await getControl(worker, host.id)).disconnectLink(host.id, generation);
    assert.equal(await held, 4404);
    assert.equal((await requestSocket(worker, path + "/client", `sigo-v2, ${token}`)).status, 403);
  });

  test("coalesces cold D1 reads and limits refresh across unrelated unknown JWT key IDs", async () => {
    const { worker, db } = await startRelay({}, true);
    const { owner, token, claims } = await linkClient(db);
    const id = await linkEnvironment(db, owner);
    const path = `/v2/environments/${id}`;
    assert.deepEqual(
      await Promise.all(Array.from({ length: 5 }, () => closedClient(worker, path, token))),
      [4404, 4404, 4404, 4404, 4404],
    );
    assert.equal(await (await getControl(worker, id)).d1Reads(), 1);
    const { privateKey } = generateKeyPairSync("ed25519");
    const tokens = await Promise.all(
      Array.from({ length: 8 }, () =>
        new SignJWT(claims)
          .setProtectedHeader({ alg: "EdDSA", kid: randomUUID() })
          .sign(privateKey),
      ),
    );
    const rejected = await Promise.all(
      tokens.map((jwt) => requestSocket(worker, path + "/client", `sigo-v2, ${jwt}`)),
    );
    assert.deepEqual(
      rejected.map(({ status }) => status),
      Array<number>(8).fill(401),
    );
    assert.equal(await (await worker.dispatchFetch(RELAY + "/__test/d1-reads")).json(), 2);
  });

  test("retains the unlink fence through out-of-order control, a paused cold read and DO restart", async () => {
    let resumeRead!: () => void;
    const pausedRead = new Promise<void>((resolve) => {
      resumeRead = resolve;
    });
    const { worker, db, restart } = await startRelay({}, true, pausedRead);
    const { owner, token } = await linkClient(db);
    const id = await linkEnvironment(db, owner);
    const path = `/v2/environments/${id}`;
    const previous = await db
      .prepare(
        "SELECT 'legacy-' || linked_at AS generation FROM environment_links WHERE environment_id = ?",
      )
      .bind(id)
      .first<string>("generation");
    assert.ok(previous);
    const publicKey = "A".repeat(87);
    const relay = await getControl(worker, id);
    const old = { accountId: owner, publicKey, generation: previous };
    const replacement = { accountId: owner, publicKey, generation: randomUUID() };
    await relay.pauseD1();
    const admission = requestSocket(worker, path + "/client", `sigo-v2, ${token}`);
    try {
      await vi.waitFor(async () => assert.equal(await relay.d1Reads(), 1));
      await relay.disconnectLink(id, previous);
      assert.equal(await relay.publishLink(old), false);
      assert.equal(
        (await requestSocket(worker, path + "/client", `sigo-v2, ${token}`)).status,
        403,
      );
      assert.equal(await relay.publishLink(replacement), true);
    } finally {
      resumeRead();
    }
    const waited = await admission;
    assert.equal(waited.status, 101);
    assert.ok(waited.webSocket);
    const closed = nextClose(waited.webSocket);
    waited.webSocket.accept();
    assert.equal(await closed, 4404);
    await relay.disconnectLink(id, previous);
    assert.equal(await relay.publishLink(old), false);
    await restart();
    const restarted = await getControl(worker, id);
    assert.equal(await restarted.d1Reads(), 1);
    assert.equal(await restarted.publishLink(old), false);
    assert.equal(await closedClient(worker, path, token), 4404);
    await restarted.disconnectLink(id, replacement.generation);
    assert.equal((await requestSocket(worker, path + "/client", `sigo-v2, ${token}`)).status, 403);
    assert.equal(await restarted.d1Reads(), 1);
  });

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

  test("keeps the existing tunnel through standby, cutover and rollback", async () => {
    const { worker, db } = await startRelay();
    const owner = randomUUID();
    const sign = await publishSigningKey(db);
    const token = await sign({
      iss: SERVICE,
      aud: SERVICE,
      sub: owner,
      exp: Math.floor(Date.now() / 1_000) + 900,
    });
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-65);
    const key = encodeEnvironmentKey(Uint8Array.from(raw).buffer);
    const environmentId = await linkEnvironment(db, owner, key);
    const path = `/v1/environments/${environmentId}`;

    async function register(standby: boolean) {
      const role = standby ? "companion-standby" : "companion";
      const prefix = standby ? "standby-challenge " : "challenge ";
      const connection = await connect(worker, `${path}/${role}?key=${key}`);
      const challenge = nextMessage(connection);
      connection.accept();
      const received = await challenge;
      assert.ok(typeof received === "string");
      assert.ok(received.startsWith(prefix));
      const payload = `Sigo relay v1 ${role}\0${environmentId}\0${received.slice(prefix.length)}`;
      const proof = signMessage("sha256", Buffer.from(payload), {
        key: privateKey,
        dsaEncoding: "ieee-p1363",
      });
      assert.equal(
        await sendAndRead(connection, `proof ${proof.toString("base64url")}`),
        standby ? "standby-ready" : "ready",
      );
      return connection;
    }

    async function openTunnel(registration: Awaited<ReturnType<typeof register>>) {
      const incoming = nextMessage(registration);
      const browser = await connect(worker, `${path}/browser`, `${PROTOCOL}, ${token}`);
      browser.accept();
      const id = await incoming;
      assert.ok(typeof id === "string");
      assert.match(id, /^[0-9a-f-]{36}$/);
      const tunnel = await connect(worker, `${path}/tunnel/${id}`);
      tunnel.accept();
      return { browser, tunnel };
    }

    async function exchanges(connection: Awaited<ReturnType<typeof openTunnel>>) {
      const received = nextMessage(connection.tunnel);
      connection.browser.send(Uint8Array.of(1, 2).buffer);
      const bytes = await received;
      assert.ok(bytes instanceof ArrayBuffer);
      assert.deepEqual([...new Uint8Array(bytes)], [1, 2]);
    }

    const old = await register(false);
    const live = await openTunnel(old);
    const hostileStandby = await register(true);
    const refused = nextClose(hostileStandby);
    hostileStandby.send("latency 1");
    assert.equal(await refused, 1008);
    await exchanges(live);

    const candidate = await register(true);
    await exchanges(live);
    const duringStandby = await openTunnel(old);
    await exchanges(duringStandby);
    assert.equal(await sendAndRead(candidate, "standby-commit"), "ready");
    const afterCommit = await openTunnel(candidate);
    await exchanges(afterCommit);
    await exchanges(live);
    const closed = nextClose(candidate);
    candidate.close();
    await closed;
    const afterRollback = await openTunnel(old);
    await exchanges(afterRollback);
    await exchanges(live);

    const stale = await register(true);
    const replacement = await register(false);
    const staleClosed = nextClose(stale);
    stale.send("standby-commit");
    assert.equal(await staleClosed, 1008);
    await exchanges(await openTunnel(replacement));
  });
});
