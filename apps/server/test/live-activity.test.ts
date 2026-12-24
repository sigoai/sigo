// Lock-screen Live Activity local service fixture: the gateway inside a real Worker (Miniflare + committed migrations) aggregates reports from two computers
// and talks directly to a fake APNs. One computer runs real Notifications (sealing the frontmost item); the other sends environment-signed reports directly.
// Asserts: APNs and gateway only see counts and ciphertext; start, update (priority 10 / 5), end after 30m idle at zero, restart on new request after expiry;
// sandbox / production route to their respective hosts.
import {
  createDecipheriv,
  createHash,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign,
  verify,
} from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer as createSocketServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  liveActivityFrontSchema,
  liveActivityInstallationPath,
  pushGatewayPath,
  type LiveActivityState,
} from "@sigo/notifications/contract";
import {
  LIVE_ACTIVITY_IDLE_END_MS,
  LIVE_ACTIVITY_REPORT_TTL_MS,
} from "@sigo/notifications/gateway";
import { Notifications, type InboxSource } from "@sigo/notifications/server";
import { ENVIRONMENT_REQUEST_SCHEME, environmentRequestMessage } from "@sigo/relay/contract";
import type {
  InboxEntry,
  InboxRequest,
  InboxResolution,
  TerminalInbox,
} from "@sigo/terminals/contract";
import { afterEach, expect, test } from "vitest";

import { createTestAccount, seedSigningKey, type TestAccount } from "./accounts.ts";
import { createEnvironment, link, type TestEnvironment } from "./environments.ts";
import { startService, type TestService } from "./service.ts";

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).toReversed()) await step();
});

const SECRET_QUESTION = "要把 secret-branch 强推到 origin 吗？";
const SECRET_TITLE = "private-agent";
const START_TOKEN = "a1".repeat(32);
const ACTIVITY_TOKEN = "b2".repeat(32);
const KEY_ID = "TESTKEY123";
const TEAM_ID = "TEAM123456";
const apnsKey = generateKeyPairSync("ec", { namedCurve: "P-256" });

interface ApnsCall {
  host: string;
  token: string;
  headers: Record<string, string>;
  raw: string;
  aps: {
    event: "start" | "update" | "end";
    "content-state": LiveActivityState;
    "attributes-type"?: string;
    attributes?: { installation: string };
    alert?: { title: string; body: string };
    "dismissal-date"?: number;
    "stale-date"?: number;
    timestamp: number;
  };
}

/** Fake APNs: records each request and verifies the provider token was signed with the public key matching the .p8. */
function fakeApns() {
  const calls: ApnsCall[] = [];
  const gone = new Set<string>();
  return {
    calls,
    gone,
    async outbound(request: Request) {
      const url = new URL(request.url);
      if (url.hostname !== "api.sandbox.push.apple.com" && url.hostname !== "api.push.apple.com")
        return new Response(null, { status: 599 });
      const [, , , token = ""] = url.pathname.split("/");
      const headers = Object.fromEntries(request.headers);
      const [header = "", claims = "", signature = ""] = (headers.authorization ?? "")
        .replace(/^bearer /, "")
        .split(".");
      const valid = verify(
        "sha256",
        Buffer.from(`${header}.${claims}`),
        { key: apnsKey.publicKey, dsaEncoding: "ieee-p1363" },
        Buffer.from(signature, "base64url"),
      );
      if (!valid) return Response.json({ reason: "InvalidProviderToken" }, { status: 403 });
      const raw = await request.text();
      calls.push({
        host: url.hostname,
        token,
        headers,
        raw,
        aps: (JSON.parse(raw) as { aps: ApnsCall["aps"] }).aps,
      });
      if (gone.has(token)) return Response.json({ reason: "Unregistered" }, { status: 410 });
      return new Response(null, { status: 200 });
    },
  };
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

async function signedRequest(
  service: TestService,
  environment: TestEnvironment,
  method: string,
  path: string,
  body: object | undefined,
) {
  const text = body === undefined ? "" : JSON.stringify(body);
  const timestamp = Date.now();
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
      ...(text && { "Content-Type": "application/json" }),
      Authorization: `${ENVIRONMENT_REQUEST_SCHEME} ${timestamp}.${signature}`,
    },
    ...(text && { body: text }),
  });
}

