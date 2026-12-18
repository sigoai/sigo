import { execFileSync } from "node:child_process";
import { createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createSocketServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { expect, test } from "@playwright/test";

import type { TestEnvironmentChannel } from "./environment-client.ts";
import {
  createDevice,
  environmentRequest,
  openTestChannel,
  proveDevice,
  type TestDevice,
} from "./environment-client.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";

// Inbox items and encrypted alerts: after joining via an account-delegated grant, devices read Inbox and register push through Relay's E2E-encrypted tunnel (same path as mobile).

/** Trusted device calls the environment inside the tunnel with session and key-possession proof; returns status code and JSON body. */
function deviceOn(linked: LinkedEnvironment, device: TestDevice, session: TestEnvironmentChannel) {
  const state = { session };
  async function proved(path: string, purpose: string, data: object = {}) {
    const proof = await proveDevice(linked.target, device, purpose, state.session);
    const reply = await environmentRequest(
      linked.target,
      path,
      { ...data, ...proof },
      state.session,
    );
    return {
      ok: reply.status >= 200 && reply.status < 300,
      status: reply.status,
      body: reply.body as any,
    };
  }
  return { state, proved };
}

test("请求缺少身份时提示核对，并提供仍有效的真实终端", async ({ browser }) => {
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/herd-inbox-");
  const socketPath = join(root, "hc.sock");
  const terminal = {
    address: "t1",
    state: "live",
    reported: true,
    foreground: {},
    status: { state: "blocked" },
  };
  const fixture = createSocketServer((socket) => {
    socket.on("error", () => {});
    createInterface({ input: socket }).on("line", (line) => {
      const { id, method } = JSON.parse(line);
      const result =
        method === "hello"
          ? { core: { id: "fixture-core" }, generation: 1 }
          : method === "events.subscribe"
            ? { channel: null, seq: 0, terminals: [terminal] }
            : { terminals: [terminal] };
      socket.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
    });
  });
  fixture.listen(socketPath);
  await once(fixture, "listening");
  let linked: LinkedEnvironment | undefined;
  try {
    linked = await startLinkedEnvironment({ browser, root, coreSocket: socketPath });
    const device = await createDevice();
    const { proved } = deviceOn(linked, device, await linked.trust(device));
    await expect.poll(async () => (await proved("/api/inbox", "inbox")).status).toBe(200);
    const { entries, fallback } = (await proved("/api/inbox", "inbox")).body;
    const reference = {
      terminalId: "t1",
      coreId: "fixture-core",
      environmentId: expect.any(String),
    };
    expect(fallback).toBeNull();
    expect(entries).toEqual([
      {
        reference,
        group: "attention",
        state: "needs_you",
        title: "t1",
        agent: null,
        kind: null,
        message: null,
        progress: null,
        since: null,
        turn: 0,
        parent: null,
        detached: true,
        cwd: null,
        request: null,
        createdAt: null,
        mark: { read: false, snoozedUntil: null, remindedAt: null, muted: false },
      },
    ]);
    const target = { terminal: entries[0].reference };
    const open = await proved("/api/inbox/open", "inbox", target);
    expect(open.body).toEqual({
      status: "current",
      reference: target.terminal,
    });
    terminal.status.state = "working";
    const cleared = await proved("/api/inbox/open", "inbox", target);
    expect(cleared.body).toEqual({ status: "handled" });
  } finally {
    try {
      await linked?.dispose();
    } finally {
      fixture.close();
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("加密提醒可重复打开，且每次以真实 core 核实当前事项", async ({ browser }) => {
  test.setTimeout(120_000);
  const hc = process.env.SIGO_TEST_HC;
  test.skip(!hc, "需要隔离的真实 hc");
  const root = mkdtempSync("/tmp/herd-inbox-");
  const environment = {
    PATH: process.env.PATH,
    HOME: root,
    HC_SOCKET: join(root, "hc.sock"),
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
  };
  function core(...args: string[]) {
    return execFileSync(hc!, args, {
      env: environment,
      cwd: root,
      encoding: "utf8",
      timeout: 5000,
    });
  }

  const messages: string[] = [];
  const provider = createServer(async (incoming, outgoing) => {
    let body = "";
    for await (const chunk of incoming.setEncoding("utf8")) body += chunk;
    outgoing.setHeader("Content-Type", "application/json");
    if (incoming.url?.endsWith("/send")) {
      messages.push(body);
      outgoing.end(JSON.stringify({ data: { status: "ok", id: "ticket" } }));
    } else {
      outgoing.end(JSON.stringify({ data: { ticket: { status: "ok" } } }));
    }
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  const binding = provider.address();
  if (!binding || typeof binding === "string") throw new Error("Missing provider");
  let linked: LinkedEnvironment | undefined;
  let coreStarted = false;
  try {
    core("server", "start");
    coreStarted = true;
    const { address } = JSON.parse(
      core(
        "run",
        "--bg",
        "--no-parent",
        "--no-notify",
        "--name",
        "private-agent",
        "python3",
        "-u",
        "-c",
        [
          "import sys",
          "def report(state): print(f'\\x1b]7501;state={state}\\x1b\\\\', end='', flush=True)",
          "report('working')",
          "for line in sys.stdin:",
          " if line.strip() == 'x': break",
          " report({'w': 'working', 'b': 'blocked'}[line.strip()])",
        ].join("\n"),
      ),
    );
    linked = await startLinkedEnvironment({
      browser,
      root,
      coreSocket: environment.HC_SOCKET,
      env: { ...environment, SIGO_EXPO_PUSH_ORIGIN: `http://127.0.0.1:${binding.port}` },
    });
    const device = await createDevice();
    const { state, proved } = deviceOn(linked, device, await linked.trust(device));
    async function list() {
      const response = await proved("/api/inbox", "inbox");
      expect(response.ok).toBeTruthy();
      return response.body.entries;
    }
    await expect.poll(async () => (await list()).length).toBe(1);
    const key = randomBytes(32);
    const registration = randomUUID();
    expect(
      (
        await proved("/api/push/register", "push-register", {
          registration,
          encryptionKey: key.toString("base64"),
          token: "ExpoPushToken[test-token]",
          platform: "ios",
        })
      ).ok,
    ).toBeTruthy();
    // States already present in the first snapshot Host daemon reads are history and never pushed (SIGO-261):
    // the request must arrive as a live core event after the device registered.
    core("keys", address, "b", "enter");
    await expect.poll(async () => (await list())[0]?.request).toBeTruthy();
    const entries = await list();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      request: { reference: { terminalId: address } },
      title: "private-agent",
    });
    await expect.poll(() => messages.length, { timeout: 10_000 }).toBe(1);
    expect(messages[0]).not.toContain("private-agent");
    const { data } = JSON.parse(messages[0]!);
    expect(data).toEqual({ registration, sealed: expect.any(String) });
    const packet = Buffer.from(data.sealed, "base64");
    const decipher = createDecipheriv("aes-256-gcm", key, packet.subarray(0, 12));
    decipher.setAAD(Buffer.from(`Sigo push v1\n${registration}`));
    decipher.setAuthTag(packet.subarray(-16));
    const content = JSON.parse(
      Buffer.concat([decipher.update(packet.subarray(12, -16)), decipher.final()]).toString(),
    );
    expect(content).toMatchObject({ state: "blocked", title: "private-agent" });
    const notification = { deliveryId: content.deliveryId };
    async function open(target: object) {
      const response = await proved("/api/inbox/open", "inbox", target);
      expect(response.ok).toBeTruthy();
      return response.body;
    }
    expect(await open({ request: entries[0].request })).toMatchObject({
      status: "current",
      reference: { terminalId: address },
    });
    await expect
      .poll(async () => (await open(notification)).delivery?.state, {
        timeout: 10_000,
      })
      .toBe("provider_accepted");
    const first = await open(notification);
    expect(first).toMatchObject({
      status: "current",
      delivery: { readAt: expect.any(Number), handledAt: null },
    });
    expect(await open(notification)).toEqual(first);

    // After Host daemon restarts, delivery records persist; the device reconnects with its own key without needing a grant.
    await linked.restartHostDaemon();
    const reconnected = await openTestChannel(linked.target, device);
    expect(reconnected.status.status).toBe("trusted");
    if (!reconnected.session) throw new Error("Device did not reconnect.");
    state.session = reconnected.session;
    expect((await open(notification)).delivery).toEqual(first.delivery);
    core("keys", address, "w", "enter");
    await expect.poll(async () => (await open(notification)).status).toBe("handled");
    expect((await open(notification)).delivery.handledAt).toEqual(expect.any(Number));
    core("keys", address, "b", "enter");
    await expect.poll(() => messages.length, { timeout: 10_000 }).toBe(2);
    expect((await open(notification)).status).toBe("superseded");
    const latest = await list();
    expect(latest).toHaveLength(1);
    core("keys", address, "x", "enter");
    await expect
      .poll(async () => (await open({ request: latest[0].request })).status)
      .toBe("terminal_unavailable");
  } finally {
    try {
      await linked?.dispose();
    } finally {
      provider.closeAllConnections();
      provider.close();
      try {
        if (coreStarted) core("server", "stop");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

test("提醒按状态分级、带末尾几行，新一轮请求照常推送", async ({ browser }) => {
  test.setTimeout(120_000);
  const hc = process.env.SIGO_TEST_HC;
  test.skip(!hc, "需要隔离的真实 hc");
  const root = mkdtempSync("/tmp/herd-alerts-");
  const environment = {
    PATH: process.env.PATH,
    HOME: root,
    HC_SOCKET: join(root, "hc.sock"),
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
  };
  function core(...args: string[]) {
    return execFileSync(hc!, args, {
      env: environment,
      cwd: root,
      encoding: "utf8",
      timeout: 5000,
    });
  }
  const raw: string[] = [];
  const provider = createServer(async (incoming, outgoing) => {
    let body = "";
    for await (const chunk of incoming.setEncoding("utf8")) body += chunk;
    outgoing.setHeader("Content-Type", "application/json");
    if (incoming.url?.endsWith("/send")) {
      raw.push(body);
      outgoing.end(JSON.stringify({ data: { status: "ok", id: randomUUID() } }));
    } else outgoing.end(JSON.stringify({ data: {} }));
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  const binding = provider.address();
  if (!binding || typeof binding === "string") throw new Error("Missing provider");
  let linked: LinkedEnvironment | undefined;
  let coreStarted = false;
  try {
    core("server", "start");
    coreStarted = true;
    const question = "要把 secret-branch 强推到 origin 吗？";
    const { address } = JSON.parse(
      core(
        "run",
        "--bg",
        "--no-parent",
        "--no-notify",
        "--name",
        "alert-agent",
        "python3",
        "-u",
        "-c",
        [
          "import base64, sys",
          "b = lambda text: base64.b64encode(text.encode()).decode()",
          "def report(fields): print('\\x1b]7501;' + fields + '\\x1b\\\\', end='', flush=True)",
          "for line in sys.stdin:",
          " command = line.strip()",
          " if command == 'b':",
          "  print('screen-line: private-diff +42', flush=True)",
          `  report('state=blocked:kind=question:msg=' + b(${JSON.stringify(question)}))`,
          " elif command == 'e': report('state=error:msg=' + b('构建失败'))",
          " elif command == 'd': report('state=done')",
          " elif command == 'w': report('state=working')",
          " elif command == 'x': break",
        ].join("\n"),
      ),
    );
    linked = await startLinkedEnvironment({
      browser,
      root,
      coreSocket: environment.HC_SOCKET,
      env: { ...environment, SIGO_EXPO_PUSH_ORIGIN: `http://127.0.0.1:${binding.port}` },
    });
    const device = await createDevice();
    const session = await linked.trust(device);
    const { proved } = deviceOn(linked, device, session);
    const key = randomBytes(32);
    const registration = randomUUID();
    expect(
      (
        await proved("/api/push/register", "push-register", {
          registration,
          encryptionKey: key.toString("base64"),
          token: "ExpoPushToken[alerts]",
          platform: "ios",
        })
      ).ok,
    ).toBeTruthy();
    function decrypt(index: number) {
      const { data } = JSON.parse(raw[index]!);
      const packet = Buffer.from(data.sealed, "base64");
      const decipher = createDecipheriv("aes-256-gcm", key, packet.subarray(0, 12));
      decipher.setAAD(Buffer.from(`Sigo push v1\n${registration}`));
      decipher.setAuthTag(packet.subarray(-16));
      return JSON.parse(
        Buffer.concat([decipher.update(packet.subarray(12, -16)), decipher.final()]).toString(),
      );
    }
    async function state() {
      const { body } = await proved("/api/inbox", "inbox");
      return body.entries?.[0]?.state;
    }
    function expectNoPlaintext(index: number) {
      for (const text of [question, "secret-branch", "alert-agent", "private-diff", "构建失败"])
        expect(raw[index]).not.toContain(text);
      expect(Buffer.byteLength(raw[index]!)).toBeLessThanOrEqual(4096);
    }

    // Needs you: time-sensitive; sealed payload carries original question text and tail lines from the screen.
    core("keys", address, "b", "enter");
    await expect.poll(() => raw.length, { timeout: 10_000 }).toBe(1);
    expectNoPlaintext(0);
    const asked = JSON.parse(raw[0]!);
    expect(asked).toMatchObject({
      title: "Sigo",
      mutableContent: true,
      interruptionLevel: "time-sensitive",
      badge: 1,
      categoryId: "sigo.request",
      collapseId: expect.stringMatching(/^[\w-]{32}$/),
    });
    const blocked = decrypt(0);
    const firstRequest = (await proved("/api/inbox", "inbox")).body.entries[0].request;
    // Push payloads keep the legacy `address` reference shape at the Swift NSE boundary.
    const pushRequest = {
      ...firstRequest,
      reference: {
        environmentId: firstRequest.reference.environmentId,
        coreId: firstRequest.reference.coreId,
        address: firstRequest.reference.terminalId,
      },
    };
    expect(blocked).toMatchObject({
      state: "blocked",
      title: "alert-agent",
      message: question,
      request: pushRequest,
      collapse: asked.collapseId,
    });
    expect(blocked.tail).toContain("screen-line: private-diff +42");

    // Error: active, and the pending Request is no longer valid so the original notification is replaced via collapseId with "handled elsewhere"; Done: passive.
    core("keys", address, "e", "enter");
    await expect.poll(() => raw.length, { timeout: 10_000 }).toBe(3);
    core("keys", address, "d", "enter");
    await expect.poll(() => raw.length, { timeout: 10_000 }).toBe(4);
    for (const index of [1, 2, 3]) expectNoPlaintext(index);
    const byState = (state: string) => [1, 2, 3].find((index) => decrypt(index).state === state)!;
    const withdrawn = JSON.parse(raw[byState("handled")]!);
    expect(withdrawn).toMatchObject({
      interruptionLevel: "passive",
      priority: "high",
      collapseId: asked.collapseId,
      badge: 0,
    });
    expect(withdrawn.categoryId).toBeUndefined();
    expect(decrypt(byState("handled"))).toMatchObject({
      request: pushRequest,
      title: "alert-agent",
    });
    expect(JSON.parse(raw[byState("error")]!).interruptionLevel).toBe("active");
    expect(decrypt(byState("error"))).toMatchObject({ state: "error", message: "构建失败" });
    expect(JSON.parse(raw[byState("done")]!).interruptionLevel).toBe("passive");
    expect(decrypt(byState("done"))).toMatchObject({ state: "done" });
    expect(new Set([0, 1, 2, 3].map((index) => decrypt(index).thread)).size).toBe(1);

    // New turn (core starts a new turn upon entering working): new Request pushes normally.
    core("keys", address, "w", "enter");
    await expect.poll(state).toBe("in_progress");
    core("keys", address, "b", "enter");
    await expect.poll(() => raw.length, { timeout: 10_000 }).toBe(5);
    expectNoPlaintext(4);
    expect(decrypt(4)).toMatchObject({ state: "blocked", message: question });
    expect(decrypt(4).request.turn).not.toBe(firstRequest.turn);
    // Opening the newly pushed alert verifies it points to the current Request.
    const latest = await proved("/api/inbox/open", "inbox", { deliveryId: decrypt(4).deliveryId });
    expect(latest.body).toMatchObject({
      status: "current",
      delivery: { readAt: expect.any(Number) },
    });
    core("keys", address, "x", "enter");
  } finally {
    try {
      await linked?.dispose();
    } finally {
      provider.closeAllConnections();
      provider.close();
      try {
        if (coreStarted) core("server", "stop");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});
