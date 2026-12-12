import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  chmodSync,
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

import { cliOutputSchema } from "../../apps/cli/src/contract.ts";
import { environmentSocketPath } from "../../apps/host-daemon/src/protocol-socket-path.ts";
import { cleanUp, startCore, type ProbeReading } from "./core-fixture.ts";
import { compiledSigo, runHostDaemon, runSigoCapture } from "./host-daemon-fixture.ts";
import { withComputers } from "./remote-computer-fixture.ts";

const pty = fileURLToPath(new URL("./cli-attach-pty.py", import.meta.url));
const terminalList = z.object({
  terminals: z.array(z.object({ name: z.string(), selector: z.string() })),
});
const devices = z.object({ pending: z.array(z.object({ deviceId: z.string() })) });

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
      .map((line) => cliOutputSchema.parse(JSON.parse(line)));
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

/** Interrupt only native client connections. The daemon, Relay and destination core remain live. */
async function nativeProxy(stateDirectory: string) {
  const stable = environmentSocketPath(stateDirectory);
  const original = readlinkSync(stable);
  const name = `${basename(stable).slice(0, 32)}-${randomBytes(8).toString("hex")}.sock`;
  const path = join(dirname(stable), name);
  const redirect = `${path}.link`;
  const connections = new Map<Socket, Socket>();
  let disconnected = false;
  const server = createServer((client) => {
    if (disconnected) {
      client.destroy();
      return;
    }
    const upstream = createConnection(join(dirname(stable), original));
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
      for (const client of connections.keys()) client.destroy();
    },
    resume() {
      disconnected = false;
    },
    async close() {
      if (readlinkSync(stable) === name) {
        symlinkSync(original, redirect);
        renameSync(redirect, stable);
      }
      for (const client of connections.keys()) client.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

test("compiled local attach preserves Observing geometry and forwards the first raw key after takeover", async () => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated real core and PTY.");
  test.setTimeout(45_000);
  const root = mkdtempSync("/tmp/sigo-attach-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  let client: ReturnType<typeof attach> | undefined;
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
    client = attach(
      env,
      select(runSigoCapture(env, ["terminal", "list", "--json"]), "local-attach-probe"),
    );
    const attached = client;
    await expect.poll(() => attached.output().includes("KEYS[]")).toBe(true);
    if (!before.pid) throw new Error("Missing local PTY process.");
    process.kill(before.pid, "SIGUSR2");
    await expect.poll(() => attached.output().includes("\x1b[2;1HOUTPUT-DURING-UPLOAD")).toBe(true);
    attached.resize(103, 33);
    expect(await probe()).toMatchObject({ grid: before.grid, keys: "", winches: before.winches });
    const first = "你\x00\x03\x1d";
    attached.send(first);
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
        await expect.poll(destinationProbe).toMatchObject({ grid: before.grid });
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
