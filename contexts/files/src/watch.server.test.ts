import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import { decodeFilesFrame, encodeFilesFrame, type FilesResponseHeader } from "./contract.ts";
import {
  createFilesChannelSession,
  createFilesReader,
  createLocalFilesWatcher,
  createLocalWorktreeSource,
  type FilesWatcher,
  type FilesWatchNotification,
} from "./server.ts";

const tempDirs: string[] = [];
const activeWatchers: FilesWatcher[] = [];

function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

function runGit(cwd: string, args: readonly string[]): void {
  execFileSync("git", [...args], {
    cwd,
    stdio: "ignore",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Sigo Watch Test",
      GIT_AUTHOR_EMAIL: "watch-test@sigo.local",
      GIT_COMMITTER_NAME: "Sigo Watch Test",
      GIT_COMMITTER_EMAIL: "watch-test@sigo.local",
    },
  });
}

function initRepo(dir: string): void {
  runGit(dir, ["init", "-b", "main"]);
  runGit(dir, ["config", "user.email", "watch-test@sigo.local"]);
  runGit(dir, ["config", "user.name", "Sigo Watch Test"]);
  writeFileSync(join(dir, ".gitignore"), "node_modules/\nignored-dir/\n");
  writeFileSync(join(dir, "README.md"), "# initial\n");
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "index.ts"), "export const v = 1;\n");
  runGit(dir, ["add", "-A"]);
  runGit(dir, ["commit", "-m", "initial"]);
}

