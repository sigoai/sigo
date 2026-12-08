import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { CoreSessions } from "@sigo/environment/server";
import { expect, test } from "vitest";

// SIGO-200 review L6: when the same remote core is discovered via multiple entries, a disconnected or empty first entry
// must not shadow an available connected entry; only one machine target is kept in the end.

let server: Server | undefined;
let root: string | undefined;

test.afterEach(() => {
  server?.close();
  server = undefined;
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

async function sessions(listed: object): Promise<Awaited<ReturnType<CoreSessions["list"]>>> {
  root = mkdtempSync(join(tmpdir(), "sigo-machine-targets-"));
  const socketPath = join(root, "core.sock");
  server = createServer((socket) => {
    createInterface({ input: socket }).on("line", (line) => {
      const { id, method } = JSON.parse(line);
      const result =
        method === "hello"
          ? { core: { id: "local-core" }, generation: 1 }
          : method === "terminal.list"
            ? listed
            : {};
      socket.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
    });
  });
  server.listen(socketPath);
  await once(server, "listening");
  return new CoreSessions([socketPath]).list();
}

test("同 id 的多条机器入口优先 connected 且有终端的那条", async () => {
  const machines = [
    {
      id: "machine-1",
      name: "tx",
      state: "unreachable",
      since_ms: 1000,
      why: "ssh",
      host: "tx",
      version: "0.1.16",
    },
    {
      id: "machine-1",
      name: "tx-ok",
      state: "connected",
      since_ms: null,
      why: null,
      host: "tx",
      version: "0.1.16",
    },
    {
      id: "machine-1",
      name: "tx-alias",
      state: "connected",
      since_ms: null,
      why: null,
      host: "tx",
      version: "0.1.16",
    },
  ];
  const result = await sessions({
    machines,
    terminals: [
      { address: "t1", state: "live" },
      { address: "tx/t9", state: "live" },
      { address: "tx-ok/t1", state: "live" },
      { address: "tx-alias/t2", state: "live" },
    ],
  });
  const remote = result.filter(({ machine }) => machine);
  expect(remote).toHaveLength(1);
  expect(remote[0]).toMatchObject({ coreId: "machine-1", name: "tx-ok" });
  expect(remote[0]?.machine).toMatchObject({ name: "tx-ok", state: "connected" });
  expect(remote[0]?.directory).toEqual({ terminals: [{ address: "t1", state: "live" }] });
});

test("connected 但空布局的入口优先于同一台机器上带终端的断线条目", async () => {
  const result = await sessions({
    machines: [
      {
        id: "machine-1",
        name: "tx",
        state: "unreachable",
        since_ms: 1000,
        why: null,
        host: "tx",
        version: "0.1.16",
      },
      {
        id: "machine-1",
        name: "tx-ok",
        state: "connected",
        since_ms: null,
        why: null,
        host: "tx",
        version: "0.1.16",
      },
    ],
    terminals: [{ address: "tx/t9", state: "live" }],
  });
  const remote = result.filter(({ machine }) => machine);
  expect(remote).toHaveLength(1);
  expect(remote[0]).toMatchObject({ name: "tx-ok" });
  expect(remote[0]?.directory).toEqual({ terminals: [] });
});
