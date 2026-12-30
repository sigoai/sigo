// Push gateway local service fixture: the gateway inside a real Worker (Miniflare + committed migrations) forwards Host daemon's sealed deliveries
// to a fake Expo; another Notifications instance pointing directly at Expo uses the same projection, and payloads reaching Expo on both paths are compared field by field.
import { createDecipheriv, randomBytes, randomUUID, sign } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createServer as createSocketServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  accountPushDevicePath,
  pushContentSchema,
  pushGatewayPath,
  PUSH_PLACEHOLDER,
  type PushContent,
} from "@sigo/notifications/contract";
import { Notifications, type InboxSource } from "@sigo/notifications/server";
import { ENVIRONMENT_REQUEST_SCHEME, environmentRequestMessage } from "@sigo/relay/contract";
import type {
  InboxEntry,
  InboxRequest,
  InboxResolution,
  TerminalInbox,
} from "@sigo/terminals/contract";
import { afterEach, expect, test } from "vitest";

import { createTestAccount, seedSigningKey } from "./accounts.ts";
import { createEnvironment, link, type TestEnvironment } from "./environments.ts";
import { startService, type TestService } from "./service.ts";

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).toReversed()) await step();
});

const SECRET_QUESTION = "要把 secret-branch 强推到 origin 吗？";
const SECRET_TITLE = "private-agent";
const SECRET_TAIL = ["$ git push --force", "remote: private-repo"];
const TOKEN = "ExpoPushToken[gateway-phone]";

interface ExpoMessage {
  to: string;
  data: { registration: string; sealed: string };
  [field: string]: unknown;
}

/**
 * Fake Expo Push: records raw send payloads, returns ok receipts by default. Works both as a Worker outbound fake and as a direct HTTP server.
 * When `unavailable` is true, send returns 503; ticket receipts in `unregistered` report DeviceNotRegistered.
 */
