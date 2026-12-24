import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { createConnection, createServer, type Socket } from "node:net";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { TEST_CLOUD_ADMIN_SECRET } from "../../apps/server/test/service.ts";
import {
  createCloudEnvironment,
  fetchCloudEnvironmentStatus,
  updateCloudPlan,
} from "../../contexts/cloud-environments/src/client.ts";
import {
  OPERATION_APPROVAL_PATH,
  operationApprovalSchema,
  terminalInboxSchema,
} from "../../contexts/terminals/src/contract.ts";
import { cleanUp, startCore, type ProbeReading } from "./core-fixture.ts";
import { environmentRequest, proveDevice } from "./environment-client.ts";
import {
  compiledSigo,
  runHostDaemon,
  runSigoCapture,
  rustDaemonSocketPath,
} from "./host-daemon-fixture.ts";
import { localOwnerFetch } from "./local-environment.ts";
import { withComputers } from "./remote-computer-fixture.ts";

const pty = fileURLToPath(new URL("./cli-attach-pty.py", import.meta.url));
const terminalList = z.object({
  terminals: z.array(z.object({ name: z.string(), selector: z.string() })),
});
const devices = z.object({ pending: z.array(z.object({ deviceId: z.string() })) });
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

function attach(env: NodeJS.ProcessEnv, selector: string, json = false) {
  const child = spawn(
    "python3",
    [pty, compiledSigo(), "terminal", "attach", selector, ...(json ? ["--json"] : [])],
    { env, stdio: ["pipe", "pipe", "pipe"] },
  );
  const chunks: Buffer[] = [];
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
  child.stdin.on("error", () => undefined);
  const exit = once(child, "close").then(([code]) => ({ code, stderr }));
  const output = () => Buffer.concat(chunks);
  const records = () =>
    output()
      .toString("utf8")
      .split("\n")
      .slice(0, -1)
      .map((line) => attachRecordSchema.parse(JSON.parse(line)));
  return {
    exit,
    output,
    records,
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

function select(list: ReturnType<typeof runSigoCapture>, name: string) {
  expect(list.code, list.output).toBe(0);
  const item = terminalList
    .parse(JSON.parse(list.stdout))
    .terminals.find((row) => row.name === name);
  if (!item) throw new Error(`Terminal ${name} was absent from the catalog.`);
  return item.selector;
}

test("compiled attach wakes only the selected Cloud Computer and waits for the original Terminal", async () => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires two isolated real cores and PTYs.");
  test.setTimeout(120_000);
  await withComputers(
    async ({
      service,
      browserAccountSession,
      from,
      to,
      id,
      run,
      clientEnv,
      stopSource,
      restartSource,
      stopDestination,
      restartDestination,
      destinationProbe,
    }) => {
      expect(run(from, "computer", "connect", id).code).toBe(6);
      const item = devices.parse(JSON.parse(run(to, "device", "list").stdout)).pending[0];
      if (!item) throw new Error("Missing device enrollment.");
      expect(run(to, "device", "approve", item.deviceId, "--yes").code).toBe(0);
      const selector = select(
        run(from, "terminal", "list", "--computer", id),
        "destination-terminal",
      );
      const before = await readyProbe(destinationProbe);
      await stopDestination();
      await expect.poll(() => run(from, "terminal", "list", "--computer", id).code).toBe(5);

      const offline = attach(clientEnv(from), selector, true);
      try {
        expect((await offline.exit).code).toBe(5);
        expect(offline.stderr()).toBe("");
      } finally {
        await offline.stop();
      }

      const cloud = { serviceOrigin: service.origin.origin, bearerToken: browserAccountSession };
      const plan = { ...cloud, adminSecret: TEST_CLOUD_ADMIN_SECRET };
      const status = () => fetchCloudEnvironmentStatus(cloud, id);
      const hibernate = async () => {
        const response = await service.fetch(`/v1/cloud/environments/${id}/hibernate`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${browserAccountSession}`,
            "Content-Type": "application/json",
          },
          body: "{}",
        });
        expect(response.status).toBe(200);
        const current = await status();
        expect(current.state).toBe("hibernated");
        return current;
      };
      await updateCloudPlan(plan, { plan: "pro" });
      await createCloudEnvironment(cloud, { environmentId: id, name: "Cloud smoke Computer" });
      expect((await status()).state).toBe("hibernated");
      const stale = await service.fetch(`/v1/cloud/environments/${id}/wake`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${browserAccountSession}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ reason: "terminal_attach", linkGeneration: "legacy-0" }),
      });
      expect(stale.status).toBe(412);
      expect((await status()).state).toBe("hibernated");
      expect(run(from, "terminal", "view", selector).code).toBe(5);
      expect(run(from, "terminal", "list", "--computer", id).code).toBe(5);
      expect((await status()).state).toBe("hibernated");

      await stopSource();
      const noOrigin = attach(clientEnv(from), selector, true);
      try {
        expect((await noOrigin.exit).code).toBe(5);
        expect(noOrigin.stderr()).toBe("");
        expect((await status()).state).toBe("hibernated");
      } finally {
        await noOrigin.stop();
        await restartSource();
      }

      await updateCloudPlan(plan, { plan: "pro", dailyLimitSeconds: 0 });
      const blocked = attach(clientEnv(from), selector, true);
      try {
        expect((await blocked.exit).code).toBe(10);
        expect(blocked.stderr()).toContain("Waking Cloud Computer");
        expect(blocked.records().at(-1)).toMatchObject({
          type: "error",
          error: {
            code: "cloud_wake_failed",
            message: expect.stringContaining("daily Cloud runtime"),
          },
        });
        expect((await status()).state).toBe("hibernated");
      } finally {
        await blocked.stop();
      }

      await updateCloudPlan(plan, { plan: "pro" });
      const cancelled = attach(clientEnv(from), selector, true);
      try {
        await expect.poll(cancelled.stderr).toContain("Waiting for the selected Terminal");
        expect(
          (await cancelled.stop()).code,
          cancelled.output().toString() + cancelled.stderr(),
        ).toBe(0);
        expect(cancelled.records().map((record) => record.type)).toEqual([
          "terminal_attach_status",
          "terminal_attach_status",
        ]);
      } finally {
        await cancelled.stop();
      }

      const stalled = attach(clientEnv(from), selector, true);
      try {
        await expect.poll(stalled.stderr).toContain("Waiting for the selected Terminal");
        expect((await stalled.exit).code, stalled.output().toString() + stalled.stderr()).toBe(10);
        expect(stalled.records().at(-1)).toMatchObject({
          type: "error",
          error: {
            code: "cloud_wake_failed",
            message: expect.stringContaining("did not become ready"),
          },
        });
      } finally {
        await stalled.stop();
      }

      await hibernate();
      const attached = attach(clientEnv(from), selector);
      try {
        await expect.poll(attached.stderr).toContain("Waking Cloud Computer");
        await expect.poll(attached.stderr).toContain("Waiting for the selected Terminal");
        expect((await status()).state).toBe("running");
        expect(attached.output()).toHaveLength(0);
        await restartDestination({ ...to, SIGO_CLOUD_ENVIRONMENT: "1" });
        await expect.poll(() => attached.output().includes("KEYS[]")).toBe(true);
        expect(attached.output().toString()).not.toMatch(/Waking Cloud|Waiting for/);
        attached.send("woke");
        await expect
          .poll(destinationProbe)
          .toMatchObject({ pid: before.pid, keys: Buffer.from("woke").toString("hex") });
        expect((await attached.stop()).code).toBe(0);
      } finally {
        await attached.stop();
      }

      await stopDestination();
      expect((await hibernate()).activeBackupKey).toBeTruthy();
      await service.reconfigure({ cloudStorageUnavailable: true });
      const restoreFailed = attach(clientEnv(from), selector, true);
      try {
        expect(
          (await restoreFailed.exit).code,
          restoreFailed.output().toString() + restoreFailed.stderr(),
        ).toBe(10);
        expect(restoreFailed.stderr()).toContain("Waking Cloud Computer");
        expect(restoreFailed.records().at(-1)).toMatchObject({
          type: "error",
          error: {
            code: "cloud_wake_failed",
            message: "The Service could not wake the selected Cloud Computer.",
          },
        });
        expect((await status()).state).toBe("hibernated");
      } finally {
        await restoreFailed.stop();
      }
    },
    { bindings: { SIGO_CLOUD_ADMIN_SECRET: TEST_CLOUD_ADMIN_SECRET }, persistService: true },
  );
});

function legacyNativeSocketPath(stateDirectory: string): string {
  if (!process.getuid) throw new Error("The Computer service requires Unix domain sockets.");
  const hash = createHash("sha256").update(realpathSync(stateDirectory)).digest("hex");
  return join(`/tmp/sigo-${process.getuid()}`, `${hash}.sock`);
}

/** Interrupt only native client connections. The daemon, Relay and destination core remain live. */
async function nativeProxy(stateDirectory: string) {
  const rustSocket = rustDaemonSocketPath(stateDirectory);
  const stable = existsSync(rustSocket) ? rustSocket : legacyNativeSocketPath(stateDirectory);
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
  let blocked = 0;
  const server = createServer((client) => {
    if (disconnected) {
      blocked++;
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
    blockedConnections: () => blocked,
    withholdDownstream() {
      for (const upstream of connections.values()) upstream.pause();
    },
    disconnect() {
      disconnected = true;
      for (const client of connections.keys()) client.destroy();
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

test("compiled local attach preserves Observing input across failed reconnects and sends raw bytes after takeover", async () => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated real core and PTY.");
  test.setTimeout(45_000);
  const root = mkdtempSync("/tmp/sigo-attach-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  let client: ReturnType<typeof attach> | undefined;
  let proxy: Awaited<ReturnType<typeof nativeProxy>> | undefined;
  try {
    core = await startCore(join(root, "core"), "local-attach-probe", undefined, {
      mode: "bracketed-paste",
    });
    const home = join(root, "owner");
    mkdirSync(home);
    const env = {
      PATH: process.env.PATH,
      HOME: home,
      HC_SOCKET: core.socketPath,
      SIGO_STATE_DIR: join(home, "state"),
      SIGO_PORT: "0",
    };
    const probe = core.probe;
    const before = await readyProbe(probe);
    daemon = runHostDaemon(env, 15_000);
    await daemon.origin;
    const selector = select(
      runSigoCapture(env, ["terminal", "list", "--json"]),
      "local-attach-probe",
    );
    proxy = await nativeProxy(env.SIGO_STATE_DIR);
    client = attach(env, selector);
    const attached = client;
    await expect.poll(() => attached.output().includes("KEYS[]")).toBe(true);
    if (!before.pid) throw new Error("Missing local PTY process.");
    process.kill(before.pid, "SIGUSR2");
    await expect.poll(() => attached.output().includes("\x1b[2;1HOUTPUT-DURING-UPLOAD")).toBe(true);
    attached.resize(103, 33);
    expect(await probe()).toMatchObject({ grid: before.grid, keys: "", winches: before.winches });
    const first = "你\x00\x03\x1d";
    proxy.disconnect();
    await expect.poll(proxy.blockedConnections).toBeGreaterThanOrEqual(1);
    const failed = proxy.blockedConnections();
    attached.send(first);
    await expect.poll(proxy.blockedConnections).toBeGreaterThanOrEqual(failed + 2);
    expect(await probe()).toMatchObject({ keys: "" });
    proxy.resume();
    await expect.poll(probe).toMatchObject({
      grid: [103, 33],
      keys: Buffer.from(first).toString("hex"),
      pid: before.pid,
    });
    attached.resize(119, 43);
    await expect.poll(probe).toMatchObject({ grid: [119, 43], pid: before.pid });
    expect(await attached.stop()).toEqual({ code: 0, stderr: "" });
    expect(await probe()).toMatchObject({
      pid: before.pid,
      keys: Buffer.from(first).toString("hex"),
    });
  } finally {
    await cleanUp(
      () => client?.stop().then(() => undefined),
      () => proxy?.close(),
      () => daemon?.stop(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("compiled Relay attach honors both write gates and resumes exact NDJSON bytes on the original PTY", async () => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires two isolated real cores and PTYs.");
  test.setTimeout(120_000);
  await withComputers(
    async ({
      from,
      to,
      id,
      run,
      clientEnv,
      restartSource,
      restartDestination,
      sourceProbe,
      destinationProbe,
    }) => {
      const pending = run(from, "computer", "connect", id);
      expect(pending.code, pending.output).toBe(6);
      const item = devices.parse(JSON.parse(run(to, "device", "list").stdout)).pending[0];
      if (!item) throw new Error("Missing device enrollment.");
      expect(run(to, "device", "approve", item.deviceId, "--yes").code).toBe(0);
      const selector = select(
        run(from, "terminal", "list", "--computer", id),
        "destination-terminal",
      );
      const before = await readyProbe(destinationProbe);
      const enabled = { SIGO_ALLOW_REMOTE_WRITES: "1" };
      const disabled = { SIGO_ALLOW_REMOTE_WRITES: "0" };
      await restartSource({ ...from, ...disabled });
      for (const destinationEnabled of [true, false]) {
        if (destinationEnabled) await restartDestination({ ...to, ...enabled });
        else {
          await restartSource({ ...from, ...enabled });
          await restartDestination({ ...to, ...disabled });
        }
        const blocked = attach(clientEnv(from), selector, true);
        try {
          await expect
            .poll(blocked.records)
            .toContainEqual(
              expect.objectContaining({ type: "terminal_attach_status", state: "observing" }),
            );
          blocked.send("blocked");
          expect((await blocked.exit).code).toBe(7);
          expect(blocked.records()).toContainEqual(
            expect.objectContaining({
              type: "error",
              error: expect.objectContaining({ code: "remote_write_disabled" }),
            }),
          );
          expect(await destinationProbe()).toMatchObject({ grid: before.grid, keys: "" });
        } finally {
          await blocked.stop();
        }
      }

      await restartDestination({ ...to, ...enabled });
      const proxy = await nativeProxy(String(from.SIGO_STATE_DIR));
      const client = attach(clientEnv(from), selector, true);
      const output = () =>
        Buffer.concat(
          client
            .records()
            .flatMap((item) =>
              item.type === "terminal_attach_data" ? [Buffer.from(item.data, "base64")] : [],
            ),
        ).toString("utf8");
      try {
        await expect.poll(output).toContain("KEYS[]");
        expect(await destinationProbe()).toMatchObject({ grid: before.grid, keys: "" });
        client.send("界");
        const first = Buffer.from("界").toString("hex");
        await expect
          .poll(destinationProbe)
          .toMatchObject({ grid: [101, 31], keys: first, pid: before.pid });
        client.resize(124, 38);
        await expect.poll(destinationProbe).toMatchObject({ grid: [124, 38] });

        // Write to the original PTY while holding back its receipt at the client transport.
        proxy.withholdDownstream();
        client.send("k");
        await expect.poll(destinationProbe).toMatchObject({ keys: first + "6b" });
        proxy.disconnect();
        await expect
          .poll(client.records)
          .toContainEqual(
            expect.objectContaining({ type: "terminal_attach_status", state: "reconnecting" }),
          );
        // The Control grace (ADR-0095) keeps the size while the client is away.
        expect(await destinationProbe()).toMatchObject({ grid: [124, 38], pid: before.pid });
        // The computer keeps control for the lost client for 10 s, and then gives the size back.
        await expect
          .poll(destinationProbe, { timeout: 20_000 })
          .toMatchObject({ grid: before.grid });
        expect(client.records()).toContainEqual(
          expect.objectContaining({
            type: "terminal_attach_status",
            message: "Terminal input was not confirmed. It will not be sent again.",
          }),
        );
        if (!before.pid) throw new Error("Missing destination PTY process.");
        process.kill(before.pid, "SIGUSR2");
        await destinationProbe();
        proxy.resume();
        const emitted = "\x1b[2;1HOUTPUT-DURING-UPLOAD";
        try {
          await expect.poll(output, { timeout: 20_000 }).toContain(emitted);
        } catch (error) {
          const status = client
            .records()
            .filter((record) => record.type !== "terminal_attach_data");
          throw new Error(
            `Attachment state: ${JSON.stringify(status)}. Stderr: ${client.stderr()}`,
            { cause: error },
          );
        }
        expect(output().split(emitted)).toHaveLength(2);
        expect(client.records()).not.toContainEqual(
          expect.objectContaining({
            type: "terminal_attach_status",
            message: "Terminal history was refreshed.",
          }),
        );
        await expect
          .poll(
            () =>
              client
                .records()
                .filter(
                  (item) => item.type === "terminal_attach_status" && item.state === "controlling",
                ).length,
          )
          .toBe(2);

        client.send("x");
        await expect.poll(destinationProbe).toMatchObject({
          keys: first + "6b78",
          pid: before.pid,
          grid: [124, 38],
        });
        expect(await readyProbe(sourceProbe)).toMatchObject({ keys: "" });

        // Both attachments reach the destination as this one computer. Only the instance id in each
        // mount tells them apart: without it the first one, on the older connection, could not take
        // control back from the second.
        const second = attach(clientEnv(from), selector, true);
        try {
          await expect
            .poll(second.records)
            .toContainEqual(
              expect.objectContaining({ type: "terminal_attach_status", state: "observing" }),
            );
          second.send("y");
          await expect.poll(destinationProbe).toMatchObject({ keys: first + "6b7879" });
          client.send("z");
          await expect.poll(destinationProbe).toMatchObject({ keys: first + "6b78797a" });
        } finally {
          await second.stop();
        }
        expect(await client.stop()).toEqual({ code: 0, stderr: "" });
      } finally {
        await cleanUp(
          () => client.stop().then(() => undefined),
          () => proxy.close(),
        );
      }
    },
    { destinationProbeMode: "bracketed-paste" },
  );
});

const agentAttach = String.raw`
import json, os, socket, subprocess, sys
path, wrapper, binary, selector = sys.argv[1:]
print('\x1b]7501;state=working:app=claude-code\x1b\\', end='', flush=True)
with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as stream:
    stream.connect(path)
    header = stream.makefile('rb', buffering=0).readline()
    settings = json.loads(header)
    result = subprocess.run([sys.executable, wrapper, binary, "terminal", "attach", selector, "--json"],
        env={**os.environ, **settings}, stdin=stream, stdout=stream, stderr=subprocess.DEVNULL)
sys.exit(result.returncode)
`;

test("compiled Agent attach uses default writes and delivers its first input only after Inbox approval", async () => {
  const hc = process.env.SIGO_TEST_HC;
  test.skip(!hc, "Requires two isolated real cores and PTYs.");
  test.setTimeout(75_000);
  await withComputers(
    async ({
      from,
      to,
      id,
      run,
      clientEnv,
      sourceSocket,
      sourceOrigin,
      destinationProbe,
      trustSourceDevice,
    }) => {
      const pending = run(from, "computer", "connect", id);
      expect(pending.code, pending.output).toBe(6);
      const device = devices.parse(JSON.parse(run(to, "device", "list").stdout)).pending[0];
      if (!device) throw new Error("Missing Computer enrollment.");
      expect(run(to, "device", "approve", device.deviceId, "--yes").code).toBe(0);
      const selector = select(
        run(from, "terminal", "list", "--computer", id),
        "destination-terminal",
      );
      const baseline = await readyProbe(destinationProbe);
      const stateDirectory = String(from.SIGO_STATE_DIR);
      const owner = await localOwnerFetch(stateDirectory, sourceOrigin);
      const runDir = mkdtempSync("/tmp/sigo-attach-approval-");
      const path = join(runDir, "agent.sock");
      const server = createServer();
      let agent: Socket | undefined;
      try {
        server.listen(path);
        await once(server, "listening");
        const connected = once(server, "connection");
        execFileSync(
          hc!,
          [
            "run",
            "--bg",
            "--no-parent",
            "--no-notify",
            "python3",
            "-u",
            "-c",
            agentAttach,
            path,
            pty,
            compiledSigo(),
            selector,
          ],
          {
            env: { PATH: process.env.PATH, HOME: dirname(sourceSocket), HC_SOCKET: sourceSocket },
            encoding: "utf8",
            timeout: 10_000,
          },
        );
        const [socket] = await connected;
        agent = socket;
        let stdout = "";
        socket.on("error", () => undefined);
        socket.setEncoding("utf8");
        socket.on("data", (chunk: string) => {
          stdout += chunk;
        });
        socket.write(JSON.stringify(clientEnv(from)) + "\n");
        await expect.poll(() => stdout).toContain('"state":"observing"');
        const input = "approved-first-input";
        socket.write(`input ${Buffer.from(input).toString("hex")}\n`);
        await expect.poll(() => stdout).toContain('"state":"approval_required"');
        expect(await destinationProbe()).toMatchObject({ grid: baseline.grid, keys: "" });
        const inbox = terminalInboxSchema.parse(await (await owner("/api/inbox")).json());
        const request = inbox.approvals?.find(
          ({ action }) => action === "Take control of Terminal",
        );
        if (!request) throw new Error("Missing attachment approval Request.");
        expect(stdout).toContain(request.id);
        const { target, device: approver, session } = await trustSourceDevice();
        const approval = { requestId: request.id, decision: "approve" };
        // Untrusted device without a trusted Noise NK session must be rejected (401) with zero writes.
        expect(
          (await environmentRequest(target, OPERATION_APPROVAL_PATH, { approval })).status,
        ).toBe(401);
        expect(await destinationProbe()).toMatchObject({ grid: baseline.grid, keys: "" });
        const proof = await proveDevice(target, approver, "operation-approval", session);
        const result = await environmentRequest(
          target,
          OPERATION_APPROVAL_PATH,
          { ...proof, approval },
          session,
        );
        expect(result.status).toBe(200);
        expect(operationApprovalSchema.parse(result.body)).toMatchObject({
          state: "approved",
          decidedBy: "Approval device",
        });
        // Repeated decision after settlement must remain approved (one-time consumption).
        const repeated = await environmentRequest(
          target,
          OPERATION_APPROVAL_PATH,
          { ...proof, approval: { requestId: request.id, decision: "decline" } },
          session,
        );
        expect(repeated.status).toBe(200);
        expect(operationApprovalSchema.parse(repeated.body)).toMatchObject({
          state: "approved",
          decidedBy: "Approval device",
        });
        await expect.poll(destinationProbe).toMatchObject({
          pid: baseline.pid,
          grid: [101, 31],
          keys: Buffer.from(input).toString("hex"),
        });
        socket.write("stop\n");
      } finally {
        agent?.destroy();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        rmSync(runDir, { recursive: true, force: true });
      }
    },
  );
});
