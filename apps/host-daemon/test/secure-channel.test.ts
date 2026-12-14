import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, request as httpRequest } from "node:http";
import { createServer as createNetServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beginChannelGrant } from "@sigo/access/channel-client";
import {
  CHANNEL_ENROLLMENT_INTENT,
  DEVICE_ACCESS_PATHS,
  challengeResponseSchema,
  verificationCodeMessage,
  formatVerificationCode,
  grantCommitmentMessage,
} from "@sigo/access/contract";
import { Access, identifyChannelDevice } from "@sigo/access/server";
import {
  linkEnvironmentToAccount,
  loadRelayIdentity,
  readEnvironmentChannelKeys,
} from "@sigo/environment/server";
import { INBOX_PATHS } from "@sigo/notifications/contract";
import {
  createCertifiedChannelConnector,
  createLocalPortChannelCarrier,
  openLocalChannel,
} from "@sigo/relay/channel-client";
import {
  BOOTSTRAP_GRANT_TYPE,
  CHANNEL_PING_PATH,
  MOBILE_CHANNEL_IDLE_MS,
  channelKeyCertificateMessage,
  LOCAL_CHANNEL_PATH,
  LOCAL_CHANNEL_PROTOCOL,
  deviceKeyThumbprintInput,
  ENVIRONMENT_LINK_STATUS_PATH,
  verifyChannelKeyCertificate,
} from "@sigo/relay/contract";
import {
  ChannelKeyRefresh,
  createMemoryCarrierPair,
  openInitiator,
  type DeviceSigner,
  type Session,
  type Carrier,
  type EarlyIntent,
  type Stream,
} from "@sigo/secure-channel";
import { afterEach, expect, test, vi } from "vitest";

import { startHostDaemon, type HostDaemon } from "../src/daemon.ts";
import { listenRelayChannelBridge, forwardRelayChannel } from "../src/relay-channel-bridge.ts";

const encode = (data: object) => new TextEncoder().encode(JSON.stringify(data));
const decode = (bytes: Uint8Array | undefined): unknown =>
  bytes && JSON.parse(new TextDecoder().decode(bytes));
let root: string;
let host: HostDaemon | undefined;
const cleanup: (() => void | Promise<void>)[] = [];

afterEach(async () => {
  await host?.stop();
  host = undefined;
  for (const stop of cleanup.splice(0).toReversed()) await stop();
  rmSync(root, { force: true, recursive: true });
});

async function fixture(options: { core?: boolean; terminals?: number } = {}) {
  root = mkdtempSync(join(tmpdir(), "sigo-channel-"));
  const directory = join(root, "state");
  const webAssets = join(root, "web");
  mkdirSync(webAssets);
  writeFileSync(join(webAssets, "index.html"), "<!doctype html><html></html>");
  const corePath = join(root, "core.sock");
  if (options.core) await coreFixture(corePath, options.terminals);
  const started = await startHostDaemon({
    host: "cli",
    stateDirectory: directory,
    coreSockets: [corePath],
    port: 0,
    webAssets,
  });
  if (started.kind !== "started") throw new Error("Host daemon did not start.");
  const running = started.hostDaemon;
  host = running;
  const identity = await loadRelayIdentity(directory);
  const environmentId = running.environmentId;
  const { current } = await readEnvironmentChannelKeys({ directory, identity, environmentId });
  return {
    directory,
    running,
    environmentId,
    identityPin: identity.publicKey,
    certificate: current.certificate,
    async connect(
      device: DeviceSigner,
      options: {
        earlyData?: EarlyIntent;
        leg?: (client: Carrier, server: Carrier) => [Carrier, Carrier];
      } = {},
    ) {
      const pair = createMemoryCarrierPair();
      const [client, server] = options.leg ? options.leg(...pair) : pair;
      void running.acceptChannel(server, new AbortController().signal);
      return openInitiator(client, {
        environmentKey: { publicKey: current.publicKey, environmentId },
        device,
        requestCertificateRefresh: true,
        ...(options.earlyData && { earlyData: options.earlyData }),
      });
    },
    open(client: Carrier, device: DeviceSigner) {
      return openInitiator(client, {
        environmentKey: { publicKey: current.publicKey, environmentId },
        device,
        requestCertificateRefresh: true,
      });
    },
    async localCookie() {
      const url = running.localWorkbenchUrl();
      const response = await fetch(new URL("/api/local/session", url), {
        method: "POST",
        headers: { "content-type": "application/json", origin: url.origin },
        body: JSON.stringify({ token: url.searchParams.get("token") }),
      });
      const cookie = response.headers.get("set-cookie")?.split(";")[0];
      if (!cookie) throw new Error("Local owner did not receive a cookie.");
      return { url, cookie };
    },
    async local(path: string) {
      const { url, cookie } = await this.localCookie();
      const reply = await fetch(new URL(path, url), {
        method: "POST",
        headers: { cookie, origin: url.origin },
      });
      const body: unknown = await reply.json();
      return { status: reply.status, body };
    },
  };
}