function fakeExpo() {
  const sent: string[] = [];
  const receipts: string[][] = [];
  const tickets: string[] = [];
  const unregistered = new Set<string>();
  const state = { unavailable: false };
  async function handle(path: string, body: string) {
    if (path.endsWith("/send")) {
      sent.push(body);
      const id = randomUUID();
      tickets.push(id);
      return { data: { status: "ok", id } };
    }
    const { ids } = JSON.parse(body) as { ids: string[] };
    receipts.push(ids);
    return {
      data: Object.fromEntries(
        ids.map((id) => [
          id,
          unregistered.has(id)
            ? { status: "error", details: { error: "DeviceNotRegistered" } }
            : { status: "ok" },
        ]),
      ),
    };
  }
  return {
    sent,
    receipts,
    tickets,
    unregistered,
    state,
    messages: () => sent.map((body) => JSON.parse(body) as ExpoMessage),
    async outbound(request: Request) {
      const url = new URL(request.url);
      if (url.origin !== "https://exp.host") return new Response(null, { status: 599 });
      if (state.unavailable && url.pathname.endsWith("/send")) {
        await request.body?.cancel();
        return new Response(null, { status: 503 });
      }
      return Response.json(await handle(url.pathname, await request.text()));
    },
    async listen() {
      const server: Server = createServer(async (incoming, outgoing) => {
        let body = "";
        for await (const chunk of incoming.setEncoding("utf8")) body += chunk;
        outgoing.setHeader("Content-Type", "application/json");
        outgoing.end(JSON.stringify(await handle(incoming.url ?? "", body)));
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      cleanup.push(() => {
        server.closeAllConnections();
        server.close();
      });
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing address.");
      return `http://127.0.0.1:${address.port}`;
    },
  };
}

function only<T>(items: T[]): T {
  const [item] = items;
  if (items.length !== 1 || item === undefined)
    throw new Error(`Expected one, got ${items.length}.`);
  return item;
}

async function freePort() {
  const server = createSocketServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  server.close();
  if (!address || typeof address === "string") throw new Error("Missing port.");
  return address.port;
}

function signWith(environment: TestEnvironment) {
  return async (message: string) =>
    sign("sha256", Buffer.from(message), {
      key: environment.signingKey,
      dsaEncoding: "ieee-p1363",
    }).toString("base64url");
}

function open(key: Buffer, { registration, sealed }: ExpoMessage["data"]): PushContent {
  const packet = Buffer.from(sealed, "base64");
  const decipher = createDecipheriv("aes-256-gcm", key, packet.subarray(0, 12));
  decipher.setAAD(Buffer.from(`Sigo push v1\n${registration}`));
  decipher.setAuthTag(packet.subarray(-16));
  return pushContentSchema.parse(
    JSON.parse(
      Buffer.concat([decipher.update(packet.subarray(12, -16)), decipher.final()]).toString(),
    ),
  );
}

function blocked(environmentId: string): InboxEntry {
  const reference = { environmentId, coreId: "core", terminalId: "t1" };
  const since = Date.now() + 1000;
  const request: InboxRequest = { reference, createdAt: 1, turn: 1, blockedAt: since };
  return {
    reference,
    group: "attention",
    state: "needs_you",
    title: SECRET_TITLE,
    agent: null,
    kind: "question",
    message: SECRET_QUESTION,
    progress: null,
    since,
    turn: 1,
    parent: null,
    cwd: null,
    request,
    createdAt: 1,
    mark: { read: false, snoozedUntil: null, remindedAt: null, muted: false },
  };
}

/** Controllable projection: both Notifications instances read from it and wake up together when entries change. */
function projection() {
  let inbox: TerminalInbox = { entries: [], fallback: null };
  let resolve = (request: InboxRequest): InboxResolution => ({
    status: "current",
    reference: request.reference,
  });
  const listeners = new Set<() => void>();
  const source: InboxSource = {
    current: () => ({ inbox, resolve: (target) => resolve(target as InboxRequest) }),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    source,
    set(entries: InboxEntry[], resolver?: typeof resolve) {
      inbox = { entries, fallback: null };
      if (resolver) resolve = resolver;
      for (const listener of listeners) listener();
    },
  };
}

interface Started {
  notifications: Notifications;
  trusted: Set<string>;
}

function run(notifications: Notifications, source: InboxSource, directory: string): Started {
  const trusted = new Set(["phone"]);
  const shutdown = new AbortController();
  const running = notifications.run(
    source,
    () => [...trusted],
    { viewing: () => false, away: () => true, tail: async () => SECRET_TAIL },
    shutdown.signal,
  );
  cleanup.push(async () => {
    shutdown.abort();
    await running;
    notifications.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { notifications, trusted };
}

async function gatewayFixture() {
  const viaGateway = fakeExpo();
  const port = await freePort();
  const service = await startService({
    origin: `http://127.0.0.1:${port}`,
    port,
    outbound: (request) => viaGateway.outbound(request),
  });
  cleanup.push(() => service.dispose());
  const d1 = await service.d1();
  await seedSigningKey(d1);
  const account = await createTestAccount(d1, { name: "ada" });
  const environment = createEnvironment();
  expect((await link(service, account, environment)).status).toBe(200);
  return { service, d1, account, environment, viaGateway };
}

function register(notifications: Notifications, key: Buffer, registration: string) {
  notifications.register("phone", {
    registration,
    encryptionKey: key.toString("base64"),
    token: TOKEN,
    platform: "ios",
  });
}

async function gatewayRows(service: TestService) {
  const d1 = await service.d1();
  const registrations = await d1.prepare("SELECT * FROM push_registrations").all();
  const forwards = await d1.prepare("SELECT * FROM push_forwards").all();
  return { registrations: registrations.results, forwards: forwards.results };
}

function sealedMessage() {
  return {
    ttl: 60,
    priority: "high",
    data: { registration: randomUUID(), sealed: randomBytes(64).toString("base64") },
    title: PUSH_PLACEHOLDER.title,
    body: PUSH_PLACEHOLDER.body,
  };
}

/** Environment-signed gateway requests (calling the gateway directly outside Host daemon to verify gateway rejections). */
async function signedRequest(
  service: TestService,
  environment: TestEnvironment,
  method: string,
  path: string,
  body: object,
) {
  const text = JSON.stringify(body);
  const timestamp = Date.now();
  const { createHash } = await import("node:crypto");
  const signature = await signWith(environment)(
    environmentRequestMessage({
      method,
      path,
      timestamp,
      bodyDigest: createHash("sha256").update(text).digest("base64url"),
    }),
  );
  return service.fetch(path, {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: `${ENVIRONMENT_REQUEST_SCHEME} ${timestamp}.${signature}`,
    },
    body: text,
  });
}

test("经网关到达假 Expo 的投递与直连时一致，撤回也一样；回执经网关查", async () => {
  const { service, environment, viaGateway } = await gatewayFixture();
  const direct = fakeExpo();
  const directOrigin = await direct.listen();
  const { source, set } = projection();
  const key = randomBytes(32);
  const registration = randomUUID();

  const gatewayDirectory = mkdtempSync(join(tmpdir(), "sigo-gateway-"));
  const gateway = new Notifications(gatewayDirectory, {
    gateway: {
      environmentId: environment.id,
      service: () => service.origin,
      sign: signWith(environment),
    },
  });
  register(gateway, key, registration);
  const directDirectory = mkdtempSync(join(tmpdir(), "sigo-direct-"));
  const plain = new Notifications(directDirectory, { expoOrigin: directOrigin });
  register(plain, key, registration);
  const started = run(gateway, source, gatewayDirectory);
  run(plain, source, directDirectory);

  // Wait for gateway registration sync before triggering a Needs you entry so this delivery is guaranteed to go through the gateway.
  await expect.poll(async () => (await gatewayRows(service)).registrations.length).toBe(1);
  const entry = blocked(environment.id);
  set([entry]);
  await expect.poll(() => viaGateway.sent.length).toBe(1);
  await expect.poll(() => direct.sent.length).toBe(1);

  const fromGateway = only(viaGateway.messages());
  const fromDirect = only(direct.messages());
  const { data: gatewayData, ...gatewayVisible } = fromGateway;
  const { data: directData, ...directVisible } = fromDirect;
  expect(gatewayVisible).toEqual(directVisible);
  expect(gatewayVisible).toMatchObject({
    to: TOKEN,
    title: PUSH_PLACEHOLDER.title,
    body: PUSH_PLACEHOLDER.body,
    categoryId: "sigo.request",
    collapseId: expect.any(String),
  });
  expect(gatewayData.registration).toBe(directData.registration);
  const gatewayContent = open(key, gatewayData);
  const directContent = open(key, directData);
  expect({ ...gatewayContent, deliveryId: null }).toEqual({ ...directContent, deliveryId: null });
  expect(gatewayContent).toMatchObject({
    state: "blocked",
    title: SECRET_TITLE,
    message: SECRET_QUESTION,
    tail: SECRET_TAIL,
    collapse: gatewayVisible.collapseId,
  });

  // Receipts: gateway-routed deliveries query the gateway, which only forwards tickets belonging to this environment.
  await expect
    .poll(
      () =>
        started.notifications.recordRead("phone", gatewayContent.deliveryId, {
          status: "current",
          reference: entry.reference,
        }).state,
      { timeout: 10_000 },
    )
    .toBe("provider_accepted");
  expect(viaGateway.receipts).toHaveLength(1);

  // Handled elsewhere: both paths send "handled elsewhere" with the same collapse key. Because recordRead above already read the gateway delivery,
  // only the direct path withdraws; send a fresh request and compare withdrawals on both paths.
  const next = { ...blocked(environment.id), turn: 2 };
  next.request = { ...next.request!, turn: 2 };
  set([next]);
  await expect.poll(() => viaGateway.sent.length).toBe(2);
  await expect.poll(() => direct.sent.length).toBeGreaterThanOrEqual(2);
  set([], () => ({ status: "handled" }));
  await expect.poll(() => viaGateway.sent.length).toBe(3);
  const withdrawn = viaGateway.messages().at(2);
  if (!withdrawn) throw new Error("Missing withdrawal.");
  const directWithdrawn = direct
    .messages()
    .find(
      (message) =>
        message.collapseId === withdrawn.collapseId && open(key, message.data).state === "handled",
    );
  expect(directWithdrawn).toBeDefined();
  const { data: withdrawnData, ...withdrawnVisible } = withdrawn;
  const { data: directWithdrawnData, ...directWithdrawnVisible } = directWithdrawn!;
  expect(withdrawnVisible).toEqual(directWithdrawnVisible);
  expect({ ...open(key, withdrawnData), deliveryId: null }).toEqual({
    ...open(key, directWithdrawnData),
    deliveryId: null,
  });
  expect(open(key, withdrawnData).state).toBe("handled");
});

test("网关存储只有 token 和转发记录，没有标题、问题和终端内容", async () => {
  const { service, environment, viaGateway } = await gatewayFixture();
  const { source, set } = projection();
  const directory = mkdtempSync(join(tmpdir(), "sigo-gateway-"));
  const notifications = new Notifications(directory, {
    gateway: {
      environmentId: environment.id,
      service: () => service.origin,
      sign: signWith(environment),
    },
  });
  register(notifications, randomBytes(32), randomUUID());
  run(notifications, source, directory);
  await expect.poll(async () => (await gatewayRows(service)).registrations.length).toBe(1);
  set([blocked(environment.id)]);
  await expect.poll(() => viaGateway.sent.length).toBe(1);
  await expect.poll(async () => (await gatewayRows(service)).forwards[0]?.ticket).toBeTruthy();

  const { registrations, forwards } = await gatewayRows(service);
  expect(registrations).toEqual([
    {
      environment_id: environment.id,
      device: "phone",
      token: TOKEN,
      platform: "ios",
      registered_at: expect.any(Number),
    },
  ]);
  expect(forwards).toEqual([
    {
      environment_id: environment.id,
      id: expect.any(String),
      device: "phone",
      token: TOKEN,
      ticket: expect.any(String),
      forwarded_at: expect.any(Number),
    },
  ]);
  // Notification content is absent across the entire database (all tables).
  const d1 = await service.d1();
  const tables = await d1
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf%' ESCAPE '\\'",
    )
    .all<{ name: string }>();
  for (const { name } of tables.results) {
    const dump = JSON.stringify((await d1.prepare(`SELECT * FROM "${name}"`).all()).results);
    for (const text of [SECRET_QUESTION, SECRET_TITLE, ...SECRET_TAIL, "secret-branch"])
      expect(`${name}: ${dump}`).not.toContain(text);
  }
});

test("设备撤销后网关删掉它的 token，不再为它转发；网关拒绝伪造签名、明文消息和重放", async () => {
  const { service, environment, viaGateway } = await gatewayFixture();
  const { source, set } = projection();
  const directory = mkdtempSync(join(tmpdir(), "sigo-gateway-"));
  const notifications = new Notifications(directory, {
    gateway: {
      environmentId: environment.id,
      service: () => service.origin,
      sign: signWith(environment),
    },
  });
  register(notifications, randomBytes(32), randomUUID());
  const { trusted } = run(notifications, source, directory);
  await expect.poll(async () => (await gatewayRows(service)).registrations.length).toBe(1);

  const sendPath = pushGatewayPath(environment.id, "send");
  const sealed = {
    ttl: 60,
    priority: "high",
    data: { registration: randomUUID(), sealed: randomBytes(64).toString("base64") },
    title: PUSH_PLACEHOLDER.title,
    body: PUSH_PLACEHOLDER.body,
  };
  // Plaintext title is not placeholder copy: gateway refuses to forward.
  expect(
    (
      await signedRequest(service, environment, "POST", sendPath, {
        id: randomUUID(),
        device: "phone",
        message: { ...sealed, title: SECRET_TITLE },
      })
    ).status,
  ).toBe(400);
  // Signed by another environment's key: rejected.
  const forged = await signedRequest(service, createEnvironment(), "POST", sendPath, {
    id: randomUUID(),
    device: "phone",
    message: sealed,
  });
  expect(forged.status).toBe(401);
  // Same forward ID is forwarded at most once.
  const id = randomUUID();
  const first = await signedRequest(service, environment, "POST", sendPath, {
    id,
    device: "phone",
    message: sealed,
  });
  expect(first.status).toBe(200);
  const replay = await signedRequest(service, environment, "POST", sendPath, {
    id,
    device: "phone",
    message: sealed,
  });
  expect(replay.status).toBe(409);
  expect(viaGateway.sent).toHaveLength(1);

  // Access revokes device: push registration is deleted on revocation (cascade), then wake up the push loop.
  trusted.delete("phone");
  notifications.revoke("phone");
  await expect.poll(async () => (await gatewayRows(service)).registrations.length).toBe(0);
  const afterRevoke = await signedRequest(service, environment, "POST", sendPath, {
    id: randomUUID(),
    device: "phone",
    message: sealed,
  });
  expect(afterRevoke.status).toBe(404);
  expect(await afterRevoke.json()).toEqual({ error: "device_not_registered" });
  set([blocked(environment.id)]);
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(viaGateway.sent).toHaveLength(1);
});

test("环境解除后网关随 EnvironmentLink 删掉它的登记和转发记录", async () => {
  const { service, d1, environment } = await gatewayFixture();
  const path = pushGatewayPath(environment.id, "registrations", "phone");
  expect(
    (await signedRequest(service, environment, "PUT", path, { token: TOKEN, platform: "ios" }))
      .status,
  ).toBe(200);
  expect((await gatewayRows(service)).registrations).toHaveLength(1);
  await d1
    .prepare("DELETE FROM environment_links WHERE environment_id = ?")
    .bind(environment.id)
    .run();
  expect((await gatewayRows(service)).registrations).toHaveLength(0);
  expect(
    (await signedRequest(service, environment, "PUT", path, { token: TOKEN, platform: "ios" }))
      .status,
  ).toBe(401);
});

test("服务没有网关（切换期的旧版服务）时改为直连 Expo", async () => {
  const direct = fakeExpo();
  const directOrigin = await direct.listen();
  // Legacy service: any gateway path returns 404 without a JSON body.
  const old = createServer((_incoming, outgoing) => outgoing.writeHead(404).end());
  old.listen(0, "127.0.0.1");
  await once(old, "listening");
  cleanup.push(() => {
    old.closeAllConnections();
    old.close();
  });
  const address = old.address();
  if (!address || typeof address === "string") throw new Error("Missing address.");
  const environment = createEnvironment();
  const { source, set } = projection();
  const directory = mkdtempSync(join(tmpdir(), "sigo-gateway-"));
  const notifications = new Notifications(directory, {
    expoOrigin: directOrigin,
    gateway: {
      environmentId: environment.id,
      service: () => new URL(`http://127.0.0.1:${address.port}`),
      sign: signWith(environment),
    },
  });
  register(notifications, randomBytes(32), randomUUID());
  run(notifications, source, directory);
  set([blocked(environment.id)]);
  await expect.poll(() => direct.sent.length).toBe(1);
  expect(direct.messages()[0]).toMatchObject({ to: TOKEN });
});

test("旧 ticket 的回执报 DeviceNotRegistered 时，只删发它时的 token，不删环境新登记的 token", async () => {
  const { service, environment, viaGateway } = await gatewayFixture();
  const registrationPath = pushGatewayPath(environment.id, "registrations", "phone");
  const put = (token: string) =>
    signedRequest(service, environment, "PUT", registrationPath, { token, platform: "ios" });
  expect((await put("ExpoPushToken[old]")).status).toBe(200);
  const sent = await signedRequest(
    service,
    environment,
    "POST",
    pushGatewayPath(environment.id, "send"),
    {
      id: randomUUID(),
      device: "phone",
      message: sealedMessage(),
    },
  );
  expect(sent.status).toBe(200);
  const ticket = only(viaGateway.tickets);
  // Phone rotates token and environment re-registers; afterwards, the old ticket's receipt reports the old token unregistered.
  expect((await put("ExpoPushToken[new]")).status).toBe(200);
  viaGateway.unregistered.add(ticket);
  const receipts = await signedRequest(
    service,
    environment,
    "POST",
    pushGatewayPath(environment.id, "receipts"),
    { ids: [ticket] },
  );
  expect(await receipts.json()).toEqual({
    data: { [ticket]: { status: "error", details: { error: "DeviceNotRegistered" } } },
  });
  expect((await gatewayRows(service)).registrations).toEqual([
    expect.objectContaining({ device: "phone", token: "ExpoPushToken[new]" }),
  ]);

  // Receipt for the current token deletes the registration as usual.
  expect(
    (
      await signedRequest(service, environment, "POST", pushGatewayPath(environment.id, "send"), {
        id: randomUUID(),
        device: "phone",
        message: sealedMessage(),
      })
    ).status,
  ).toBe(200);
  const current = viaGateway.tickets.at(-1)!;
  viaGateway.unregistered.add(current);
  await signedRequest(service, environment, "POST", pushGatewayPath(environment.id, "receipts"), {
    ids: [current],
  });
  expect((await gatewayRows(service)).registrations).toEqual([]);
});

test("Expo 调用失败时不占住转发 id：同一 id 可以重试", async () => {
  const { service, environment, viaGateway } = await gatewayFixture();
  expect(
    (
      await signedRequest(
        service,
        environment,
        "PUT",
        pushGatewayPath(environment.id, "registrations", "phone"),
        { token: TOKEN, platform: "ios" },
      )
    ).status,
  ).toBe(200);
  const send = { id: randomUUID(), device: "phone", message: sealedMessage() };
  const sendPath = pushGatewayPath(environment.id, "send");
  viaGateway.state.unavailable = true;
  const failed = await signedRequest(service, environment, "POST", sendPath, send);
  expect(failed.status).toBe(502);
  expect(await failed.json()).toEqual({ error: "provider_unavailable" });
  expect((await gatewayRows(service)).forwards).toEqual([]);
  viaGateway.state.unavailable = false;
  expect((await signedRequest(service, environment, "POST", sendPath, send)).status).toBe(200);
  expect((await signedRequest(service, environment, "POST", sendPath, send)).status).toBe(409);
});

test("push gateway accepts both English and legacy Chinese placeholder bodies and rejects arbitrary text", async () => {
  const { service, environment, viaGateway } = await gatewayFixture();
  expect(
    (
      await signedRequest(
        service,
        environment,
        "PUT",
        pushGatewayPath(environment.id, "registrations", "phone"),
        { token: TOKEN, platform: "ios" },
      )
    ).status,
  ).toBe(200);

  const sendPath = pushGatewayPath(environment.id, "send");
  const english = await signedRequest(service, environment, "POST", sendPath, {
    id: randomUUID(),
    device: "phone",
    message: { ...sealedMessage(), body: "New notification. Open Sigo to view." },
  });
  expect(english.status).toBe(200);

  const legacyChinese = await signedRequest(service, environment, "POST", sendPath, {
    id: randomUUID(),
    device: "phone",
    message: { ...sealedMessage(), body: "有新提醒，打开应用查看。" },
  });
  expect(legacyChinese.status).toBe(200);

  const arbitrary = await signedRequest(service, environment, "POST", sendPath, {
    id: randomUUID(),
    device: "phone",
    message: { ...sealedMessage(), body: "Secret terminal output" },
  });
  expect(arbitrary.status).toBe(400);
  expect(await arbitrary.json()).toEqual({ error: "invalid_request" });

  expect(viaGateway.messages().map((message) => message.body)).toEqual([
    "New notification. Open Sigo to view.",
    "有新提醒，打开应用查看。",
  ]);
});

test("only a development build of the app receives from a development Environment", async () => {
  const { service, account, viaGateway } = await gatewayFixture();
  const worktree = {
    ...createEnvironment(),
    origin: {
      kind: "development" as const,
      hostKey: randomBytes(32).toString("base64url"),
      label: "MacBook Pro (main)",
    },
  };
  expect((await link(service, account, worktree)).status).toBe(200);
  // An older app may have registered with this computer before its origin was known.
  const registered = await signedRequest(
    service,
    worktree,
    "PUT",
    pushGatewayPath(worktree.id, "registrations", "phone"),
    { token: TOKEN, platform: "ios" },
  );
  expect(registered.status).toBe(200);
  const send = () =>
    signedRequest(service, worktree, "POST", pushGatewayPath(worktree.id, "send"), {
      id: randomUUID(),
      device: "phone",
      message: sealedMessage(),
    });
  const device = randomUUID();
  const registerApp = (build: object) =>
    service.fetch(accountPushDevicePath(device), {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${account.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        token: TOKEN,
        platform: "ios",
        encryptionKey: randomBytes(32).toString("base64"),
        ...build,
      }),
    });

  // The app has not said which build it is.
  expect((await send()).status).toBe(403);
  expect((await registerApp({})).status).toBe(200);
  const refused = await send();
  expect(refused.status).toBe(403);
  expect(await refused.json()).toEqual({ error: "development_build_required" });
  expect(viaGateway.sent).toHaveLength(0);

  expect((await registerApp({ development: true })).status).toBe(200);
  expect((await send()).status).toBe(200);
  expect(only(viaGateway.messages()).to).toBe(TOKEN);
});