function trackWatcher(watcher: FilesWatcher): FilesWatcher {
  activeWatchers.push(watcher);
  return watcher;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

afterEach(async () => {
  while (activeWatchers.length > 0) {
    const watcher = activeWatchers.pop();
    if (watcher) await watcher.closeAll();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("LocalFilesWatcher", () => {
  test("shares one recursive subscription per root via ref-counting and releases immediately when last listener unsubscribes", async () => {
    const repo = makeTempDir("sigo-watch-ref-");
    initRepo(repo);

    const reader = createFilesReader({
      source: createLocalWorktreeSource(),
      resolveTerminal: async () => ({ cwd: repo, isRemoteMachine: false }),
    });
    const info = await reader.openRoot(
      { environmentId: "env-1", coreId: "core-1", address: "t1" },
      new AbortController().signal,
    );
    const managed = reader.getRoot(info.handle);
    if (!managed) throw new Error("Expected managed root.");

    const watcher = trackWatcher(createLocalFilesWatcher({ coalesceMs: 30 }));
    const receivedA: FilesWatchNotification[] = [];
    const receivedB: FilesWatchNotification[] = [];
    const passive: FilesWatchNotification[] = [];
    const stopPassive = watcher.onEvent((notice) => passive.push(notice));

    expect(watcher.activeRootCount()).toBe(0);
    expect(watcher.listenerCount(managed.resolved.rootPath)).toBe(0);

    const [subA, subB] = await Promise.all([
      watcher.watch(managed, (n) => receivedA.push(n), new AbortController().signal),
      watcher.watch(managed, (n) => receivedB.push(n), new AbortController().signal),
    ]);

    expect(watcher.activeRootCount()).toBe(1);
    expect(watcher.listenerCount(managed.resolved.rootPath)).toBe(2);

    // Allow FSEvents stream to settle before mutating.
    await sleep(150);
    receivedA.length = 0;
    receivedB.length = 0;
    passive.length = 0;

    writeFileSync(join(repo, "src", "added.ts"), "export const added = true;\n");

    await expect
      .poll(() => receivedA.some((n) => n.files.some((f) => f.path === "src/added.ts")), {
        timeout: 5_000,
      })
      .toBe(true);
    await expect
      .poll(() => receivedB.some((n) => n.files.some((f) => f.path === "src/added.ts")), {
        timeout: 5_000,
      })
      .toBe(true);
    expect(passive.some((n) => n.files.some((f) => f.path === "src/added.ts"))).toBe(true);

    // Unsubscribe first listener -> subscription remains active for listener B.
    subA.unsubscribe();
    expect(watcher.activeRootCount()).toBe(1);
    expect(watcher.listenerCount(managed.resolved.rootPath)).toBe(1);

    // Unsubscribe last listener -> OS subscription released immediately, passive hook does not keep it alive.
    subB.unsubscribe();
    expect(watcher.activeRootCount()).toBe(0);
    expect(watcher.listenerCount(managed.resolved.rootPath)).toBe(0);
    stopPassive();
  });

  test("coalesces create, update, and delete events into per-directory notices with strictly monotonic seq", async () => {
    const repo = makeTempDir("sigo-watch-ops-");
    initRepo(repo);

    const reader = createFilesReader({
      source: createLocalWorktreeSource(),
      resolveTerminal: async () => ({ cwd: repo, isRemoteMachine: false }),
    });
    const info = await reader.openRoot(
      { environmentId: "env-1", coreId: "core-1", address: "t1" },
      new AbortController().signal,
    );
    const managed = reader.getRoot(info.handle);
    if (!managed) throw new Error("Expected managed root.");

    const watcher = trackWatcher(createLocalFilesWatcher({ coalesceMs: 50 }));
    const notices: FilesWatchNotification[] = [];
    const sub = await watcher.watch(
      managed,
      (notice) => notices.push(notice),
      new AbortController().signal,
    );
    try {
      await sleep(150);
      notices.length = 0;

      // Burst: create in root + update in src within same coalescing window.
      writeFileSync(join(repo, "created.txt"), "hello\n");
      writeFileSync(join(repo, "src", "index.ts"), "export const v = 2;\n");

      await expect
        .poll(
          () =>
            notices.some((n) => n.files.some((f) => f.path === "created.txt")) &&
            notices.some((n) => n.files.some((f) => f.path === "src/index.ts")),
          { timeout: 5_000 },
        )
        .toBe(true);

      const allDirs = new Set(notices.flatMap((n) => n.dirs));
      expect(allDirs.has("")).toBe(true);
      expect(allDirs.has("src")).toBe(true);

      // Delete the created file -> distinct later seq.
      const prevMaxSeq = notices[notices.length - 1]?.seq ?? 0;
      rmSync(join(repo, "created.txt"));

      await expect
        .poll(
          () =>
            notices.some(
              (n) =>
                n.seq > prevMaxSeq &&
                n.files.some((f) => f.path === "created.txt" && f.kind === "delete"),
            ),
          { timeout: 5_000 },
        )
        .toBe(true);

      // Sequence numbers must be strictly increasing.
      const seqs = notices.map((n) => n.seq);
      expect(seqs.length).toBeGreaterThanOrEqual(2);
      expect(seqs.every((seq, idx) => idx === 0 || seq > (seqs[idx - 1] ?? 0))).toBe(true);
    } finally {
      sub.unsubscribe();
    }
  });

  test("keeps .git/index, HEAD, and refs so git commit, checkout, and stash emit gitMetaChanged (and branch on checkout)", async () => {
    const repo = makeTempDir("sigo-watch-git-");
    initRepo(repo);

    const reader = createFilesReader({
      source: createLocalWorktreeSource(),
      resolveTerminal: async () => ({ cwd: repo, isRemoteMachine: false }),
    });
    const info = await reader.openRoot(
      { environmentId: "env-1", coreId: "core-1", address: "t1" },
      new AbortController().signal,
    );
    const managed = reader.getRoot(info.handle);
    if (!managed) throw new Error("Expected managed root.");

    const watcher = trackWatcher(createLocalFilesWatcher({ coalesceMs: 40 }));
    const notices: FilesWatchNotification[] = [];
    const sub = await watcher.watch(
      managed,
      (notice) => notices.push(notice),
      new AbortController().signal,
    );
    try {
      await sleep(150);
      notices.length = 0;

      // 1. Modify + stage + commit -> updates .git/index and .git/refs/heads/main.
      writeFileSync(join(repo, "README.md"), "# committed\n");
      runGit(repo, ["add", "README.md"]);
      runGit(repo, ["commit", "-m", "second commit"]);

      await expect
        .poll(() => notices.some((n) => n.gitMetaChanged && n.changesChanged), { timeout: 5_000 })
        .toBe(true);

      // Never leak `.git` paths into worktree `dirs` or `files`.
      for (const notice of notices) {
        expect(notice.dirs.every((d) => !d.startsWith(".git"))).toBe(true);
        expect(notice.files.every((f) => !f.path.startsWith(".git"))).toBe(true);
      }

      // 2. git checkout -b feat/live -> updates .git/HEAD and emits branch: "feat/live".
      const afterCommitCount = notices.length;
      runGit(repo, ["checkout", "-b", "feat/live"]);

      await expect
        .poll(
          () =>
            notices
              .slice(afterCommitCount)
              .some((n) => n.gitMetaChanged && n.branch === "feat/live"),
          { timeout: 5_000 },
        )
        .toBe(true);

      // 3. git stash -> updates .git/refs/stash and .git/index.
      writeFileSync(join(repo, "README.md"), "# dirty before stash\n");
      await sleep(120);
      const beforeStashCount = notices.length;
      runGit(repo, ["stash", "push", "-m", "wip"]);

      await expect
        .poll(
          () => notices.slice(beforeStashCount).some((n) => n.gitMetaChanged && n.changesChanged),
          { timeout: 5_000 },
        )
        .toBe(true);
    } finally {
      sub.unsubscribe();
    }
  });

  test("ignores node_modules-scale ignored directories with zero pushed events and low CPU overhead", async () => {
    const repo = makeTempDir("sigo-watch-ignored-");
    initRepo(repo);

    // Pre-create ignored `node_modules` directory before opening/watching root.
    const nodeModules = join(repo, "node_modules");
    mkdirSync(join(nodeModules, "pkg-seed"), { recursive: true });
    writeFileSync(join(nodeModules, "pkg-seed", "index.js"), "module.exports = 0;\n");

    const reader = createFilesReader({
      source: createLocalWorktreeSource(),
      resolveTerminal: async () => ({ cwd: repo, isRemoteMachine: false }),
    });
    const info = await reader.openRoot(
      { environmentId: "env-1", coreId: "core-1", address: "t1" },
      new AbortController().signal,
    );
    const managed = reader.getRoot(info.handle);
    if (!managed) throw new Error("Expected managed root.");

    const watcher = trackWatcher(createLocalFilesWatcher({ coalesceMs: 30 }));
    const notices: FilesWatchNotification[] = [];
    const sub = await watcher.watch(
      managed,
      (notice) => notices.push(notice),
      new AbortController().signal,
    );
    try {
      await sleep(200);
      notices.length = 0;

      // Write 600 files across 30 nested packages inside ignored `node_modules/`.
      const cpuBefore = process.cpuUsage();
      for (let pkg = 0; pkg < 30; pkg += 1) {
        const pkgDir = join(nodeModules, `pkg-${pkg}`, "dist");
        mkdirSync(pkgDir, { recursive: true });
        for (let file = 0; file < 20; file += 1) {
          writeFileSync(
            join(pkgDir, `chunk-${file}.js`),
            `export const n = ${pkg * 100 + file};\n`,
          );
        }
      }

      // Wait several coalescing intervals to confirm zero events leak from `node_modules`.
      await sleep(450);
      const cpuAfter = process.cpuUsage(cpuBefore);
      const totalCpuMs = (cpuAfter.user + cpuAfter.system) / 1_000;

      expect(notices).toHaveLength(0);
      // Sanity check that watching ignored writes does not peg CPU (includes our own synchronous fs writes).
      expect(totalCpuMs).toBeLessThan(3_000);

      // Confirm tracked worktree writes still deliver immediately afterward.
      writeFileSync(join(repo, "after-stress.txt"), "still alive\n");
      await expect
        .poll(() => notices.some((n) => n.files.some((f) => f.path === "after-stress.txt")), {
          timeout: 5_000,
        })
        .toBe(true);
    } finally {
      sub.unsubscribe();
    }
  });
});

describe("FilesChannelSession watch operation", () => {
  test("pushes watch.ok and watch.event frames, and releases watcher immediately on cancel or session end", async () => {
    const repo = makeTempDir("sigo-watch-sess-");
    initRepo(repo);

    const reader = createFilesReader({
      source: createLocalWorktreeSource(),
      resolveTerminal: async () => ({ cwd: repo, isRemoteMachine: false }),
    });
    const watcher = trackWatcher(createLocalFilesWatcher({ coalesceMs: 30 }));
    const frames: FilesResponseHeader[] = [];
    const session = createFilesChannelSession({
      reader,
      watcher,
      transport: {
        send(bytes) {
          frames.push(decodeFilesFrame(bytes, "down").header);
          return 0;
        },
        drained: async () => undefined,
        close: () => undefined,
      },
    });
    session.start();

    // Open root first.
    session.receive(
      encodeFilesFrame({
        id: 1,
        op: "root.open",
        reference: { environmentId: "env-1", coreId: "core-1", address: "t1" },
      }),
    );
    await expect.poll(() => frames.some((f) => f.op === "root.open.ok")).toBe(true);
    const openReply = frames.find((f) => f.op === "root.open.ok");
    if (!openReply || openReply.op !== "root.open.ok") throw new Error("Missing root.open.ok");

    // Unknown root fails with root_not_found without breaking channel.
    session.receive(encodeFilesFrame({ id: 2, op: "watch", root: "missing-root" }));
    await expect
      .poll(() => frames.some((f) => f.op === "error" && f.id === 2 && f.code === "root_not_found"))
      .toBe(true);

    // Subscribe to the opened root.
    session.receive(encodeFilesFrame({ id: 3, op: "watch", root: openReply.root.handle }));
    await expect
      .poll(() => frames.some((f) => f.op === "watch.ok" && f.id === 3), { timeout: 5_000 })
      .toBe(true);
    expect(watcher.activeRootCount()).toBe(1);

    await sleep(150);
    writeFileSync(join(repo, "session-live.txt"), "pushed over channel\n");

    await expect
      .poll(
        () =>
          frames.some(
            (f) =>
              f.op === "watch.event" &&
              f.id === 3 &&
              f.dirs.includes("") &&
              f.files.some((file) => file.path === "session-live.txt"),
          ),
        { timeout: 5_000 },
      )
      .toBe(true);

    // Cancel watch releases watcher ref-count immediately.
    session.receive(encodeFilesFrame({ id: 0, op: "cancel", targetId: 3 }));
    expect(watcher.activeRootCount()).toBe(0);

    // Re-subscribe and verify session.end("access_revoked") releases watcher immediately.
    session.receive(encodeFilesFrame({ id: 4, op: "watch", root: openReply.root.handle }));
    await expect
      .poll(() => frames.some((f) => f.op === "watch.ok" && f.id === 4), { timeout: 5_000 })
      .toBe(true);
    expect(watcher.activeRootCount()).toBe(1);

    session.end("access_revoked");
    expect(watcher.activeRootCount()).toBe(0);
    expect(frames.some((f) => f.op === "end" && f.reason === "access_revoked")).toBe(true);
  });
});
