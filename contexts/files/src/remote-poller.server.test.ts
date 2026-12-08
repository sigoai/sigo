import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { CoreRpcError, type CoreMachineTarget } from "@sigo/environment/server";
import { afterEach, describe, expect, test } from "vitest";

import { createTestRepoFixture, type TestRepoFixture } from "../test/remote-fixture.ts";
import type { FilesChangesSnapshot } from "./contract.ts";
import {
  createMachineWorktreeSource,
  createRemoteFilesPoller,
  type FilesWatchNotification,
  type ManagedFilesRoot,
} from "./server.ts";

const fixtures: TestRepoFixture[] = [];

function makeFixture(): TestRepoFixture {
  const fx = createTestRepoFixture("sigo-remote-poller-");
  fixtures.push(fx);
  return fx;
}

afterEach(() => {
  for (const fx of fixtures.splice(0)) {
    fx.cleanup();
  }
});

function createControlledMachine(options: {
  id: string;
  name: string;
  delayExecMs?: number;
  stateRef: { state: string };
  counts: { exec: number; readFile: number; maxConcurrentExec: number };
}): CoreMachineTarget {
  let activeExec = 0;

  return {
    id: options.id,
    name: options.name,
    get state() {
      return options.stateRef.state;
    },
    sourceCoreId: "host-core",
    since_ms: null,
    why: null,
    host: options.name,
    version: "0.1.23",
    async exec(request, signal) {
      options.counts.exec += 1;
      activeExec += 1;
      if (activeExec > options.counts.maxConcurrentExec) {
        options.counts.maxConcurrentExec = activeExec;
      }
      try {
        if (options.delayExecMs && options.delayExecMs > 0) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, options.delayExecMs);
            signal.addEventListener(
              "abort",
              () => {
                clearTimeout(timer);
                resolve();
              },
              { once: true },
            );
          });
        }
        if (signal.aborted) {
          return {
            code: null,
            timedOut: false,
            truncated: false,
            stdout: Buffer.alloc(0),
            stderr: Buffer.from("aborted"),
          };
        }
        if (options.stateRef.state !== "connected") {
          throw new CoreRpcError("unavailable", "disconnected");
        }
        const [bin, ...args] = request.argv;
        if (!bin) {
          return {
            code: 1,
            timedOut: false,
            truncated: false,
            stdout: Buffer.alloc(0),
            stderr: Buffer.alloc(0),
          };
        }
        try {
          const stdout = execFileSync(bin, args, {
            cwd: request.cwd ?? undefined,
            input: request.input,
            stdio: ["pipe", "pipe", "pipe"],
          });
          return { code: 0, timedOut: false, truncated: false, stdout, stderr: Buffer.alloc(0) };
        } catch (error) {
          const err = error as { status?: number; stdout?: Buffer; stderr?: Buffer };
          return {
            code: typeof err.status === "number" ? err.status : 1,
            timedOut: false,
            truncated: false,
            stdout: err.stdout ?? Buffer.alloc(0),
            stderr: err.stderr ?? Buffer.alloc(0),
          };
        }
      } finally {
        activeExec -= 1;
      }
    },
    async readFile(request) {
      options.counts.readFile += 1;
      if (options.stateRef.state !== "connected") {
        throw new CoreRpcError("unavailable", "disconnected");
      }
      let st;
      try {
        st = statSync(request.path);
      } catch {
        throw new CoreRpcError("not_found", "missing");
      }
      if (!st.isFile()) {
        throw new CoreRpcError("invalid_params", "not a file");
      }
      const text = readFileSync(request.path, "utf8");
      const lines = text.length === 0 ? [] : (text.match(/[^\n]*\n|[^\n]+/g) ?? []);
      const offset = request.offset ?? 1;
      const limit = request.limit ?? lines.length;
      const slice = lines.slice(Math.max(0, offset - 1), Math.max(0, offset - 1) + limit);
      return {
        text: slice.join(""),
        first: offset,
        last: slice.length > 0 ? Math.max(0, offset - 1) + slice.length : offset - 1,
        lines: lines.length,
      };
    },
  };
}

