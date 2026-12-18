import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ReadOnlyGitResult, ReadOnlyGitRunner } from "@sigo/environment/server";
import { describe, expect, test, vi } from "vitest";

import {
  decodeFilesFrame,
  encodeFilesFrame,
  type FilesChangesSnapshot,
  type FilesResponseHeader,
} from "./contract.ts";
import {
  computeWorkingTreeChanges,
  createFilesChangesTracker,
  createFilesChannelSession,
  createFilesReader,
  createLocalWorktreeSource,
  parseDiffNumstat,
  parsePorcelainV2Status,
  type FilesRootWatchSubscription,
  type FilesWatcher,
  type FilesWatchListener,
  type FilesWatchNotification,
  type ManagedFilesRoot,
} from "./server.ts";

function runGit(cwd: string, args: readonly string[]): void {
  execFileSync("git", [...args], {
    cwd,
    stdio: "ignore",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Sigo Test",
      GIT_AUTHOR_EMAIL: "test@sigo.local",
      GIT_COMMITTER_NAME: "Sigo Test",
      GIT_COMMITTER_EMAIL: "test@sigo.local",
    },
  });
}

function createManagedGitRoot(rootPath: string, handle = "root-1"): ManagedFilesRoot {
  return {
    info: {
      handle,
      name: "repo",
      kind: "git",
      branch: "main",
      isRemoteMachine: false,
      revision: 1,
    },
    resolved: {
      rootPath,
      name: "repo",
      kind: "git",
      branch: "main",
      isRemoteMachine: false,
    },
  };
}

function createFakeWatcher(): {
  watcher: FilesWatcher;
  emit(rootPath: string, notice: Partial<FilesWatchNotification>): void;
} {
  const byRoot = new Map<string, Set<FilesWatchListener>>();
  const passive = new Set<FilesWatchListener>();
  let seq = 0;

  const watcher: FilesWatcher = {
    async watch(root, listener, signal): Promise<FilesRootWatchSubscription> {
      const rootPath = root.resolved.rootPath;
      let set = byRoot.get(rootPath);
      if (!set) {
        set = new Set();
        byRoot.set(rootPath, set);
      }
      set.add(listener);
      const unsubscribe = (): void => {
        const current = byRoot.get(rootPath);
        if (!current) return;
        current.delete(listener);
        if (current.size === 0) byRoot.delete(rootPath);
      };
      signal.addEventListener("abort", unsubscribe, { once: true });
      return { unsubscribe };
    },
    onEvent(listener): () => void {
      passive.add(listener);
      return () => passive.delete(listener);
    },
    activeRootCount(): number {
      return byRoot.size;
    },
    listenerCount(rootPath: string): number {
      return byRoot.get(rootPath)?.size ?? 0;
    },
    async closeAll(): Promise<void> {
      byRoot.clear();
    },
  };

  return {
    watcher,
    emit(rootPath: string, partial: Partial<FilesWatchNotification>): void {
      seq += 1;
      const notification: FilesWatchNotification = {
        rootHandle: partial.rootHandle ?? "root-1",
        rootPath,
        seq,
        dirs: partial.dirs ?? [""],
        files: partial.files ?? [{ path: "README.md", kind: "update" }],
        gitMetaChanged: partial.gitMetaChanged ?? false,
        changesChanged: partial.changesChanged ?? true,
        ...(partial.branch !== undefined ? { branch: partial.branch } : {}),
        ...(partial.overflow ? { overflow: true } : {}),
      };
      for (const listener of Array.from(byRoot.get(rootPath) ?? [])) {
        listener(notification);
      }
      for (const listener of Array.from(passive)) {
        listener(notification);
      }
    },
  };
}

