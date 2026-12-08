import { describe, expect, test } from "vitest";

import {
  createFilesChannelClient,
  createFilesTreeModel,
  FilesClientError,
  filesReadQueryKey,
  type FilesClientTransportEvents,
} from "./client.ts";
import {
  decodeFilesFrame,
  encodeFilesFrame,
  FILES_CHANNEL_VERSION,
  MAX_FILES_FRAME_BYTES,
  type FilesDirEntry,
  type FilesRequestHeader,
  type FilesRootInfo,
} from "./contract.ts";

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
    get closed() {
      return closed;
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
              maxConcurrentOps: 2,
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
    push(header: Parameters<typeof encodeFilesFrame>[0], payload?: Uint8Array) {
      events?.message(encodeFilesFrame(header, payload));
    },
    drop() {
      if (closed) return;
      closed = true;
      events?.close();
    },
  };
}

const ROOT_A: FilesRootInfo = {
  handle: "root-a",
  name: "repo-a",
  kind: "git",
  branch: "main",
  isRemoteMachine: false,
  revision: 1,
};

const ROOT_B: FilesRootInfo = {
  handle: "root-b",
  name: "repo-b",
  kind: "git",
  branch: "feat/demo",
  isRemoteMachine: false,
  revision: 1,
};

function sentId(sent: readonly FilesRequestHeader[], index: number): number {
  const item = sent[index];
  if (!item) throw new Error(`Missing sent frame at index ${index}.`);
  return item.id;
}

describe("FilesChannelClient", () => {
  test("enforces maxConcurrentOps and dispatches queued requests in priority order (pane > peek > prefetch)", async () => {
    const fake = createFakeTransport();
    const client = createFilesChannelClient({
      connect: fake.factory,
      maxConcurrentOps: 2,
      reconnectBaseDelayMs: 10,
    });

    const p1 = client.listDir("r1", "a", { priority: "pane" });
    const p2 = client.listDir("r1", "b", { priority: "pane" });
    // These 3 queue while 2 ops are in flight (server negotiated maxConcurrentOps=2).
    const pPrefetch = client.listDir("r1", "low", { priority: "prefetch" });
    const pPeek = client.listDir("r1", "mid", { priority: "peek" });
    const pPane = client.listDir("r1", "high", { priority: "pane" });

    await expect.poll(() => fake.sent.length).toBe(2);
    expect(fake.sent.map((m) => (m.op === "dir.list" ? m.path : m.op))).toEqual(["a", "b"]);

    // Complete first two; next two dispatched must be "high" (pane) and "mid" (peek), before "low" (prefetch).
    fake.push({
      id: sentId(fake.sent, 0),
      op: "dir.list.ok",
      root: "r1",
      path: "a",
      entries: [],
      truncated: false,
    });
    fake.push({
      id: sentId(fake.sent, 1),
      op: "dir.list.ok",
      root: "r1",
      path: "b",
      entries: [],
      truncated: false,
    });

    await expect.poll(() => fake.sent.length).toBe(4);
    expect(fake.sent.slice(2).map((m) => (m.op === "dir.list" ? m.path : m.op))).toEqual([
      "high",
      "mid",
    ]);

    fake.push({
      id: sentId(fake.sent, 2),
      op: "dir.list.ok",
      root: "r1",
      path: "high",
      entries: [],
      truncated: false,
    });
    await expect.poll(() => fake.sent.length).toBe(5);
    expect(fake.sent[4]).toMatchObject({ op: "dir.list", path: "low" });

    fake.push({
      id: sentId(fake.sent, 3),
      op: "dir.list.ok",
      root: "r1",
      path: "mid",
      entries: [],
      truncated: false,
    });
    fake.push({
      id: sentId(fake.sent, 4),
      op: "dir.list.ok",
      root: "r1",
      path: "low",
      entries: [],
      truncated: false,
    });

    await expect(Promise.all([p1, p2, pPane, pPeek, pPrefetch])).resolves.toHaveLength(5);
    client.dispose();
  });

  test("cancels queued requests without sending and sends cancel frame for in-flight requests", async () => {
    const fake = createFakeTransport();
    const client = createFilesChannelClient({ connect: fake.factory, maxConcurrentOps: 1 });

    const ac1 = new AbortController();
    const ac2 = new AbortController();
    const p1 = client.listDir("r1", "first", { signal: ac1.signal });
    const p2 = client.listDir("r1", "queued", { signal: ac2.signal });

    await expect.poll(() => fake.sent.length).toBe(1);

    // Abort queued request before it ever hits the wire.
    ac2.abort();
    await expect(p2).rejects.toMatchObject({ code: "cancelled" });

    // Abort in-flight request -> sends cancel frame on wire.
    const firstId = sentId(fake.sent, 0);
    ac1.abort();
    await expect(p1).rejects.toMatchObject({ code: "cancelled" });
    expect(fake.sent).toContainEqual({ id: 0, op: "cancel", targetId: firstId });
    expect(fake.sent.some((m) => m.op === "dir.list" && m.path === "queued")).toBe(false);

    client.dispose();
  });

  test("maps server error frames to FilesClientError and reconnects after unexpected drop", async () => {
    const fake = createFakeTransport();
    const client = createFilesChannelClient({
      connect: fake.factory,
      reconnectBaseDelayMs: 10,
      reconnectMaxDelayMs: 20,
    });

    const errPromise = client.listDir("r1", "missing");
    await expect.poll(() => fake.sent.length).toBe(1);
    fake.push({ id: sentId(fake.sent, 0), op: "error", code: "not_found", message: "Missing" });
    await expect(errPromise).rejects.toBeInstanceOf(FilesClientError);
    await expect(errPromise).rejects.toMatchObject({ code: "not_found" });

    // Drop transport and ensure subsequent request triggers reconnect cleanly.
    fake.drop();
    const afterDrop = client.openRoot({ environmentId: "e1", coreId: "c1", address: "t1" });
    await expect.poll(() => fake.connections).toBeGreaterThanOrEqual(2);
    await expect.poll(() => fake.sent.length).toBe(2);
    fake.push({ id: sentId(fake.sent, 1), op: "root.open.ok", root: ROOT_A });
    await expect(afterDrop).resolves.toEqual(ROOT_A);

    client.dispose();
  });
});

