import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { createConnection, createServer, type Socket } from "node:net";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";
import { z } from "zod";

const attachRecordSchema = z.discriminatedUnion("type", [
  z
    .object({
      schemaVersion: z.literal(1),
      type: z.literal("terminal_attach_data"),
      encoding: z.literal("base64"),
      data: z.string(),
    })
    .strict(),
  z
    .object({
      schemaVersion: z.literal(1),
      type: z.literal("terminal_attach_status"),
      state: z.enum([
        "waking",
        "waiting_for_terminal",
        "observing",
        "controlling",
        "reconnecting",
        "approval_required",
        "notice",
      ]),
      message: z.string().optional(),
      requestId: z.string().optional(),
    })
    .strict(),
  z
    .object({
      schemaVersion: z.literal(1),
      type: z.literal("error"),
      error: z.object({
        code: z.string(),
        message: z.string(),
        requestId: z.string().optional(),
      }),
    })
    .strict(),
]);
import { cleanUp, startCore, type ProbeReading } from "./core-fixture.ts";
import {
  compiledSigo,
  readInstanceHolder,
  runHostDaemon,
  runSigoCapture,
  rustDaemonSocketPath,
} from "./host-daemon-fixture.ts";

const pty = fileURLToPath(new URL("./cli-attach-pty.py", import.meta.url));
const terminalList = z.object({
  terminals: z.array(z.object({ name: z.string(), selector: z.string(), address: z.string() })),
});

const SEQ_PROBE_SCRIPT = String.raw`
import os, select, sys, termios, time, tty
fd = sys.stdin.fileno()
saved = termios.tcgetattr(fd)
tty.setraw(fd)
seq = 0
try:
    sys.stdout.write(f"PID={os.getpid()}\r\n")
    sys.stdout.flush()
    while True:
        seq += 1
        sys.stdout.write(f"SEQ-{seq:08d}\r\n")
        sys.stdout.flush()
        r, _, _ = select.select([fd], [], [], 0.01)
        if r:
            chunk = os.read(fd, 1024)
            if chunk:
                sys.stdout.write(f"GOT-{chunk.hex()}\r\n")
                sys.stdout.flush()
        if seq >= 5000:
            time.sleep(0.05)
finally:
    termios.tcsetattr(fd, termios.TCSANOW, saved)
`;

const OVERFLOW_EMITTER_SCRIPT = String.raw`
import os, signal, sys, time
burst = False
def on_usr1(_sig, _frame):
    global burst
    burst = True
signal.signal(signal.SIGUSR1, on_usr1)
sys.stdout.write(f"READY-OVERFLOW PID={os.getpid()}\r\n")
sys.stdout.flush()
line = "X" * 1000 + "\r\n"
while True:
    if burst:
        burst = False
        for i in range(400):
            sys.stdout.write(f"BURST-{i:04d}-{line}")
        sys.stdout.write("AFTER-BURST\r\n")
        sys.stdout.flush()
    time.sleep(0.02)
`;

function attach(env: NodeJS.ProcessEnv, selector: string, json = false) {
  const child = spawn(
    "python3",
    [pty, compiledSigo(), "terminal", "attach", selector, ...(json ? ["--json"] : [])],
    { env, stdio: ["pipe", "pipe", "pipe"] },
  );
  const chunks: Buffer[] = [];
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });
  child.stdin.on("error", () => undefined);
  const exit = once(child, "close").then(([code]) => ({ code, stderr }));
  const output = () => Buffer.concat(chunks);
  const records = () =>
    output()
      .toString("utf8")
      .split("\n")
      .slice(0, -1)
      .map((line) => attachRecordSchema.parse(JSON.parse(line)));
  const decodedData = () =>
    Buffer.concat(
      records().flatMap((item) =>
        item.type === "terminal_attach_data" ? [Buffer.from(item.data, "base64")] : [],
      ),
    ).toString("utf8");
  return {
    exit,
    output,
    records,
    decodedData,
    stderr: () => stderr,
    send: (bytes: string) => child.stdin.write(`input ${Buffer.from(bytes).toString("hex")}\n`),
    resize: (cols: number, rows: number) => child.stdin.write(`resize ${cols} ${rows}\n`),
    async stop() {
      if (child.exitCode === null) child.stdin.end("stop\n");
      return exit;
    },
  };
}

async function readyProbe(read: () => Promise<ProbeReading>): Promise<ProbeReading> {
  await expect
    .poll(() =>
      read().then(
        ({ pid }) => pid,
        () => undefined,
      ),
    )
    .toBeGreaterThan(0);
  return read();
}

function selectByName(list: ReturnType<typeof runSigoCapture>, name: string): string {
  expect(list.code, list.output).toBe(0);
  const item = terminalList
    .parse(JSON.parse(list.stdout))
    .terminals.find((row) => row.name === name);
  if (!item) throw new Error(`Terminal ${name} was absent from catalog: ${list.stdout}`);
  return item.selector;
}

