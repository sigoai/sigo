import { describe, expect, test } from "vitest";

import {
  buildFilesRootSnapshot,
  countFilesRootSnapshotRows,
  createFilesTreeModel,
  createMemoryFilesSnapshotCache,
  FILES_SNAPSHOT_MAX_ROOTS,
  FILES_SNAPSHOT_MAX_ROWS_PER_ROOT,
  FILES_SNAPSHOT_VERSION,
  formatFilesOfflineNoticeDetail,
  formatFilesSnapshotAge,
  parseFilesRootSnapshot,
  pruneFilesSnapshotsLru,
  type FilesRootSnapshot,
} from "./client.ts";
import type { FilesChangesSnapshot, FilesDirEntry, FilesRootInfo } from "./contract.ts";

function makeRoot(handle: string, name = "sigo"): FilesRootInfo {
  return {
    handle,
    name,
    kind: "git",
    branch: "feat/sigo-426",
    isRemoteMachine: false,
    revision: 1,
  };
}

function makeChanges(rootHandle: string): FilesChangesSnapshot {
  return {
    root: rootHandle,
    isGitRepo: true,
    entries: [
      { path: "README.md", status: "modified", added: 3, removed: 1 },
      { path: "src/added.ts", status: "added", added: 10, removed: 0 },
      { path: "src/deleted.ts", status: "deleted", added: 0, removed: 4 },
    ],
    summary: { fileCount: 3, added: 13, removed: 5 },
    unavailable: false,
  };
}

function collectObjectKeys(value: unknown, keys = new Set<string>()): ReadonlySet<string> {
  if (Array.isArray(value)) {
    for (const item of value) collectObjectKeys(item, keys);
  } else if (typeof value === "object" && value !== null) {
    for (const [k, v] of Object.entries(value)) {
      keys.add(k);
      collectObjectKeys(v, keys);
    }
  }
  return keys;
}

