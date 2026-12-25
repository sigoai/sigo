import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { CHANNEL_ENROLLMENT_INTENT, grantCommitmentMessage } from "@sigo/access/contract";
import { identifyChannelDevice } from "@sigo/access/server";
import {
  linkEnvironmentToAccount,
  loadRelayIdentity,
  readEnvironmentChannelKeys,
  runRelayConnector,
} from "@sigo/environment/server";
import { createCertifiedChannelConnector, openRelayCarrier } from "@sigo/relay/channel-client";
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
import { exportJWK, SignJWT, type JWTPayload } from "jose";
import { Miniflare, type MiniflareOptions } from "miniflare";
import { afterEach, expect, test } from "vitest";
import { unstable_getMiniflareWorkerOptions } from "wrangler";

import { TEST_HOST_PATHS } from "./test-host-paths.ts";
import {
  createTestHostResponder,
  openTestChannelStream,
  readTestChannelStream,
  requestTestChannelSession,
  TEST_EARLY_INBOX_OPERATION,
} from "./test-host-responder.ts";
const SERVICE = "https://api.service.test";
const WEB = "https://web.test";
const migrations = fileURLToPath(new URL("../../server/migrations", import.meta.url).href);
const script = fileURLToPath(new URL("../dist/index.js", import.meta.url).href);
const config = fileURLToPath(new URL("../wrangler.jsonc", import.meta.url).href);
let relay: Miniflare | undefined;
afterEach(async () => {
  await relay?.dispose();
  relay = undefined;
});
async function startRelay() {
  const { workerOptions } = unstable_getMiniflareWorkerOptions(config);
  const options: MiniflareOptions = {
    ...workerOptions,
    name: "sigo-relay",
    modules: [{ type: "ESModule", path: script, contents: readFileSync(script) }],
    d1Databases: {
      DB: randomUUID(),
    },
    bindings: {
      SIGO_SERVICE_ORIGIN: SERVICE,
      SIGO_WEB_ORIGIN: WEB,
    },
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
  return { worker, db };
}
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
    new SignJWT(claims)
      .setProtectedHeader({
        alg: "EdDSA",
        kid,
      })
      .sign(privateKey);
}
interface D1Like {
  prepare(query: string): {
    bind(...values: unknown[]): {
      run(): Promise<unknown>;
    };
  };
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
async function linkClient(db: D1Like) {
  const owner = randomUUID();
  const sign = await publishSigningKey(db);
  const claims = {
    iss: SERVICE,
    aud: SERVICE,
    sub: owner,
    exp: Math.floor(Date.now() / 1_000) + 900,
  };
  return {
    owner,
    token: await sign(claims),
    claims,
  };
}

async function deviceSigner(): Promise<DeviceSigner> {
  const pair = await crypto.subtle.generateKey(
    {
      name: "ECDSA",
      namedCurve: "P-256",
    },
    true,
    ["sign", "verify"],
  );
  return {
    publicKey: new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)),
    async sign(bytes) {
      return new Uint8Array(
        await crypto.subtle.sign(
          {
            name: "ECDSA",
            hash: "SHA-256",
          },
          pair.privateKey,
          bytes,
        ),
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
  const { head, body } = await readTestChannelStream(stream, true);
  expect(head.status).toBe(200);
  const messages = body[Symbol.asyncIterator]();
  const decode = new TextDecoder();
  let pending = "";
  return {
    async next(): Promise<unknown> {
      while (!pending.includes("\n")) {
        const next = await messages.next();
        if (next.done) throw new Error("Inbox stream closed before the topic caught up.");
        pending += decode.decode(next.value, {
          stream: true,
        });
      }
      const index = pending.indexOf("\n");
      const value: unknown = JSON.parse(pending.slice(0, index));
      pending = pending.slice(index + 1);
      return value;
    },
    close: () => stream.reset(),
  };
}
async function grantIssuer(accountId: string, environmentId: string, generation: string) {
  const keys = generateKeyPairSync("ed25519");
  const kid = "fixture-grant-key";
  let origin = "";
  const server = createHttpServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    const responses: Record<string, object> = {
      "/api/auth/get-session": {
        user: {
          id: accountId,
          name: "Fixture",
          email: "fixture@example.test",
        },
        session: {
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        },
      },
      "/v1/account/environments": {
        environmentId,
      },
      "/.well-known/sigo": {
        service: "sigo",
        version: 2,
        providers: [],
        jwks: `${origin}/jwks`,
        relay: origin,
      },
      "/jwks": {
        keys: [
          {
            ...keys.publicKey.export({
              format: "jwk",
            }),
            kid,
          },
        ],
      },
      [ENVIRONMENT_LINK_STATUS_PATH]: {
        linked: true,
        active: true,
      },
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
      return new SignJWT({
        cnf: {
          jkt,
        },
        link_generation: generation,
      })
        .setProtectedHeader({
          alg: "EdDSA",
          typ: BOOTSTRAP_GRANT_TYPE,
          kid,
        })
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
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const host = await createTestHostResponder(directory);
  const access = host.access;
  // Enrollment without approval comes first; the test turns approval on for the applicant below.
  access.setLocalPolicy("trust");
  let transport: Promise<void> | undefined;
  let issuer: Awaited<ReturnType<typeof grantIssuer>> | undefined;
  const sessions = new Set<Session>();
  let phase = "registration";
  try {
    const { environmentId } = host;
    const identity = await loadRelayIdentity(directory);
    const { current } = await readEnvironmentChannelKeys({
      directory,
      environmentId,
      identity,
    });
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
          new WebSocket(url, {
            protocols,
            headers: {
              Origin: WEB,
            },
          } as unknown as string[]),
      ).carrier;
    async function connect(
      chosen = device,
      earlyData?: EarlyIntent,
      wrap: (carrier: Carrier) => Carrier = (carrier) => carrier,
    ) {
      const session = await openInitiator(wrap(openCarrier(lifetime)), {
        environmentKey: {
          environmentId,
          publicKey: current.publicKey,
        },
        device: chosen,
        requestCertificateRefresh: true,
        ...(earlyData && {
          earlyData,
        }),
      });
      sessions.add(session);
      return session;
    }
    phase = "untrusted connection";
    const untrusted = await connect();
    phase = "untrusted approval status";
    expect(await requestTestChannelSession(untrusted, TEST_HOST_PATHS.approval, {})).toMatchObject({
      status: 200,
      body: {
        state: "expired",
      },
    });
    expect(await requestTestChannelSession(untrusted, TEST_HOST_PATHS.devices, {})).toMatchObject({
      status: 401,
    });
    const code = access.issueAddDeviceCode().code;
    expect(
      await requestTestChannelSession(untrusted, TEST_HOST_PATHS.ticket, {
        code,
      }),
    ).toMatchObject({
      status: 200,
    });
    phase = "replay attempt";
    const stranger = await connect(await deviceSigner(), {
      operation: TEST_HOST_PATHS.ticket,
      payload: encode({
        code,
      }),
    });
    expect(
      await requestTestChannelSession(stranger, TEST_HOST_PATHS.ticket, {
        code,
      }),
    ).toMatchObject({
      status: 403,
    });
    expect(await requestTestChannelSession(stranger, TEST_HOST_PATHS.devices, {})).toMatchObject({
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
      {
        operation: TEST_EARLY_INBOX_OPERATION,
        payload: encode({}),
      },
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
      expect(snapshot).toMatchObject({
        kind: "snapshot",
        inbox: {
          entries: [],
          fallback: [],
        },
      });
      cursor = (
        snapshot as {
          cursor: unknown;
        }
      ).cursor;
      expect(await initialTopic.next()).toEqual({
        kind: "caught-up",
        cursor,
      });
      initialTopic.close();
    } finally {
      releaseAck();
    }
    initial.close();
    phase = "resume";
    const same = await connect(device, {
      operation: TEST_EARLY_INBOX_OPERATION,
      payload: encode({
        cursor,
      }),
    });
    const resumed = await topicLines(await comingStream(same));
    expect(await resumed.next()).toEqual({
      kind: "caught-up",
      cursor,
    });
    resumed.close();
    const replaced = await connect(device, {
      operation: TEST_EARLY_INBOX_OPERATION,
      payload: encode({
        cursor: {
          generation: randomUUID(),
          seq: 1,
        },
      }),
    });
    const replacement = await topicLines(await comingStream(replaced));
    expect(await replacement.next()).toMatchObject({
      kind: "snapshot",
      cursor,
    });
    replacement.close();
    phase = "stale certificate";
    const stale = await crypto.subtle.generateKey(
      {
        name: "ECDH",
        namedCurve: "P-256",
      },
      true,
      ["deriveBits"],
    );
    const stalePoint = await crypto.subtle.exportKey("raw", stale.publicKey);
    const { signature: _signature, ...certificate } = current.certificate;
    const payload = {
      ...certificate,
      publicKey: Buffer.from(stalePoint).toString("base64url"),
    };
    const signature = await crypto.subtle.sign(
      {
        name: "ECDSA",
        hash: "SHA-256",
      },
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
      await requestTestChannelSession(refreshed.session, TEST_HOST_PATHS.devices, {}),
    ).toMatchObject({
      status: 200,
    });
    phase = "priority during bulk contention";
    const contended = await connect(device, undefined, (carrier) => ({
      ...carrier,
      async send(frame) {
        await delay(3, undefined, {
          signal: lifetime,
        });
        await carrier.send(frame);
      },
    }));
    const bulkBody = {
      data: randomBytes(2600).toString("base64url"),
    };
    let bulkCompleted = 0;
    const bulk = Array.from(
      {
        length: 24,
      },
      async () => {
        const stream = await openTestChannelStream(
          contended,
          "/api/fixture-bulk",
          {
            priority: "bulk",
          },
          {
            method: "POST",
            body: bulkBody,
          },
          lifetime,
        );
        try {
          const { head } = await readTestChannelStream(stream);
          expect(head.status).toBe(404);
          bulkCompleted++;
        } finally {
          stream.reset();
        }
      },
    );
    const drained = Promise.all(bulk);
    void drained.catch(() => {});
    const foreground = await openTestChannelStream(
      contended,
      TEST_HOST_PATHS.devices,
      {
        priority: "interactive-terminal",
      },
      {
        method: "POST",
        body: {},
      },
      lifetime,
    );
    expect((await readTestChannelStream(foreground)).head.status).toBe(200);
    expect(
      await requestTestChannelSession(contended, TEST_HOST_PATHS.devices, {}, lifetime),
    ).toMatchObject({
      status: 200,
    });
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
        origin: { kind: "development", hostKey: "h".repeat(43), label: "fixture" },
      }),
    ).toMatchObject({
      kind: "linked",
    });
    access.setLocalPolicy("approve");
    const applicant = await deviceSigner();
    const { id: applicantId, key } = identifyChannelDevice(applicant.publicKey);
    const nonce = randomBytes(32).toString("base64url");
    const commitment = createHash("sha256")
      .update(grantCommitmentMessage(key, nonce))
      .digest("base64url");
    const intent = {
      operation: CHANNEL_ENROLLMENT_INTENT,
      payload: encode({
        commitment,
      }),
    };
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
      await requestTestChannelSession(replacementApplicant, TEST_HOST_PATHS.grant, {
        grant,
        nonce,
      }),
    ).toMatchObject({
      status: 202,
      body: {
        pending: {
          expiresAt: expect.any(Number),
        },
      },
    });
    expect(
      await requestTestChannelSession(replacementApplicant, TEST_HOST_PATHS.approval, {}),
    ).toMatchObject({
      status: 200,
      body: {
        state: "pending",
      },
    });
    expect(access.pendingApprovals()).toEqual([
      expect.objectContaining({
        deviceId: applicantId,
      }),
    ]);
    const repeated = await connect(applicant, intent);
    expect(
      await requestTestChannelSession(repeated, TEST_HOST_PATHS.grant, {
        grant,
        nonce,
      }),
    ).toMatchObject({
      status: 403,
    });
    expect(access.approveLocal(applicantId)).toBe(true);
    expect(
      await requestTestChannelSession(replacementApplicant, TEST_HOST_PATHS.approval, {}),
    ).toMatchObject({
      status: 200,
      body: {
        state: "approved",
      },
    });
    expect(
      await requestTestChannelSession(replacementApplicant, TEST_HOST_PATHS.devices, {}),
    ).toMatchObject({
      status: 200,
    });
    phase = "revocation";
    expect(access.revokeLocalDevice(identifyChannelDevice(device.publicKey).id)).toBe(true);
    await Promise.all([same.closed, replaced.closed, refreshed.session.closed, contended.closed]);
  } catch (error) {
    throw new Error(`Failed during ${phase}`, {
      cause: error,
    });
  } finally {
    for (const session of sessions) session.close();
    setup.abort();
    await transport;
    await host.stop();
    await issuer?.close();
    rmSync(root, {
      recursive: true,
      force: true,
    });
  }
});
