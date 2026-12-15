import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { cleanUp, startCore } from "./core-fixture.ts";
import {
  compiledSigo,
  runHostDaemon,
  runSigoCapture,
  startSigoCapture,
} from "./host-daemon-fixture.ts";
import { withComputers } from "./remote-computer-fixture.ts";
import { activeWorkerPids } from "./worker-upgrade-fixture.ts";

test("compiled local Agent discovery and an admitted wait run in the converged resident daemon", async () => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated herdr-core.");
  test.setTimeout(45_000);
  const root = mkdtempSync("/tmp/sigo-agent-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  try {
    core = await startCore(join(root, "core"), "local-agent", undefined, {
      probeReportsAgent: true,
    });
    const home = join(root, "local");
    mkdirSync(home, { mode: 0o700 });
    const env = {
      PATH: process.env.PATH,
      HOME: home,
      HC_SOCKET: core.socketPath,
      SIGO_STATE_DIR: join(home, "state"),
      SIGO_PORT: "0",
    };
    daemon = runHostDaemon(env, 15_000);
    await daemon.origin;
    await expect
      .poll(() => {
        const listed = runSigoCapture(env, ["agent", "list", "--json"]);
        expect(listed.code, listed.output).toBe(0);
        return JSON.parse(listed.stdout) as unknown;
      })
      .toMatchObject({
        type: "agent_list",
        agents: [expect.objectContaining({ state: "In progress" })],
      });
    const listed = runSigoCapture(env, ["agent", "list", "--json"]);
    const target = agentListSchema.parse(JSON.parse(listed.stdout)).agents[0];
    if (!target || !daemon.pid) throw new Error("The isolated Agent and daemon must be live.");
    const activeDaemon = daemon;
    const waiting = startSigoCapture(env, [
      "agent",
      "wait",
      target.selector,
      "--until",
      "done",
      "--timeout",
      "4",
      "--json",
    ]);
    try {
      await expect.poll(waiting.stdout).toContain('"state":"In progress"');
      // Converged single-resident-process topology (ADR-0067, SIGO-769): Agent discovery and wait
      // run inside the resident Host daemon without spawning companion or on-demand Runtime workers.
      expect(activeWorkerPids(activeDaemon.output(), "Streams")).toEqual([]);
      expect(activeWorkerPids(activeDaemon.output(), "Access")).toEqual([]);
      expect(activeWorkerPids(activeDaemon.output(), "Relay")).toEqual([]);
      expect(activeWorkerPids(activeDaemon.output(), "Replica")).toEqual([]);
      expect(activeWorkerPids(activeDaemon.output(), "Runtime")).toEqual([]);
      const result = await waiting.exit;
      expect(result.code, result.output).toBe(9);
      expect(result.stdout).toContain('"code":"wait_timeout"');
    } finally {
      waiting.stop();
      await waiting.exit;
    }
  } finally {
    await cleanUp(
      () => daemon?.stop(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

const PROBE = String.raw`
import base64, os, sys, tty
def encoded(value): return base64.b64encode(value.encode()).decode()
def report(fields): print('\x1b]7501;' + fields + '\x1b\\', end='', flush=True)
title, receipt = sys.argv[1:]
tty.setraw(sys.stdin.fileno())
report('state=working:app=claude-code:title=' + encoded(title))
line = b''
while True:
    char = os.read(sys.stdin.fileno(), 1)
    if not char: break
    if char == b'\x1b':
        report('state=idle:app=claude-code:title=' + encoded(title))
        continue
    if char not in (b'\r', b'\n'):
        line += char
        continue
    message = line.decode()
    line = b''
    if message == 'request':
        report('state=blocked:app=claude-code:kind=question:title=' + encoded(title) + ':msg=' + encoded('继续吗？'))
    elif message == 'start':
        report('state=working:app=claude-code:title=' + encoded(title))
    elif message:
        with open(receipt, 'a') as file: file.write(message + '\n')
        report('state=done:app=claude-code:title=' + encoded(title))
`;

const launchSchema = z.object({ address: z.string() });
const terminalSchema = z.object({
  state: z.string(),
  cols: z.number(),
  rows: z.number(),
  status: z.object({ state: z.string() }).nullable(),
});
const deviceSchema = z.object({ pending: z.array(z.object({ deviceId: z.string() })) });
const agentListSchema = z.object({
  agents: z.array(
    z.object({ selector: z.string(), name: z.string(), state: z.string(), computerId: z.string() }),
  ),
  issues: z.array(z.object({ error: z.object({ code: z.string() }) })),
});
const waitLineSchema = z.object({
  schemaVersion: z.literal(1),
  type: z.string(),
  state: z.string(),
});

function core(socket: string, ...args: string[]): string {
  return execFileSync(process.env.SIGO_TEST_HC!, args, {
    env: { PATH: process.env.PATH, HOME: dirname(socket), HC_SOCKET: socket },
    encoding: "utf8",
    timeout: 10_000,
  });
}

function launchAgent(socket: string, title: string, receipt: string): string {
  return launchSchema.parse(
    JSON.parse(
      core(
        socket,
        "run",
        "--bg",
        "--no-parent",
        "--no-notify",
        "python3",
        "-u",
        "-c",
        PROBE,
        title,
        receipt,
      ),
    ),
  ).address;
}

function lines<T>(output: string, schema: z.ZodType<T>): T[] {
  return output
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => schema.parse(JSON.parse(line)));
}

test("offline overview retains the daemon's timestamp and matches the canonical Inbox", async () => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated herdr-core.");
  const root = mkdtempSync("/tmp/sigo-overview-");
  let probe: Awaited<ReturnType<typeof startCore>> | undefined;
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  try {
    probe = await startCore(join(root, "core"), "overview-probe");
    const title = "审阅; $(false) / Codex.v2";
    const address = launchAgent(probe.socketPath, title, join(root, "receipt.txt"));
    const env = {
      PATH: process.env.PATH,
      HOME: root,
      HC_SOCKET: probe.socketPath,
      SIGO_STATE_DIR: join(root, "state"),
      SIGO_SERVICE_ORIGIN: "http://127.0.0.1:1",
      SIGO_PORT: "0",
    };
    daemon = runHostDaemon(env, 15_000);
    await daemon.origin;
    core(probe.socketPath, "send", address, "request");
    await expect
      .poll(() => {
        const result = runSigoCapture(env, ["inbox", "--json"]);
        if (result.code !== 0) return [];
        return agentListSchema.parse(JSON.parse(result.stdout)).agents;
      })
      .toEqual([expect.objectContaining({ name: title, state: "Needs you" })]);

    const overviewSchema = z.object({
      cacheUpdatedAt: z.iso.datetime(),
      cacheAgeMs: z.number(),
      needsYou: z.array(z.string()),
    });
    const overview = () => {
      const result = runSigoCapture(env, ["--json"]);
      return overviewSchema.safeParse(JSON.parse(result.stdout)).data;
    };
    await expect.poll(() => overview()?.needsYou).toEqual([title]);
    expect(runSigoCapture(env, ["__complete", "bash", "agent", "view", "审"]).stdout).toBe(
      "审阅; $(false) %2F Codex%2Ev2\n",
    );
    const before = overview();
    expect(before).toBeDefined();
    await daemon.stop();
    const after = overview();
    expect(after).toMatchObject({ needsYou: [title], cacheUpdatedAt: before?.cacheUpdatedAt });
    expect(after?.cacheAgeMs).toBeGreaterThanOrEqual(before?.cacheAgeMs ?? 0);
    const human = runSigoCapture(env, []);
    expect(human).toMatchObject({ code: 0, stderr: "" });
    expect(human.stdout).toContain("Computer service is not running.");
    expect(human.stdout).toContain(before?.cacheUpdatedAt ?? "missing timestamp");
    expect(human.stdout).toContain("sigo inbox");
  } finally {
    await cleanUp(
      () => daemon?.stop(),
      () => probe?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

function displayWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (
      (cp >= 0x1100 && cp <= 0x115f) ||
      (cp >= 0x2e80 && cp <= 0xa4cf) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe10 && cp <= 0xfe6f) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0x1f300 && cp <= 0x1faff) ||
      cp === 0x2705
    ) {
      width += 2;
    } else if (cp !== 0xfe0f) {
      width += 1;
    }
  }
  return width;
}

test("NO_COLOR emits zero ANSI escapes and agent list aligns CJK and Emoji columns", async () => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated herdr-core.");
  test.setTimeout(45_000);
  const root = mkdtempSync("/tmp/sigo-agent-align-");
  let probe: Awaited<ReturnType<typeof startCore>> | undefined;
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  try {
    probe = await startCore(join(root, "core"), "align-probe");
    const first = launchAgent(probe.socketPath, "审阅 🚀 构建", join(root, "r1.txt"));
    launchAgent(probe.socketPath, "alpha", join(root, "r2.txt"));
    launchAgent(probe.socketPath, "测试 ✅", join(root, "r3.txt"));
    const env = {
      PATH: process.env.PATH,
      HOME: root,
      HC_SOCKET: probe.socketPath,
      SIGO_STATE_DIR: join(root, "state"),
      SIGO_PORT: "0",
      NO_COLOR: "1",
    };
    daemon = runHostDaemon(env, 15_000);
    await daemon.origin;
    core(probe.socketPath, "send", first, "request");

    await expect
      .poll(() => {
        const res = runSigoCapture(env, ["agent", "list", "--json"]);
        if (res.code !== 0) return [];
        return agentListSchema
          .parse(JSON.parse(res.stdout))
          .agents.map((a) => `${a.name}:${a.state}`);
      })
      .toEqual(
        expect.arrayContaining([
          "审阅 🚀 构建:Needs you",
          "alpha:In progress",
          "测试 ✅:In progress",
        ]),
      );

    const listed = runSigoCapture(env, ["agent", "list"]);
    expect(listed.code, listed.output).toBe(0);
    expect(listed.stdout).not.toContain("\x1b");
    expect(listed.stderr).not.toContain("\x1b");

    const rows = listed.stdout
      .trimEnd()
      .split("\n")
      .filter(
        (line) =>
          line.includes("审阅 🚀 构建") || line.includes("alpha") || line.includes("测试 ✅"),
      );
    expect(rows).toHaveLength(3);

    const stateCols = rows.map((line) => {
      const marker = line.includes("Needs you") ? "Needs you" : "In progress";
      return displayWidth(line.slice(0, line.indexOf(marker)));
    });
    expect(stateCols[0]).toBe(stateCols[1]);
    expect(stateCols[1]).toBe(stateCols[2]);

    const inbox = runSigoCapture(env, ["inbox"]);
    expect(inbox.code, inbox.output).toBe(0);
    expect(inbox.stdout).not.toContain("\x1b");
    expect(inbox.stderr).not.toContain("\x1b");
    expect(inbox.stdout).toContain("审阅 🚀 构建");

    const err = runSigoCapture(env, ["agent", "view", "missing-agent"]);
    expect(err.code).not.toBe(0);
    expect(err.stdout).not.toContain("\x1b");
    expect(err.stderr).not.toContain("\x1b");
  } finally {
    await cleanUp(
      () => daemon?.stop(),
      () => probe?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

function encodeCoreFrame(channel: number, kind: number, payload: Buffer): Buffer {
  const header = Buffer.alloc(9);
  header.writeUInt32LE(channel, 0);
  header.writeUInt8(kind, 4);
  header.writeUInt32LE(payload.length, 5);
  return Buffer.concat([header, payload]);
}

test("local cli-agent and cli-terminal-attach pass against a newer core with unknown enums and fields", async () => {
  test.skip(!process.env.SIGO_TEST_CLI, "ADR-0072 Rust forward-compatibility check.");
  test.setTimeout(45_000);
  const root = mkdtempSync("/tmp/sigo-future-core-");
  const sockPath = join(root, "future.sock");
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  let seq = 1;
  const eventSockets = new Map<Socket, number>();
  const terminals: Record<string, unknown>[] = [
    {
      address: "t1",
      argv: ["claude"],
      cols: 100,
      rows: 30,
      created_ms: 1_700_000_000_000,
      cwd: "/tmp/future",
      foreground: {
        argv: ["claude"],
        cwd: "/tmp/future",
        name: "claude",
        pid: 4242,
        x_future_fg: 1,
      },
      labels: {},
      name: "未来代理",
      reported: true,
      screen: "reconstructed_v2",
      state: "live",
      status: {
        state: "blocked",
        app: "claude-code",
        kind: "biometric_v2",
        msg: "继续吗？",
        title: "未来代理",
        x_future_status: true,
      },
      status_ms: 1_700_000_005_000,
      title: "未来代理",
      turn: 1,
      x_future_flag: true,
    },
    {
      address: "t2",
      argv: ["claude"],
      cols: 100,
      rows: 30,
      created_ms: 1_700_000_000_000,
      cwd: "/tmp/future",
      foreground: { argv: ["claude"], cwd: "/tmp/future", name: "claude", pid: 4243 },
      labels: {},
      name: "FutureStateAgent",
      reported: true,
      screen: "reconstructed_v2",
      state: "live",
      status: { state: "planning_v3", app: "claude-code", title: "FutureStateAgent" },
      status_ms: 1_700_000_004_000,
      title: "FutureStateAgent",
      turn: 1,
    },
    {
      address: "t3",
      argv: ["sh"],
      cols: 80,
      rows: 24,
      created_ms: 1_700_000_000_000,
      cwd: "/tmp/future",
      labels: {},
      name: "Hibernated",
      reported: false,
      screen: "reconstructed_v2",
      state: "hibernating_v2",
      title: "Hibernated",
      turn: 0,
    },
  ];
  let nextChannel = 10;
  const server = createServer((socket) => {
    let framed = false;
    let buf = Buffer.alloc(0);
    let attachChannel: number | undefined;
    socket.on("error", () => undefined);
    socket.on("close", () => eventSockets.delete(socket));
    socket.on("data", (chunk: Buffer | string) => {
      const part = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      buf = Buffer.concat([buf, part]);
      if (!framed) {
        const nl = buf.indexOf(0x0a);
        if (nl === -1) return;
        const req = JSON.parse(buf.subarray(0, nl).toString("utf8")) as {
          id: number;
          params?: { framed?: boolean };
        };
        buf = buf.subarray(nl + 1);
        framed = Boolean(req.params?.framed);
        const reply = JSON.stringify({
          jsonrpc: "2.0",
          id: req.id,
          result: {
            generation: 1,
            version: "0.99.0-future",
            core: { id: "future-core-1", name: "future-core", x_future: 1 },
            framed,
            features: ["size_control", "future_cap_v2"],
            methods: [
              "hello",
              "terminal.list",
              "terminal.get",
              "terminal.attach",
              "terminal.send",
              "terminal.interrupt",
              "events.subscribe",
              "machine.list",
            ],
            x_future_hello: "ok",
          },
        });
        socket.write(`${reply}\n`);
        return;
      }
      while (buf.length >= 9) {
        const channel = buf.readUInt32LE(0);
        const kind = buf.readUInt8(4);
        const len = buf.readUInt32LE(5);
        if (buf.length < 9 + len) break;
        const payload = buf.subarray(9, 9 + len);
        buf = buf.subarray(9 + len);
        if (channel === 0 && kind === 0) {
          const req = JSON.parse(payload.toString("utf8")) as {
            id: number;
            method: string;
            params?: Record<string, unknown>;
          };
          let result: unknown;
          let error: unknown;
          if (req.method === "terminal.list") {
            result = {
              terminals,
              hidden_finished: 0,
              machines: [
                {
                  name: "future-box",
                  target: "ssh://future",
                  id: "m1",
                  host: "future.local",
                  version: "0.99.0",
                  state: "migrating_v2",
                },
              ],
              x_future_list: true,
            };
          } else if (req.method === "terminal.get") {
            const addr = String(req.params?.["terminal"] ?? "");
            const found = terminals.find((t) => t["address"] === addr);
            if (found) result = found;
            else error = { code: -32000, message: "not found", data: { kind: "not_found" } };
          } else if (req.method === "machine.list") {
            result = { machines: [] };
          } else if (req.method === "events.subscribe") {
            const ch = nextChannel++;
            eventSockets.set(socket, ch);
            result = { channel: ch, seq, terminals, x_future_sub: 1 };
          } else if (req.method === "terminal.send") {
            const t1 = terminals[0]!;
            seq += 1;
            t1["status"] = {
              state: "done",
              app: "claude-code",
              title: "未来代理",
              x_future_status: true,
            };
            t1["status_ms"] = 1_700_000_009_000;
            t1["turn"] = seq;
            result = { started: true, status: "done", turn: seq, x_future_send: 1 };
            for (const [evSock, evCh] of eventSockets) {
              const notif = `${JSON.stringify({ jsonrpc: "2.0", method: "event", params: { seq, type: "status", terminal: "t1", data: { state: "done" } } })}\n`;
              evSock.write(encodeCoreFrame(evCh, 0, Buffer.from(notif)));
            }
          } else if (req.method === "terminal.attach") {
            const ch = nextChannel++;
            const observe = Boolean(req.params?.["observe"]);
            if (observe) attachChannel = ch;
            const frame = encodeCoreFrame(
              0,
              0,
              Buffer.from(
                JSON.stringify({
                  jsonrpc: "2.0",
                  id: req.id,
                  result: {
                    channel: ch,
                    terminal: terminals[0],
                    resize_notifications: true,
                    size_control: true,
                    automatic_input: false,
                    x_future_attach: "v2",
                  },
                }),
              ),
            );
            socket.write(frame);
            if (observe) {
              socket.write(encodeCoreFrame(ch, 0, Buffer.from("FUTURE_ATTACH_OK\r\n")));
            }
            continue;
          } else {
            error = { code: -32000, message: "not found", data: { kind: "not_found" } };
          }
          const resp = error
            ? { jsonrpc: "2.0", id: req.id, error }
            : { jsonrpc: "2.0", id: req.id, result };
          socket.write(encodeCoreFrame(0, 0, Buffer.from(JSON.stringify(resp))));
        } else if (channel > 0 && kind === 0 && attachChannel !== undefined) {
          socket.write(
            encodeCoreFrame(attachChannel, 0, Buffer.concat([Buffer.from("ECHO:"), payload])),
          );
        }
      }
    });
  });

  try {
    server.listen(sockPath);
    await once(server, "listening");
    const env = {
      PATH: process.env.PATH,
      HOME: root,
      HC_SOCKET: sockPath,
      SIGO_STATE_DIR: join(root, "state"),
      SIGO_PORT: "0",
      NO_COLOR: "1",
    };
    daemon = runHostDaemon(env, 15_000);
    await daemon.origin;

    const runAsync = (args: string[]) => startSigoCapture(env, args).exit;

    await expect
      .poll(async () => {
        const res = await runAsync(["agent", "list", "--json"]);
        if (res.code !== 0) return [];
        return agentListSchema.parse(JSON.parse(res.stdout)).agents;
      })
      .toEqual([expect.objectContaining({ name: "未来代理", state: "Needs you" })]);

    const listedRes = await runAsync(["agent", "list", "--json"]);
    const selector = agentListSchema.parse(JSON.parse(listedRes.stdout)).agents[0]!.selector;

    expect((await runAsync(["agent", "reply", selector, "approved", "--json"])).code).toBe(0);
    const waited = await runAsync([
      "agent",
      "wait",
      selector,
      "--until",
      "done",
      "--timeout",
      "5",
      "--json",
    ]);
    expect(waited.code, waited.output).toBe(0);
    expect(waited.stdout).toContain('"state":"Done"');

    // Exercise `cli-terminal-attach` against the same newer core.
    const pty = fileURLToPath(new URL("./cli-attach-pty.py", import.meta.url));
    const child = spawn("python3", [pty, compiledSigo(), "terminal", "attach", selector], {
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (c: Buffer) => chunks.push(c));
    await expect.poll(() => Buffer.concat(chunks).toString("utf8")).toContain("FUTURE_ATTACH_OK");
    child.stdin.write(`input ${Buffer.from("hi").toString("hex")}\n`);
    await expect.poll(() => Buffer.concat(chunks).toString("utf8")).toContain("ECHO:hi");
    child.stdin.end("stop\n");
    await once(child, "close");
  } finally {
    await cleanUp(
      () => daemon?.stop(),
      () => new Promise<void>((resolve) => server.close(() => resolve())),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("compiled remote agent streams state and answers the current Request on the other core", async () => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated herdr-core.");
  test.setTimeout(120_000);
  await withComputers(
    async ({
      from,
      to,
      id,
      sourceSocket,
      destinationSocket,
      run,
      runAsync,
      restartSource,
      restartDestination,
    }) => {
      expect(sourceSocket).not.toBe(destinationSocket);
      const sourceReceipt = join(dirname(sourceSocket), "reply.txt");
      const receipt = join(dirname(destinationSocket), "reply.txt");
      const sourceAgent = launchAgent(sourceSocket, "source-agent", sourceReceipt);
      const destinationAgent = launchAgent(destinationSocket, "目标代理", receipt);
      expect(sourceAgent).toBe(destinationAgent);
      const get = () =>
        terminalSchema.parse(
          JSON.parse(core(destinationSocket, "get", destinationAgent, "--json")),
        );
      await expect.poll(() => get().status?.state).toBe("working");

      const pending = run(from, "agent", "list", "--computer", id);
      expect(pending.code, pending.output).toBe(6);
      const { pending: approvals } = deviceSchema.parse(
        JSON.parse(run(to, "device", "list").stdout),
      );
      expect(approvals).toHaveLength(1);
      expect(run(to, "device", "approve", approvals[0]!.deviceId, "--yes").code).toBe(0);
      const readAgents = () => {
        const list = run(from, "agent", "list");
        expect(list.code, list.output).toBe(0);
        return agentListSchema.parse(JSON.parse(list.stdout));
      };
      await expect
        .poll(() => readAgents().agents.map(({ name }) => name))
        .toEqual(expect.arrayContaining(["source-agent", "目标代理"]));
      const { agents, issues } = readAgents();
      expect(issues).toEqual([]);
      const target = agents.find(({ computerId }) => computerId === id)!;
      expect(target.state).toBe("In progress");
      const selector = target.selector;

      core(destinationSocket, "send", destinationAgent, "request");
      await expect.poll(() => get().status?.state).toBe("blocked");
      await expect
        .poll(() => {
          const inbox = run(from, "inbox");
          expect(inbox.code, inbox.output).toBe(0);
          return agentListSchema.parse(JSON.parse(inbox.stdout)).agents;
        })
        .toEqual([expect.objectContaining({ name: "目标代理", state: "Needs you" })]);
      const view = run(from, "agent", "view", selector);
      expect(view.code, view.output).toBe(0);
      expect(JSON.parse(view.stdout)).toMatchObject({
        type: "agent_view",
        agent: { state: "Needs you", message: "继续吗？" },
      });

      const disabled = { SIGO_ALLOW_REMOTE_WRITES: "0" };
      await restartSource({ ...from, ...disabled });
      const blockedAtSource = run(from, "agent", "reply", selector, "approved");
      expect(blockedAtSource.code, blockedAtSource.output).toBe(7);
      await restartSource();
      await restartDestination({ ...to, ...disabled });
      const blockedAtDestination = run(from, "agent", "reply", selector, "approved");
      expect(blockedAtDestination.code, blockedAtDestination.output).toBe(7);
      expect(existsSync(receipt)).toBe(false);
      await restartDestination();

      const timed = await runAsync(
        from,
        "agent",
        "wait",
        selector,
        "--until",
        "done",
        "--timeout",
        "1",
      ).exit;
      expect(timed.code, timed.output).toBe(9);
      const timing = timed.stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as unknown);
      expect(timing).toEqual([
        expect.objectContaining({ schemaVersion: 1, type: "agent_state", state: "Needs you" }),
        expect.objectContaining({
          schemaVersion: 1,
          type: "error",
          error: expect.objectContaining({ code: "wait_timeout" }),
        }),
      ]);

      const waiting = runAsync(
        from,
        "agent",
        "wait",
        selector,
        "--until",
        "done",
        "--timeout",
        "30",
      );
      try {
        await expect.poll(waiting.stdout).toContain('"state":"Needs you"');
        core(destinationSocket, "send", "--force", destinationAgent, "start");
        await expect.poll(waiting.stdout).toContain('"state":"In progress"');
        core(destinationSocket, "send", destinationAgent, "request");
        await expect
          .poll(() => lines(waiting.stdout(), waitLineSchema).map(({ state }) => state))
          .toEqual(["Needs you", "In progress", "Needs you"]);
        // The watch exceeds the original 14s broker and 15s worker unary deadlines.
        await new Promise<void>((resolve) => setTimeout(resolve, 16_000));
        const reply = await runAsync(from, "agent", "reply", selector, "approved").exit;
        expect(reply.code, reply.output).toBe(0);
        expect(JSON.parse(reply.stdout)).toMatchObject({ type: "agent_reply", selector });
        const waited = await waiting.exit;
        expect(waited.code, waited.output).toBe(0);
        expect(waited.stderr).toBe("");
        expect(lines(waited.stdout, waitLineSchema)).toEqual([
          { schemaVersion: 1, type: "agent_state", state: "Needs you" },
          { schemaVersion: 1, type: "agent_state", state: "In progress" },
          { schemaVersion: 1, type: "agent_state", state: "Needs you" },
          { schemaVersion: 1, type: "agent_wait", state: "Done" },
        ]);
        expect(readFileSync(receipt, "utf8")).toBe("approved\n");
        expect(existsSync(sourceReceipt)).toBe(false);
        expect(get()).toMatchObject({ state: "live", status: { state: "done" } });
      } finally {
        waiting.stop();
        await waiting.exit;
      }

      core(destinationSocket, "send", destinationAgent, "start");
      await expect.poll(() => get().status?.state).toBe("working");
      const { cols, rows } = get();
      const stopped = await runAsync(from, "agent", "stop", selector, "--yes").exit;
      expect(stopped.code, stopped.output).toBe(0);
      expect(JSON.parse(stopped.stdout)).toMatchObject({ type: "agent_stop", selector });
      expect(get()).toMatchObject({ cols, rows, state: "live", status: { state: "idle" } });
      expect(readFileSync(receipt, "utf8")).toBe("approved\n");

      const revokedWait = runAsync(
        from,
        "agent",
        "wait",
        selector,
        "--until",
        "done",
        "--timeout",
        "30",
      );
      try {
        await expect.poll(revokedWait.stdout).toContain('"state":"Idle"');
        expect(run(to, "device", "revoke", approvals[0]!.deviceId, "--yes").code).toBe(0);
        const revoked = await revokedWait.exit;
        expect(revoked.code, revoked.output).toBe(1);
        expect(revoked.stdout).toContain('"type":"error"');
        expect(revoked.stdout).not.toContain('"type":"agent_wait"');
      } finally {
        revokedWait.stop();
        await revokedWait.exit;
      }
    },
  );
});
