import { describe, expect, test } from "vitest";

import {
  buildChangedOnlyTree,
  buildChangesIndex,
  createFilesChannelClient,
  createFilesTreeModel,
  dirContainsChanges,
  formatFilesChangesSummary,
  summarizeFilesChanges,
  type FilesClientTransportEvents,
} from "./client.ts";
import {
  decodeFilesFrame,
  encodeFilesFrame,
  FILES_CHANNEL_VERSION,
  MAX_FILES_FRAME_BYTES,
  type FilesChangeEntry,
  type FilesChangesSnapshot,
  type FilesRequestHeader,
  type FilesRootInfo,
} from "./contract.ts";

const ROOT_A: FilesRootInfo = {
  handle: "root-a",
  name: "sigo-13",
  kind: "git",
  branch: "feat/sigo-13",
  isRemoteMachine: false,
  revision: 1,
};

const DESK_FILES_CHANGES: readonly FilesChangeEntry[] = [
  { path: "apps/web/src/features/workbench/pane-drop.ts", status: "added", added: 20, removed: 0 },
  {
    path: "apps/web/src/features/workbench/workspace-layout.tsx",
    status: "modified",
    added: 12,
    removed: 4,
  },
  { path: "apps/web/src/ui/pane-frame.tsx", status: "modified", added: 10, removed: 2 },
  { path: "apps/web/src/ui/pane-legacy.tsx", status: "deleted", added: 0, removed: 6 },
  { path: "package.json", status: "modified", added: 4, removed: 0 },
];

function createFakeTransport() {
  const sent: FilesRequestHeader[] = [];
  let events: FilesClientTransportEvents | undefined;
  let closed = false;
  let connections = 0;

  return {
    sent,
    get connections() {
      return connections;
    },
    factory(nextEvents: FilesClientTransportEvents) {
      connections += 1;
      closed = false;
      events = nextEvents;
      queueMicrotask(() => {
        if (!closed) {
          nextEvents.open();
          nextEvents.message(
            encodeFilesFrame({
              id: 0,
              op: "hello",
              version: FILES_CHANNEL_VERSION,
              maxFrameBytes: MAX_FILES_FRAME_BYTES,
              maxConcurrentOps: 4,
            }),
          );
        }
      });
      return {
        send(bytes: Uint8Array<ArrayBuffer>) {
          sent.push(decodeFilesFrame(bytes, "up").header);
        },
        close() {
          if (closed) return;
          closed = true;
          events?.close();
        },
      };
    },
    push(header: Parameters<typeof encodeFilesFrame>[0]) {
      events?.message(encodeFilesFrame(header));
    },
    drop() {
      if (closed) return;
      closed = true;
      events?.close();
    },
  };
}

