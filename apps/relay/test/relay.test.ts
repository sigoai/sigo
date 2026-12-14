import assert from "node:assert/strict";
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign as signMessage,
} from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import {
  CHANNEL_ENROLLMENT_INTENT,
  DEVICE_ACCESS_PATHS,
  grantCommitmentMessage,
} from "@sigo/access/contract";
import { Access, identifyChannelDevice } from "@sigo/access/server";
import {
  linkEnvironmentToAccount,
  loadRelayIdentity,
  readEnvironmentChannelKeys,
  runRelayConnector,
} from "@sigo/environment/server";
import { startHostDaemon } from "@sigo/host-daemon/daemon";
import {
  createCertifiedChannelConnector,
  openChannelStream,
  openRelayCarrier,
  readChannelStream,
  requestChannelSession,
} from "@sigo/relay/channel-client";
import {
  BOOTSTRAP_GRANT_TYPE,
  ENVIRONMENT_LINK_STATUS_PATH,
  channelKeyCertificateMessage,
  environmentLinkETag,
  deviceKeyThumbprintInput,
  verifyChannelKeyCertificate,
} from "@sigo/relay/contract";
import {
  openInitiator,
  type Carrier,
  type DeviceSigner,
  type EarlyIntent,
  type Session,
  type Stream,
} from "@sigo/secure-channel";
import { INBOX_SUBSCRIPTION_PATH } from "@sigo/terminals/contract";
import { exportJWK, SignJWT, type JWTPayload } from "jose";
import { Miniflare, type MiniflareOptions } from "miniflare";
import { afterEach, describe, expect, test, vi } from "vitest";
import { unstable_getMiniflareWorkerOptions } from "wrangler";

// The Relay Worker on its own (ADR-0040): no API Worker is running, so every answer here comes from Relay alone.
// Its D1 database is migrated with the API's committed migrations, and test rows are inserted directly.