async function deviceSigner(): Promise<DeviceSigner> {
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  return {
    publicKey: new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey)),
    async sign(bytes) {
      return new Uint8Array(
        await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, keys.privateKey, bytes),
      );
    },
  };
}

async function request(session: Session, path: string, body: object = {}) {
  const stream = session.openStream({ priority: "control", metadata: encode({ path }) });
  await stream.send(encode(body));
  stream.close();
  const messages = stream.messages[Symbol.asyncIterator]();
  return {
    headers: decode((await messages.next()).value),
    body: decode((await messages.next()).value),
  };
}

test("the channel and loopback dispatch Inbox through the same projection and a ticket is single use", async () => {
  const setup = await fixture();
  const access = new Access(setup.directory);
  try {
    const ticket = access.issueTicket().ticket;
    const device = await deviceSigner();
    const session = await setup.connect(device);
    expect(await request(session, INBOX_PATHS.inbox)).toMatchObject({ headers: { status: 401 } });
    expect(await request(session, DEVICE_ACCESS_PATHS.ticket, { ticket })).toMatchObject({
      headers: { status: 200 },
      body: { trusted: true },
    });
    const local = await setup.local(INBOX_PATHS.inbox);
    expect(await request(session, INBOX_PATHS.inbox)).toMatchObject({
      headers: { status: local.status },
      body: local.body,
    });
    const another = await setup.connect(await deviceSigner());
    expect(await request(another, DEVICE_ACCESS_PATHS.ticket, { ticket })).toMatchObject({
      headers: { status: 403 },
      body: { error: "invalid_ticket" },
    });
    const sameDevice = await setup.connect(device);
    const rescannedTicket = access.issueTicket().ticket;
    expect(
      await request(sameDevice, DEVICE_ACCESS_PATHS.ticket, { ticket: rescannedTicket }),
    ).toMatchObject({ headers: { status: 200 }, body: { trusted: true } });
    expect(access.ticketStatus(rescannedTicket)).toMatchObject({ state: "redeemed" });
    expect(
      await request(sameDevice, DEVICE_ACCESS_PATHS.ticket, { ticket: rescannedTicket }),
    ).toMatchObject({ headers: { status: 403 }, body: { error: "invalid_ticket" } });
    const { id } = identifyChannelDevice(device.publicKey);
    expect(access.revokeKnownLocalDevice(id)).toBe(true);
    await Promise.race([
      Promise.all([session.closed, sameDevice.closed]),
      new Promise<never>((_resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("Channels survived device revocation.")),
          1000,
        );
        timer.unref();
      }),
    ]);
    const revoked = await setup.connect(device);
    expect(decode(revoked.reply)).toEqual({ status: "revoked" });
    await revoked.closed;
  } finally {
    access.close();
  }
});

