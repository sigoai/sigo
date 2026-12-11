// Counting Unix-socket proxy between the desktop Host daemon and the isolated host `herdr-core` (SIGO-531).
// Forwards every byte unchanged in both directions and keeps an AttachLedger per connection, so the benchmark can compare the
// steady-state number of open `terminal.attach` channels with the number of mounted terminals (ADR-0049: one stream per terminal).
// Runs as its own process so forwarding never competes with the Playwright driver's event loop.
//
// Child entry: node attach-proxy.ts <listen-socket> <core-socket> <snapshot-json>
// The snapshot file is rewritten every 200 ms with the latest AttachSnapshot.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";

import { z } from "zod";

import { AttachLedger, summarizeAttach, type AttachSnapshot } from "./attach-ledger.ts";

const snapshotSchema = z.object({
  channels: z.number(),
  observe: z.number(),
  active: z.number(),
  terminals: z.number(),
  duplicated: z.number(),
  opened: z.number(),
});

export interface AttachProxy {
  readonly socketPath: string;
  readonly pid: number;
  snapshot(): AttachSnapshot;
  stop(): Promise<void>;
}

/** Start the proxy as a child process listening on `socketPath` and forwarding to `coreSocket`. */
export async function startAttachProxy(params: {
  readonly socketPath: string;
  readonly coreSocket: string;
  readonly snapshotPath: string;
}): Promise<AttachProxy> {
  rmSync(params.socketPath, { force: true });
  const child: ChildProcess = spawn(
    process.execPath,
    [import.meta.filename, params.socketPath, params.coreSocket, params.snapshotPath],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  const deadline = Date.now() + 10_000;
  while (!existsSync(params.snapshotPath)) {
    if (Date.now() > deadline || child.exitCode !== null) {
      child.kill();
      throw new Error("Attach proxy did not start.");
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const pid = child.pid;
  if (pid === undefined) throw new Error("Attach proxy has no pid.");
  return {
    socketPath: params.socketPath,
    pid,
    snapshot: () => snapshotSchema.parse(JSON.parse(readFileSync(params.snapshotPath, "utf8"))),
    stop: async () => {
      if (child.exitCode !== null) return;
      const exited = new Promise((resolve) => child.once("exit", resolve));
      child.kill();
      await exited;
    },
  };
}

function runProxy(listen: string, core: string, snapshotPath: string) {
  const ledgers = new Set<AttachLedger>();
  // Write then rename so the reader never sees a half-written snapshot.
  const write = () => {
    writeFileSync(`${snapshotPath}.tmp`, JSON.stringify(summarizeAttach(ledgers)));
    renameSync(`${snapshotPath}.tmp`, snapshotPath);
  };
  const server = createServer((client) => {
    const ledger = new AttachLedger();
    ledgers.add(ledger);
    const upstream = createConnection(core);
    // Forward with backpressure: pause the source until the sink drains, like a pipe.
    client.on("data", (chunk: Buffer) => {
      ledger.feed("client", chunk);
      if (!upstream.write(chunk)) {
        client.pause();
        upstream.once("drain", () => client.resume());
      }
    });
    upstream.on("data", (chunk: Buffer) => {
      ledger.feed("core", chunk);
      if (!client.write(chunk)) {
        upstream.pause();
        client.once("drain", () => upstream.resume());
      }
    });
    const end = () => {
      ledgers.delete(ledger);
      client.destroy();
      upstream.destroy();
    };
    client.on("close", end);
    upstream.on("close", end);
    client.on("error", end);
    upstream.on("error", end);
  });
  server.listen(listen, () => {
    write();
    setInterval(write, 200);
  });
  const shutdown = () => {
    server.close();
    rmSync(listen, { force: true });
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

if (process.argv[1] === import.meta.filename) {
  const [listen, core, snapshotPath] = process.argv.slice(2);
  if (!listen || !core || !snapshotPath)
    throw new Error("Usage: node attach-proxy.ts <listen-socket> <core-socket> <snapshot-json>");
  runProxy(listen, core, snapshotPath);
}