describe("FilesSnapshotCache & snapshot helpers (@sigo/files/client)", () => {
  test("buildFilesRootSnapshot persists only directory entries, Git marks, expansion, root metadata, and timestamps with zero file contents", () => {
    const dirtyEntry = {
      name: "README.md",
      path: "README.md",
      kind: "file" as const,
      ignored: false,
      size: 420,
      content: "SECRET FILE BODY",
      text: "should never persist",
      bytes: new Uint8Array([1, 2, 3]),
    } as unknown as FilesDirEntry;

    const ignoredDir: FilesDirEntry = {
      name: "node_modules",
      path: "node_modules",
      kind: "dir",
      ignored: true,
    };

    const compactedDir: FilesDirEntry = {
      name: "apps/web/src",
      path: "apps/web/src",
      kind: "dir",
      chain: ["apps", "web", "src"],
    };

    const snapshot = buildFilesRootSnapshot({
      rootKey: "env-1:root-1",
      environmentId: "env-1",
      terminalKey: "core-1:%1",
      root: makeRoot("root-1", "sigo-repo"),
      computerName: "Studio",
      isRemoteComputer: true,
      directories: [
        { path: "", entries: [compactedDir, ignoredDir, dirtyEntry], truncated: false },
        {
          path: "apps/web/src",
          entries: [{ name: "main.tsx", path: "apps/web/src/main.tsx", kind: "file" }],
          truncated: false,
        },
      ],
      expandedPaths: ["apps/web/src", "apps/web/src"],
      changes: makeChanges("root-1"),
      savedAt: 1_700_000_000_000,
    });

    expect(snapshot.version).toBe(FILES_SNAPSHOT_VERSION);
    expect(snapshot.rootKey).toBe("env-1:root-1");
    expect(snapshot.environmentId).toBe("env-1");
    expect(snapshot.terminalKey).toBe("core-1:%1");
    expect(snapshot.savedAt).toBe(1_700_000_000_000);
    expect(snapshot.accessedAt).toBe(1_700_000_000_000);
    expect(snapshot.expandedPaths).toEqual(["apps/web/src"]);
    expect(snapshot.changes?.entries).toHaveLength(3);

    const rootDir = snapshot.directories.find((d) => d.path === "");
    expect(rootDir?.entries).toEqual([
      { name: "apps/web/src", path: "apps/web/src", kind: "dir", chain: ["apps", "web", "src"] },
      { name: "node_modules", path: "node_modules", kind: "dir", ignored: true },
      { name: "README.md", path: "README.md", kind: "file" },
    ]);

    // Recursively assert ZERO file content or size fields exist anywhere in the serialized snapshot.
    const allKeys = collectObjectKeys(JSON.parse(JSON.stringify(snapshot)));
    for (const forbidden of [
      "content",
      "contents",
      "bytes",
      "text",
      "body",
      "lines",
      "data",
      "blob",
      "hunks",
      "diff",
      "size",
    ]) {
      expect(allKeys.has(forbidden)).toBe(false);
    }

    // parseFilesRootSnapshot round-trips clean snapshots and rejects records with injected content fields.
    expect(parseFilesRootSnapshot(JSON.parse(JSON.stringify(snapshot)))).toEqual(snapshot);
    expect(
      parseFilesRootSnapshot({
        ...JSON.parse(JSON.stringify(snapshot)),
        content: "injected",
      }),
    ).toBeNull();
    expect(
      parseFilesRootSnapshot({
        ...JSON.parse(JSON.stringify(snapshot)),
        directories: [
          {
            path: "",
            truncated: false,
            entries: [{ name: "a.ts", path: "a.ts", kind: "file", content: "leaked" }],
          },
        ],
      }),
    ).toBeNull();
  });

  test("enforces the 20,000-row cap per root in deterministic BFS directory order", () => {
    expect(FILES_SNAPSHOT_MAX_ROWS_PER_ROOT).toBe(20_000);

    const makeEntries = (prefix: string, count: number): FilesDirEntry[] =>
      Array.from({ length: count }, (_, i) => {
        const name = `f-${String(i).padStart(5, "0")}.ts`;
        return {
          name,
          path: prefix ? `${prefix}/${name}` : name,
          kind: "file" as const,
        };
      });

    const snapshot = buildFilesRootSnapshot({
      rootKey: "env-1:big",
      environmentId: "env-1",
      root: makeRoot("big", "monorepo"),
      isRemoteComputer: false,
      directories: [
        // Deep dir supplied first to prove BFS ordering prioritizes shallower dirs.
        { path: "a/b/c", entries: makeEntries("a/b/c", 5_000), truncated: false },
        { path: "", entries: makeEntries("", 12_000), truncated: false },
        { path: "a", entries: makeEntries("a", 10_000), truncated: false },
      ],
      expandedPaths: ["a", "a/b", "a/b/c"],
      changes: null,
      savedAt: 1000,
    });

    expect(countFilesRootSnapshotRows(snapshot)).toBe(20_000);
    expect(snapshot.directories.map((d) => d.path)).toEqual(["", "a"]);
    expect(snapshot.directories[0]?.entries).toHaveLength(12_000);
    expect(snapshot.directories[0]?.truncated).toBe(false);
    expect(snapshot.directories[1]?.entries).toHaveLength(8_000);
    expect(snapshot.directories[1]?.truncated).toBe(true);
  });

  test("enforces 20-root LRU eviction and refreshes recency on load", async () => {
    expect(FILES_SNAPSHOT_MAX_ROOTS).toBe(20);
    let clock = 1_000;
    const store = createMemoryFilesSnapshotCache({ now: () => ++clock });

    for (let i = 1; i <= 20; i += 1) {
      await store.save(
        buildFilesRootSnapshot({
          rootKey: `env-1:root-${i}`,
          environmentId: "env-1",
          root: makeRoot(`root-${i}`, `repo-${i}`),
          isRemoteComputer: false,
          directories: [
            { path: "", entries: [{ name: "a.ts", path: "a.ts", kind: "file" }], truncated: false },
          ],
          expandedPaths: [],
          changes: null,
          savedAt: clock,
        }),
      );
    }

    // Touch root-1 so it becomes the most recently accessed root before adding 3 more roots.
    const touched = await store.load("env-1:root-1");
    expect(touched?.root.name).toBe("repo-1");

    for (let i = 21; i <= 23; i += 1) {
      await store.save(
        buildFilesRootSnapshot({
          rootKey: `env-1:root-${i}`,
          environmentId: "env-1",
          root: makeRoot(`root-${i}`, `repo-${i}`),
          isRemoteComputer: false,
          directories: [
            { path: "", entries: [{ name: "a.ts", path: "a.ts", kind: "file" }], truncated: false },
          ],
          expandedPaths: [],
          changes: null,
          savedAt: clock,
        }),
      );
    }

    const remaining = await store.list();
    expect(remaining).toHaveLength(20);
    const keys = new Set(remaining.map((s) => s.rootKey));
    expect(keys.has("env-1:root-1")).toBe(true);
    expect(keys.has("env-1:root-2")).toBe(false);
    expect(keys.has("env-1:root-3")).toBe(false);
    expect(keys.has("env-1:root-4")).toBe(false);
    expect(keys.has("env-1:root-5")).toBe(true);
    expect(keys.has("env-1:root-23")).toBe(true);
  });

  test("pruneFilesSnapshotsLru returns evicted keys in deterministic LRU order", () => {
    const snapshots: FilesRootSnapshot[] = [1, 2, 3, 4].map((i) =>
      buildFilesRootSnapshot({
        rootKey: `env:r-${i}`,
        environmentId: "env",
        root: makeRoot(`r-${i}`),
        isRemoteComputer: false,
        directories: [{ path: "", entries: [], truncated: false }],
        expandedPaths: [],
        changes: null,
        savedAt: i * 100,
        accessedAt: i * 100,
      }),
    );

    const { kept, evictedKeys } = pruneFilesSnapshotsLru(snapshots, 2);
    expect(kept.map((s) => s.rootKey)).toEqual(["env:r-4", "env:r-3"]);
    expect(evictedKeys).toEqual(["env:r-2", "env:r-1"]);
  });

  test("clearEnvironment isolates by environmentId, clearAll removes all, and loadLatestForEnvironment prefers terminalKey", async () => {
    let clock = 10_000;
    const store = createMemoryFilesSnapshotCache({ now: () => ++clock });

    await store.save(
      buildFilesRootSnapshot({
        rootKey: "env-a:r1",
        environmentId: "env-a",
        terminalKey: "core-1:%1",
        root: makeRoot("r1", "alpha"),
        isRemoteComputer: false,
        directories: [{ path: "", entries: [], truncated: false }],
        expandedPaths: [],
        changes: null,
        savedAt: 100,
      }),
    );
    await store.save(
      buildFilesRootSnapshot({
        rootKey: "env-a:r2",
        environmentId: "env-a",
        terminalKey: "core-1:%2",
        root: makeRoot("r2", "beta"),
        isRemoteComputer: false,
        directories: [{ path: "", entries: [], truncated: false }],
        expandedPaths: [],
        changes: null,
        savedAt: 200,
      }),
    );
    await store.save(
      buildFilesRootSnapshot({
        rootKey: "env-b:r3",
        environmentId: "env-b",
        terminalKey: "core-2:%1",
        root: makeRoot("r3", "gamma"),
        isRemoteComputer: true,
        directories: [{ path: "", entries: [], truncated: false }],
        expandedPaths: [],
        changes: null,
        savedAt: 300,
      }),
    );

    const matchedTerm = await store.loadLatestForEnvironment("env-a", "core-1:%1");
    expect(matchedTerm?.root.name).toBe("alpha");

    const latestFallback = await store.loadLatestForEnvironment("env-a", "core-1:%999");
    expect(latestFallback?.root.name).toBe("beta");

    await store.clearEnvironment("env-a");
    expect(await store.loadLatestForEnvironment("env-a")).toBeNull();
    expect((await store.loadLatestForEnvironment("env-b"))?.root.name).toBe("gamma");

    await store.clearAll();
    expect(await store.list()).toHaveLength(0);
  });

  test("formatFilesSnapshotAge and formatFilesOfflineNoticeDetail match DeskFiles copy", () => {
    const now = 1_700_000_600_000;
    expect(formatFilesSnapshotAge(now - 10_000, now)).toBe("just now");
    expect(formatFilesSnapshotAge(now + 5_000, now)).toBe("just now");
    expect(formatFilesSnapshotAge(now - 4 * 60_000, now)).toBe("4 min ago");
    expect(formatFilesSnapshotAge(now - 2 * 3_600_000, now)).toBe("2 hr ago");
    expect(formatFilesSnapshotAge(now - 3 * 86_400_000, now)).toBe("3 d ago");

    expect(formatFilesOfflineNoticeDetail(now - 4 * 60_000, now)).toBe(
      "Showing files from 4 min ago. Files open again when the computer is back.",
    );
    expect(formatFilesOfflineNoticeDetail(null, now)).toBe(
      "No saved file list for this computer yet. Files open again when the computer is back.",
    );
  });

  test("FilesTreeModel exports, hydrates, migrates expansion across root handles, and handles offline unloaded dirs & clearEnvironment", () => {
    const liveModel = createFilesTreeModel();
    const root = makeRoot("handle-old", "sigo-13");
    liveModel.setFocusedRoot("env-1:handle-old", root, {
      computerName: "Studio",
      isRemoteComputer: true,
    });
    liveModel.setDirLoaded(
      "env-1:handle-old",
      "",
      [
        { name: "src", path: "src", kind: "dir" },
        { name: "README.md", path: "README.md", kind: "file" },
      ],
      false,
    );
    liveModel.setExpanded("src", true);
    liveModel.setDirLoaded(
      "env-1:handle-old",
      "src",
      [{ name: "added.ts", path: "src/added.ts", kind: "file" }],
      false,
    );
    liveModel.setRootChanges("env-1:handle-old", makeChanges("handle-old"));

    const exported = liveModel.exportRootSnapshot("env-1:handle-old", {
      environmentId: "env-1",
      terminalKey: "core-1:%1",
      now: 500_000,
    });
    expect(exported).not.toBeNull();
    if (!exported) throw new Error("Expected exported snapshot.");

    // Hydrate into a fresh model (simulating reload while offline).
    const offlineModel = createFilesTreeModel();
    offlineModel.setOffline(true);
    offlineModel.hydrateRootSnapshot(exported);

    const hydratedSnap = offlineModel.getSnapshot();
    expect(hydratedSnap.activeRoot?.name).toBe("sigo-13");
    expect(hydratedSnap.offline).toBe(true);
    expect(hydratedSnap.expandedPaths.has("src")).toBe(true);
    expect(hydratedSnap.rows.some((r) => r.kind === "entry" && r.entry.path === "README.md")).toBe(
      true,
    );
    expect(
      hydratedSnap.rows.some(
        (r) => r.kind === "entry" && r.entry.path === "src/added.ts" && r.changeStatus === "added",
      ),
    ).toBe(true);
    expect(
      hydratedSnap.rows.some(
        (r) =>
          r.kind === "entry" && r.entry.path === "src/deleted.ts" && r.changeStatus === "deleted",
      ),
    ).toBe(true);

    // Expanding an unloaded folder while offline produces a notice row instead of loading skeletons.
    offlineModel.setDirLoaded(
      "env-1:handle-old",
      "",
      [
        { name: "src", path: "src", kind: "dir" },
        { name: "docs", path: "docs", kind: "dir" },
        { name: "README.md", path: "README.md", kind: "file" },
      ],
      false,
    );
    offlineModel.setExpanded("docs", true);
    const withUnloaded = offlineModel.getSnapshot();
    expect(withUnloaded.rows.some((r) => r.kind === "skeleton")).toBe(false);
    expect(
      withUnloaded.rows.some(
        (r) => r.kind === "error" && r.parentPath === "docs" && /offline/i.test(r.message),
      ),
    ).toBe(true);

    // Reconnecting with a brand new Host daemon root handle migrates expanded paths without losing rows.
    offlineModel.setOffline(false);
    offlineModel.setFocusedRoot(
      "env-1:handle-new",
      makeRoot("handle-new", "sigo-13"),
      { computerName: "Studio", isRemoteComputer: true },
      { preserveFromRootKey: "env-1:handle-old" },
    );
    const migrated = offlineModel.getSnapshot();
    expect(migrated.activeRootKey).toBe("env-1:handle-new");
    expect(migrated.expandedPaths.has("src")).toBe(true);
    expect(migrated.rows.some((r) => r.kind === "entry" && r.entry.path === "README.md")).toBe(
      true,
    );

    // clearEnvironment removes all roots belonging to that environment.
    offlineModel.clearEnvironment("env-1");
    expect(offlineModel.getSnapshot().activeRoot).toBeNull();
    expect(offlineModel.getSnapshot().rows).toEqual([]);
  });
});