async function rustNativeProxy(stateDirectory: string) {
  const stable = rustDaemonSocketPath(stateDirectory);
  const wasSymlink = lstatSync(stable).isSymbolicLink();
  const originalLink = wasSymlink ? readlinkSync(stable) : undefined;
  const movedSocket = wasSymlink
    ? undefined
    : join(
        dirname(stable),
        `${basename(stable, ".sock").slice(0, 26)}-orig-${randomBytes(6).toString("hex")}.sock`,
      );
  if (movedSocket) renameSync(stable, movedSocket);
  const upstreamPath = originalLink ? join(dirname(stable), originalLink) : movedSocket!;
  const name = `${basename(stable, ".sock").slice(0, 32)}-${randomBytes(8).toString("hex")}.sock`;
  const path = join(dirname(stable), name);
  const redirect = `${path}.link`;
  const connections = new Map<Socket, Socket>();
  let disconnected = false;
  const server = createServer((client) => {
    if (disconnected) {
      client.destroy();
      return;
    }
    const upstream = createConnection(upstreamPath);
    connections.set(client, upstream);
    client.once("close", () => {
      connections.delete(client);
      upstream.destroy();
    });
    upstream.once("close", () => client.destroy());
    client.on("error", () => client.destroy());
    upstream.on("error", () => upstream.destroy());
    client.pipe(upstream).pipe(client);
  });
  server.listen(path);
  await once(server, "listening");
  chmodSync(path, 0o600);
  symlinkSync(name, redirect);
  renameSync(redirect, stable);
  return {
    withholdDownstream() {
      for (const upstream of connections.values()) upstream.pause();
    },
    disconnect() {
      disconnected = true;
      for (const [client, upstream] of connections) {
        client.destroy();
        upstream.destroy();
      }
    },
    resume() {
      disconnected = false;
    },
    async close() {
      const current = lstatSync(stable, { throwIfNoEntry: false });
      if (current?.isSymbolicLink() && readlinkSync(stable) === name) {
        if (originalLink) {
          symlinkSync(originalLink, redirect);
          renameSync(redirect, stable);
        } else if (movedSocket) {
          renameSync(movedSocket, stable);
        }
      }
      for (const client of connections.keys()) client.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(path, { force: true });
    },
  };
}