describe("FilesTreeModel", () => {
  const rootEntries: FilesDirEntry[] = [
    { name: "apps/web", path: "apps/web", kind: "dir", chain: ["apps", "web"] },
    { name: "docs", path: "docs", kind: "dir" },
    { name: "AGENTS.md", path: "AGENTS.md", kind: "file" },
    { name: "README.md", path: "README.md", kind: "file" },
  ];
  const webEntries: FilesDirEntry[] = [
    { name: "src", path: "apps/web/src", kind: "dir" },
    { name: "index.tsx", path: "apps/web/index.tsx", kind: "file" },
  ];

  test("flattens visible rows, renders loading skeletons, and tracks merged folder chains", () => {
    const model = createFilesTreeModel();
    model.setFocusedRoot("local:root-a", ROOT_A);
    model.markDirLoading("local:root-a", "");

    // Root loading shows skeleton rows at level 1.
    const loadingSnap = model.getSnapshot();
    expect(loadingSnap.rows.length).toBe(3);
    expect(loadingSnap.rows.every((r) => r.kind === "skeleton" && r.level === 1)).toBe(true);

    model.setDirLoaded("local:root-a", "", rootEntries, false);
    const readySnap = model.getSnapshot();
    expect(
      readySnap.rows.map((r) => (r.kind === "entry" ? `${r.level}:${r.entry.name}` : r.kind)),
    ).toEqual(["1:apps/web", "1:docs", "1:AGENTS.md", "1:README.md"]);

    // Expanding apps/web while loading shows level-2 skeleton rows under it.
    model.setExpanded("apps/web", true);
    model.markDirLoading("local:root-a", "apps/web");
    const subLoading = model.getSnapshot();
    expect(
      subLoading.rows
        .slice(0, 4)
        .map((r) => (r.kind === "entry" ? r.entry.name : `${r.kind}:${r.level}`)),
    ).toEqual(["apps/web", "skeleton:2", "skeleton:2", "skeleton:2"]);

    // Loaded children appear indented at level 2.
    model.setDirLoaded("local:root-a", "apps/web", webEntries, false);
    const expandedSnap = model.getSnapshot();
    expect(
      expandedSnap.rows.map((r) => (r.kind === "entry" ? `${r.level}:${r.entry.name}` : r.kind)),
    ).toEqual(["1:apps/web", "2:src", "2:index.tsx", "1:docs", "1:AGENTS.md", "1:README.md"]);
  });

  test("preserves expansion, selection, and scroll anchor independently per root and supports pinning", () => {
    const model = createFilesTreeModel();
    model.setFocusedRoot("local:root-a", ROOT_A);
    model.setDirLoaded("local:root-a", "", rootEntries, false);
    model.setExpanded("apps/web", true);
    model.setDirLoaded("local:root-a", "apps/web", webEntries, false);
    model.select("apps/web/index.tsx");
    model.setScrollOffset(240);

    // Switch focus to root B on another computer.
    model.setFocusedRoot("remote:root-b", ROOT_B, {
      computerName: "studio-mac",
      isRemoteComputer: true,
    });
    model.setDirLoaded(
      "remote:root-b",
      "",
      [{ name: "Cargo.toml", path: "Cargo.toml", kind: "file" }],
      false,
    );
    model.select("Cargo.toml");
    model.setScrollOffset(60);

    expect(model.getSnapshot().activeRootKey).toBe("remote:root-b");
    expect(model.getSnapshot().computerName).toBe("studio-mac");
    expect(model.getSnapshot().isRemoteComputer).toBe(true);
    expect(model.getSnapshot().selectedPath).toBe("Cargo.toml");
    expect(model.getSnapshot().scrollOffset).toBe(60);

    // Pin root B -> focusing root A does NOT switch active root.
    model.togglePin();
    expect(model.getSnapshot().pinned).toBe(true);
    model.setFocusedRoot("local:root-a", ROOT_A);
    expect(model.getSnapshot().activeRootKey).toBe("remote:root-b");

    // Unpinning snaps back to root A with its exact prior expansion, selection, and scroll anchor intact.
    model.togglePin();
    const restoredA = model.getSnapshot();
    expect(restoredA.pinned).toBe(false);
    expect(restoredA.activeRootKey).toBe("local:root-a");
    expect(restoredA.selectedPath).toBe("apps/web/index.tsx");
    expect(restoredA.scrollOffset).toBe(240);
    expect(restoredA.expandedPaths.has("apps/web")).toBe(true);
  });

  test("supports WAI-ARIA keyboard navigation: arrows, Home, End, and type-ahead", () => {
    const model = createFilesTreeModel();
    model.setFocusedRoot("local:root-a", ROOT_A);
    model.setDirLoaded("local:root-a", "", rootEntries, false);
    model.setDirLoaded("local:root-a", "apps/web", webEntries, false);

    // First focus starts at first item.
    expect(model.moveFocus("first")).toBe("apps/web");
    // Right arrow on collapsed dir expands it.
    expect(model.handleRightArrow()).toEqual({ action: "expand", path: "apps/web" });
    expect(model.getSnapshot().expandedPaths.has("apps/web")).toBe(true);
    // Right arrow on expanded dir moves focus to first child.
    expect(model.handleRightArrow()).toEqual({ action: "focus-child", path: "apps/web/src" });
    // Left arrow on non-expanded child moves focus back to parent.
    expect(model.handleLeftArrow()).toEqual({ action: "focus-parent", path: "apps/web" });
    // Left arrow on expanded dir collapses it.
    expect(model.handleLeftArrow()).toEqual({ action: "collapse", path: "apps/web" });
    expect(model.getSnapshot().expandedPaths.has("apps/web")).toBe(false);

    // End / Home / next / prev.
    expect(model.moveFocus("last")).toBe("README.md");
    expect(model.moveFocus("prev")).toBe("AGENTS.md");
    expect(model.moveFocus("first")).toBe("apps/web");

    // Type-ahead jumps to matching prefix case-insensitively.
    expect(model.typeAhead("r")).toBe("README.md");
    expect(model.typeAhead("d")).toBe("docs");
  });
});