async function coreFixture(path: string, count = 0) {
  const terminals = Array.from({ length: count }, (_, index) => ({
    address: `t${index}`,
    name: `Terminal ${index} ${"with a longer name ".repeat(5)}`,
    state: "live",
    foreground: { cwd: "/fixture" },
  }));
  const sockets = new Set<Socket>();
  const listener = createNetServer((socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    let pending = "";
    socket.setEncoding("utf8").on("data", (chunk: string) => {
      const lines = (pending + chunk).split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        const call: { id: number; method: string } = JSON.parse(line);
        const result =
          call.method === "hello"
            ? { generation: 1, framed: false, core: { id: "secure-channel-core" } }
            : { terminals, seq: 0, channel: null };
        socket.write(JSON.stringify({ jsonrpc: "2.0", id: call.id, result }) + "\n");
      }
    });
  });
  listener.listen(path);
  await once(listener, "listening");
  cleanup.push(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => listener.close(() => resolve()));
  });
}

test("a frozen Mobile peer is reclaimed without expiring an unrelated channel", async () => {
  const setup = await fixture();
  const access = new Access(setup.directory);
  const device = await deviceSigner();
  const mobile = await setup.connect(device);
  expect(
    await request(mobile, DEVICE_ACCESS_PATHS.ticket, { ticket: access.issueTicket().ticket }),
  ).toMatchObject({ headers: { status: 200 } });
  const other = await setup.connect(device);
  let reclaimed = false;
  void mobile.closed.then(() => {
    reclaimed = true;
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    expect(await request(mobile, CHANNEL_PING_PATH, { mobile: true })).toMatchObject({
      headers: { status: 204 },
    });
    await vi.advanceTimersByTimeAsync(MOBILE_CHANNEL_IDLE_MS - 1);
    expect(reclaimed).toBe(false);
    expect(await request(mobile, CHANNEL_PING_PATH, { mobile: true })).toMatchObject({
      headers: { status: 204 },
    });
    await vi.advanceTimersByTimeAsync(MOBILE_CHANNEL_IDLE_MS - 1);
    expect(reclaimed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await mobile.closed;
    expect(reclaimed).toBe(true);
    expect(await request(other, CHANNEL_PING_PATH)).toMatchObject({ headers: { status: 204 } });
  } finally {
    vi.useRealTimers();
    mobile.close();
    other.close();
    access.close();
  }
});

test("a trusted Inbox subscription emits its snapshot before the transport ACK", async () => {
  const setup = await fixture({ core: true });
  await expect.poll(async () => (await setup.local(INBOX_PATHS.inbox)).status).toBe(200);
  const access = new Access(setup.directory);
  const ticket = access.issueTicket().ticket;
  access.close();
  const device = await deviceSigner();
  const enrolled = await setup.connect(device);
  expect(await request(enrolled, DEVICE_ACCESS_PATHS.ticket, { ticket })).toMatchObject({
    headers: { status: 200 },
  });
  enrolled.close();

  let sentByHost = 0;
  let releaseAck!: () => void;
  const emittedSnapshot = new Promise<void>((resolve) => {
    releaseAck = resolve;
  });
  let clientFlights = 0;
  const session = await setup.connect(device, {
    earlyData: { operation: INBOX_PATHS.stream, payload: encode({}) },
    leg: (client, server) => [
      {
        ...client,
        async send(frame) {
          if (++clientFlights === 2) await emittedSnapshot;
          return client.send(frame);
        },
      },
      {
        ...server,
        async send(frame) {
          await server.send(frame);
          if (++sentByHost === 3) releaseAck();
        },
      },
    ],
  });
  const early = await new Promise<Stream>((resolve) => session.onStream(resolve));
  early.close();
  expect(decode(early.options.metadata)).toEqual({ path: INBOX_PATHS.stream });
  const messages = early.messages[Symbol.asyncIterator]();
  const first = new TextDecoder().decode((await messages.next()).value);
  const [head, snapshot] = first.split("\n");
  expect(JSON.parse(head ?? "")).toMatchObject({ status: 200 });
  expect(JSON.parse(snapshot ?? "")).toMatchObject({
    kind: "snapshot",
    inbox: { entries: [], fallback: [] },
  });
  early.reset();
});

test("an early Inbox topic confirms its snapshot and resumes without replacing unchanged state", async () => {
  const setup = await fixture({ core: true });
  await expect.poll(async () => (await setup.local(INBOX_PATHS.inbox)).status).toBe(200);
  const access = new Access(setup.directory);
  const ticket = access.issueTicket().ticket;
  access.close();
  const device = await deviceSigner();
  const enrolled = await setup.connect(device);
  expect(await request(enrolled, DEVICE_ACCESS_PATHS.ticket, { ticket })).toMatchObject({
    headers: { status: 200 },
  });
  enrolled.close();

  const path = "/api/channel/topics/inbox";
  async function subscribe(body: object) {
    const session = await setup.connect(device, {
      earlyData: { operation: path, payload: encode(body) },
    });
    const stream = await new Promise<Stream>((resolve) => session.onStream(resolve));
    stream.close();
    const decoder = new TextDecoder();
    const messages = stream.messages[Symbol.asyncIterator]();
    let buffer = "";
    return {
      session,
      async next(): Promise<unknown> {
        while (!buffer.includes("\n")) {
          const read = await messages.next();
          if (read.done) throw new Error("Inbox topic ended before catch-up.");
          buffer += decoder.decode(read.value, { stream: true });
        }
        const end = buffer.indexOf("\n");
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        return JSON.parse(line);
      },
    };
  }

  const initial = await subscribe({});
  expect(await initial.next()).toMatchObject({ status: 200 });
  const snapshot = await initial.next();
  expect(snapshot).toMatchObject({ kind: "snapshot", inbox: { entries: [], fallback: [] } });
  const cursor = (snapshot as { cursor: unknown }).cursor;
  expect(await initial.next()).toEqual({ kind: "caught-up", cursor });
  initial.session.close();

  const resumed = await subscribe({ cursor });
  expect(await resumed.next()).toMatchObject({ status: 200 });
  expect(await resumed.next()).toEqual({ kind: "caught-up", cursor });
  resumed.session.close();

  const replacement = await subscribe({
    cursor: { generation: "21a07aaf-935d-4bf8-ada4-562dda9c254d", seq: 1 },
  });
  expect(await replacement.next()).toMatchObject({ status: 200 });
  expect(await replacement.next()).toEqual(snapshot);
  expect(await replacement.next()).toEqual({ kind: "caught-up", cursor });
  replacement.session.close();
});

test("the Local owner MessagePort uses the same Inbox topic and refuses ports without a Local owner session", async () => {
  const setup = await fixture({ core: true });
  await expect.poll(async () => (await setup.local(INBOX_PATHS.inbox)).status).toBe(200);
  const lifetime = new AbortController();
  try {
    async function onPort(cookie?: string) {
      const { port1, port2 } = new MessageChannel();
      const client = createLocalPortChannelCarrier(port1, lifetime.signal);
      const server = createLocalPortChannelCarrier(port2, lifetime.signal);
      void setup.running.openLocalChannel(cookie, server);
      return openLocalChannel(client);
    }
    const { cookie } = await setup.localCookie();
    const { session } = await onPort(cookie);
    const stream = session.openStream({
      priority: "metadata",
      metadata: encode({ path: "/api/channel/topics/inbox" }),
    });
    await stream.send(encode({}));
    stream.close();
    const messages = stream.messages[Symbol.asyncIterator]();
    expect(decode((await messages.next()).value)).toMatchObject({ status: 200 });
    expect(JSON.parse(new TextDecoder().decode((await messages.next()).value))).toMatchObject({
      kind: "snapshot",
    });
    const denied = await onPort();
    await denied.session.closed;
    expect(() => denied.session.openStream({ priority: "control" })).toThrow(
      "Local channel closed.",
    );
  } finally {
    lifetime.abort();
  }
});

test("the Local owner loopback channel requires matching Origin, protocol, and cookie", async () => {
  const setup = await fixture();
  const { url, cookie } = await setup.localCookie();
  function upgrade(
    origin: string,
    ownerCookie?: string,
    protocol: string = LOCAL_CHANNEL_PROTOCOL,
  ) {
    return new Promise<number | undefined>((resolve, reject) => {
      const outgoing = httpRequest(new URL(LOCAL_CHANNEL_PATH, url), {
        headers: {
          Origin: origin,
          Connection: "Upgrade",
          Upgrade: "websocket",
          "Sec-WebSocket-Version": "13",
          "Sec-WebSocket-Key": randomBytes(16).toString("base64"),
          "Sec-WebSocket-Protocol": protocol,
          ...(ownerCookie && { Cookie: ownerCookie }),
        },
      });
      outgoing.once("upgrade", (response, socket) => {
        socket.destroy();
        resolve(response.statusCode);
      });
      outgoing.once("response", (response) => {
        response.resume();
        resolve(response.statusCode);
      });
      outgoing.once("error", reject);
      outgoing.end();
    });
  }
  expect(await upgrade(url.origin)).toBe(403);
  expect(await upgrade("https://example.test", cookie)).toBe(403);
  expect(await upgrade(url.origin, cookie, "other-protocol")).toBe(426);
  expect(await upgrade(url.origin, cookie)).toBe(101);
});

test("the private worker bridge gates candidate channels until publication", async () => {
  const setup = await fixture();
  const controller = new AbortController();
  const bridge = await listenRelayChannelBridge(setup.running.acceptChannel, controller.signal);
  cleanup.push(() => bridge.stop());
  const device = await deviceSigner();
  const [client, relay] = createMemoryCarrierPair();
  let status = "waiting";
  const worker = forwardRelayChannel(bridge.address, relay, controller.signal);
  const opening = setup.open(client, device).then((session) => {
    status = "authenticated";
    return session;
  });
  await new Promise<void>((resolve) => setTimeout(resolve, 25));
  expect(status).toBe("waiting");
  bridge.publish();
  const session = await opening;
  expect(await request(session, INBOX_PATHS.inbox)).toMatchObject({ headers: { status: 401 } });
  controller.abort();
  await Promise.all([session.closed, worker]);
});

async function accountFixture(environmentId: string) {
  const keys = generateKeyPairSync("ed25519");
  const accountId = "secure-channel-account";
  const kid = "current";
  let origin = "";
  const service = createHttpServer((request, response) => {
    response.setHeader("content-type", "application/json");
    let body: object;
    switch (request.url) {
      case "/api/auth/get-session":
        body = {
          user: { id: accountId, name: "Fixture", email: "fixture@example.test" },
          session: { expiresAt: new Date(Date.now() + 60_000).toISOString() },
        };
        break;
      case "/v1/account/environments":
        body = { environmentId };
        break;
      case "/.well-known/sigo":
        body = {
          service: "sigo",
          version: 2,
          providers: [],
          jwks: `${origin}/jwks`,
          relay: origin,
        };
        break;
      case "/jwks":
        body = { keys: [{ ...keys.publicKey.export({ format: "jwk" }), kid }] };
        break;
      case ENVIRONMENT_LINK_STATUS_PATH:
        body = { linked: true };
        break;
      default:
        response.statusCode = 404;
        body = {};
    }
    request.resume();
    response.end(JSON.stringify(body));
  });
  service.listen(0, "127.0.0.1");
  await once(service, "listening");
  const address = service.address();
  if (!address || typeof address === "string") throw new Error("Account fixture has no port.");
  origin = `http://127.0.0.1:${address.port}`;
  cleanup.push(async () => {
    service.closeAllConnections();
    await new Promise<void>((resolve) => service.close(() => resolve()));
  });
  return {
    service: new URL(origin),
    grant(device: DeviceSigner) {
      const jkt = createHash("sha256")
        .update(deviceKeyThumbprintInput(identifyChannelDevice(device.publicKey).key))
        .digest("base64url");
      const now = Math.floor(Date.now() / 1000);
      const head = Buffer.from(encode({ alg: "EdDSA", typ: BOOTSTRAP_GRANT_TYPE, kid })).toString(
        "base64url",
      );
      const claims = Buffer.from(
        encode({
          iss: origin,
          sub: accountId,
          aud: environmentId,
          jti: randomBytes(32).toString("base64url"),
          iat: now,
          exp: now + 30,
          cnf: { jkt },
        }),
      ).toString("base64url");
      const payload = `${head}.${claims}`;
      return `${payload}.${sign(null, Buffer.from(payload), keys.privateKey).toString("base64url")}`;
    },
  };
}

function enrollment(device: DeviceSigner) {
  const nonce = randomBytes(32).toString("base64url");
  const commitment = createHash("sha256")
    .update(grantCommitmentMessage(identifyChannelDevice(device.publicKey).key, nonce))
    .digest("base64url");
  return {
    nonce,
    earlyData: { operation: CHANNEL_ENROLLMENT_INTENT, payload: encode({ commitment }) },
  };
}

test("a Grant requires a channel commitment and ACK, enrolls once, and gives only its own approval status", async () => {
  const setup = await fixture();
  const account = await accountFixture(setup.environmentId);
  expect(
    await linkEnvironmentToAccount({
      service: account.service,
      bearer: "fixture",
      stateDirectory: setup.directory,
      name: "Fixture",
    }),
  ).toMatchObject({ kind: "linked" });
  const access = new Access(setup.directory);
  try {
    access.setLocalPolicy("approve");
    const device = await deviceSigner();
    const grant = account.grant(device);
    const { nonce, earlyData } = enrollment(device);
    const captured: Uint8Array<ArrayBuffer>[] = [];
    const session = await setup.connect(device, {
      earlyData,
      leg: (client, server) => [
        {
          ...client,
          send(frame) {
            captured.push(frame.slice());
            return client.send(frame);
          },
        },
        server,
      ],
    });
    const { challenge } = challengeResponseSchema.parse(decode(session.reply));
    expect(access.pendingApprovals()).toEqual([]);

    const first = captured[0];
    if (!first) throw new Error("Initial Noise flight was not observed.");
    const [replay, hostCarrier] = createMemoryCarrierPair();
    const reply = new Promise<Uint8Array>((resolve) => replay.onMessage(resolve));
    const replayed = setup.running.acceptChannel(hostCarrier, new AbortController().signal);
    await replay.open();
    await replay.send(first);
    await reply;
    replay.close();
    await replayed;
    expect(access.pendingApprovals()).toEqual([]);
    expect(access.trustedDeviceIds()).toEqual([]);

    const substituted = await setup.connect(device, { earlyData });
    expect(
      await request(substituted, DEVICE_ACCESS_PATHS.grant, {
        grant,
        nonce: randomBytes(32).toString("base64url"),
      }),
    ).toMatchObject({ headers: { status: 403 }, body: { error: "invalid_grant" } });
    expect(access.pendingApprovals()).toEqual([]);
    expect(await request(session, DEVICE_ACCESS_PATHS.grant, { grant, nonce })).toMatchObject({
      headers: { status: 202 },
      body: { pending: { expiresAt: expect.any(Number) } },
    });
    expect(await request(session, DEVICE_ACCESS_PATHS.approval)).toMatchObject({
      headers: { status: 200 },
      body: { state: "pending" },
    });

    const other = await setup.connect(await deviceSigner());
    const { id } = identifyChannelDevice(device.publicKey);
    expect(await request(other, DEVICE_ACCESS_PATHS.approval, { deviceId: id })).toMatchObject({
      headers: { status: 400 },
    });
    expect(await request(other, DEVICE_ACCESS_PATHS.approval)).toMatchObject({
      headers: { status: 200 },
      body: { state: "expired" },
    });
    expect(await request(session, DEVICE_ACCESS_PATHS.approve, { deviceId: id })).toMatchObject({
      headers: { status: 401 },
    });
    const repeated = await setup.connect(device, { earlyData });
    expect(await request(repeated, DEVICE_ACCESS_PATHS.grant, { grant, nonce })).toMatchObject({
      headers: { status: 403 },
      body: { error: "invalid_grant" },
    });
    const expectedCode = formatVerificationCode(
      createHash("sha256")
        .update(
          verificationCodeMessage(
            setup.identityPin,
            identifyChannelDevice(device.publicKey).key,
            challenge,
            nonce,
          ),
        )
        .digest(),
    );
    expect(access.pendingApprovals()).toEqual([
      expect.objectContaining({ deviceId: id, code: expectedCode }),
    ]);
    expect(await request(other, DEVICE_ACCESS_PATHS.logout)).toMatchObject({
      headers: { status: 401 },
    });
    expect(access.pendingApprovals()).toHaveLength(1);

    const withdrawing = await deviceSigner();
    const { id: withdrawingId } = identifyChannelDevice(withdrawing.publicKey);
    const withdrawal = enrollment(withdrawing);
    const pending = await setup.connect(withdrawing, { earlyData: withdrawal.earlyData });
    expect(
      await request(pending, DEVICE_ACCESS_PATHS.grant, {
        grant: account.grant(withdrawing),
        nonce: withdrawal.nonce,
      }),
    ).toMatchObject({ headers: { status: 202 } });
    expect(await request(pending, DEVICE_ACCESS_PATHS.logout)).toMatchObject({
      headers: { status: 200 },
    });
    expect(await request(pending, DEVICE_ACCESS_PATHS.approval)).toMatchObject({
      headers: { status: 200 },
      body: { state: "expired" },
    });
    expect(access.pendingApprovals().map(({ deviceId }) => deviceId)).toEqual([id]);
    expect(access.approveLocal(withdrawingId)).toBe(false);
    expect(access.approveLocal(id)).toBe(true);
    expect(await request(session, DEVICE_ACCESS_PATHS.approval)).toMatchObject({
      headers: { status: 200 },
      body: { state: "approved" },
    });
    expect(await request(session, DEVICE_ACCESS_PATHS.approval)).toMatchObject({
      headers: { status: 200 },
      body: { state: "approved" },
    });
  } finally {
    access.close();
  }
});

test("the client obtains one Grant during connection and waits on authenticated approval", async () => {
  const setup = await fixture({ core: true });
  const account = await accountFixture(setup.environmentId);
  expect(
    await linkEnvironmentToAccount({
      service: account.service,
      bearer: "fixture",
      stateDirectory: setup.directory,
      name: "Fixture",
    }),
  ).toMatchObject({ kind: "linked" });
  const access = new Access(setup.directory);
  const abort = new AbortController();
  try {
    access.setLocalPolicy("approve");
    const device = await deviceSigner();
    const key = identifyChannelDevice(device.publicKey);
    let issued = 0;
    let code: string | undefined;
    const connect = createCertifiedChannelConnector({
      ...setup,
      device,
      enrollment: (signal) =>
        beginChannelGrant(
          {
            key: key.key,
            pin: setup.identityPin,
            async sha256(bytes) {
              return new Uint8Array(await crypto.subtle.digest("SHA-256", Uint8Array.from(bytes)));
            },
            issueGrant: async () => {
              issued++;
              return account.grant(device);
            },
            pending: (review) => {
              code = review.code;
            },
          },
          signal,
        ),
      carrier(signal) {
        expect(issued).toBe(1);
        const [client, server] = createMemoryCarrierPair();
        void setup.running.acceptChannel(server, signal);
        return client;
      },
    });
    const connected = await connect(undefined, abort.signal);
    expect(await request(connected.session, INBOX_PATHS.inbox)).toMatchObject({
      headers: { status: 401 },
    });
    expect(access.pendingApprovals()).toEqual([
      expect.objectContaining({ deviceId: key.id, code }),
    ]);
    expect(access.approveLocal(key.id)).toBe(true);
    await connected.approval;
    expect(await request(connected.session, INBOX_PATHS.inbox)).toMatchObject({
      headers: { status: 200 },
    });
    expect(issued).toBe(1);
  } finally {
    abort.abort();
    access.close();
  }
});

test("an Inbox snapshot beyond the early budget continues on the same stream", async () => {
  const count = 1000;
  const setup = await fixture({ core: true, terminals: count });
  await expect.poll(async () => (await setup.local(INBOX_PATHS.inbox)).status).toBe(200);
  const device = await deviceSigner();
  const access = new Access(setup.directory);
  const ticket = access.issueTicket().ticket;
  access.close();
  const initial = await setup.connect(device);
  expect(await request(initial, DEVICE_ACCESS_PATHS.ticket, { ticket })).toMatchObject({
    headers: { status: 200 },
  });
  initial.close();

  const session = await setup.connect(device, {
    earlyData: { operation: INBOX_PATHS.stream, payload: encode({}) },
  });
  const early = await new Promise<Stream>((resolve) => session.onStream(resolve));
  early.close();
  const body = early.messages[Symbol.asyncIterator]();
  const first = (await body.next()).value;
  if (!first) throw new Error("Early response omitted the first message.");
  expect(first.length).toBe(128 * 1024);
  const boundary = first.indexOf(10);
  expect(decode(first.subarray(0, boundary))).toMatchObject({ status: 200 });
  const decoder = new TextDecoder();
  const prefix = decoder.decode(first.subarray(boundary + 1), { stream: true });
  const remainder = (await body.next()).value;
  expect(remainder?.length).toBeGreaterThan(0);
  expect(JSON.parse(prefix + decoder.decode(remainder))).toMatchObject({
    kind: "snapshot",
    inbox: { fallback: expect.any(Array) },
  });
  early.reset();
});

test("the Host daemon returns its current signed certificate for an unavailable selector", async () => {
  const setup = await fixture();
  const stale = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ]);
  const [client, server] = createMemoryCarrierPair();
  const accepted = setup.running.acceptChannel(server, new AbortController().signal);
  const refresh = await openInitiator(client, {
    environmentKey: { publicKey: stale.publicKey, environmentId: setup.environmentId },
    device: await deviceSigner(),
    requestCertificateRefresh: true,
  }).then(
    () => {
      throw new Error("An unavailable key authenticated.");
    },
    (error: unknown) => {
      if (!(error instanceof ChannelKeyRefresh)) throw error;
      return error;
    },
  );
  const current = await verifyChannelKeyCertificate(decode(refresh.certificate), {
    environmentId: setup.environmentId,
    identityPin: setup.identityPin,
  });
  expect(current?.certificate).toEqual(setup.certificate);
  await accepted;
});

