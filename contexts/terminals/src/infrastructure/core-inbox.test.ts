import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { CoreSessions } from "@sigo/environment/server";
import { afterEach, describe, expect, test } from "vitest";

import { BOT_OWNED_TERMINAL_LABEL, SCRATCH_TERMINAL_LABEL } from "../contract.ts";
import { listTerminals } from "../server.ts";
import { projectInbox, type CoreTerminal } from "./core-inbox.ts";

function liveTerminal(address: string, overrides: Partial<CoreTerminal> = {}): CoreTerminal {
  return {
    address,
    name: null,
    title: "",
    state: "live",
    reported: false,
    status: null,
    created_ms: 1000,
    status_ms: null,
    turn: 0,
    parent: null,
    foreground: { cwd: "/repo/main" },
    ...overrides,
  };
}

describe("projectInbox Scratch exclusion (SIGO-605)", () => {
  test("omits Scratch terminals from fallback even when Scratch is the only live terminal", () => {
    const projected = projectInbox("env-1", [
      {
        coreId: "core-1",
        terminals: [
          liveTerminal("s1", {
            title: "zsh",
            labels: { [SCRATCH_TERMINAL_LABEL]: "/repo/main" },
          }),
        ],
      },
    ]);

    expect(projected.inbox.entries).toEqual([]);
    expect(projected.inbox.fallback).toEqual([]);
  });

  test("omits Scratch terminals from both reported entries and live fallback while preserving regular terminals", () => {
    const projected = projectInbox("env-1", [
      {
        coreId: "core-1",
        terminals: [
          liveTerminal("s1", {
            reported: true,
            title: "scratch-agent",
            status: { state: "blocked", app: "claude", title: "Scratch question" },
            status_ms: 2000,
            turn: 1,
            labels: { [SCRATCH_TERMINAL_LABEL]: "/repo/main" },
          }),
          liveTerminal("b1", {
            reported: true,
            title: "bot-run",
            status: { state: "working", app: "claude" },
            labels: { [BOT_OWNED_TERMINAL_LABEL]: "bot-1" },
          }),
          liveTerminal("t1", {
            name: "main-shell",
            title: "zsh",
          }),
        ],
      },
    ]);

    expect(projected.inbox.entries).toEqual([]);
    expect(projected.inbox.fallback).toEqual([
      {
        reference: { environmentId: "env-1", coreId: "core-1", address: "t1" },
        title: "main-shell",
      },
    ]);
  });

  test("includes a terminal again once the sigo.scratch label is cleared", () => {
    const projected = projectInbox("env-1", [
      {
        coreId: "core-1",
        terminals: [
          liveTerminal("s1", {
            name: "promoted-shell",
            labels: { [SCRATCH_TERMINAL_LABEL]: "" },
          }),
        ],
      },
    ]);

    expect(projected.inbox.fallback).toEqual([
      {
        reference: { environmentId: "env-1", coreId: "core-1", address: "s1" },
        title: "promoted-shell",
      },
    ]);
  });
});

describe("listTerminals derived scratch metadata (SIGO-605)", () => {
  const cleanups: (() => Promise<void> | void)[] = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  test("derives readonly scratch root from sigo.scratch without exposing raw labels", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sigo-core-dir-"));
    const socketPath = join(dir, "core.sock");
    const server: Server = createServer((socket) => {
      socket.on("error", () => {});
      createInterface({ input: socket }).on("line", (line) => {
        const { id, method } = JSON.parse(line) as { id: number; method: string };
        const reply = (result: unknown) =>
          socket.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
        if (method === "hello") {
          reply({ core: { id: "core-1", name: "local" }, generation: 1 });
          return;
        }
        if (method === "terminal.list") {
          reply({
            terminals: [
              {
                address: "s1",
                name: null,
                title: "zsh",
                state: "live",
                cwd: "/repo/main",
                labels: {
                  [SCRATCH_TERMINAL_LABEL]: "/repo/main",
                  "internal.secret": "hidden",
                },
              },
              {
                address: "t1",
                name: "regular",
                title: "zsh",
                state: "live",
                cwd: "/repo/main",
                labels: {
                  [SCRATCH_TERMINAL_LABEL]: "",
                  "herdr.seen": "1",
                },
              },
            ],
          });
          return;
        }
        reply({});
      });
    });

    server.listen(socketPath);
    await once(server, "listening");
    const sessions = new CoreSessions([socketPath]);
    cleanups.push(async () => {
      sessions.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(dir, { recursive: true, force: true });
    });

    const directory = await listTerminals(sessions, "env-1", AbortSignal.timeout(5000));
    const terminals = directory.cores[0]?.terminals ?? [];
    const scratchTerminal = terminals.find((t) => t.address === "s1");
    const regularTerminal = terminals.find((t) => t.address === "t1");

    expect(scratchTerminal?.scratch).toEqual({ root: "/repo/main" });
    expect("labels" in (scratchTerminal ?? {})).toBe(false);
    expect(regularTerminal?.scratch).toBeUndefined();
    expect("labels" in (regularTerminal ?? {})).toBe(false);
  });
});
