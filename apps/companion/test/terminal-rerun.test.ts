import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { CoreSessions } from "@sigo/environment/server";
import { TerminalControl } from "@sigo/terminals/server";
import { afterEach, expect, test } from "vitest";

import { handleWorkbenchApi, TerminalReruns } from "../src/workbench.ts";

// Rerun (SIGO-110, SIGO-97 review A2/A7) via handleWorkbenchApi against a core protocol stub:
// requires takeover permission; only starts a new terminal if the old one is still in the layout; tears down the new terminal if the old one leaves the layout during swap;
// concurrent requests for the same old terminal start only one; once swapped, the old finished record is removed from the directory. For real core tests, see tooling/tests/pane-states.spec.ts.

const REFERENCE = { environmentId: "env-1", coreId: "core-1", address: "t1" };

interface FakeTerminal {
  address: string;
  state: "live" | "finished";
  argv: string[];
}

class FakeCore {
  readonly server: Server;
  terminals: FakeTerminal[] = [
    { address: "t1", state: "finished", argv: ["/bin/sh", "-c", "exit 3"] },
  ];
  layout = { version: 1, value: layoutShowing("t1") as object | null };
  readonly calls: string[] = [];
  #next = 2;
  /** Runs before the next terminal.run reply (to stall it or mutate layout mid-flight). */
  beforeRun: (() => Promise<void>) | undefined;

  constructor() {
    this.server = createServer((socket) => {
      socket.on("error", () => {});
      createInterface({ input: socket }).on("line", async (line) => {
        const { id, method, params } = JSON.parse(line);
        const reply = (result: unknown) =>
          socket.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
        const fail = (kind: string) =>
          socket.write(
            JSON.stringify({
              jsonrpc: "2.0",
              id,
              error: { code: 1, message: kind, data: { kind } },
            }) + "\n",
          );
        if (method !== "hello")
          this.calls.push(`${method}${params?.terminal ? ` ${params.terminal}` : ""}`);
        const terminal = this.terminals.find(({ address }) => address === params?.terminal);
        if (method === "hello") reply({ core: { id: "core-1" }, generation: 1 });
        else if (method === "terminal.list") reply({ terminals: this.terminals });
        else if (method === "terminal.get") {
          if (!terminal) return fail("not_found");
          reply({ ...terminal, cwd: "/work", name: null, labels: {}, keep: false });
        } else if (method === "terminal.run") {
          const run = this.beforeRun;
          this.beforeRun = undefined;
          await run?.();
          const address = `t${this.#next++}`;
          this.terminals.push({ address, state: "live", argv: params.argv });
          reply({ address });
        } else if (method === "terminal.kill") {
          if (!terminal) return fail("not_found");
          reply({ ...terminal });
        } else if (method === "terminal.rm") {
          if (!terminal) return fail("not_found");
          this.terminals = this.terminals.filter((item) => item !== terminal);
          reply({ removed: terminal.address });
        } else if (method === "doc.get") reply(this.layout);
        else if (method === "doc.set") {
          if (params.version !== this.layout.version) return fail("conflict");
          this.layout = { version: params.version + 1, value: params.value };
          reply({ version: this.layout.version });
        }
      });
    });
  }
}

function layoutShowing(terminal: string) {
  return {
    spaces: [
      {
        id: "sp-a",
        name: "A",
        folder: "",
        tabs: [
          {
            id: "tb-a",
            root: {
              id: "tb-a",
              type: "row",
              children: [{ id: "p-a", type: "block", content: { terminal } }],
            },
          },
        ],
      },
    ],
  };
}

let root: string | undefined;
let core: FakeCore | undefined;

afterEach(async () => {
  core?.server.close();
  if (root) rmSync(root, { recursive: true, force: true });
});