test("the client verifies and caches one signed Environment key replacement", async () => {
  const setup = await fixture();
  const identity = await loadRelayIdentity(setup.directory);
  const stale = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ]);
  const payload = {
    environmentId: setup.environmentId,
    protocolVersion: 2,
    publicKey: Buffer.from(await crypto.subtle.exportKey("raw", stale.publicKey)).toString(
      "base64url",
    ),
    notAfter: Date.now() + 60_000,
  };
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    identity.signingKey,
    new TextEncoder().encode(channelKeyCertificateMessage(payload)),
  );
  const certificate = { ...payload, signature: Buffer.from(signature).toString("base64url") };
  const device = await deviceSigner();
  const access = new Access(setup.directory);
  const ticket = access.issueTicket().ticket;
  access.close();
  const enrolled = await setup.connect(device);
  expect(await request(enrolled, DEVICE_ACCESS_PATHS.ticket, { ticket })).toMatchObject({
    headers: { status: 200 },
  });
  enrolled.close();

  let carriers = 0;
  const connect = createCertifiedChannelConnector({
    ...setup,
    certificate,
    device,
    carrier(signal) {
      carriers++;
      const [client, server] = createMemoryCarrierPair();
      void setup.running.acceptChannel(server, signal);
      return client;
    },
  });
  const signal = new AbortController().signal;
  const first = await connect(undefined, signal);
  expect(carriers).toBe(2);
  first.session.close();
  (await connect(undefined, signal)).session.close();
  expect(carriers).toBe(3);
});