describe("Files working-tree changes projection (React-free client)", () => {
  test("indexes change entries and computes ancestor directory containsChanges lookup", () => {
    const index = buildChangesIndex(DESK_FILES_CHANGES);
    expect(index.byPath.get("package.json")?.status).toBe("modified");
    expect(index.byPath.get("apps/web/src/ui/pane-legacy.tsx")?.status).toBe("deleted");
    expect(index.byPath.get("README.md")).toBeUndefined();

    expect(dirContainsChanges(index, "apps")).toBe(true);
    expect(dirContainsChanges(index, "apps/web")).toBe(true);
    expect(dirContainsChanges(index, "apps/web/src")).toBe(true);
    expect(dirContainsChanges(index, "apps/web/src/features/workbench")).toBe(true);
    expect(dirContainsChanges(index, "apps/web/src/ui")).toBe(true);
    expect(dirContainsChanges(index, "docs")).toBe(false);
    expect(dirContainsChanges(index, "apps/desktop")).toBe(false);
  });

  test("summarizes and formats working-tree changes matching DeskFiles copy", () => {
    const summary = summarizeFilesChanges([
      ...DESK_FILES_CHANGES,
      { path: "assets/logo.png", status: "added", binary: true, added: null, removed: null },
    ]);
    expect(summary).toEqual({ fileCount: 6, added: 46, removed: 12 });
    expect(formatFilesChangesSummary(summary)).toEqual({
      text: "6 files · relative to HEAD",
      added: "+46",
      removed: "\u221212",
    });

    expect(formatFilesChangesSummary({ fileCount: 1, added: 3, removed: 0 })).toEqual({
      text: "1 file · relative to HEAD",
      added: "+3",
      removed: "\u22120",
    });
    expect(formatFilesChangesSummary({ fileCount: 0, added: 0, removed: 0 })).toEqual({
      text: "0 files · relative to HEAD",
      added: "+0",
      removed: "\u22120",
    });
  });

  test("builds compacted hierarchical changed-only tree directly from the change set (matching DeskFiles files=changed)", () => {
    const tree = buildChangedOnlyTree(DESK_FILES_CHANGES);
    expect(tree).toEqual([
      {
        kind: "dir",
        name: "apps/web/src",
        path: "apps/web/src",
        chain: ["apps", "web", "src"],
        children: [
          {
            kind: "dir",
            name: "features/workbench",
            path: "apps/web/src/features/workbench",
            chain: ["features", "workbench"],
            children: [
              {
                kind: "file",
                name: "pane-drop.ts",
                path: "apps/web/src/features/workbench/pane-drop.ts",
                change: DESK_FILES_CHANGES[0],
              },
              {
                kind: "file",
                name: "workspace-layout.tsx",
                path: "apps/web/src/features/workbench/workspace-layout.tsx",
                change: DESK_FILES_CHANGES[1],
              },
            ],
          },
          {
            kind: "dir",
            name: "ui",
            path: "apps/web/src/ui",
            children: [
              {
                kind: "file",
                name: "pane-frame.tsx",
                path: "apps/web/src/ui/pane-frame.tsx",
                change: DESK_FILES_CHANGES[2],
              },
              {
                kind: "file",
                name: "pane-legacy.tsx",
                path: "apps/web/src/ui/pane-legacy.tsx",
                change: DESK_FILES_CHANGES[3],
              },
            ],
          },
        ],
      },
      {
        kind: "file",
        name: "package.json",
        path: "package.json",
        change: DESK_FILES_CHANGES[4],
      },
    ]);
  });

  test("FilesTreeModel builds changed-only tree without listing any directories and merges deleted files into full tree", () => {
    const model = createFilesTreeModel();
    model.setFocusedRoot("local:root-a", ROOT_A);

    const snapshot: FilesChangesSnapshot = {
      root: "root-a",
      isGitRepo: true,
      entries: DESK_FILES_CHANGES,
      summary: { fileCount: 5, added: 46, removed: 12 },
      unavailable: false,
    };
    model.setRootChanges("local:root-a", snapshot);

    // Toggle changed-only BEFORE any setDirLoaded call: must produce full hierarchy with zero skeletons!
    expect(model.toggleChangedOnly()).toBe(true);
    const changedSnap = model.getSnapshot();
    expect(changedSnap.changedOnly).toBe(true);
    expect(changedSnap.changes).toEqual(snapshot);
    expect(changedSnap.rows.every((r) => r.kind === "entry")).toBe(true);
    expect(
      changedSnap.rows.map((r) =>
        r.kind === "entry"
          ? {
              level: r.level,
              name: r.entry.name,
              kind: r.entry.kind,
              expanded: r.expanded,
              changeStatus: r.changeStatus,
              containsChanges: r.containsChanges,
            }
          : null,
      ),
    ).toEqual([
      {
        level: 1,
        name: "apps/web/src",
        kind: "dir",
        expanded: true,
        changeStatus: undefined,
        containsChanges: true,
      },
      {
        level: 2,
        name: "features/workbench",
        kind: "dir",
        expanded: true,
        changeStatus: undefined,
        containsChanges: true,
      },
      {
        level: 3,
        name: "pane-drop.ts",
        kind: "file",
        expanded: false,
        changeStatus: "added",
        containsChanges: undefined,
      },
      {
        level: 3,
        name: "workspace-layout.tsx",
        kind: "file",
        expanded: false,
        changeStatus: "modified",
        containsChanges: undefined,
      },
      {
        level: 2,
        name: "ui",
        kind: "dir",
        expanded: true,
        changeStatus: undefined,
        containsChanges: true,
      },
      {
        level: 3,
        name: "pane-frame.tsx",
        kind: "file",
        expanded: false,
        changeStatus: "modified",
        containsChanges: undefined,
      },
      {
        level: 3,
        name: "pane-legacy.tsx",
        kind: "file",
        expanded: false,
        changeStatus: "deleted",
        containsChanges: undefined,
      },
      {
        level: 1,
        name: "package.json",
        kind: "file",
        expanded: false,
        changeStatus: "modified",
        containsChanges: undefined,
      },
    ]);

    // Collapsing a folder in changed-only mode hides its children without touching normal expanded state.
    model.toggleExpanded("apps/web/src/ui");
    expect(
      model
        .getSnapshot()
        .rows.some((r) => r.kind === "entry" && r.entry.path === "apps/web/src/ui/pane-frame.tsx"),
    ).toBe(false);

    // Switch back to normal tree and load root + ui dir (without deleted file on disk):
    // deleted file `pane-legacy.tsx` must be synthesized with changeStatus: "deleted"!
    model.setChangedOnly(false);
    model.setDirLoaded(
      "local:root-a",
      "",
      [
        { name: "apps/web/src", path: "apps/web/src", kind: "dir", chain: ["apps", "web", "src"] },
        { name: "docs", path: "docs", kind: "dir" },
        { name: "package.json", path: "package.json", kind: "file" },
      ],
      false,
    );
    model.setDirLoaded(
      "local:root-a",
      "apps/web/src",
      [{ name: "ui", path: "apps/web/src/ui", kind: "dir" }],
      false,
    );
    model.setDirLoaded(
      "local:root-a",
      "apps/web/src/ui",
      [
        { name: "pane-frame.tsx", path: "apps/web/src/ui/pane-frame.tsx", kind: "file" },
        { name: "sidebar.tsx", path: "apps/web/src/ui/sidebar.tsx", kind: "file" },
      ],
      false,
    );
    model.setExpanded("apps/web/src", true);
    model.setExpanded("apps/web/src/ui", true);

    const fullRows = model
      .getSnapshot()
      .rows.filter((r): r is Extract<typeof r, { kind: "entry" }> => r.kind === "entry");

    expect(fullRows.find((r) => r.entry.path === "apps/web/src")?.containsChanges).toBe(true);
    expect(fullRows.find((r) => r.entry.path === "docs")?.containsChanges).toBeUndefined();
    expect(fullRows.find((r) => r.entry.path === "package.json")?.changeStatus).toBe("modified");
    expect(fullRows.find((r) => r.entry.path === "apps/web/src/ui/pane-legacy.tsx")).toMatchObject({
      level: 3,
      changeStatus: "deleted",
      entry: { name: "pane-legacy.tsx", path: "apps/web/src/ui/pane-legacy.tsx", kind: "file" },
    });
  });

  test("FilesChannelClient.watchChanges subscribes, delivers snapshots, re-subscribes on reconnect, and cancels on unsubscribe", async () => {
    const fake = createFakeTransport();
    const client = createFilesChannelClient({
      connect: fake.factory,
      reconnectBaseDelayMs: 10,
      reconnectMaxDelayMs: 20,
    });

    const received: FilesChangesSnapshot[] = [];
    const subPromise = client.watchChanges("root-a", (snap) => received.push(snap));

    await expect.poll(() => fake.sent.some((m) => m.op === "changes.watch")).toBe(true);
    const req = fake.sent.find((m) => m.op === "changes.watch");
    if (!req || req.op !== "changes.watch") throw new Error("Expected changes.watch");

    fake.push({ id: req.id, op: "changes.watch.ok", root: "root-a" });
    const stop = await subPromise;

    const snap1: FilesChangesSnapshot = {
      root: "root-a",
      isGitRepo: true,
      entries: [{ path: "README.md", status: "modified", added: 1, removed: 0 }],
      summary: { fileCount: 1, added: 1, removed: 0 },
      unavailable: false,
    };
    fake.push({ id: req.id, op: "changes.event", root: "root-a", seq: 1, snapshot: snap1 });
    expect(received).toEqual([snap1]);

    // Drop transport -> client reconnects and re-subscribes with a fresh wire id.
    fake.drop();
    await expect.poll(() => fake.sent.filter((m) => m.op === "changes.watch").length).toBe(2);
    const req2 = fake.sent.filter((m) => m.op === "changes.watch")[1];
    if (!req2 || req2.op !== "changes.watch") throw new Error("Expected second changes.watch");
    expect(req2.id).not.toBe(req.id);

    fake.push({ id: req2.id, op: "changes.watch.ok", root: "root-a" });
    fake.push({
      id: req2.id,
      op: "changes.event",
      root: "root-a",
      seq: 1,
      snapshot: { ...snap1, unavailable: true, unavailableReason: "timeout" },
    });
    expect(received).toHaveLength(2);
    expect(received[1]?.unavailable).toBe(true);

    // Unsubscribe sends cancel frame.
    stop();
    expect(fake.sent.at(-1)).toEqual({ id: 0, op: "cancel", targetId: req2.id });
    client.dispose();
  });
});
