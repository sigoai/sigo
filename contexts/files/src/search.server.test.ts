import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createReadOnlyGitRunner,
  type ReadOnlyGitResult,
  type ReadOnlyGitRunner,
} from "@sigo/environment/server";
import { afterEach, describe, expect, test, vi } from "vitest";

import {
  decodeFilesFrame,
  encodeFilesFrame,
  FILES_SEARCH_MAX_RESULTS,
  type FilesResponseHeader,
  type FilesSearchEntry,
} from "./contract.ts";
import {
  createFilesChannelSession,
  createFilesPathIndex,
  createFilesReader,
  createLocalFilesWatcher,
  createLocalWorktreeSource,
  type FilesWatchListener,
  type FilesWatcher,
  type ManagedFilesRoot,
} from "./server.ts";

const tempDirs: string[] = [];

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
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@sigo.local",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@sigo.local",
    },
  });
}

function makeManagedRoot(rootPath: string, kind: "git" | "directory"): ManagedFilesRoot {
  return {
    info: {
      handle: "root-1",
      name: "repo",
      kind,
      branch: kind === "git" ? "main" : null,
      isRemoteMachine: false,
      revision: 1,
    },
    resolved: {
      rootPath,
      name: "repo",
      kind,
      branch: kind === "git" ? "main" : null,
      isRemoteMachine: false,
    },
  };
}

