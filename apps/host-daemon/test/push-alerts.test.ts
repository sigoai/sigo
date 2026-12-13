import { createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  MAX_SEALED_PUSH_LENGTH,
  pushAlertText,
  pushContentSchema,
  type PushContent,
} from "@sigo/notifications/contract";
import {
  fitPushContent,
  InboxMarks,
  Notifications,
  resolveAlert,
  type InboxProjectionOrigin,
  type InboxSource,
} from "@sigo/notifications/server";
import {
  NO_INBOX_MARK,
  type InboxEntry,
  type InboxRequest,
  type InboxResolution,
  type TerminalInbox,
  type TerminalReference,
} from "@sigo/terminals/contract";
import { afterEach, expect, test } from "vitest";

// Push priority tiers, deduplication, foreground-viewing suppression, and sealed payload limits: Notifications reads a controllable projection
// and posts to a fake local Expo Push server; asserts on plaintext sent to the fake service and decrypted content on the device.

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).toReversed()) await step();
});

interface ExpoMessage {
  to: string;
  title?: string;
  body?: string;
  data: { registration: string; sealed: string };
  priority: string;
  interruptionLevel?: string;
  mutableContent?: boolean;
  badge?: number;
  categoryId?: string;
  collapseId?: string;
}

async function fakeExpo() {
  const raw: string[] = [];
  const server: Server = createServer(async (incoming, outgoing) => {
    let body = "";
    for await (const chunk of incoming.setEncoding("utf8")) body += chunk;
    outgoing.setHeader("Content-Type", "application/json");
    if (incoming.url?.endsWith("/send")) {
      raw.push(body);
      outgoing.end(JSON.stringify({ data: { status: "ok", id: randomUUID() } }));
    } else outgoing.end(JSON.stringify({ data: {} }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing provider address.");
  cleanup.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return {
    origin: `http://127.0.0.1:${address.port}`,
    raw,
    messages: () => raw.map((body) => JSON.parse(body) as ExpoMessage),
  };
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

const reference = (address: string): TerminalReference => ({
  environmentId: "environment",
  coreId: "core",
  address,
});

function entry(address: string, patch: Partial<InboxEntry>): InboxEntry {
  return {
    reference: reference(address),
    group: "idle",
    state: "idle",
    title: `agent-${address}`,
    agent: null,
    kind: null,
    message: null,
    progress: null,
    since: Date.now() + 1000,
    turn: 1,
    parent: null,
    cwd: null,
    request: null,
    createdAt: 1,
    mark: { read: false, snoozedUntil: null, remindedAt: null, muted: false },
    ...patch,
  };
}

function blocked(address: string, message: string, createdAt = 1, turn = 1): InboxEntry {
  const since = Date.now() + 1000;
  const request: InboxRequest = {
    reference: reference(address),
    createdAt,
    turn,
    blockedAt: since,
  };
  return entry(address, {
    group: "attention",
    state: "blocked",
    kind: "question",
    message,
    since,
    turn,
    request,
  });
}

/** Controllable Agent projection: notifies the push loop on entry changes. `resolve` defaults all requests to current. */
function projection() {
  let inbox: TerminalInbox = { entries: [], fallback: null };
  let origin: InboxProjectionOrigin | undefined;
  let resolve = (_request: InboxRequest): InboxResolution => ({
    status: "current",
    reference: reference("t1"),
  });
  const listeners = new Set<() => void>();
  const source: InboxSource = {
    current: () => ({
      inbox,
      ...(origin !== undefined && { origin }),
      resolve: (request) => resolve(request as InboxRequest),
    }),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    source,
    set(
      entries: InboxEntry[],
      resolver?: (request: InboxRequest) => InboxResolution,
      nextOrigin?: InboxProjectionOrigin,
    ) {
      inbox = { entries, fallback: null };
      origin = nextOrigin;
      if (resolver) resolve = resolver;
      for (const listener of listeners) listener();
    },
  };
}

async function startPush(
  options: {
    tail?: string[];
    platform?: "ios" | "android";
    /** "Only notify when away from computer" preference in registration; omitted when unset (legacy App). */
    doneOnlyWhenAway?: boolean;
    /** Whether the computer is initially unattended; defaults to away so other tests are unaffected. */
    away?: boolean;
  } = {},
) {
  const expo = await fakeExpo();
  const directory = mkdtempSync(join(tmpdir(), "sigo-push-"));
  const notifications = new Notifications(directory, { expoOrigin: expo.origin });
  const key = randomBytes(32);
  const registration = randomUUID();
  notifications.register("phone", {
    registration,
    encryptionKey: key.toString("base64"),
    token: "ExpoPushToken[phone]",
    platform: options.platform ?? "ios",
    ...(options.doneOnlyWhenAway !== undefined && { doneOnlyWhenAway: options.doneOnlyWhenAway }),
  });
  const viewing = new Set<string>();
  const presence = { away: options.away ?? true };
  const { source, set } = projection();
  const shutdown = new AbortController();
  const running = notifications.run(
    source,
    () => ["phone"],
    {
      viewing: ({ address }) => viewing.has(address),
      away: () => presence.away,
      tail: async () => options.tail ?? [],
    },
    shutdown.signal,
  );
  cleanup.push(async () => {
    shutdown.abort();
    await running;
    notifications.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { expo, key, set, viewing, presence, notifications, registration };
}

test("假服务收到的明文只有占位文案，密封内容可解出标题、问题和末尾几行", async () => {
  const secret = "要把 secret-branch 推到 origin 吗？";
  const { expo, key, set } = await startPush({ tail: ["$ git push", "remote: private-repo"] });
  set([blocked("t1", secret)]);
  await expect.poll(() => expo.raw.length).toBe(1);
  const [raw] = expo.raw;
  const [message] = expo.messages();
  // Sealed payload is random base64 and could happen to contain "t1"; plaintext check inspects only everything outside sealed.
  const plain = raw!.replace(message!.data.sealed, "");
  for (const text of [secret, "agent-t1", "git push", "private-repo", "t1"])
    expect(plain).not.toContain(text);
  expect(message).toMatchObject({
    title: "Sigo",
    body: "New notification. Open Sigo to view.",
    mutableContent: true,
    interruptionLevel: "time-sensitive",
    priority: "high",
    badge: 1,
  });
  expect(Buffer.byteLength(raw!)).toBeLessThanOrEqual(4096);
  const content = open(key, message!.data);
  expect(content).toMatchObject({
    state: "blocked",
    title: "agent-t1",
    message: secret,
    tail: ["$ git push", "remote: private-repo"],
  });
  expect(pushAlertText(content)).toEqual({
    title: "agent-t1",
    body: `${secret}\n$ git push\nremote: private-repo`,
  });
});

test("error 用 active、done 用 passive，同一 turn 只推一次，同一终端共用 thread", async () => {
  const { expo, key, set } = await startPush();
  set([entry("t2", { group: "attention", state: "error", message: "构建失败" })]);
  await expect.poll(() => expo.raw.length).toBe(1);
  set([entry("t2", { group: "attention", state: "error", message: "构建失败" })]);
  set([entry("t2", { group: "done", state: "done", message: "审查 MR 769 完成" })]);
  await expect.poll(() => expo.raw.length).toBe(2);
  // Re-entering done / error on the same turn does not duplicate.
  set([entry("t2", { group: "attention", state: "error" })]);
  set([entry("t2", { group: "done", state: "done" })]);
  set([entry("t2", { group: "done", state: "done", turn: 2 })]);
  await expect.poll(() => expo.raw.length).toBe(3);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(expo.raw).toHaveLength(3);
  const messages = expo.messages();
  expect(messages.map(({ interruptionLevel, priority }) => [interruptionLevel, priority])).toEqual([
    ["active", "high"],
    ["passive", "normal"],
    ["passive", "normal"],
  ]);
  // No unread "Needs you" entries: badge is 0.
  expect(messages.map(({ badge }) => badge)).toEqual([0, 0, 0]);
  const contents = messages.map(({ data }) => open(key, data));
  expect(contents.map(({ state }) => state)).toEqual(["error", "done", "done"]);
  expect(new Set(contents.map(({ thread }) => thread)).size).toBe(1);
  expect(pushAlertText(contents[0]!).body).toBe("构建失败");
  expect(pushAlertText(contents[2]!).body).toBe("Done");
});

test("有设备在前台查看该终端时不推送；查看结束后新请求照常推送", async () => {
  const { expo, key, set, viewing, notifications } = await startPush();
  viewing.add("t3");
  set([blocked("t3", "第一次请求", 1, 1)]);
  set([blocked("t3", "第一次请求", 1, 1), entry("t4", { state: "done", group: "done" })]);
  // Nobody is viewing t4 so it pushes normally; t3 is suppressed.
  await expect.poll(() => expo.raw.length).toBe(1);
  expect(open(key, expo.messages()[0]!.data).state).toBe("done");
  viewing.delete("t3");
  // Same request was already seen while viewing; do not push retroactively after closing view.
  set([blocked("t3", "第一次请求", 1, 1)]);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(expo.raw).toHaveLength(1);
  set([blocked("t3", "第二次请求", 1, 2)]);
  await expect.poll(() => expo.raw.length).toBe(2);
  const second = expo.messages()[1]!;
  expect(open(key, second.data)).toMatchObject({ state: "blocked", message: "第二次请求" });
  // Suppressed entry does not count toward the unread badge.
  expect(second.badge).toBe(1);
  expect(notifications.open("phone", open(key, second.data).deliveryId)).toMatchObject({ turn: 2 });
});

test("只在离开电脑时提醒：电脑有人在用时 done 不推、之后也不补推，离开后的 done 照常推", async () => {
  const { expo, key, set, presence } = await startPush({ doneOnlyWhenAway: true, away: false });
  set([entry("t21", { group: "done", state: "done", turn: 1 }), blocked("t22", "仍要等你")]);
  // "Needs you" is unaffected by this preference.
  await expect.poll(() => expo.raw.length).toBe(1);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(expo.raw).toHaveLength(1);
  expect(open(key, expo.messages()[0]!.data).state).toBe("blocked");
  // After leaving: the turn completed while present is not pushed retroactively; a new turn completed after leaving pushes normally.
  presence.away = true;
  set([entry("t21", { group: "done", state: "done", turn: 1 }), blocked("t22", "仍要等你")]);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(expo.raw).toHaveLength(1);
  set([entry("t21", { group: "done", state: "done", turn: 2 }), blocked("t22", "仍要等你")]);
  await expect.poll(() => expo.raw.length).toBe(2);
  expect(open(key, expo.messages()[1]!.data).state).toBe("done");
});

test("只在离开电脑时提醒关掉：电脑有人在用时 done 也推送", async () => {
  const { expo, key, set } = await startPush({ doneOnlyWhenAway: false, away: false });
  set([entry("t23", { group: "done", state: "done" })]);
  await expect.poll(() => expo.raw.length).toBe(1);
  expect(open(key, expo.messages()[0]!.data).state).toBe("done");
});

test("旧版 App 的登记没有这项偏好：按开处理，电脑有人在用时 done 不推", async () => {
  const { expo, set } = await startPush({ away: false });
  set([entry("t24", { group: "done", state: "done" }), blocked("t25", "要处理")]);
  await expect.poll(() => expo.raw.length).toBe(1);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(expo.raw).toHaveLength(1);
});

test("角标等于未读的等你处理数，读过的不再计入", async () => {
  const { expo, key, set, notifications } = await startPush();
  set([blocked("t5", "一")]);
  await expect.poll(() => expo.raw.length).toBe(1);
  set([blocked("t5", "一"), blocked("t6", "二")]);
  await expect.poll(() => expo.raw.length).toBe(2);
  expect(expo.messages().map(({ badge }) => badge)).toEqual([1, 2]);
  const first = open(key, expo.messages()[0]!.data);
  notifications.recordRead("phone", first.deliveryId, {
    status: "current",
    reference: reference("t5"),
  });
  set([blocked("t5", "一"), blocked("t6", "二"), blocked("t7", "三")]);
  await expect.poll(() => expo.raw.length).toBe(3);
  expect(expo.messages()[2]!.badge).toBe(2);
});

test("Android 只发 data 消息，没有可见文案", async () => {
  const { expo, key, set } = await startPush({ platform: "android" });
  set([blocked("t8", "安卓上的问题")]);
  await expect.poll(() => expo.raw.length).toBe(1);
  const [message] = expo.messages();
  expect(Object.keys(message!).sort()).toEqual(["data", "priority", "to", "ttl"]);
  expect(open(key, message!.data).message).toBe("安卓上的问题");
});

test("超长内容先截掉末尾几行，再截问题文本，密封后不超过上限", async () => {
  const longLine = "行".repeat(300);
  const { expo, key, set } = await startPush({
    tail: Array.from({ length: 6 }, (_, index) => `${index}:${longLine}`),
  });
  set([blocked("t9", "问".repeat(2000))]);
  await expect.poll(() => expo.raw.length).toBe(1);
  const [message] = expo.messages();
  expect(message!.data.sealed.length).toBeLessThanOrEqual(MAX_SEALED_PUSH_LENGTH);
  expect(Buffer.byteLength(expo.raw[0]!)).toBeLessThanOrEqual(4096);
  const content = open(key, message!.data);
  expect(content.tail).toEqual([]);
  expect(content.message).toMatch(/^问+…$/);

  const kept = fitPushContent({
    deliveryId: randomUUID(),
    state: "blocked",
    title: "agent",
    message: "短问题",
    tail: Array.from({ length: 6 }, (_, index) => `${index}:${longLine}`),
    thread: "thread",
    request: null,
    collapse: null,
  });
  // Keep only the latest tail lines closest to the question, dropping the earliest ones.
  expect(kept.message).toBe("短问题");
  expect(kept.tail.length).toBeGreaterThan(0);
  expect(kept.tail.at(-1)).toBe(`5:${longLine}`);
  expect(kept.tail.length).toBeLessThan(6);
});

test("静音的终端不推送、不计入角标；取消静音后新请求照常推送", async () => {
  const { expo, set } = await startPush();
  const muted = { ...NO_INBOX_MARK, muted: true };
  set([{ ...blocked("t10", "静音中的问题"), mark: muted }, blocked("t11", "另一个")]);
  await expect.poll(() => expo.raw.length).toBe(1);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(expo.raw).toHaveLength(1);
  // Badge only counts unmuted t11.
  expect(expo.messages()[0]!.badge).toBe(1);
  set([blocked("t10", "新问题", 1, 2), blocked("t11", "另一个")]);
  await expect.poll(() => expo.raw.length).toBe(2);
  expect(expo.messages()[1]!.badge).toBe(2);
});

test("在别的设备标成已读、或在稍后提醒中的请求不再计入角标", async () => {
  const { expo, set } = await startPush();
  const one = blocked("t12", "一");
  const two = blocked("t13", "二");
  set([one, two]);
  await expect.poll(() => expo.raw.length).toBe(2);
  set([
    { ...one, mark: { ...NO_INBOX_MARK, read: true } },
    { ...two, mark: { ...NO_INBOX_MARK, snoozedUntil: Date.now() + 60_000 } },
    blocked("t14", "三"),
  ]);
  await expect.poll(() => expo.raw.length).toBe(3);
  expect(expo.messages()[2]!.badge).toBe(1);
});

test("稍后提醒到点后补推一次；同一次到点不重复，请求已被处理就不再推", async () => {
  const { expo, key, set } = await startPush();
  const ask = blocked("t15", "要继续吗？");
  set([ask]);
  await expect.poll(() => expo.raw.length).toBe(1);
  // While snoozed: do not push.
  set([{ ...ask, mark: { ...NO_INBOX_MARK, snoozedUntil: Date.now() + 60_000 } }]);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(expo.raw).toHaveLength(1);
  // Due and request is still current: push once and include it in badge count.
  const reminded = { ...ask, mark: { ...NO_INBOX_MARK, remindedAt: 123_456 } };
  set([reminded]);
  await expect.poll(() => expo.raw.length).toBe(2);
  set([reminded]);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(expo.raw).toHaveLength(2);
  const second = expo.messages()[1]!;
  expect(second.badge).toBe(1);
  expect(open(key, second.data)).toMatchObject({ state: "blocked", message: "要继续吗？" });
  // Request was handled meanwhile: environment dropped the reminder (remindedAt cleared), so no retroactive push happens.
  set([entry("t15", { state: "working", group: "active", turn: 2 })]);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(expo.raw).toHaveLength(2);
});

test("点开出错 / 已完成提醒：终端仍在就进终端，不记已处理；终端没了照实返回", async () => {
  const { expo, key, set, notifications } = await startPush();
  set([entry("t16", { group: "attention", state: "error", message: "构建失败" })]);
  await expect.poll(() => expo.raw.length).toBe(1);
  const { deliveryId } = open(key, expo.messages()[0]!.data);
  const target = notifications.open("phone", deliveryId);
  expect(target).toEqual(reference("t16"));
  // Terminal is no longer blocked (resolver returns handled); error alert still opens the terminal.
  const handled = (): InboxResolution => ({ status: "handled" });
  const resolution = resolveAlert(target!, handled);
  expect(resolution).toEqual({ status: "current", reference: reference("t16") });
  expect(notifications.recordRead("phone", deliveryId, { status: "handled" })).toMatchObject({
    readAt: expect.any(Number),
    handledAt: null,
  });
  expect(resolveAlert(target!, () => ({ status: "terminal_unavailable" }))).toEqual({
    status: "terminal_unavailable",
  });
});

test("点开等你处理提醒：请求已被处理照实返回 handled 并记处理时间", async () => {
  const { expo, key, set, notifications } = await startPush();
  set([blocked("t17", "要继续吗？")]);
  await expect.poll(() => expo.raw.length).toBe(1);
  const { deliveryId } = open(key, expo.messages()[0]!.data);
  const target = notifications.open("phone", deliveryId)!;
  expect(resolveAlert(target, () => ({ status: "handled" }))).toEqual({ status: "handled" });
  expect(notifications.recordRead("phone", deliveryId, { status: "handled" })).toMatchObject({
    handledAt: expect.any(Number),
  });
});

test("SIGO-76 前的旧登记：迁移后不推，重新登记后只推迁移之后的出错 / 已完成", async () => {
  const expo = await fakeExpo();
  const directory = mkdtempSync(join(tmpdir(), "sigo-push-legacy-"));
  // Pre-migration schema: lacks platform / registered_at / alert columns.
  const legacy = new DatabaseSync(join(directory, "notifications.sqlite"));
  legacy.exec(`
    CREATE TABLE registrations (
      device TEXT PRIMARY KEY, registration TEXT NOT NULL, key TEXT NOT NULL, token TEXT NOT NULL
    );
    CREATE TABLE deliveries (
      id TEXT PRIMARY KEY, device TEXT NOT NULL REFERENCES registrations(device) ON DELETE CASCADE,
      request_key TEXT NOT NULL, request TEXT NOT NULL, state TEXT NOT NULL,
      ticket TEXT, receipt_due INTEGER, sent_to TEXT NOT NULL, sent_at INTEGER NOT NULL,
      read_at INTEGER, handled_at INTEGER,
      UNIQUE (device, request_key)
    );
  `);
  const key = randomBytes(32);
  const registration = randomUUID();
  legacy
    .prepare("INSERT INTO registrations VALUES (?, ?, ?, ?)")
    .run("phone", registration, key.toString("base64"), "ExpoPushToken[phone]");
  legacy.close();
  const migratedAt = Date.now();
  const notifications = new Notifications(directory, { expoOrigin: expo.origin });
  // Column added in SIGO-93: legacy registrations default to "only notify when away from computer" enabled.
  const migrated = new DatabaseSync(join(directory, "notifications.sqlite"));
  expect(migrated.prepare("SELECT done_only_when_away AS value FROM registrations").get()).toEqual({
    value: 1,
  });
  migrated.close();
  const { source, set } = projection();
  const shutdown = new AbortController();
  const running = notifications.run(
    source,
    () => ["phone"],
    { viewing: () => false, away: () => true, tail: async () => [] },
    shutdown.signal,
  );
  cleanup.push(async () => {
    shutdown.abort();
    await running;
    notifications.close();
    rmSync(directory, { recursive: true, force: true });
  });
  // Errors present before upgrade and errors occurring after upgrade: legacy registration lacks platform so nothing pushes.
  const before = migratedAt - 60_000;
  const after = Date.now() + 1;
  await new Promise((resolve) => setTimeout(resolve, 20));
  set([
    entry("t18", { group: "attention", state: "error", since: before }),
    entry("t20", { group: "done", state: "done", since: after }),
    blocked("t19", "旧登记上的问题"),
  ]);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(expo.raw).toHaveLength(0);
  // Re-registering (now android): registration time stays at migration time;
  // pre-migration errors do not push retroactively, while post-migration done and "Needs you" push normally.
  notifications.register("phone", {
    registration,
    encryptionKey: key.toString("base64"),
    token: "ExpoPushToken[phone]",
    platform: "android",
  });
  await expect.poll(() => expo.raw.length).toBe(2);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(expo.raw).toHaveLength(2);
  const messages = expo.messages();
  // Android shape: data only.
  expect(messages.map(({ title }) => title)).toEqual([undefined, undefined]);
  expect(messages.map(({ data }) => open(key, data).state).sort()).toEqual(["blocked", "done"]);
});

test("等你处理带通知类别和替换键，密封内容带请求身份；出错 / 已完成不带", async () => {
  const { expo, key, set } = await startPush();
  const ask = blocked("t21", "要继续吗？", 3, 4);
  set([ask, entry("t22", { group: "done", state: "done" })]);
  await expect.poll(() => expo.raw.length).toBe(2);
  const messages = expo.messages();
  const asked = messages.find(({ data }) => open(key, data).state === "blocked")!;
  const done = messages.find(({ data }) => open(key, data).state === "done")!;
  expect(asked.categoryId).toBe("sigo.request");
  expect(asked.collapseId).toMatch(/^[\w-]{32}$/);
  // Collapse key is opaque: contains neither address nor request timestamp.
  expect(asked.collapseId).not.toContain("t21");
  expect(open(key, asked.data)).toMatchObject({ request: ask.request, collapse: asked.collapseId });
  expect(done.categoryId).toBeUndefined();
  expect(done.collapseId).toBeUndefined();
  expect(open(key, done.data)).toMatchObject({ request: null, collapse: null });
});

test("请求被别处处理后，用同一替换键发一条「已在别处处理」，只发一次", async () => {
  const { expo, key, set } = await startPush();
  const ask = blocked("t23", "要推送吗？");
  set([ask]);
  await expect.poll(() => expo.raw.length).toBe(1);
  const original = expo.messages()[0]!;
  // Snooze-due reminder shares the collapse key with the original alert.
  const reminded = { ...ask, mark: { ...NO_INBOX_MARK, remindedAt: 42 } };
  set([reminded]);
  await expect.poll(() => expo.raw.length).toBe(2);
  expect(expo.messages()[1]!.collapseId).toBe(original.collapseId);
  // core temporarily unavailable: do not withdraw.
  set([reminded], () => ({ status: "core_unavailable" }));
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(expo.raw).toHaveLength(2);
  const answered = entry("t23", { group: "active", state: "working", turn: 2 });
  set([answered], () => ({ status: "handled" }));
  await expect.poll(() => expo.raw.length).toBe(3);
  set([answered], () => ({ status: "handled" }));
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(expo.raw).toHaveLength(3);
  const withdrawn = expo.messages()[2]!;
  expect(withdrawn).toMatchObject({
    title: "Sigo",
    body: "New notification. Open Sigo to view.",
    mutableContent: true,
    interruptionLevel: "passive",
    // Low priority can be deferred or dropped by iOS, failing to replace the original alert.
    priority: "high",
    collapseId: original.collapseId,
    badge: 0,
  });
  expect(withdrawn.categoryId).toBeUndefined();
  const content = open(key, withdrawn.data);
  expect(content).toMatchObject({ state: "handled", title: "agent-t23", request: ask.request });
  expect(pushAlertText(content)).toEqual({ title: "agent-t23", body: "Handled elsewhere" });
  expect(withdrawn.data.sealed).not.toContain("t23");
});

test("这台设备自己答复或点开读过的请求，不再给它发「已在别处处理」", async () => {
  const { expo, key, set, notifications } = await startPush();
  const replied = blocked("t24", "一");
  const opened = blocked("t25", "二");
  set([replied, opened]);
  await expect.poll(() => expo.raw.length).toBe(2);
  notifications.recordReplied("phone", {
    ...replied.request!,
    blockedAt: replied.request!.blockedAt,
  });
  const openedDelivery = expo
    .messages()
    .map(({ data }) => open(key, data))
    .find(({ message }) => message === "二")!.deliveryId;
  notifications.recordRead("phone", openedDelivery, {
    status: "current",
    reference: reference("t25"),
  });
  set([entry("t24", { state: "working", group: "active", turn: 2 })], () => ({
    status: "superseded",
  }));
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(expo.raw).toHaveLength(2);
});

test("Android 的「已在别处处理」也是 data 消息，替换键在密封内容里", async () => {
  const { expo, key, set } = await startPush({ platform: "android" });
  const ask = blocked("t26", "安卓");
  set([ask]);
  await expect.poll(() => expo.raw.length).toBe(1);
  set([], () => ({ status: "terminal_unavailable" }));
  await expect.poll(() => expo.raw.length).toBe(2);
  const [first, second] = expo.messages();
  expect(Object.keys(second!).sort()).toEqual(["data", "priority", "to", "ttl"]);
  const before = open(key, first!.data);
  const after = open(key, second!.data);
  expect(after).toMatchObject({ state: "handled", collapse: before.collapse });
  expect(before.collapse).toMatch(/^[\w-]{32}$/);
});

test("初始快照、重连快照与 missed 恢复不重发历史提醒，后续新 Agent 事件照常触发（SIGO-261）", async () => {
  const { expo, key, set } = await startPush();
  const histInitial = blocked("t30", "初始快照里已有问题", 1, 1);
  const histError = entry("t31", {
    group: "attention",
    state: "error",
    message: "历史出错",
    turn: 1,
  });
  // 1. Initial snapshot: sync baseline without sending pushes.
  set([histInitial, histError], undefined, "snapshot");
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(expo.raw).toHaveLength(0);

  // 2. missed recovery brings a new historical blocked entry, followed on the same tick by an unrelated terminal event:
  //    neither historical snapshot entry pushes; only the confirmed new event pushes.
  const histMissed = blocked("t32", "missed期间历史问题", 1, 1);
  const freshEvent = blocked("t33", "真实新事件问题", 1, 1);
  set([histInitial, histError, histMissed], undefined, "missed");
  set([histInitial, histError, histMissed, freshEvent], undefined, "event");

  await expect.poll(() => expo.raw.length).toBe(1);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(expo.raw).toHaveLength(1);
  expect(open(key, expo.messages()[0]!.data)).toMatchObject({
    state: "blocked",
    message: "真实新事件问题",
  });

  // 3. Reconnect snapshot brings a historical entry + already-pushed t33 is now handled:
  //    historical entry t34 triggers no new alert, while previously sent t33 withdraws normally ("Handled elsewhere").
  const histReconnect = blocked("t34", "重连快照里的历史问题", 1, 1);
  set(
    [histInitial, histMissed, histReconnect],
    (req) =>
      req.reference.address === "t33"
        ? { status: "handled" }
        : { status: "current", reference: req.reference },
    "snapshot",
  );
  await expect.poll(() => expo.raw.length).toBe(2);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(expo.raw).toHaveLength(2);
  expect(open(key, expo.messages()[1]!.data)).toMatchObject({
    state: "handled",
    request: freshEvent.request,
  });

  // 4. Terminal t30 from the initial snapshot enters a real new turn (origin === "event"): pushes normally.
  const nextTurn = blocked("t30", "新 turn 问题", 1, 2);
  set([nextTurn, histMissed, histReconnect], undefined, "event");
  await expect.poll(() => expo.raw.length).toBe(3);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(expo.raw).toHaveLength(3);
  expect(open(key, expo.messages()[2]!.data)).toMatchObject({
    state: "blocked",
    message: "新 turn 问题",
  });
});

test("经 InboxMarks 包装后快照不重复提醒，稍后提醒到点仍正常补推（SIGO-261）", async () => {
  const expo = await fakeExpo();
  const directory = mkdtempSync(join(tmpdir(), "sigo-push-marks-"));
  const notifications = new Notifications(directory, { expoOrigin: expo.origin });
  const key = randomBytes(32);
  const registration = randomUUID();
  notifications.register("phone", {
    registration,
    encryptionKey: key.toString("base64"),
    token: "ExpoPushToken[phone]",
    platform: "ios",
  });
  let now = 10_000;
  const marks = new InboxMarks(directory, "environment", { snoozeMs: 100, now: () => now });
  const proj = projection();
  const markedSource = marks.marked(proj.source);
  const shutdown = new AbortController();
  const running = notifications.run(
    markedSource,
    () => ["phone"],
    { viewing: () => false, away: () => true, tail: async () => [] },
    shutdown.signal,
  );
  cleanup.push(async () => {
    shutdown.abort();
    await running;
    marks.close();
    notifications.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const existing = blocked("t40", "快照里的待处理", 1, 1);
  proj.set([existing], undefined, "snapshot");
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(expo.raw).toHaveLength(0);

  // User clicks snooze in Inbox; once due, settle triggers the reminder push.
  marks.mark("snooze", existing);
  now += 200;
  marks.settle(proj.source);
  await expect.poll(() => expo.raw.length).toBe(1);
  expect(open(key, expo.messages()[0]!.data)).toMatchObject({
    state: "blocked",
    message: "快照里的待处理",
  });
});

test("实时 event 到达后、未发送前插队 snapshot 不吞掉新实时提醒，且历史快照条目仍不重复推送（Spec C2）", async () => {
  const { expo, key, set } = await startPush();
  const hist = blocked("t50", "初始快照历史问题", 1, 1);
  set([hist], undefined, "snapshot");
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(expo.raw).toHaveLength(0);

  // Within the same tick: a real-time event arrives first (t51 newly blocked), and before #pass enters #sendPending asynchronously,
  // a layout change or catch-up read cuts in with a snapshot (carrying hist, t51, and a snapshot-only historical entry t52).
  const fresh = blocked("t51", "实时新提醒", 1, 1);
  const lateHist = blocked("t52", "插队快照里的历史条目", 1, 1);
  set([hist, fresh], undefined, "event");
  set([hist, fresh, lateHist], undefined, "snapshot");

  await expect.poll(() => expo.raw.length).toBe(1);
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(expo.raw).toHaveLength(1);
  expect(open(key, expo.messages()[0]!.data)).toMatchObject({
    state: "blocked",
    message: "实时新提醒",
  });
});