const SERVICE = "https://api.service.test";
const RELAY = "https://relay.service.test";
const WEB = "https://web.test";
const PROTOCOL = "sigo-v2";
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
    #state;
    #paused = false;
    constructor(ctx, env) {
      super(ctx, { ...env, DB: observe(env.DB, async () => {
        this.#storage.kv.put("fixture-d1-reads", this.d1Reads() + 1);
        if (this.#paused) await env.D1_READ_GATE.fetch("https://fixture.test");
      }) });
      this.#storage = ctx.storage;
      this.#state = ctx;
    }
    d1Reads() { return this.#storage.kv.get("fixture-d1-reads") ?? 0; }
    pauseD1() { this.#paused = true; }
    restoreOldHost(linkGeneration) {
      const [client, server] = Object.values(new WebSocketPair());
      this.#state.acceptWebSocket(server);
      server.serializeAttachment({
        role: "companion", generation: crypto.randomUUID(), linkGeneration, latencyMs: 0,
      });
      client.accept();
    }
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

async function linkEnvironment(
  db: D1Like,
  accountId: string,
  publicKey = "A".repeat(87),
  environmentId: string = randomUUID(),
) {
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
  const key = raw.toString("base64url");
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
  fenceLink(generation: string): Promise<void>;
  disconnectLink(environmentId: string, generation: string): Promise<void>;
  pauseD1(): Promise<void>;
  restoreOldHost(generation: string): Promise<void>;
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
  options: { standby?: boolean } = {},
) {
  const { standby } = options;
  const control = await connect(
    worker,
    `/v2/environments/${id}/host?key=${key}${standby ? "&standby=1" : ""}`,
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
  const audience = standby ? "host-standby" : "host";
  const payload = Buffer.from(
    `Sigo relay v2 ${audience}\0${id}\0${challenge.slice(prefix.length)}`,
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

  test("recognizes only a same-link authenticated registration at the cutover", async () => {
    const { worker, db, restart } = await startRelay({}, true);
    const { owner, token } = await linkClient(db);
    const host = await createHost(db, owner);
    const path = `/v2/environments/${host.id}`;
    const state = await getControl(worker, host.id);
    const generation = await db
      .prepare(
        "SELECT 'legacy-' || linked_at AS generation FROM environment_links WHERE environment_id = ?",
      )
      .bind(host.id)
      .first<string>("generation");
    assert.ok(generation);
    await state.restoreOldHost(randomUUID());
    assert.equal(await closedClient(worker, path, token), 4404);
    await state.restoreOldHost(generation);
    assert.equal(await closedClient(worker, path, token), 4406);
    await restart();
    assert.equal(await closedClient(worker, path, token), 4406);
    const active = await register(worker, host);
    const closed = nextClose(active.control);
    active.control.close();
    await closed;
    assert.equal(await closedClient(worker, path, token), 4404);
    assert.equal(
      (
        await requestSocket(
          worker,
          `/v1/environments/${host.id}/companion?key=${host.key}`,
          PROTOCOL,
        )
      ).status,
      404,
    );
  });

  test("limits parallel dials when the pool is empty", async () => {
    const { worker, db } = await startRelay({}, true);
    const { owner, token } = await linkClient(db);
    const host = await createHost(db, owner);
    const path = `/v2/environments/${host.id}`;
    const { frames } = await register(worker, host);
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
      await relay.fenceLink(previous);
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
    const path = `/v2/environments/${environmentId}/client`;
    const exp = Math.floor(Date.now() / 1_000) + 900;
    const token = await sign({ iss: SERVICE, aud: SERVICE, sub: owner, exp });

    assert.equal(await closedClient(worker, `/v2/environments/${environmentId}`, token), 4404);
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
    assert.equal(await upgrade(worker, `/v2/environments/${environmentId}/client`, token), 401);
  });

  test("keeps existing channels through standby, cutover and rollback", async () => {
    const { worker, db } = await startRelay();
    const { owner, token } = await linkClient(db);
    const host = await createHost(db, owner);
    const path = `/v2/environments/${host.id}`;
    const used = new Set<string>();

    async function pair(registration: Awaited<ReturnType<typeof register>>) {
      const offer = () =>
        registration.frames.find((frame) => frame.startsWith("pool ") && !used.has(frame));
      await vi.waitFor(() => assert.ok(offer()));
      const frame = offer();
      assert.ok(frame);
      used.add(frame);
      const data = await connect(worker, `${path}/data?ticket=${frame.slice(5)}`);
      const hostPaired = nextMessage(data);
      data.accept();
      const client = await connect(worker, path + "/client", `${PROTOCOL}, ${token}`);
      const clientPaired = nextMessage(client);
      client.accept();
      await Promise.all([hostPaired, clientPaired]);
      return { client, data };
    }

    async function exchanges({ client, data }: Awaited<ReturnType<typeof pair>>) {
      const frames: unknown[] = [];
      const receive = ({ data: frame }: { data: unknown }) => frames.push(frame);
      data.addEventListener("message", receive);
      try {
        client.send(Uint8Array.of(1, 2).buffer);
        await vi.waitFor(() => assert.equal(frames.length, 2));
        const [received, receipt] = frames;
        assert.ok(received instanceof ArrayBuffer || received instanceof Uint8Array);
        assert.deepEqual(
          [...(received instanceof Uint8Array ? received : new Uint8Array(received))],
          [1, 2],
        );
        assert.ok(typeof receipt === "string");
        const ack = nextMessage(client);
        data.send(receipt);
        assert.equal(await ack, "received");
      } finally {
        data.removeEventListener("message", receive);
      }
    }

    const old = await register(worker, host);
    const live = await pair(old);
    const rejected = await register(worker, host, { standby: true });
    const refused = nextClose(rejected.control);
    rejected.control.send("latency 1");
    assert.equal(await refused, 1008);
    await exchanges(live);

    const candidate = await register(worker, host, { standby: true });
    await exchanges(live);
    assert.equal(await sendAndRead(candidate.control, "standby-commit"), "ready");
    await exchanges(await pair(candidate));
    await exchanges(live);
    const closed = nextClose(candidate.control);
    candidate.control.close();
    await closed;
    await exchanges(live);
    await exchanges(await pair(old));

    const stale = await register(worker, host, { standby: true });
    const replacement = await register(worker, host);
    const staleClosed = nextClose(stale.control);
    stale.control.send("standby-commit");
    assert.equal(await staleClosed, 1008);
    await exchanges(await pair(replacement));
  });
});

/** The transport seam uses a real Host dispatcher. The core stub supplies only the projection. */
async function inboxCore(path: string) {
  const sockets = new Set<Socket>();
  const listener = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => socket.destroy());
    socket.on("close", () => sockets.delete(socket));
    let pending = "";
    socket.setEncoding("utf8").on("data", (chunk: string) => {
      const lines = (pending + chunk).split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        const call = JSON.parse(line) as { id: number; method: string };
        const result =
          call.method === "hello"
            ? { generation: 1, framed: false, core: { id: "relay-seam-core" } }
            : { terminals: [], seq: 0, channel: null };
        socket.write(JSON.stringify({ jsonrpc: "2.0", id: call.id, result }) + "\n");
      }
    });
  });
  listener.listen(path);
  await once(listener, "listening");
  return async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => listener.close(() => resolve()));
  };
}