test("local terminal exec and send preserve argv, CJK, 512 KiB truncation, and exact bytes", async () => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated real herdr-core.");
  test.setTimeout(45_000);
  const root = mkdtempSync("/tmp/sigo-local-write-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  try {
    core = await startCore(join(root, "core"), "local-write-probe");
    const home = join(root, "owner");
    mkdirSync(home);
    const env = {
      PATH: process.env.PATH,
      HOME: home,
      HC_SOCKET: core.socketPath,
      SIGO_STATE_DIR: join(home, "state"),
      SIGO_PORT: "0",
    };
    await readyProbe(core.probe);
    daemon = runHostDaemon(env, 15_000);
    await daemon.origin;

    const selector = selectByName(
      runSigoCapture(env, ["terminal", "list", "--json"]),
      "local-write-probe",
    );

    const execResult = runSigoCapture(env, [
      "--json",
      "terminal",
      "exec",
      selector,
      "--",
      "/bin/sh",
      "-c",
      'printf "%s\\n" "$1"; printf "%s\\n" "$2" >&2; pwd -P; exit 23',
      "sigo-probe",
      "中文　測試",
      "--json",
    ]);
    expect(execResult.code, execResult.output).toBe(23);
    expect(JSON.parse(execResult.stdout)).toMatchObject({
      schemaVersion: 1,
      type: "terminal_exec",
      stdout: expect.stringMatching(/^中文　測試\n/u),
      stderr: "--json\n",
      exitCode: 23,
      timedOut: false,
      truncated: false,
    });

    const large = runSigoCapture(env, [
      "--json",
      "terminal",
      "exec",
      selector,
      "--",
      "/usr/bin/awk",
      'BEGIN { for (i = 0; i < 530000; i++) printf "x" }',
    ]);
    expect(large.code, large.stderr).toBe(0);
    const truncated = z
      .object({ stdout: z.string(), truncated: z.boolean() })
      .parse(JSON.parse(large.stdout));
    expect(truncated).toEqual({ stdout: "x".repeat(512 * 1024), truncated: true });

    const beforeKeys = (await core.probe()).keys;
    const sent = runSigoCapture(env, ["--json", "terminal", "send", selector, "--", "--json"]);
    expect(sent.code, sent.output).toBe(0);
    expect(JSON.parse(sent.stdout)).toMatchObject({ schemaVersion: 1, type: "terminal_send" });
    await expect.poll(async () => (await core!.probe()).keys).toBe(beforeKeys + "2d2d6a736f6e");
  } finally {
    await cleanUp(
      () => daemon?.stop(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("planned daemon restart preserves continuous attach with 0 gaps and 0 duplicates", async () => {
  const hc = process.env.SIGO_TEST_HC;
  test.skip(!hc, "Requires an isolated real herdr-core.");
  test.setTimeout(60_000);
  const root = mkdtempSync("/tmp/sigo-restart-cont-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  let client: ReturnType<typeof attach> | undefined;
  try {
    core = await startCore(join(root, "core"), "base-probe");
    execFileSync(
      hc!,
      [
        "run",
        "--bg",
        "--no-parent",
        "--no-notify",
        "--name",
        "seq-stream",
        "python3",
        "-u",
        "-c",
        SEQ_PROBE_SCRIPT,
      ],
      {
        env: { PATH: process.env.PATH, HOME: dirname(core.socketPath), HC_SOCKET: core.socketPath },
        encoding: "utf8",
        timeout: 10_000,
      },
    );

    const home = join(root, "owner");
    mkdirSync(home);
    const env = {
      PATH: process.env.PATH,
      HOME: home,
      HC_SOCKET: core.socketPath,
      SIGO_STATE_DIR: join(home, "state"),
      SIGO_PORT: "0",
    };

    daemon = runHostDaemon(env, 15_000);
    await daemon.origin;
    const initialHolder = await readInstanceHolder(env.SIGO_STATE_DIR);
    expect(initialHolder?.pid).toBeGreaterThan(0);

    const selector = selectByName(
      runSigoCapture(env, ["terminal", "list", "--json"]),
      "seq-stream",
    );

    client = attach(env, selector, true);
    const attached = client;

    // Wait until continuous sequence output is actively streaming.
    await expect.poll(() => attached.decodedData()).toContain("SEQ-00000020");
    const pidMatch = /PID=(\d+)/.exec(attached.decodedData());
    expect(pidMatch?.[1]).toBeTruthy();

    // Trigger planned seamless handoff restart via SIGUSR2 while output continues uninterrupted.
    const restartStartedAt = Date.now();
    process.kill(initialHolder!.pid, "SIGUSR2");

    // Wait for replacement daemon PID to hold the instance lock.
    let newPid: number | undefined;
    await expect
      .poll(async () => {
        const current = await readInstanceHolder(env.SIGO_STATE_DIR, { waitForHolder: false });
        if (current && current.pid !== initialHolder!.pid) {
          newPid = current.pid;
          return current.pid;
        }
        return undefined;
      })
      .toBeGreaterThan(0);
    expect(newPid).not.toBe(initialHolder!.pid);

    // Wait for post-restart sequence numbers to keep streaming seamlessly.
    const seqBeforeCheck = attached.decodedData().match(/SEQ-(\d{8})/g)?.length ?? 0;
    await expect
      .poll(() => attached.decodedData().match(/SEQ-(\d{8})/g)?.length ?? 0)
      .toBeGreaterThan(seqBeforeCheck + 40);

    // Snapshot sequence continuity across the planned restart BEFORE typing (typing implicitly
    // resizes the PTY from headless 200x120 to 101x31, which causes herdr-core to repaint visible
    // screen lines).
    const restartStreamText = attached.decodedData();
    const seqNumbers = [...restartStreamText.matchAll(/SEQ-(\d{8})/g)].map((m) => Number(m[1]));
    expect(seqNumbers.length).toBeGreaterThan(60);
    let gaps = 0;
    let dups = 0;
    for (let i = 1; i < seqNumbers.length; i++) {
      const prev = seqNumbers[i - 1]!;
      const curr = seqNumbers[i]!;
      if (curr > prev + 1) gaps += curr - prev - 1;
      if (curr <= prev) dups += 1;
    }
    expect(gaps, `sequence gaps detected in ${seqNumbers.length} lines`).toBe(0);
    expect(dups, `sequence duplicates detected in ${seqNumbers.length} lines`).toBe(0);

    // Send interactive input after restart and verify the original PTY receives it.
    attached.send("ok42");
    await expect
      .poll(() => attached.decodedData())
      .toContain(`GOT-${Buffer.from("ok42").toString("hex")}`);

    const exit = await attached.stop();
    expect(exit).toEqual({ code: 0, stderr: "" });

    // Confirm no snapshot refresh was triggered (seamless resume from ring!).
    expect(attached.records()).not.toContainEqual(
      expect.objectContaining({
        type: "terminal_attach_status",
        message: "Terminal history was refreshed.",
      }),
    );

    // Sanity check total restart + resume window stayed snappy.
    expect(Date.now() - restartStartedAt).toBeLessThan(15_000);
  } finally {
    await cleanUp(
      () => client?.stop().then(() => undefined),
      () => daemon?.stop(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("cursor overflow falls back to snapshot and unconfirmed input is never replayed", async () => {
  const hc = process.env.SIGO_TEST_HC;
  test.skip(!hc, "Requires an isolated real herdr-core.");
  test.setTimeout(60_000);
  const root = mkdtempSync("/tmp/sigo-overflow-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  let proxy: Awaited<ReturnType<typeof rustNativeProxy>> | undefined;
  let client: ReturnType<typeof attach> | undefined;
  let overflowClient: ReturnType<typeof attach> | undefined;
  try {
    core = await startCore(join(root, "core"), "unconfirmed-probe");
    execFileSync(
      hc!,
      [
        "run",
        "--bg",
        "--no-parent",
        "--no-notify",
        "--name",
        "overflow-term",
        "python3",
        "-u",
        "-c",
        OVERFLOW_EMITTER_SCRIPT,
      ],
      {
        env: { PATH: process.env.PATH, HOME: dirname(core.socketPath), HC_SOCKET: core.socketPath },
        encoding: "utf8",
        timeout: 10_000,
      },
    );

    const home = join(root, "owner");
    mkdirSync(home);
    const env = {
      PATH: process.env.PATH,
      HOME: home,
      HC_SOCKET: core.socketPath,
      SIGO_STATE_DIR: join(home, "state"),
      SIGO_PORT: "0",
    };

    const before = await readyProbe(core.probe);
    daemon = runHostDaemon(env, 15_000);
    await daemon.origin;

    const listed = runSigoCapture(env, ["terminal", "list", "--json"]);
    const probeSelector = selectByName(listed, "unconfirmed-probe");
    const overflowSelector = selectByName(listed, "overflow-term");
    proxy = await rustNativeProxy(env.SIGO_STATE_DIR);

    // Part 1: Unacknowledged input must NEVER be replayed on reconnect.
    client = attach(env, probeSelector, true);
    await expect.poll(() => client!.decodedData()).toContain("KEYS[]");
    client.send("a");
    await expect.poll(core.probe).toMatchObject({ keys: "61", pid: before.pid });

    proxy.withholdDownstream();
    client.send("k");
    await expect.poll(core.probe).toMatchObject({ keys: "616b", pid: before.pid });
    proxy.disconnect();
    await expect
      .poll(() => client!.records())
      .toContainEqual(
        expect.objectContaining({
          type: "terminal_attach_status",
          message: "Terminal input was not confirmed. It will not be sent again.",
        }),
      );
    // The Control grace (ADR-0095) keeps the size while the client is away.
    expect(await core.probe()).toMatchObject({ grid: [101, 31], pid: before.pid });
    // The computer keeps control for the lost client for 10 s, and then gives the size back.
    await expect.poll(core.probe, { timeout: 20_000 }).toMatchObject({ grid: before.grid });
    proxy.resume();
    await expect
      .poll(
        () =>
          client!
            .records()
            .filter((r) => r.type === "terminal_attach_status" && r.state === "controlling").length,
      )
      .toBe(2);
    client.send("z");
    await expect.poll(core.probe).toMatchObject({ keys: "616b7a", pid: before.pid });
    expect((await client.stop()).code).toBe(0);
    client = undefined;

    // Part 2: Cursor falling outside 256 KiB ring triggers `snapshot: true` refresh notice.
    overflowClient = attach(env, overflowSelector, true);
    await expect.poll(() => overflowClient!.decodedData()).toMatch(/READY-OVERFLOW PID=\d+/);
    const overflowPidMatch = /READY-OVERFLOW PID=(\d+)/.exec(overflowClient.decodedData());
    const overflowPid = Number(overflowPidMatch?.[1]);
    expect(overflowPid).toBeGreaterThan(0);

    proxy.disconnect();
    await expect
      .poll(() => overflowClient!.records())
      .toContainEqual(
        expect.objectContaining({ type: "terminal_attach_status", state: "reconnecting" }),
      );

    // Emit > 400 KiB directly into the PTY while client is disconnected (overflows 256 KiB ring).
    process.kill(overflowPid, "SIGUSR1");
    await new Promise((resolve) => setTimeout(resolve, 600));

    proxy.resume();
    await expect
      .poll(() => overflowClient!.records())
      .toContainEqual(
        expect.objectContaining({
          type: "terminal_attach_status",
          message: "Terminal history was refreshed.",
        }),
      );
    await expect.poll(() => overflowClient!.decodedData()).toContain("AFTER-BURST");
    expect((await overflowClient.stop()).code).toBe(0);
    overflowClient = undefined;
  } finally {
    await cleanUp(
      () => client?.stop().then(() => undefined),
      () => overflowClient?.stop().then(() => undefined),
      () => proxy?.close(),
      () => daemon?.stop(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