describe("Git working-tree status & numstat parsers", () => {
  test("parses porcelain v2 -z status covering added, modified, deleted, untracked, spaces, CJK, and deleted+untracked merge", () => {
    const stdout = [
      "1 A. N... 000000 100644 100644 0000000 1111111 src/added.ts",
      "1 .M N... 100644 100644 100644 2222222 2222222 README.md",
      "1 .D N... 100644 100644 000000 3333333 3333333 src/deleted.ts",
      "1 D. N... 100644 000000 000000 4444444 0000000 recreated.ts",
      "? recreated.ts",
      "? notes with spaces/中文笔记.md",
      "2 R. N... 100644 100644 100644 5555555 5555555 R100 new-name.ts",
      "old-name.ts",
      "",
    ].join("\0");

    const parsed = parsePorcelainV2Status(stdout);
    expect(parsed).toEqual([
      { path: "README.md", status: "modified", untracked: false },
      { path: "new-name.ts", status: "modified", untracked: false },
      { path: "notes with spaces/中文笔记.md", status: "added", untracked: true },
      { path: "recreated.ts", status: "modified", untracked: false },
      { path: "src/added.ts", status: "added", untracked: false },
      { path: "src/deleted.ts", status: "deleted", untracked: false },
    ]);
  });

  test("parses diff --numstat -z including binary entries and rename records", () => {
    const stdout = [
      "12\t3\tREADME.md",
      "-\t-\tassets/logo.png",
      "4\t1\t",
      "old/path.ts",
      "new/path.ts",
      "",
    ].join("\0");

    const map = parseDiffNumstat(stdout);
    expect(map.get("README.md")).toEqual({ added: 12, removed: 3, binary: false });
    expect(map.get("assets/logo.png")).toEqual({ added: null, removed: null, binary: true });
    expect(map.get("new/path.ts")).toEqual({ added: 4, removed: 1, binary: false });
  });
});