async function deviceSigner(): Promise<DeviceSigner> {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  return {
    publicKey: new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)),
    async sign(bytes) {
      return new Uint8Array(
        await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, bytes),
      );
    },
  };
}

const encode = (value: object) => new TextEncoder().encode(JSON.stringify(value));

function comingStream(session: Session) {
  return new Promise<Stream>((resolve, reject) => {
    session.onStream(resolve);
    void session.closed.then(reject);
  });
}

async function topicLines(stream: Stream) {
  stream.close();
  const { head, body } = await readChannelStream(stream, true);
  expect(head.status).toBe(200);
  const messages = body[Symbol.asyncIterator]();
  const decode = new TextDecoder();
  let pending = "";
  return {
    async next(): Promise<unknown> {
      while (!pending.includes("\n")) {
        const next = await messages.next();
        if (next.done) throw new Error("Inbox stream closed before the topic caught up.");
        pending += decode.decode(next.value, { stream: true });
      }
      const index = pending.indexOf("\n");
      const value: unknown = JSON.parse(pending.slice(0, index));
      pending = pending.slice(index + 1);
      return value;
    },
    close: () => stream.reset(),
  };
}

/** The isolated Host validates BootstrapGrants against a real JWKS response. */
async function grantIssuer(accountId: string, environmentId: string, generation: string) {
  const keys = generateKeyPairSync("ed25519");
  const kid = "fixture-grant-key";
  let origin = "";
  const server = createHttpServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    const responses: Record<string, object> = {
      "/api/auth/get-session": {
        user: { id: accountId, name: "Fixture", email: "fixture@example.test" },
        session: { expiresAt: new Date(Date.now() + 60_000).toISOString() },
      },
      "/v1/account/environments": { environmentId },
      "/.well-known/sigo": {
        service: "sigo",
        version: 2,
        providers: [],
        jwks: `${origin}/jwks`,
        relay: origin,
      },
      "/jwks": { keys: [{ ...keys.publicKey.export({ format: "jwk" }), kid }] },
      [ENVIRONMENT_LINK_STATUS_PATH]: { linked: true, active: true },
    };
    if (request.url === ENVIRONMENT_LINK_STATUS_PATH)
      response.setHeader("ETag", environmentLinkETag(generation));
    const body = responses[request.url ?? ""];
    request.resume();
    if (!body) response.statusCode = 404;
    response.end(JSON.stringify(body ?? {}));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  origin = `http://127.0.0.1:${address.port}`;
  return {
    service: new URL(origin),
    grant(key: ReturnType<typeof identifyChannelDevice>["key"]) {
      const jkt = createHash("sha256").update(deviceKeyThumbprintInput(key)).digest("base64url");
      return new SignJWT({ cnf: { jkt }, link_generation: generation })
        .setProtectedHeader({ alg: "EdDSA", typ: BOOTSTRAP_GRANT_TYPE, kid })
        .setIssuer(origin)
        .setSubject(accountId)
        .setAudience(environmentId)
        .setJti(randomBytes(32).toString("base64url"))
        .setIssuedAt()
        .setExpirationTime("30s")
        .sign(keys.privateKey);
    },
    close() {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

test("Secure channel dispatches through Miniflare to the Host with early Inbox resume and revocation", async () => {
  const { worker, db } = await startRelay();
  const { owner, token } = await linkClient(db);
  const root = mkdtempSync("/tmp/sigo-relay-seam-");
  const setup = new AbortController();
  const lifetime = AbortSignal.any([setup.signal, AbortSignal.timeout(20_000)]);
  const directory = join(root, "state");
  const assets = join(root, "assets");
  const corePath = join(root, "core.sock");
  mkdirSync(assets);
  writeFileSync(join(assets, "index.html"), "<!doctype html><html></html>");
  const stopCore = await inboxCore(corePath);
  const started = await startHostDaemon({
    host: "cli",
    stateDirectory: directory,
    coreSockets: [corePath],
    port: 0,
    webAssets: assets,
  });
  assert.equal(started.kind, "started");
  const host = started.hostDaemon;
  const access = new Access(directory);
  let transport: Promise<void> | undefined;
  let issuer: Awaited<ReturnType<typeof grantIssuer>> | undefined;
  const sessions = new Set<Session>();
  let phase = "registration";
  try {
    const { environmentId } = host;
    const identity = await loadRelayIdentity(directory);
    const { current } = await readEnvironmentChannelKeys({ directory, environmentId, identity });
    await linkEnvironment(db, owner, identity.publicKey, environmentId);
    const origin = await worker.ready;
    let markReady!: () => void;
    const ready = new Promise<void>((resolve) => {
      markReady = resolve;
    });
    let observeNextHostFrame: (() => void) | undefined;
    transport = runRelayConnector(
      {
        relay: () => Promise.resolve(origin),
        environmentId,
        identity,
        onReady: markReady,
        acceptChannel(carrier, signal) {
          const observe = observeNextHostFrame;
          observeNextHostFrame = undefined;
          return host.acceptChannel(
            {
              ...carrier,
              async send(bytes) {
                await carrier.send(bytes);
                observe?.();
              },
            },
            signal,
          );
        },
      },
      lifetime,
    );
    await ready;
    const device = await deviceSigner();
    const openCarrier = (signal: AbortSignal) =>
      openRelayCarrier(
        origin,
        environmentId,
        token,
        signal,
        (url, protocols) =>
          new WebSocket(url, { protocols, headers: { Origin: WEB } } as unknown as string[]),
      ).carrier;
    async function connect(
      chosen = device,
      earlyData?: EarlyIntent,
      wrap: (carrier: Carrier) => Carrier = (carrier) => carrier,
    ) {
      const session = await openInitiator(wrap(openCarrier(lifetime)), {
        environmentKey: { environmentId, publicKey: current.publicKey },
        device: chosen,
        requestCertificateRefresh: true,
        ...(earlyData && { earlyData }),
      });
      sessions.add(session);
      return session;
    }

    phase = "untrusted connection";
    const untrusted = await connect();
    phase = "untrusted approval status";
    expect(await requestChannelSession(untrusted, DEVICE_ACCESS_PATHS.approval, {})).toMatchObject({
      status: 200,
      body: { state: "expired" },
    });
    expect(await requestChannelSession(untrusted, DEVICE_ACCESS_PATHS.devices, {})).toMatchObject({
      status: 401,
    });
    const ticket = access.issueTicket().ticket;
    expect(
      await requestChannelSession(untrusted, DEVICE_ACCESS_PATHS.ticket, { ticket }),
    ).toMatchObject({ status: 200 });
    phase = "replay attempt";
    const stranger = await connect(await deviceSigner(), {
      operation: DEVICE_ACCESS_PATHS.ticket,
      payload: encode({ ticket }),
    });
    expect(
      await requestChannelSession(stranger, DEVICE_ACCESS_PATHS.ticket, { ticket }),
    ).toMatchObject({ status: 403 });
    expect(await requestChannelSession(stranger, DEVICE_ACCESS_PATHS.devices, {})).toMatchObject({
      status: 401,
    });
    untrusted.close();
    stranger.close();

    let releaseAck!: () => void;
    const ack = new Promise<void>((resolve) => {
      releaseAck = resolve;
    });
    let flights = 0;
    let hostFrames = 0;
    observeNextHostFrame = () => {
      if (++hostFrames === 3) releaseAck();
    };
    phase = "early Inbox";
    const initial = await connect(
      device,
      { operation: INBOX_SUBSCRIPTION_PATH, payload: encode({}) },
      (carrier) => ({
        ...carrier,
        async send(frame) {
          if (++flights === 2) await ack;
          await carrier.send(frame);
        },
      }),
    );
    let cursor: unknown;
    try {
      const initialTopic = await topicLines(await comingStream(initial));
      const snapshot = await initialTopic.next();
      expect(snapshot).toMatchObject({ kind: "snapshot", inbox: { entries: [], fallback: [] } });
      cursor = (snapshot as { cursor: unknown }).cursor;
      expect(await initialTopic.next()).toEqual({ kind: "caught-up", cursor });
      initialTopic.close();
    } finally {
      releaseAck();
    }
    initial.close();

    phase = "resume";
    const same = await connect(device, {
      operation: INBOX_SUBSCRIPTION_PATH,
      payload: encode({ cursor }),
    });
    const resumed = await topicLines(await comingStream(same));
    expect(await resumed.next()).toEqual({ kind: "caught-up", cursor });
    resumed.close();
    const replaced = await connect(device, {
      operation: INBOX_SUBSCRIPTION_PATH,
      payload: encode({ cursor: { generation: randomUUID(), seq: 1 } }),
    });
    const replacement = await topicLines(await comingStream(replaced));
    expect(await replacement.next()).toMatchObject({ kind: "snapshot", cursor });
    replacement.close();

    phase = "stale certificate";
    const stale = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
      "deriveBits",
    ]);
    const stalePoint = await crypto.subtle.exportKey("raw", stale.publicKey);
    const { signature: _signature, ...certificate } = current.certificate;
    const payload = { ...certificate, publicKey: Buffer.from(stalePoint).toString("base64url") };
    const signature = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      identity.signingKey,
      new TextEncoder().encode(channelKeyCertificateMessage(payload)),
    );
    const staleCertificate = {
      ...payload,
      signature: Buffer.from(signature).toString("base64url"),
    };
    expect(
      await verifyChannelKeyCertificate(staleCertificate, {
        environmentId,
        identityPin: identity.publicKey,
      }),
    ).toBeDefined();
    let attempts = 0;
    const reconnect = createCertifiedChannelConnector({
      environmentId,
      identityPin: identity.publicKey,
      certificate: staleCertificate,
      device,
      carrier(signal) {
        attempts++;
        return openCarrier(signal);
      },
    });
    const refreshed = await reconnect(undefined, lifetime);
    sessions.add(refreshed.session);
    expect(attempts).toBe(2);
    expect(
      await requestChannelSession(refreshed.session, DEVICE_ACCESS_PATHS.devices, {}),
    ).toMatchObject({ status: 200 });

    phase = "priority during bulk contention";
    const contended = await connect(device, undefined, (carrier) => ({
      ...carrier,
      async send(frame) {
        await delay(3, undefined, { signal: lifetime });
        await carrier.send(frame);
      },
    }));
    const bulkBody = { data: randomBytes(2600).toString("base64url") };
    let bulkCompleted = 0;
    const bulk = Array.from({ length: 24 }, async () => {
      const stream = await openChannelStream(
        contended,
        "/api/fixture-bulk",
        { priority: "bulk" },
        {
          method: "POST",
          body: bulkBody,
        },
        lifetime,
      );
      try {
        const { head } = await readChannelStream(stream);
        expect(head.status).toBe(404);
        bulkCompleted++;
      } finally {
        stream.reset();
      }
    });
    const drained = Promise.all(bulk);
    void drained.catch(() => {});
    const foreground = await openChannelStream(
      contended,
      DEVICE_ACCESS_PATHS.devices,
      { priority: "interactive-terminal" },
      { method: "POST", body: {} },
      lifetime,
    );
    expect((await readChannelStream(foreground)).head.status).toBe(200);
    expect(
      await requestChannelSession(contended, DEVICE_ACCESS_PATHS.devices, {}, lifetime),
    ).toMatchObject({ status: 200 });
    expect(bulkCompleted).toBeLessThan(bulk.length);
    foreground.reset();
    await drained;

    phase = "BootstrapGrant and replacement ACK";
    const generation = await db
      .prepare(
        "SELECT 'legacy-' || linked_at AS generation FROM environment_links WHERE environment_id = ?",
      )
      .bind(environmentId)
      .first<string>("generation");
    assert.ok(generation);
    issuer = await grantIssuer(owner, environmentId, generation);
    expect(
      await linkEnvironmentToAccount({
        service: issuer.service,
        bearer: "fixture",
        stateDirectory: directory,
        name: "Fixture",
      }),
    ).toMatchObject({ kind: "linked" });
    access.setLocalPolicy("approve");
    const applicant = await deviceSigner();
    const { id: applicantId, key } = identifyChannelDevice(applicant.publicKey);
    const nonce = randomBytes(32).toString("base64url");
    const commitment = createHash("sha256")
      .update(grantCommitmentMessage(key, nonce))
      .digest("base64url");
    const intent = { operation: CHANNEL_ENROLLMENT_INTENT, payload: encode({ commitment }) };
    const grant = await issuer.grant(key);
    let unblock!: () => void;
    const held = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    let blocked!: () => void;
    const atAck = new Promise<void>((resolve) => {
      blocked = resolve;
    });
    let frames = 0;
    let abortAbandoned: (() => void) | undefined;
    const abandoned = connect(applicant, intent, (carrier) => {
      abortAbandoned = () => carrier.close();
      return {
        ...carrier,
        async send(frame) {
          if (++frames === 2) {
            blocked();
            await held;
          }
          await carrier.send(frame);
        },
      };
    });
    void abandoned.catch(() => {});
    await atAck;
    expect(access.pendingApprovals()).toEqual([]);
    abortAbandoned?.();
    unblock();
    await expect(abandoned).rejects.toThrow("Relay data carrier closed.");
    const replacementApplicant = await connect(applicant, intent);
    expect(
      await requestChannelSession(replacementApplicant, DEVICE_ACCESS_PATHS.grant, {
        grant,
        nonce,
      }),
    ).toMatchObject({ status: 202, body: { pending: { expiresAt: expect.any(Number) } } });
    expect(
      await requestChannelSession(replacementApplicant, DEVICE_ACCESS_PATHS.approval, {}),
    ).toMatchObject({ status: 200, body: { state: "pending" } });
    expect(access.pendingApprovals()).toEqual([expect.objectContaining({ deviceId: applicantId })]);
    const repeated = await connect(applicant, intent);
    expect(
      await requestChannelSession(repeated, DEVICE_ACCESS_PATHS.grant, { grant, nonce }),
    ).toMatchObject({ status: 403 });
    expect(access.approveLocal(applicantId)).toBe(true);
    expect(
      await requestChannelSession(replacementApplicant, DEVICE_ACCESS_PATHS.approval, {}),
    ).toMatchObject({ status: 200, body: { state: "approved" } });
    expect(
      await requestChannelSession(replacementApplicant, DEVICE_ACCESS_PATHS.devices, {}),
    ).toMatchObject({ status: 200 });

    phase = "revocation";
    expect(access.revokeLocalDevice(identifyChannelDevice(device.publicKey).id)).toBe(true);
    await Promise.all([same.closed, replaced.closed, refreshed.session.closed, contended.closed]);
  } catch (error) {
    throw new Error(`Failed during ${phase}`, { cause: error });
  } finally {
    for (const session of sessions) session.close();
    setup.abort();
    await transport;
    access.close();
    await host.stop();
    await stopCore();
    await issuer?.close();
    rmSync(root, { recursive: true, force: true });
  }
});