async function start({ mayControl = true } = {}) {
  root = mkdtempSync(join(tmpdir(), "sigo-rerun-"));
  const socket = join(root, "core.sock");
  core = new FakeCore();
  core.server.listen(socket);
  await once(core.server, "listening");
  const coreSessions = new CoreSessions([socket]);
  const options = {
    coreSessions,
    environmentId: "env-1",
    terminalControl: new TerminalControl(coreSessions, "env-1"),
    reruns: new TerminalReruns(coreSessions, "env-1"),
  };
  // Count requests reaching rerun so the concurrency test waits for the second request to actually arrive rather than sleeping a fixed duration.
  let arrivals = 0;
  const original = options.reruns.rerun.bind(options.reruns);
  options.reruns.rerun = (reference) => {
    arrivals += 1;
    return original(reference);
  };
  const rerun = async () => {
    const response = await handleWorkbenchApi(
      {
        method: "POST",
        path: "/api/terminal/rerun",
        json: async () => ({ reference: REFERENCE }),
      },
      options,
      {
        controlScopeId: "scope",
        mayControl: () => mayControl,
        holder: () => ({ kind: "computer" }),
        active: () => true,
        authorize: () => undefined,
        watch: () => () => {},
      },
    );
    return { status: response.status, body: await response.json() };
  };
  return { core, rerun, arrivals: () => arrivals };
}

test("不能接管的一方被拒：403 control_denied，不起新终端", async () => {
  const { core, rerun } = await start({ mayControl: false });
  expect(await rerun()).toEqual({ status: 403, body: { error: "control_denied" } });
  expect(core.calls.filter((call) => call.startsWith("terminal.run"))).toEqual([]);
});

test("窗格换成新终端，旧的已结束记录移出目录", async () => {
  const { core, rerun } = await start();
  expect(await rerun()).toEqual({ status: 200, body: { address: "t2" } });
  expect(core.layout).toEqual({ version: 2, value: layoutShowing("t2") });
  expect(core.terminals.map(({ address }) => address)).toEqual(["t2"]);
});

test("同一个旧终端的并发请求只起一个新终端，都拿到同一个地址", async () => {
  const { core, rerun, arrivals } = await start();
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let arrived!: () => void;
  const running = new Promise<void>((resolve) => (arrived = resolve));
  core.beforeRun = async () => {
    arrived();
    await held;
  };
  const first = rerun();
  await running;
  const second = rerun();
  // Release run only after the second request reaches the environment so the two requests truly overlap.
  await expect.poll(arrivals).toBe(2);
  release();
  expect(await Promise.all([first, second])).toEqual([
    { status: 200, body: { address: "t2" } },
    { status: 200, body: { address: "t2" } },
  ]);
  expect(core.calls.filter((call) => call.startsWith("terminal.run"))).toHaveLength(1);
  expect(core.layout.value).toEqual(layoutShowing("t2"));
  // Another request for the already-replaced old terminal: no longer in layout, so do not start a new terminal.
  expect(await rerun()).toEqual({ status: 404, body: { error: "terminal_unavailable" } });
  expect(core.calls.filter((call) => call.startsWith("terminal.run"))).toHaveLength(1);
});

test("旧终端已不在布局：404，不起新终端", async () => {
  const { core, rerun } = await start();
  core.layout = { version: 1, value: layoutShowing("t9") };
  expect(await rerun()).toEqual({ status: 404, body: { error: "terminal_unavailable" } });
  expect(core.calls.filter((call) => call.startsWith("terminal.run"))).toEqual([]);
  expect(core.terminals.map(({ address }) => address)).toEqual(["t1"]);
});

test("起新终端期间显示旧终端的窗格被关掉：收回新终端，布局不动，旧记录保留", async () => {
  const { core, rerun } = await start();
  core.beforeRun = async () => {
    core.layout = { version: 2, value: { spaces: [] } };
  };
  expect(await rerun()).toEqual({ status: 404, body: { error: "terminal_unavailable" } });
  expect(core.layout).toEqual({ version: 2, value: { spaces: [] } });
  expect(core.terminals.map(({ address }) => address)).toEqual(["t1"]);
  expect(core.calls).toContain("terminal.rm t2");
});