async function makeManagedRoot(
  machine: CoreMachineTarget,
  cwd: string,
  handle = "remote-r1",
): Promise<ManagedFilesRoot> {
  const source = createMachineWorktreeSource({
    machineId: machine.id,
    resolveMachine: async () => machine,
  });
  const resolved = await source.resolveRoot(cwd, new AbortController().signal);
  return {
    info: {
      handle,
      name: resolved.name,
      kind: resolved.kind,
      branch: resolved.branch,
      isRemoteMachine: true,
      revision: 1,
    },
    resolved,
  };
}

async function waitUntil(check: () => boolean, timeoutMs = 2_000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("Timed out waiting for condition.");
    }
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

describe("RemoteFilesPoller", () => {
  test("polls working-tree changes and open watched files single-flight, and stops immediately when hidden or all clients leave", async () => {
    const fx = makeFixture();
    const stateRef = { state: "connected" };
    const counts = { exec: 0, readFile: 0, maxConcurrentExec: 0 };
    const machine = createControlledMachine({ id: "m-poll", name: "box", stateRef, counts });
    const managed = await makeManagedRoot(machine, fx.repoDir);

    const poller = createRemoteFilesPoller({
      resolveMachine: async () => machine,
      pollIntervalMs: 60,
    });

    const clientA = Symbol("clientA");
    const snapshots: FilesChangesSnapshot[] = [];
    const notices: FilesWatchNotification[] = [];

    try {
      const changesSub = poller.observeChanges(
        clientA,
        managed,
        (snap) => snapshots.push(snap),
        true,
        new AbortController().signal,
      );
      const watchSub = poller.watch(
        clientA,
        managed,
        (notice) => notices.push(notice),
        true,
        new AbortController().signal,
      );
      poller.setClientOpenFiles(clientA, managed.info.handle, ["README.md"]);

      // Initial poll delivers changes snapshot with known fixture entries.
      await waitUntil(() => snapshots.length >= 1);
      expect(snapshots[0]?.isGitRepo).toBe(true);
      expect(
        snapshots[0]?.entries.some((e) => e.path === "README.md" && e.status === "modified"),
      ).toBe(true);
      expect(poller.pollingRootCount()).toBe(1);

      // Edit already-modified open file README.md -> poller detects content change and emits watch.event.
      writeFileSync(join(fx.repoDir, "README.md"), "# Updated open file\nSecond edit\n");
      await waitUntil(() =>
        notices.some((n) => n.files.some((f) => f.path === "README.md" && f.kind === "update")),
      );

      // Delete open file -> poller emits delete notice.
      rmSync(join(fx.repoDir, "README.md"));
      await waitUntil(() =>
        notices.some((n) => n.files.some((f) => f.path === "README.md" && f.kind === "delete")),
      );

      // Hide client -> polling stops immediately (no more exec/readFile calls).
      poller.setClientVisibility(clientA, false);
      expect(poller.pollingRootCount()).toBe(0);
      await new Promise((resolve) => setTimeout(resolve, 40));
      const execWhenHidden = counts.exec;
      const readWhenHidden = counts.readFile;
      await new Promise((resolve) => setTimeout(resolve, 180));
      expect(counts.exec).toBe(execWhenHidden);
      expect(counts.readFile).toBe(readWhenHidden);

      // Become visible again -> polling resumes.
      poller.setClientVisibility(clientA, true);
      expect(poller.pollingRootCount()).toBe(1);
      await waitUntil(() => counts.exec > execWhenHidden);

      // Unsubscribe all clients -> polling stops and root is released.
      watchSub.unsubscribe();
      changesSub.unsubscribe();
      expect(poller.activeRootCount()).toBe(0);
      expect(poller.pollingRootCount()).toBe(0);

      const execAfterLeave = counts.exec;
      await new Promise((resolve) => setTimeout(resolve, 180));
      expect(counts.exec).toBe(execAfterLeave);
    } finally {
      poller.closeAll();
    }
  });

  test("single-flight: slow poll cycles never overlap for the same root", async () => {
    const fx = makeFixture();
    const stateRef = { state: "connected" };
    const counts = { exec: 0, readFile: 0, maxConcurrentExec: 0 };
    // Delay each exec longer than pollIntervalMs to verify next tick only starts after completion.
    const machine = createControlledMachine({
      id: "m-sf",
      name: "slowbox",
      delayExecMs: 50,
      stateRef,
      counts,
    });
    const managed = await makeManagedRoot(machine, fx.repoDir);

    const poller = createRemoteFilesPoller({
      resolveMachine: async () => machine,
      pollIntervalMs: 15,
    });

    const client = Symbol("client");
    const snapshots: FilesChangesSnapshot[] = [];
    try {
      const sub = poller.observeChanges(
        client,
        managed,
        (s) => snapshots.push(s),
        true,
        new AbortController().signal,
      );
      await waitUntil(() => snapshots.length >= 1);
      // Within one cycle, status + numstat + branch run in parallel (<= 3 execs), never two overlapping cycles (>= 4).
      await new Promise((resolve) => setTimeout(resolve, 180));
      expect(counts.maxConcurrentExec).toBeLessThanOrEqual(3);
      sub.unsubscribe();
    } finally {
      poller.closeAll();
    }
  });

  test("remote machine disconnect preserves previous changes with unavailable=true without disturbing another remote machine", async () => {
    const fx = makeFixture();
    const stateA = { state: "connected" };
    const stateB = { state: "connected" };
    const machineA = createControlledMachine({
      id: "m-a",
      name: "box-a",
      stateRef: stateA,
      counts: { exec: 0, readFile: 0, maxConcurrentExec: 0 },
    });
    const machineB = createControlledMachine({
      id: "m-b",
      name: "box-b",
      stateRef: stateB,
      counts: { exec: 0, readFile: 0, maxConcurrentExec: 0 },
    });
    const machines = new Map<string, CoreMachineTarget>([
      ["m-a", machineA],
      ["m-b", machineB],
    ]);

    const rootA = await makeManagedRoot(machineA, fx.repoDir, "handle-a");
    const rootB = await makeManagedRoot(machineB, fx.repoDir, "handle-b");

    const poller = createRemoteFilesPoller({
      resolveMachine: async (id) => machines.get(id),
      pollIntervalMs: 50,
    });

    const client = Symbol("client");
    const snapsA: FilesChangesSnapshot[] = [];
    const snapsB: FilesChangesSnapshot[] = [];

    try {
      const subA = poller.observeChanges(
        client,
        rootA,
        (s) => snapsA.push(s),
        true,
        new AbortController().signal,
      );
      const subB = poller.observeChanges(
        client,
        rootB,
        (s) => snapsB.push(s),
        true,
        new AbortController().signal,
      );

      await waitUntil(() => snapsA.length >= 1 && snapsB.length >= 1);
      expect(snapsA[0]?.unavailable).toBe(false);
      expect(snapsB[0]?.unavailable).toBe(false);

      // Disconnect machine A: rootA reports unavailable=true while preserving its entries; rootB stays healthy.
      stateA.state = "disconnected";
      await waitUntil(() => snapsA.some((s) => s.unavailable));
      const degradedA = snapsA.at(-1);
      expect(degradedA?.unavailable).toBe(true);
      expect(degradedA?.entries.length).toBeGreaterThan(0);

      // Modify repo while A is down -> B picks up the new untracked file cleanly.
      writeFileSync(join(fx.repoDir, "fresh-b.txt"), "hello b\n");
      await waitUntil(() => snapsB.some((s) => s.entries.some((e) => e.path === "fresh-b.txt")));
      expect(snapsB.at(-1)?.unavailable).toBe(false);

      subA.unsubscribe();
      subB.unsubscribe();
    } finally {
      poller.closeAll();
    }
  });
});