function entry(
  environmentId: string,
  terminalId: string,
  state: "needs_you" | "in_progress" | "done",
): InboxEntry {
  const reference = { environmentId, coreId: "core", terminalId };
  const since = Date.now();
  const request: InboxRequest = { reference, createdAt: 1, turn: 1, blockedAt: since };
  return {
    reference,
    group: state === "needs_you" ? "attention" : state === "in_progress" ? "active" : "done",
    state,
    title: SECRET_TITLE,
    agent: null,
    kind: state === "needs_you" ? "question" : null,
    message: state === "needs_you" ? SECRET_QUESTION : null,
    progress: null,
    since,
    turn: 1,
    parent: null,
    cwd: null,
    request: state === "needs_you" ? request : null,
    createdAt: 1,
    mark: { read: false, snoozedUntil: null, remindedAt: null, muted: false },
  };
}

function projection() {
  let inbox: TerminalInbox = { entries: [], fallback: null };
  const listeners = new Set<() => void>();
  const source: InboxSource = {
    current: () => ({
      inbox,
      resolve: (target): InboxResolution => ({
        status: "current",
        reference: "reference" in target ? target.reference : target,
      }),
    }),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    source,
    set(entries: InboxEntry[]) {
      inbox = { entries, fallback: null };
      for (const listener of listeners) listener();
    },
  };
}

async function fixture() {
  const apns = fakeApns();
  const port = await freePort();
  const service = await startService({
    origin: `http://127.0.0.1:${port}`,
    port,
    outbound: (request) => apns.outbound(request),
    bindings: {
      APNS_KEY_ID: KEY_ID,
      APNS_TEAM_ID: TEAM_ID,
      APNS_PRIVATE_KEY: apnsKey.privateKey.export({ format: "pem", type: "pkcs8" }),
    },
  });
  cleanup.push(() => service.dispose());
  const d1 = await service.d1();
  await seedSigningKey(d1);
  const account = await createTestAccount(d1, { name: "ada" });
  const laptop = createEnvironment();
  const desktop = createEnvironment();
  expect((await link(service, account, laptop, "laptop")).status).toBe(200);
  expect((await link(service, account, desktop, "desktop")).status).toBe(200);
  return { service, apns, account, laptop, desktop };
}

