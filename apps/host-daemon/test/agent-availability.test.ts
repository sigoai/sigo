import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { CoreSessions } from "@sigo/environment/server";
import { AGENT_AVAILABILITY_PATH, type LayoutSnapshot } from "@sigo/layout/contract";
import type { HostRuntime } from "@sigo/model-access/server";
import { TerminalControl } from "@sigo/terminals/server";
import { afterEach, expect, test } from "vitest";

import { handleWorkbenchApi, TerminalReruns, type LocalHostRuntimes } from "../src/workbench.ts";

// SIGO-636: the Create menu's agents and the Chat bridge read host runtime discovery (ADR-0057). On this computer that
// is the one discovery Bot settings read; on a remote machine the same probe runs in that machine's login shell.

interface Run {
  readonly argv: readonly string[];
  readonly on?: string | undefined;
  readonly labels: Record<string, string>;
}

const SPACE: LayoutSnapshot = {
  spaces: [
    {
      id: "sp-a",
      name: "Project",
      folder: "/work",
      tabs: [
        {
          id: "tab-a",
          name: "Shell",
          root: { id: "pane-a", type: "block", content: { terminal: "t1" } },
        },
      ],
    },
  ],
};

/** Core with one connected remote machine; `exec` answers commands run on that machine. */
async function startCore(exec: (argv: readonly string[]) => string | undefined) {
  const root = mkdtempSync(join(tmpdir(), "sigo-agent-availability-"));
  const socket = join(root, "core.sock");
  const runs: Run[] = [];
  const execs: string[][] = [];
  let version = 1;
  let layout = SPACE;
  const server = createServer((connection) => {
    connection.on("error", () => {});
    createInterface({ input: connection }).on("line", (line) => {
      const { id, method, params } = JSON.parse(line);
      const reply = (result: unknown) =>
        connection.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
      if (method === "hello") return reply({ core: { id: "core-1" }, generation: 1 });
      if (method === "terminal.list") {
        return reply({
          machines: [
            {
              id: "machine-vps",
              name: "vps",
              state: "connected",
              host: "vps",
              version: "0.1.23",
              since_ms: null,
              why: null,
            },
          ],
          terminals: [{ address: "t1", state: "live", cwd: "/work", labels: {} }],
        });
      }
      if (method === "doc.get") return reply({ version, value: layout });
      if (method === "doc.set") {
        version += 1;
        layout = params.value;
        return reply({ version });
      }
      if (method === "machine.exec") {
        execs.push(params.argv);
        const stdout = exec(params.argv);
        return reply({
          code: stdout === undefined ? 1 : 0,
          stdout: Buffer.from(stdout ?? "", "utf8").toString("base64"),
          stderr: "",
          timed_out: false,
          truncated: false,
        });
      }
      if (method === "terminal.run") {
        runs.push({ argv: params.argv, on: params.on, labels: params.labels ?? {} });
        return reply({ address: `s${runs.length}` });
      }
      if (method === "terminal.get") {
        return reply({ address: params.terminal, state: "live", cwd: "/work", labels: {} });
      }
      connection.write(
        `${JSON.stringify({ jsonrpc: "2.0", id, error: { code: 1, message: "unsupported" } })}\n`,
      );
    });
  });
  server.listen(socket);
  await once(server, "listening");
  cleanups.push(() => {
    server.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { socket, runs, execs };
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

/** This computer's host runtime discovery, as the Bot runtime keeps it. */
function localRuntimes(found: readonly HostRuntime[]): LocalHostRuntimes & { refreshes: number } {
  let latest: readonly HostRuntime[] | undefined;
  return {
    refreshes: 0,
    async refresh() {
      this.refreshes += 1;
      latest = found;
      return found;
    },
    latest: () => latest,
    executable: (id) => latest?.find((runtime) => runtime.id === id)?.executablePath,
  };
}

function api(socket: string, hostRuntimes: LocalHostRuntimes | undefined) {
  const coreSessions = new CoreSessions([socket]);
  const options = {
    coreSessions,
    environmentId: "env-1",
    terminalControl: new TerminalControl(coreSessions, "env-1"),
    reruns: new TerminalReruns(coreSessions, "env-1"),
    chatBridge: { command: ["/opt/sigo", "chat"], folder: "/state/chat-bridges" },
    ...(hostRuntimes && { hostRuntimes }),
  };
  return async (path: string, body: unknown) =>
    handleWorkbenchApi({ method: "POST", path, json: async () => body }, options, {
      controlScopeId: "scope",
      mayControl: () => true,
      holder: () => ({ kind: "computer" }),
      active: () => true,
      authorize: () => undefined,
      watch: () => () => {},
    });
}

const FOUND: readonly HostRuntime[] = [
  { id: "claude-code", status: "not_found" },
  { id: "codex", status: "sign_in_required", executablePath: "/opt/homebrew/bin/codex" },
  { id: "antigravity", status: "ready", executablePath: "/Users/me/.local/bin/agy" },
  { id: "opencode", status: "not_found" },
];

test("this computer's Create menu shows the agents host runtime discovery found, without a probe of its own", async () => {
  const core = await startCore(() => undefined);
  const runtimes = localRuntimes(FOUND);
  const call = api(core.socket, runtimes);

  const reply = await call(AGENT_AVAILABILITY_PATH, { coreId: "core-1" });

  expect(reply.status).toBe(200);
  // An agent that needs signing in still starts in a terminal, which is where the person signs in.
  expect(await reply.json()).toEqual({
    claude: "missing",
    codex: "available",
    opencode: "missing",
    antigravity: "available",
  });
  expect(runtimes.refreshes).toBe(1);
  expect(core.execs).toEqual([]);
});

test("a remote machine's Create menu runs host runtime discovery in that machine's login shell", async () => {
  const core = await startCore((argv) =>
    argv[0] === "/bin/sh"
      ? [
          "Shell startup output",
          "sigo-host-runtime:claude-code\t/home/me/.local/bin/claude\tready\t2.1.0",
          "sigo-host-runtime:opencode\t/usr/local/bin/opencode\tready\t0.9",
        ].join("\n")
      : undefined,
  );
  const runtimes = localRuntimes(FOUND);
  const call = api(core.socket, runtimes);

  const reply = await call(AGENT_AVAILABILITY_PATH, { coreId: "machine-vps" });

  expect(reply.status).toBe(200);
  expect(await reply.json()).toEqual({
    claude: "available",
    codex: "missing",
    opencode: "available",
    antigravity: "missing",
  });
  expect(runtimes.refreshes).toBe(0);
  expect(core.execs[0]?.slice(0, 2)).toEqual(["/bin/sh", "-c"]);
  expect(core.execs[0]?.at(-1)).toContain("sigo-host-runtime:");
});

test("the Create menu reports an unknown availability when the login shell fails", async () => {
  const core = await startCore(() => undefined);
  const call = api(core.socket, {
    refresh: async () => undefined,
    latest: () => undefined,
    executable: () => undefined,
  });

  const reply = await call(AGENT_AVAILABILITY_PATH, { coreId: "core-1" });

  expect(reply.status).toBe(503);
});

test("this computer's Create menu answers from stored discovery at once and refreshes it in the background, throttled", async () => {
  const core = await startCore(() => undefined);
  let refreshes = 0;
  const call = api(core.socket, {
    // A slow login shell: the probe never finishes while the menu is open.
    refresh: () => {
      refreshes += 1;
      return new Promise(() => {});
    },
    latest: () => FOUND,
    executable: () => undefined,
  });

  const first = await call(AGENT_AVAILABILITY_PATH, { coreId: "core-1" });
  const second = await call(AGENT_AVAILABILITY_PATH, { coreId: "core-1" });

  expect(first.status).toBe(200);
  expect(await first.json()).toEqual({
    claude: "missing",
    codex: "available",
    opencode: "missing",
    antigravity: "available",
  });
  expect(second.status).toBe(200);
  expect(refreshes).toBe(1);
});

test("a remote machine whose probe fails shows the last known agents instead of none", async () => {
  let reachable = true;
  const core = await startCore((argv) =>
    reachable && argv[0] === "/bin/sh"
      ? "sigo-host-runtime:codex\t/home/me/.local/bin/codex\tready\t1.0"
      : undefined,
  );
  const call = api(core.socket, localRuntimes(FOUND));
  const known = await call(AGENT_AVAILABILITY_PATH, { coreId: "machine-vps" });
  expect(known.status).toBe(200);

  reachable = false;
  const reply = await call(AGENT_AVAILABILITY_PATH, { coreId: "machine-vps" });

  expect(reply.status).toBe(200);
  expect(await reply.json()).toEqual({
    claude: "missing",
    codex: "available",
    opencode: "missing",
    antigravity: "missing",
  });
});

test("Antigravity starts as the Chat bridge on the absolute path host runtime discovery found", async () => {
  const core = await startCore(() => undefined);
  const call = api(core.socket, localRuntimes(FOUND));

  const reply = await call("/api/layout/edit", {
    coreId: "core-1",
    version: 1,
    intent: {
      kind: "create-terminal",
      id: crypto.randomUUID(),
      placement: { kind: "tab", spaceId: "sp-a" },
      run: { kind: "agent-preset", preset: "antigravity" },
      worktree: null,
    },
  });

  expect(reply.status).toBe(200);
  expect(core.runs).toHaveLength(1);
  expect(core.runs[0]?.labels).toMatchObject({ "sigo.chat-bridge": "agy" });
  expect(core.runs[0]?.argv.at(-1)).toMatch(
    /^'\/opt\/sigo' 'chat' 'agy' '--executable' '\/Users\/me\/\.local\/bin\/agy' '--bridges' /,
  );
});

test("Antigravity that host runtime discovery did not find launches plain, never as a bridge looking agy up by name", async () => {
  const core = await startCore(() => undefined);
  const runtimes = localRuntimes([{ id: "antigravity", status: "not_found" }]);
  const call = api(core.socket, runtimes);

  const reply = await call("/api/layout/edit", {
    coreId: "core-1",
    version: 1,
    intent: {
      kind: "create-terminal",
      id: crypto.randomUUID(),
      placement: { kind: "tab", spaceId: "sp-a" },
      run: { kind: "agent-preset", preset: "antigravity" },
      worktree: null,
    },
  });

  expect(reply.status).toBe(200);
  // No path known, so discovery ran again before giving up on the bridge.
  expect(runtimes.refreshes).toBe(1);
  expect(core.runs[0]?.labels).not.toHaveProperty("sigo.chat-bridge");
  expect(core.runs[0]?.argv.at(-1)).toMatch(/^agy </);
});