test("scopes file windows to the Environment identity before the Files namespace", () => {
  expect(
    filesReadQueryKey("relay:https://self-host.test:computer", "root-1", "src/app.ts", 7),
  ).toEqual([
    "environment",
    "relay:https://self-host.test:computer",
    "files",
    "read",
    "root-1",
    "src/app.ts",
    7,
  ]);
});

test("keeps unrelated row projections stable when selecting, expanding, and highlighting", () => {
  const model = createFilesTreeModel();
  model.setFocusedRoot("local:root", {
    handle: "root",
    name: "repo",
    kind: "git",
    branch: "main",
    revision: 1,
    isRemoteMachine: false,
  });
  model.setDirLoaded(
    "local:root",
    "",
    [
      { name: "src", path: "src", kind: "dir" },
      { name: "README.md", path: "README.md", kind: "file" },
      { name: "other.ts", path: "other.ts", kind: "file" },
    ],
    false,
  );
  const row = (path: string) =>
    model.getSnapshot().rows.find((item) => item.kind === "entry" && item.entry.path === path);
  const other = row("other.ts");
  expect(other).toBeDefined();

  model.select("README.md");
  expect(row("README.md")).toMatchObject({ selected: true });
  expect(row("other.ts")).toBe(other);
  expect(row("src")).toMatchObject({ focused: false });

  model.setExpanded("src", true);
  expect(row("src")).toMatchObject({ expanded: true });
  expect(row("other.ts")).toBe(other);

  model.setRootAgentWrites("local:root", [
    { path: "README.md", agentName: "Agent", updatedAt: 10, expiresAt: Date.now() + 1000 },
  ]);
  expect(row("README.md")).toMatchObject({ agentWrite: { agentName: "Agent" } });
  expect(row("other.ts")).toBe(other);
});