function createFakeWatcher() {
  const eventListeners = new Set<FilesWatchListener>();
  const releaseListeners = new Set<(rootPath: string) => void>();
  const watchedCounts = new Map<string, number>();

  const watcher: FilesWatcher = {
    async watch(root, _listener, _signal) {
      const rp = root.resolved.rootPath;
      watchedCounts.set(rp, (watchedCounts.get(rp) ?? 0) + 1);
      return {
        unsubscribe() {
          const next = (watchedCounts.get(rp) ?? 1) - 1;
          if (next <= 0) {
            watchedCounts.delete(rp);
            for (const fn of releaseListeners) fn(rp);
          } else {
            watchedCounts.set(rp, next);
          }
        },
      };
    },
    onEvent(listener) {
      eventListeners.add(listener);
      return () => {
        eventListeners.delete(listener);
      };
    },
    onRootReleased(listener) {
      releaseListeners.add(listener);
      return () => {
        releaseListeners.delete(listener);
      };
    },
    activeRootCount() {
      return watchedCounts.size;
    },
    listenerCount(rootPath) {
      return watchedCounts.get(rootPath) ?? 0;
    },
    async closeAll() {
      const roots = [...watchedCounts.keys()];
      watchedCounts.clear();
      for (const rp of roots) {
        for (const fn of releaseListeners) fn(rp);
      }
    },
  };

  return {
    watcher,
    setWatched(rootPath: string, count: number) {
      if (count <= 0) {
        watchedCounts.delete(rootPath);
        for (const fn of releaseListeners) fn(rootPath);
      } else {
        watchedCounts.set(rootPath, count);
      }
    },
    emitEvent(
      rootPath: string,
      files: readonly { path: string; kind: "create" | "update" | "delete" }[],
      gitMetaChanged = false,
    ) {
      for (const fn of eventListeners) {
        fn({
          rootHandle: "root-1",
          rootPath,
          seq: 1,
          dirs: [""],
          files,
          gitMetaChanged,
          changesChanged: true,
        });
      }
    },
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("FilesPathIndex server search", () => {
  test("indexes a Git repo via ls-files, caches while watched, invalidates on watcher events, and evicts when unwatched", async () => {
    const repoDir = makeTempDir("sigo-search-git-");
    runGit(repoDir, ["init", "-b", "main"]);
    writeFileSync(join(repoDir, ".gitignore"), "ignored-dir/\n*.log\n");
    mkdirSync(join(repoDir, "apps", "web", "src", "ui"), { recursive: true });
    writeFileSync(join(repoDir, "apps", "web", "src", "ui", "pane-frame.tsx"), "export {};\n");
    mkdirSync(join(repoDir, "docs", "design"), { recursive: true });
    writeFileSync(join(repoDir, "docs", "design", "PaneCard.dc.html"), "<div />\n");
    runGit(repoDir, ["add", "-A"]);
    runGit(repoDir, ["commit", "-m", "init"]);

    // Untracked non-ignored file + ignored file.
    mkdirSync(join(repoDir, "ignored-dir"), { recursive: true });
    writeFileSync(join(repoDir, "ignored-dir", "pane-ignored.ts"), "ignored\n");
    writeFileSync(join(repoDir, "pane-untracked.ts"), "untracked\n");

    const baseGit = createReadOnlyGitRunner();
    let lsFilesCalls = 0;
    const spyingGit: ReadOnlyGitRunner = {
      async run(args, cwd, opts): Promise<ReadOnlyGitResult> {
        if (args.includes("ls-files")) lsFilesCalls += 1;
        return baseGit.run(args, cwd, opts);
      },
    };

    const fakeWatcher = createFakeWatcher();
    fakeWatcher.setWatched(repoDir, 1);

    const pathIndex = createFilesPathIndex({
      watcher: fakeWatcher.watcher,
      gitRunner: spyingGit,
    });
    const managed = makeManagedRoot(repoDir, "git");

    try {
      const collectSearch = async (query: string) => {
        const entries: FilesSearchEntry[] = [];
        const ancestors: string[] = [];
        let totalMatches = 0;
        let truncated = false;
        for await (const chunk of pathIndex.search(
          managed,
          query,
          {},
          new AbortController().signal,
        )) {
          entries.push(...chunk.entries);
          ancestors.push(...chunk.ancestors);
          totalMatches = chunk.totalMatches;
          truncated = chunk.truncated;
        }
        return { entries, ancestors, totalMatches, truncated };
      };

      const first = await collectSearch("pane");
      expect(lsFilesCalls).toBe(1);
      expect(pathIndex.indexedRootCount()).toBe(1);
      expect(first.truncated).toBe(false);
      expect(first.totalMatches).toBe(3);
      expect(first.entries.map((e) => e.path).sort()).toEqual([
        "apps/web/src/ui/pane-frame.tsx",
        "docs/design/PaneCard.dc.html",
        "pane-untracked.ts",
      ]);
      // Ignored file must NOT appear.
      expect(first.entries.some((e) => e.path.includes("ignored-dir"))).toBe(false);
      // Ancestors include parent folders of matches.
      expect(first.ancestors).toContain("apps/web/src/ui");
      expect(first.ancestors).toContain("docs/design");
      // Highlight spans point directly at "pane" / "Pane".
      const card = first.entries.find((e) => e.path === "docs/design/PaneCard.dc.html");
      expect(card?.matches).toEqual([[12, 16]]);

      // Second query hits the warm in-memory cache with zero extra git calls.
      const second = await collectSearch("card");
      expect(lsFilesCalls).toBe(1);
      expect(second.entries.map((e) => e.path)).toEqual(["docs/design/PaneCard.dc.html"]);

      // Create a new file and deliver watcher event -> index invalidates and next search sees it.
      writeFileSync(join(repoDir, "docs", "design", "pane-new.ts"), "new\n");
      fakeWatcher.emitEvent(repoDir, [{ path: "docs/design/pane-new.ts", kind: "create" }]);
      expect(pathIndex.hasCachedIndex(repoDir)).toBe(false);

      const third = await collectSearch("pane-new");
      expect(lsFilesCalls).toBe(2);
      expect(third.entries.map((e) => e.path)).toEqual(["docs/design/pane-new.ts"]);

      // Delete the file and deliver watcher event -> index invalidates and search omits it.
      rmSync(join(repoDir, "docs", "design", "pane-new.ts"));
      fakeWatcher.emitEvent(repoDir, [{ path: "docs/design/pane-new.ts", kind: "delete" }]);
      const fourth = await collectSearch("pane-new");
      expect(lsFilesCalls).toBe(3);
      expect(fourth.entries).toEqual([]);

      // Unwatching the root evicts its cached index immediately.
      fakeWatcher.setWatched(repoDir, 0);
      expect(pathIndex.indexedRootCount()).toBe(0);
      expect(pathIndex.hasCachedIndex(repoDir)).toBe(false);
    } finally {
      pathIndex.dispose();
    }
  });

  test("walks non-repository directories with file count and depth bounds and skips symlinked dirs", async () => {
    const plainDir = makeTempDir("sigo-search-plain-");
    const outsideDir = makeTempDir("sigo-search-outside-");
    writeFileSync(join(outsideDir, "secret-match.txt"), "secret\n");

    mkdirSync(join(plainDir, "alpha", "beta"), { recursive: true });
    writeFileSync(join(plainDir, "alpha", "match-1.txt"), "1\n");
    writeFileSync(join(plainDir, "alpha", "beta", "match-2.txt"), "2\n");
    mkdirSync(join(plainDir, "deep", "d2", "d3", "d4"), { recursive: true });
    writeFileSync(join(plainDir, "deep", "d2", "d3", "d4", "match-too-deep.txt"), "deep\n");
    symlinkSync(outsideDir, join(plainDir, "escape-link"));

    const pathIndex = createFilesPathIndex({
      nonRepoMaxDepth: 3,
      nonRepoMaxFiles: 100,
    });
    const managed = makeManagedRoot(plainDir, "directory");

    try {
      const found: string[] = [];
      for await (const chunk of pathIndex.search(
        managed,
        "match",
        {},
        new AbortController().signal,
      )) {
        for (const entry of chunk.entries) found.push(entry.path);
      }
      expect(found.sort()).toEqual(["alpha/beta/match-2.txt", "alpha/match-1.txt"]);
      // Depth-exceeding file and symlinked external dir are excluded.
      expect(found.some((p) => p.includes("match-too-deep"))).toBe(false);
      expect(found.some((p) => p.includes("secret-match"))).toBe(false);
    } finally {
      pathIndex.dispose();
    }
  });

  test("caps results at 2,000, reports totalMatches + truncated, and streams in multiple chunks", async () => {
    const plainDir = makeTempDir("sigo-search-cap-");
    for (let d = 0; d < 25; d += 1) {
      const sub = join(plainDir, `dir-${String(d).padStart(2, "0")}`);
      mkdirSync(sub, { recursive: true });
      for (let f = 0; f < 100; f += 1) {
        writeFileSync(join(sub, `item-${String(f).padStart(3, "0")}.ts`), "");
      }
    }

    const pathIndex = createFilesPathIndex({ chunkSize: 200 });
    const managed = makeManagedRoot(plainDir, "directory");
    try {
      const chunks: number[] = [];
      const paths: string[] = [];
      let totalMatches = 0;
      let truncated = false;
      for await (const chunk of pathIndex.search(
        managed,
        "item-",
        {},
        new AbortController().signal,
      )) {
        chunks.push(chunk.entries.length);
        for (const entry of chunk.entries) paths.push(entry.path);
        totalMatches = chunk.totalMatches;
        truncated = chunk.truncated;
      }
      expect(paths).toHaveLength(FILES_SEARCH_MAX_RESULTS);
      expect(totalMatches).toBe(2_500);
      expect(truncated).toBe(true);
      expect(chunks.length).toBeGreaterThanOrEqual(10);
    } finally {
      pathIndex.dispose();
    }
  });

  test("supports search streaming and cancellation over FilesChannelSession", async () => {
    const repoDir = makeTempDir("sigo-search-sess-");
    runGit(repoDir, ["init", "-b", "main"]);
    mkdirSync(join(repoDir, "src"), { recursive: true });
    writeFileSync(join(repoDir, "src", "needle.ts"), "export const x = 1;\n");
    runGit(repoDir, ["add", "-A"]);
    runGit(repoDir, ["commit", "-m", "init"]);

    const watcher = createLocalFilesWatcher();
    const pathIndex = createFilesPathIndex({ watcher });
    const reader = createFilesReader({
      source: createLocalWorktreeSource(),
      resolveTerminal: async () => ({ cwd: repoDir, isRemoteMachine: false }),
    });

    const frames: FilesResponseHeader[] = [];
    const session = createFilesChannelSession({
      reader,
      watcher,
      pathIndex,
      transport: {
        send(bytes) {
          frames.push(decodeFilesFrame(bytes, "down").header);
          return 0;
        },
        drained: async () => undefined,
        close() {},
      },
    });

    try {
      session.start();
      session.receive(
        encodeFilesFrame({
          id: 1,
          op: "root.open",
          reference: { environmentId: "env-1", coreId: "core-1", terminalId: "term-1" },
        }),
      );
      await vi.waitFor(
        () => {
          expect(frames.some((f) => f.op === "root.open.ok")).toBe(true);
        },
        { timeout: 5_000 },
      );
      const opened = frames.find((f) => f.op === "root.open.ok");
      if (!opened || opened.op !== "root.open.ok") throw new Error("Expected root.open.ok");

      session.receive(
        encodeFilesFrame({
          id: 2,
          op: "search",
          root: opened.root.handle,
          query: "needle",
        }),
      );
      await vi.waitFor(
        () => {
          expect(frames.some((f) => f.op === "search.chunk" && f.id === 2)).toBe(true);
        },
        { timeout: 5_000 },
      );
      const chunk = frames.find((f) => f.op === "search.chunk" && f.id === 2);
      if (!chunk || chunk.op !== "search.chunk") throw new Error("Expected search.chunk");
      expect(chunk.done).toBe(true);
      expect(chunk.totalMatches).toBe(1);
      expect(chunk.entries.map((e) => e.path)).toEqual(["src/needle.ts"]);
      expect(chunk.ancestors).toEqual(["src"]);
    } finally {
      session.close();
      pathIndex.dispose();
      await watcher.closeAll();
    }
  });

  test("cancels an in-flight search cleanly via cancel frame without emitting stale results", async () => {
    const repoDir = makeTempDir("sigo-search-cancel-");
    runGit(repoDir, ["init", "-b", "main"]);
    writeFileSync(join(repoDir, "a.ts"), "export const a = 1;\n");
    runGit(repoDir, ["add", "-A"]);
    runGit(repoDir, ["commit", "-m", "init"]);

    const baseGit = createReadOnlyGitRunner();
    let aborted = false;
    let lsFilesStarted!: () => void;
    const lsFilesStartedPromise = new Promise<void>((resolve) => {
      lsFilesStarted = resolve;
    });
    const slowGit: ReadOnlyGitRunner = {
      async run(args, cwd, opts): Promise<ReadOnlyGitResult> {
        if (args.includes("ls-files")) {
          lsFilesStarted();
          return new Promise<ReadOnlyGitResult>((resolve) => {
            opts?.signal?.addEventListener(
              "abort",
              () => {
                aborted = true;
                resolve({ ok: false, reason: "aborted" });
              },
              { once: true },
            );
          });
        }
        return baseGit.run(args, cwd, opts);
      },
    };

    const pathIndex = createFilesPathIndex({ gitRunner: slowGit });
    const reader = createFilesReader({
      source: createLocalWorktreeSource({ gitRunner: baseGit }),
      resolveTerminal: async () => ({ cwd: repoDir, isRemoteMachine: false }),
    });
    const frames: FilesResponseHeader[] = [];
    const session = createFilesChannelSession({
      reader,
      pathIndex,
      transport: {
        send(bytes) {
          frames.push(decodeFilesFrame(bytes, "down").header);
          return 0;
        },
        drained: async () => undefined,
        close() {},
      },
    });

    try {
      session.start();
      session.receive(
        encodeFilesFrame({
          id: 1,
          op: "root.open",
          reference: { environmentId: "env-1", coreId: "core-1", terminalId: "term-1" },
        }),
      );
      await vi.waitFor(
        () => {
          expect(frames.some((f) => f.op === "root.open.ok")).toBe(true);
        },
        { timeout: 5_000 },
      );
      const opened = frames.find((f) => f.op === "root.open.ok");
      if (!opened || opened.op !== "root.open.ok") throw new Error("Expected root.open.ok");

      session.receive(
        encodeFilesFrame({ id: 2, op: "search", root: opened.root.handle, query: "a" }),
      );
      await lsFilesStartedPromise;
      session.receive(encodeFilesFrame({ id: 0, op: "cancel", targetId: 2 }));

      await vi.waitFor(() => {
        expect(aborted).toBe(true);
      });
      // Give any accidental chunk a tick to flush; none should be sent for cancelled request 2.
      await new Promise((r) => setTimeout(r, 30));
      expect(frames.some((f) => f.op === "search.chunk" && f.id === 2)).toBe(false);
    } finally {
      session.close();
      pathIndex.dispose();
    }
  });
});