describe("computeWorkingTreeChanges against real Git repo", () => {
  test("computes A/M/D/untracked statuses and +N/-M line counts on a real repository", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "sigo-changes-real-")));
    try {
      runGit(dir, ["init", "-b", "main"]);
      runGit(dir, ["config", "user.email", "test@sigo.local"]);
      runGit(dir, ["config", "user.name", "Sigo Test"]);

      writeFileSync(join(dir, "README.md"), "line 1\nline 2\n");
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src", "old.ts"), "export const a = 1;\nexport const b = 2;\n");
      runGit(dir, ["add", "-A"]);
      runGit(dir, ["commit", "-m", "init"]);

      // Modified (+2, -1)
      writeFileSync(join(dir, "README.md"), "line 1\nline 2 edited\nline 3\n");
      // Staged added (+3, -0)
      writeFileSync(join(dir, "src", "added.ts"), "a\nb\nc\n");
      runGit(dir, ["add", "src/added.ts"]);
      // Deleted (+0, -2)
      rmSync(join(dir, "src", "old.ts"));
      // Untracked text (+2, -0) and untracked binary
      writeFileSync(join(dir, "src", "untracked.ts"), "u1\nu2\n");
      writeFileSync(join(dir, "src", "blob.bin"), Buffer.from([0x00, 0x01, 0x02]));

      const result = await computeWorkingTreeChanges({
        rootHandle: "r1",
        rootPath: dir,
      });
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error("Expected ok");

      expect(result.snapshot.isGitRepo).toBe(true);
      expect(result.snapshot.unavailable).toBe(false);
      expect(result.snapshot.entries).toEqual([
        { path: "README.md", status: "modified", added: 2, removed: 1 },
        { path: "src/added.ts", status: "added", added: 3, removed: 0 },
        {
          path: "src/blob.bin",
          status: "added",
          untracked: true,
          binary: true,
          added: null,
          removed: null,
        },
        { path: "src/old.ts", status: "deleted", added: 0, removed: 2 },
        { path: "src/untracked.ts", status: "added", untracked: true, added: 2, removed: 0 },
      ]);
      expect(result.snapshot.summary).toEqual({
        fileCount: 5,
        added: 7,
        removed: 3,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("FilesChangesTracker demand-driven sharing, throttling, and timeout fallback", () => {
  test("shares one computation across 2 observers, debounces watcher bursts at 300ms, rate-limits to 1/s, and stops when all observers leave", async () => {
    vi.useFakeTimers();
    try {
      let statusCalls = 0;
      let currentStatus = "1 .M N... 100644 100644 100644 a b README.md\0";
      let currentNumstat = "2\t1\tREADME.md\0";

      const gitRunner: ReadOnlyGitRunner = {
        async run(args): Promise<ReadOnlyGitResult> {
          if (args.includes("status")) {
            statusCalls += 1;
            return { ok: true, stdout: currentStatus };
          }
          if (args.includes("diff")) {
            return { ok: true, stdout: currentNumstat };
          }
          return { ok: true, stdout: "" };
        },
      };

      const fakeWatcher = createFakeWatcher();
      const tracker = createFilesChangesTracker({
        watcher: fakeWatcher.watcher,
        gitRunner,
        debounceMs: 300,
        minIntervalMs: 1_000,
        now: () => Date.now(),
      });

      const root = createManagedGitRoot("/fake/repo");

      // Demand-driven: zero computations before any observer joins.
      expect(statusCalls).toBe(0);
      expect(tracker.activeRootCount()).toBe(0);

      const snapshotsA: FilesChangesSnapshot[] = [];
      const snapshotsB: FilesChangesSnapshot[] = [];
      const acA = new AbortController();
      const acB = new AbortController();

      const subA = tracker.observe(root, (s) => snapshotsA.push(s), acA.signal);
      const subB = tracker.observe(root, (s) => snapshotsB.push(s), acB.signal);
      await vi.advanceTimersByTimeAsync(0);

      // Shared single computation across both observers!
      expect(statusCalls).toBe(1);
      expect(tracker.observerCount("/fake/repo")).toBe(2);
      expect(fakeWatcher.watcher.activeRootCount()).toBe(1);
      expect(snapshotsA).toHaveLength(1);
      expect(snapshotsB).toHaveLength(1);
      expect(snapshotsA[0]?.summary).toEqual({ fileCount: 1, added: 2, removed: 1 });
      expect(snapshotsB[0]).toEqual(snapshotsA[0]);

      // Trailing 300ms debounce + 1/s rate limit:
      // Emit burst at t=100, t=250, t=400 -> trailing debounce fires at t=700,
      // rate limit defers until t=1000 (1s after t=0 run).
      currentStatus = [
        "1 .M N... 100644 100644 100644 a b README.md",
        "1 A. N... 000000 100644 100644 0 c src/new.ts",
        "",
      ].join("\0");
      currentNumstat = ["2\t1\tREADME.md", "5\t0\tsrc/new.ts", ""].join("\0");

      await vi.advanceTimersByTimeAsync(100);
      fakeWatcher.emit("/fake/repo", { changesChanged: true });
      await vi.advanceTimersByTimeAsync(150);
      fakeWatcher.emit("/fake/repo", { changesChanged: true });
      await vi.advanceTimersByTimeAsync(150);
      fakeWatcher.emit("/fake/repo", { changesChanged: true });

      // At t=400 + 299 = 699 -> still only 1 run (debouncing)
      await vi.advanceTimersByTimeAsync(299);
      expect(statusCalls).toBe(1);

      // At t=700 -> debounce fired, still rate-limited until t=1000
      await vi.advanceTimersByTimeAsync(250);
      expect(statusCalls).toBe(1);

      // At t=1000 -> rate-limit window opens, 2nd run executes ONCE for both observers
      await vi.advanceTimersByTimeAsync(60);
      expect(statusCalls).toBe(2);
      expect(snapshotsA.at(-1)?.summary).toEqual({ fileCount: 2, added: 7, removed: 1 });
      expect(snapshotsB.at(-1)?.summary).toEqual({ fileCount: 2, added: 7, removed: 1 });

      // Unsubscribe first observer -> still active for second observer
      subA.unsubscribe();
      expect(tracker.observerCount("/fake/repo")).toBe(1);

      // Unsubscribe last observer -> immediately releases watcher and stops computing
      subB.unsubscribe();
      expect(tracker.observerCount("/fake/repo")).toBe(0);
      expect(tracker.activeRootCount()).toBe(0);
      expect(fakeWatcher.watcher.activeRootCount()).toBe(0);

      // Further watcher events after last observer left trigger zero computations
      fakeWatcher.emit("/fake/repo", { changesChanged: true });
      await vi.advanceTimersByTimeAsync(2_000);
      expect(statusCalls).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  test("returns unavailable snapshot preserving previous entries on timeout and recovers on next success", async () => {
    vi.useFakeTimers();
    try {
      let mode: "ok" | "timeout" = "ok";
      const gitRunner: ReadOnlyGitRunner = {
        async run(args): Promise<ReadOnlyGitResult> {
          if (mode === "timeout") {
            return { ok: false, reason: "timeout" };
          }
          if (args.includes("status")) {
            return { ok: true, stdout: "1 .M N... 100644 100644 100644 a b README.md\0" };
          }
          return { ok: true, stdout: "4\t2\tREADME.md\0" };
        },
      };

      const fakeWatcher = createFakeWatcher();
      const tracker = createFilesChangesTracker({
        watcher: fakeWatcher.watcher,
        gitRunner,
        debounceMs: 100,
        minIntervalMs: 200,
        now: () => Date.now(),
      });

      const root = createManagedGitRoot("/fake/timeout-repo");
      const received: FilesChangesSnapshot[] = [];
      const sub = tracker.observe(root, (s) => received.push(s), new AbortController().signal);
      await vi.advanceTimersByTimeAsync(0);

      expect(received).toHaveLength(1);
      expect(received[0]?.unavailable).toBe(false);
      expect(received[0]?.entries).toHaveLength(1);
      expect(received[0]?.summary).toEqual({ fileCount: 1, added: 4, removed: 2 });

      // Trigger timeout on next refresh -> unavailable: true, previous entries & summary preserved!
      mode = "timeout";
      await vi.advanceTimersByTimeAsync(250);
      fakeWatcher.emit("/fake/timeout-repo", { changesChanged: true });
      await vi.advanceTimersByTimeAsync(150);

      expect(received).toHaveLength(2);
      expect(received[1]?.unavailable).toBe(true);
      expect(received[1]?.unavailableReason).toBe("timeout");
      expect(received[1]?.entries).toEqual(received[0]?.entries);
      expect(received[1]?.summary).toEqual({ fileCount: 1, added: 4, removed: 2 });

      // Recover on next refresh
      mode = "ok";
      await vi.advanceTimersByTimeAsync(250);
      fakeWatcher.emit("/fake/timeout-repo", { changesChanged: true });
      await vi.advanceTimersByTimeAsync(150);

      expect(received).toHaveLength(3);
      expect(received[2]?.unavailable).toBe(false);
      expect(received[2]?.unavailableReason).toBeUndefined();

      sub.unsubscribe();
    } finally {
      vi.useRealTimers();
    }
  });

  test("handles changes.watch over FilesChannelSession and releases observer on cancel or close", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "sigo-changes-sess-")));
    try {
      runGit(dir, ["init", "-b", "main"]);
      runGit(dir, ["config", "user.email", "test@sigo.local"]);
      runGit(dir, ["config", "user.name", "Sigo Test"]);
      writeFileSync(join(dir, "a.txt"), "hello\n");
      runGit(dir, ["add", "-A"]);
      runGit(dir, ["commit", "-m", "init"]);
      writeFileSync(join(dir, "a.txt"), "hello\nworld\n");

      const reader = createFilesReader({
        source: createLocalWorktreeSource(),
        resolveTerminal: async () => ({ cwd: dir, isRemoteMachine: false }),
      });
      const fakeWatcher = createFakeWatcher();
      const changesTracker = createFilesChangesTracker({ watcher: fakeWatcher.watcher });

      const sent: FilesResponseHeader[] = [];
      const session = createFilesChannelSession({
        reader,
        watcher: fakeWatcher.watcher,
        changesTracker,
        transport: {
          send(bytes) {
            sent.push(decodeFilesFrame(bytes, "down").header);
            return 0;
          },
          drained: async () => undefined,
          close() {},
        },
      });
      session.start();

      session.receive(
        encodeFilesFrame({
          id: 1,
          op: "root.open",
          reference: { environmentId: "env1", coreId: "core1", terminalId: "t1" },
        }),
      );
      await expect.poll(() => sent.some((m) => m.op === "root.open.ok")).toBe(true);
      const openReply = sent.find((m) => m.op === "root.open.ok");
      if (!openReply || openReply.op !== "root.open.ok") throw new Error("Expected root.open.ok");

      session.receive(
        encodeFilesFrame({ id: 2, op: "changes.watch", root: openReply.root.handle }),
      );
      await expect.poll(() => sent.some((m) => m.op === "changes.watch.ok")).toBe(true);
      await expect.poll(() => sent.some((m) => m.op === "changes.event")).toBe(true);

      const eventFrame = sent.find((m) => m.op === "changes.event");
      if (!eventFrame || eventFrame.op !== "changes.event")
        throw new Error("Expected changes.event");
      expect(eventFrame.snapshot.entries).toEqual([
        { path: "a.txt", status: "modified", added: 1, removed: 0 },
      ]);
      expect(changesTracker.observerCount(dir)).toBe(1);

      // Cancel releases observer cleanly.
      session.receive(encodeFilesFrame({ id: 0, op: "cancel", targetId: 2 }));
      expect(changesTracker.observerCount(dir)).toBe(0);

      session.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("enforces single-flight per root and skips git for non-Git directory roots", async () => {
    vi.useFakeTimers();
    try {
      let activeConcurrent = 0;
      let maxConcurrent = 0;
      let totalStatusRuns = 0;
      let releaseFirst: (() => void) | undefined;

      const gitRunner: ReadOnlyGitRunner = {
        async run(args): Promise<ReadOnlyGitResult> {
          if (args.includes("status")) {
            totalStatusRuns += 1;
            activeConcurrent += 1;
            maxConcurrent = Math.max(maxConcurrent, activeConcurrent);
            if (totalStatusRuns === 1) {
              await new Promise<void>((resolve) => {
                releaseFirst = resolve;
              });
            }
            activeConcurrent -= 1;
            return { ok: true, stdout: "1 .M N... 100644 100644 100644 a b README.md\0" };
          }
          return { ok: true, stdout: "1\t0\tREADME.md\0" };
        },
      };

      const fakeWatcher = createFakeWatcher();
      const tracker = createFilesChangesTracker({
        watcher: fakeWatcher.watcher,
        gitRunner,
        debounceMs: 50,
        minIntervalMs: 100,
        now: () => Date.now(),
      });

      const gitRoot = createManagedGitRoot("/fake/single-flight");
      const received: FilesChangesSnapshot[] = [];
      const sub = tracker.observe(gitRoot, (s) => received.push(s), new AbortController().signal);
      await vi.advanceTimersByTimeAsync(0);
      expect(totalStatusRuns).toBe(1);

      // While first run is still in-flight, emit watcher events past debounce + minInterval.
      await vi.advanceTimersByTimeAsync(150);
      fakeWatcher.emit("/fake/single-flight", { changesChanged: true });
      await vi.advanceTimersByTimeAsync(100);
      // Must NOT launch a concurrent status run while first is in-flight.
      expect(totalStatusRuns).toBe(1);
      expect(maxConcurrent).toBe(1);

      // Release first run -> queued rerun executes right after.
      releaseFirst?.();
      await vi.advanceTimersByTimeAsync(50);
      expect(totalStatusRuns).toBe(2);
      expect(maxConcurrent).toBe(1);
      expect(received).toHaveLength(2);
      sub.unsubscribe();

      // Non-Git directory root emits isGitRepo: false and never invokes git.
      const nonGitRoot: ManagedFilesRoot = {
        info: {
          handle: "dir-1",
          name: "plain",
          kind: "directory",
          branch: null,
          isRemoteMachine: false,
          revision: 1,
        },
        resolved: {
          rootPath: "/fake/plain",
          name: "plain",
          kind: "directory",
          branch: null,
          isRemoteMachine: false,
        },
      };
      const nonGitReceived: FilesChangesSnapshot[] = [];
      const nonGitSub = tracker.observe(
        nonGitRoot,
        (s) => nonGitReceived.push(s),
        new AbortController().signal,
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(nonGitReceived).toEqual([
        {
          root: "dir-1",
          isGitRepo: false,
          entries: [],
          summary: { fileCount: 0, added: 0, removed: 0 },
          unavailable: false,
        },
      ]);
      expect(totalStatusRuns).toBe(2);
      nonGitSub.unsubscribe();
    } finally {
      vi.useRealTimers();
    }
  });
});