/** Start a real computer: Notifications reporting through the gateway. */
function runComputer(service: TestService, environment: TestEnvironment, source: InboxSource) {
  const directory = mkdtempSync(join(tmpdir(), "sigo-live-activity-"));
  const notifications = new Notifications(directory, {
    gateway: {
      environmentId: environment.id,
      service: () => service.origin,
      sign: signWith(environment),
    },
  });
  const shutdown = new AbortController();
  const trusted = new Set(["phone"]);
  const running = notifications.run(
    source,
    () => [...trusted],
    { viewing: () => false, away: () => true, tail: async () => [] },
    shutdown.signal,
  );
  cleanup.push(async () => {
    shutdown.abort();
    await running;
    notifications.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { notifications, stop: () => shutdown.abort(), running };
}

async function putInstallation(
  service: TestService,
  account: TestAccount,
  installation: string,
  body: object,
) {
  return service.fetch(liveActivityInstallationPath(installation), {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${account.sessionToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

function openFront(key: Buffer, installation: string, sealed: string) {
  const packet = Buffer.from(sealed, "base64");
  const decipher = createDecipheriv("aes-256-gcm", key, packet.subarray(0, 12));
  decipher.setAAD(Buffer.from(`Sigo live activity v1\n${installation}`));
  decipher.setAuthTag(packet.subarray(-16));
  return liveActivityFrontSchema.parse(
    JSON.parse(
      Buffer.concat([decipher.update(packet.subarray(12, -16)), decipher.final()]).toString(),
    ),
  );
}

async function scheduled(service: TestService) {
  const worker = await service.miniflare.getWorker();
  await worker.scheduled({ cron: "*/5 * * * *" });
}

async function d1Dump(service: TestService) {
  const d1 = await service.d1();
  const reports = await d1.prepare("SELECT * FROM live_activity_reports").all();
  const installations = await d1.prepare("SELECT * FROM live_activity_installations").all();
  return JSON.stringify([reports.results, installations.results]);
}

test("两台电脑汇总成一个实时活动：只发计数和密文，启动、更新、归零结束、到期重开", async () => {
  const { service, apns, account, laptop, desktop } = await fixture();
  const installation = randomUUID();
  const displayKey = randomBytes(32);
  expect(
    (
      await putInstallation(service, account, installation, {
        apnsEnvironment: "sandbox",
        startToken: START_TOKEN,
      })
    ).status,
  ).toBe(200);

  const { source, set } = projection();
  const { notifications } = runComputer(service, laptop, source);
  notifications.register("phone", {
    registration: randomUUID(),
    encryptionKey: randomBytes(32).toString("base64"),
    token: "ExpoPushToken[live-activity-phone]",
    platform: "ios",
    liveActivity: { installation, displayKey: displayKey.toString("base64") },
  });

  // First item needing attention: push-to-start, priority 10, sandbox host.
  set([entry(laptop.id, "t1", "needs_you")]);
  await expect.poll(() => apns.calls.length).toBe(1);
  const [start] = apns.calls;
  if (!start) throw new Error("Missing start push.");
  expect(start?.host).toBe("api.sandbox.push.apple.com");
  expect(start?.token).toBe(START_TOKEN);
  expect(start?.headers["apns-push-type"]).toBe("liveactivity");
  expect(start?.headers["apns-topic"]).toBe("sh.sigo.app.push-type.liveactivity");
  expect(start?.headers["apns-priority"]).toBe("10");
  expect(start?.aps.event).toBe("start");
  expect(start?.aps.alert).toEqual({ title: "Sigo", body: "1 item needs you" });
  expect(start?.aps["attributes-type"]).toBe("SigoActivityAttributes");
  expect(start?.aps.attributes).toEqual({ installation });
  const state = start.aps["content-state"];
  expect({ ...state, front: null }).toEqual({
    computers: 1,
    waiting: 1,
    working: 0,
    doneToday: 0,
    front: null,
  });
  expect(openFront(displayKey, installation, state.front!)).toEqual({
    title: SECRET_TITLE,
    message: SECRET_QUESTION,
  });

  // Phone receives the Live Activity update token: immediately push an update with current counts.
  expect(
    (
      await putInstallation(service, account, installation, {
        apnsEnvironment: "sandbox",
        activity: { token: ACTIVITY_TOKEN },
      })
    ).status,
  ).toBe(200);
  await expect.poll(() => apns.calls.length).toBe(2);
  expect(apns.calls[1]?.token).toBe(ACTIVITY_TOKEN);
  expect(apns.calls[1]?.aps.event).toBe("update");

  // Other computer only has in-progress items: total counts changed but waiting did not, priority 5.
  const working = { waiting: 0, working: 1, doneToday: 0 };
  const report = (counts: typeof working) =>
    signedRequest(service, desktop, "PUT", pushGatewayPath(desktop.id, "live-activity"), {
      counts,
      front: null,
    });
  expect((await report(working)).status).toBe(200);
  await expect.poll(() => apns.calls.length).toBe(3);
  expect(apns.calls[2]?.headers["apns-priority"]).toBe("5");
  expect(apns.calls[2]?.aps["content-state"]).toMatchObject({
    computers: 2,
    waiting: 1,
    working: 1,
  });

  // Request handled and agent finished: waiting changed so priority 10; "done today" increments.
  set([entry(laptop.id, "t1", "done")]);
  await expect.poll(() => apns.calls.length).toBe(4);
  expect(apns.calls[3]?.headers["apns-priority"]).toBe("10");
  expect(apns.calls[3]?.aps["content-state"]).toEqual({
    computers: 2,
    waiting: 0,
    working: 1,
    doneToday: 1,
    front: null,
  });

  // All counts hit zero: do not end immediately; scheduled cleanup sends end after 30 minutes at zero.
  expect((await report({ waiting: 0, working: 0, doneToday: 0 })).status).toBe(200);
  await expect.poll(() => apns.calls.length).toBe(5);
  await scheduled(service);
  expect(apns.calls.length).toBe(5);
  const d1 = await service.d1();
  await d1
    .prepare("UPDATE live_activity_installations SET zero_since = ?")
    .bind(Date.now() - 31 * 60 * 1000)
    .run();
  await scheduled(service);
  await expect.poll(() => apns.calls.length).toBe(6);
  const end = apns.calls[5];
  expect(end?.aps.event).toBe("end");
  expect(end?.token).toBe(ACTIVITY_TOKEN);
  expect(end?.aps["dismissal-date"]).toBeTypeOf("number");

  // New request: trigger push-to-start again.
  set([entry(laptop.id, "t2", "needs_you"), entry(laptop.id, "t1", "done")]);
  await expect.poll(() => apns.calls.length).toBe(7);
  expect(apns.calls[6]?.aps.event).toBe("start");
  expect(apns.calls[6]?.token).toBe(START_TOKEN);

  // 8-hour expiry: system has already ended it; do not restart while the same request remains, only restart on a new request.
  await putInstallation(service, account, installation, {
    apnsEnvironment: "sandbox",
    activity: { token: ACTIVITY_TOKEN },
  });
  await expect.poll(() => apns.calls.length).toBe(8);
  await d1
    .prepare("UPDATE live_activity_installations SET started_at = ?")
    .bind(Date.now() - 9 * 60 * 60 * 1000)
    .run();
  await scheduled(service);
  expect(apns.calls.length).toBe(8);
  set([
    entry(laptop.id, "t3", "needs_you"),
    entry(laptop.id, "t2", "needs_you"),
    entry(laptop.id, "t1", "done"),
  ]);
  await expect.poll(() => apns.calls.length).toBe(9);
  expect(apns.calls[8]?.aps.event).toBe("start");
  expect(apns.calls[8]?.aps["content-state"].waiting).toBe(2);

  // APNs requests and gateway-stored data contain only counts and ciphertext.
  for (const call of apns.calls) {
    expect(call.raw).not.toContain(SECRET_TITLE);
    expect(call.raw).not.toContain(SECRET_QUESTION.slice(0, 6));
    expect(Object.keys(call.aps["content-state"]).toSorted()).toEqual([
      "computers",
      "doneToday",
      "front",
      "waiting",
      "working",
    ]);
  }
  const stored = await d1Dump(service);
  expect(stored).not.toContain(SECRET_TITLE);
  expect(stored).not.toContain(SECRET_QUESTION.slice(0, 6));
});

test("production 构建的安装走 production 主机；失效的 push-to-start token 被丢弃", async () => {
  const { service, apns, account, laptop } = await fixture();
  const installation = randomUUID();
  const gone = "c3".repeat(32);
  apns.gone.add(gone);
  await putInstallation(service, account, installation, {
    apnsEnvironment: "production",
    startToken: gone,
  });
  const report = () =>
    signedRequest(service, laptop, "PUT", pushGatewayPath(laptop.id, "live-activity"), {
      counts: { waiting: 1, working: 0, doneToday: 0 },
      front: null,
    });
  expect((await report()).status).toBe(200);
  expect(apns.calls.map(({ host }) => host)).toEqual(["api.push.apple.com"]);
  const d1 = await service.d1();
  const row = await d1.prepare("SELECT start_token FROM live_activity_installations").first();
  expect(row?.start_token).toBeNull();
});

test("只有本账号的会话能登记安装，环境签名不对的上报被拒", async () => {
  const { service, account, laptop } = await fixture();
  const installation = randomUUID();
  const anonymous = await service.fetch(liveActivityInstallationPath(installation), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ apnsEnvironment: "sandbox", startToken: START_TOKEN }),
  });
  expect(anonymous.status).toBe(401);
  const invalid = await putInstallation(service, account, installation, {
    apnsEnvironment: "sandbox",
    startToken: "not-a-token",
  });
  expect(invalid.status).toBe(400);
  const stranger = createEnvironment();
  const forged = await signedRequest(
    service,
    stranger,
    "PUT",
    pushGatewayPath(laptop.id, "live-activity"),
    { counts: { waiting: 1, working: 0, doneToday: 0 }, front: null },
  );
  expect(forged.status).toBe(401);
});

test("电脑上报的计数：静音不计，稍后提醒中的不算等你处理，出错算等你处理，同一轮完成只算一次", async () => {
  const { service, laptop } = await fixture();
  const { source, set } = projection();
  runComputer(service, laptop, source);
  const muted = entry(laptop.id, "t1", "needs_you");
  muted.mark = { ...muted.mark, muted: true };
  const snoozed = entry(laptop.id, "t2", "needs_you");
  snoozed.mark = { ...snoozed.mark, snoozedUntil: Date.now() + 60_000 };
  const failed: InboxEntry = {
    ...entry(laptop.id, "t3", "in_progress"),
    group: "attention",
    state: "error",
  };
  const mutedWorking = entry(laptop.id, "t4", "in_progress");
  mutedWorking.mark = { ...mutedWorking.mark, muted: true };
  const done = entry(laptop.id, "t5", "done");
  const d1 = await service.d1();
  const row = async () =>
    d1
      .prepare("SELECT waiting, working, done_today, front_sealed FROM live_activity_reports")
      .first();

  set([muted, snoozed, failed, mutedWorking, done]);
  await expect.poll(row).toMatchObject({ waiting: 1, working: 0, done_today: 1 });
  // Phone without a registered displayKey: frontmost item has no usable ciphertext.
  expect((await row())?.front_sealed).toBe("{}");

  // Same completed turn appearing again is not double-counted; another terminal finishing increments by one.
  set([done, entry(laptop.id, "t6", "done")]);
  await expect.poll(row).toMatchObject({ waiting: 0, working: 0, done_today: 2 });
});

test("start 和 update 带 stale-date；登记安装的回应告诉 App 网关这边的实时活动是否还在", async () => {
  const { service, apns, account, laptop } = await fixture();
  const installation = randomUUID();
  const registered = async (body: object) => {
    const response = await putInstallation(service, account, installation, {
      apnsEnvironment: "sandbox",
      ...body,
    });
    expect(response.status).toBe(200);
    return response.json();
  };
  // Not yet started: when the App returns to foreground, it uses this to end any stale local Live Activity.
  expect(await registered({ startToken: START_TOKEN })).toEqual({
    registered: true,
    active: false,
  });

  const { source, set } = projection();
  const { notifications } = runComputer(service, laptop, source);
  notifications.register("phone", {
    registration: randomUUID(),
    encryptionKey: randomBytes(32).toString("base64"),
    token: "ExpoPushToken[live-activity-phone]",
    platform: "ios",
    liveActivity: { installation, displayKey: randomBytes(32).toString("base64") },
  });
  set([entry(laptop.id, "t1", "needs_you")]);
  await expect.poll(() => apns.calls.length).toBe(1);
  // Gateway cannot send end if App never reported an update token: stale-date marks outdated counts as stale in the OS.
  const staleAfter = (LIVE_ACTIVITY_REPORT_TTL_MS + LIVE_ACTIVITY_IDLE_END_MS) / 1000;
  const [start] = apns.calls;
  if (!start) throw new Error("Missing start push.");
  expect(start.aps["stale-date"]).toBe(start.aps.timestamp + staleAfter);
  expect(await registered({})).toEqual({ registered: true, active: true });

  expect(await registered({ activity: { token: ACTIVITY_TOKEN } })).toEqual({
    registered: true,
    active: true,
  });
  await expect.poll(() => apns.calls.length).toBe(2);
  const update = apns.calls[1];
  if (!update) throw new Error("Missing update push.");
  expect(update.aps.event).toBe("update");
  expect(update.aps["stale-date"]).toBe(update.aps.timestamp + staleAfter);

  // Counts return to zero: gateway has not sent end yet, so App can end locally when returning to foreground.
  set([]);
  await expect.poll(() => apns.calls.length).toBe(3);
  expect(await registered({})).toEqual({ registered: true, active: false });
});

test("the Live Activity of a release build leaves out development Environments", async () => {
  const { service, account, laptop } = await fixture();
  const worktree = {
    ...createEnvironment(),
    origin: {
      kind: "development" as const,
      hostKey: randomBytes(32).toString("base64url"),
      label: "MacBook Pro (main)",
    },
  };
  expect((await link(service, account, worktree, "worktree")).status).toBe(200);
  const report = (environment: TestEnvironment, waiting: number) =>
    signedRequest(service, environment, "PUT", pushGatewayPath(environment.id, "live-activity"), {
      counts: { waiting, working: 0, doneToday: 0 },
      front: null,
    });
  expect((await report(laptop, 1)).status).toBe(200);
  expect((await report(worktree, 2)).status).toBe(200);

  const release = randomUUID();
  const development = randomUUID();
  await putInstallation(service, account, release, { apnsEnvironment: "production" });
  await putInstallation(service, account, development, {
    apnsEnvironment: "sandbox",
    development: true,
  });
  const d1 = await service.d1();
  const { results } = await d1
    .prepare("SELECT installation, waiting_seen FROM live_activity_installations")
    .all<{ installation: string; waiting_seen: number }>();
  expect(new Map(results.map((row) => [row.installation, row.waiting_seen]))).toEqual(
    new Map([
      [release, 1],
      [development, 3],
    ]),
  );
});
