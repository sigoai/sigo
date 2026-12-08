import { describe, expect, test } from "vitest";

import {
  buildFilteredTree,
  createFilesChannelClient,
  createFilesTreeModel,
  FilesClientError,
  formatFilesFilterCount,
  splitHighlightSegments,
  type FilesClientTransportEvents,
  type FilesSearchChunk,
} from "./client.ts";
import {
  decodeFilesFrame,
  encodeFilesFrame,
  type FilesRequestHeader,
  type FilesResponseHeader,
  type FilesSearchEntry,
} from "./contract.ts";

function createInMemoryTransport() {
  const sent: FilesRequestHeader[] = [];
  let events: FilesClientTransportEvents | undefined;
  let closed = false;

  const connect = (nextEvents: FilesClientTransportEvents) => {
    events = nextEvents;
    queueMicrotask(() => {
      if (closed) return;
      nextEvents.open();
      nextEvents.message(
        encodeFilesFrame({
          id: 0,
          op: "hello",
          version: 1,
          maxFrameBytes: 1024 * 1024,
          maxConcurrentOps: 8,
        }),
      );
    });
    return {
      send(bytes: Uint8Array<ArrayBuffer>) {
        sent.push(decodeFilesFrame(bytes, "up").header);
      },
      close() {
        closed = true;
      },
    };
  };

  return {
    sent,
    connect,
    pushDown(header: FilesResponseHeader) {
      events?.message(encodeFilesFrame(header));
    },
  };
}

describe("Files filter projection & client search", () => {
  test("buildFilteredTree preserves hierarchy, merges single-child folder chains, and projects match spans", () => {
    const entries: readonly FilesSearchEntry[] = [
      {
        path: "apps/web/src/features/workbench/pane-drop.ts",
        kind: "file",
        matches: [[32, 36]],
      },
      {
        path: "apps/web/src/ui/pane-frame.tsx",
        kind: "file",
        matches: [[16, 20]],
      },
      {
        path: "docs/design/PaneCard.dc.html",
        kind: "file",
        matches: [[12, 16]],
      },
      {
        path: "packages/terminal-view/src/pane-viewport.ts",
        kind: "file",
        matches: [[27, 31]],
      },
    ];

    const tree = buildFilteredTree(entries);
    expect(tree.map((node) => `${node.kind}:${node.name}`)).toEqual([
      "dir:apps/web/src",
      "dir:docs/design",
      "dir:packages/terminal-view/src",
    ]);

    const appsDir = tree[0];
    expect(appsDir?.kind).toBe("dir");
    if (appsDir?.kind !== "dir") throw new Error("Expected dir");
    expect(appsDir.path).toBe("apps/web/src");
    expect(appsDir.chain).toEqual(["apps", "web", "src"]);
    expect(appsDir.children.map((c) => `${c.kind}:${c.name}`)).toEqual([
      "dir:features/workbench",
      "dir:ui",
    ]);

    const uiDir = appsDir.children[1];
    expect(uiDir?.kind).toBe("dir");
    if (uiDir?.kind !== "dir") throw new Error("Expected ui dir");
    const paneFrame = uiDir.children[0];
    expect(paneFrame).toMatchObject({
      kind: "file",
      name: "pane-frame.tsx",
      path: "apps/web/src/ui/pane-frame.tsx",
      matchSpans: [[0, 4]],
    });

    // Directory segment match spans are projected onto compacted directory labels too.
    const dirMatchTree = buildFilteredTree([
      {
        path: "apps/web/src/features/workbench/index.ts",
        kind: "file",
        matches: [[22, 31]],
      },
    ]);
    expect(dirMatchTree[0]).toMatchObject({
      kind: "dir",
      name: "apps/web/src/features/workbench",
      matchSpans: [[22, 31]],
    });
  });

  test("splitHighlightSegments and formatFilesFilterCount format display segments cleanly", () => {
    expect(splitHighlightSegments("PaneCard.dc.html", [[0, 4]])).toEqual([
      { text: "Pane", hit: true, offset: 0 },
      { text: "Card.dc.html", hit: false, offset: 4 },
    ]);
    expect(
      splitHighlightSegments("pane-in-pane.ts", [
        [0, 4],
        [8, 12],
      ]),
    ).toEqual([
      { text: "pane", hit: true, offset: 0 },
      { text: "-in-", hit: false, offset: 4 },
      { text: "pane", hit: true, offset: 8 },
      { text: ".ts", hit: false, offset: 12 },
    ]);
    expect(splitHighlightSegments("README.md", undefined)).toEqual([
      { text: "README.md", hit: false, offset: 0 },
    ]);

    expect(formatFilesFilterCount(0, false)).toBe("0 files");
    expect(formatFilesFilterCount(1, false)).toBe("1 file");
    expect(formatFilesFilterCount(4, false)).toBe("4 files");
    expect(formatFilesFilterCount(3_420, true)).toBe("2,000+");
  });

  test("FilesChannelClient.search streams chunks, rejects out-of-order seq, and sends cancel on abort", async () => {
    const transport = createInMemoryTransport();
    const client = createFilesChannelClient({ connect: transport.connect });

    try {
      const receivedChunks: FilesSearchChunk[] = [];
      const searchPromise = client.search("root-1", "pane", {
        onChunk: (chunk) => receivedChunks.push(chunk),
      });

      await new Promise((r) => setTimeout(r, 10));
      const req = transport.sent.find((frame) => frame.op === "search");
      expect(req).toMatchObject({ op: "search", root: "root-1", query: "pane" });
      if (!req || req.op !== "search") throw new Error("Expected search request");

      transport.pushDown({
        id: req.id,
        op: "search.chunk",
        root: "root-1",
        seq: 0,
        entries: [{ path: "apps/web/pane-a.ts", kind: "file", matches: [[9, 13]] }],
        ancestors: ["apps", "apps/web"],
        done: false,
        totalMatches: 2,
        truncated: false,
      });
      transport.pushDown({
        id: req.id,
        op: "search.chunk",
        root: "root-1",
        seq: 1,
        entries: [{ path: "docs/pane-b.md", kind: "file", matches: [[5, 9]] }],
        ancestors: ["docs"],
        done: true,
        totalMatches: 2,
        truncated: false,
      });

      const reply = await searchPromise;
      expect(receivedChunks).toHaveLength(2);
      expect(reply.entries.map((e) => e.path)).toEqual(["apps/web/pane-a.ts", "docs/pane-b.md"]);
      expect(reply.ancestors).toEqual(["apps", "apps/web", "docs"]);
      expect(reply.totalMatches).toBe(2);
      expect(reply.truncated).toBe(false);

      // Aborting an in-flight search rejects with cancelled and sends cancel frame.
      const abort = new AbortController();
      const cancelledPromise = client.search("root-1", "slow", { signal: abort.signal });
      await new Promise((r) => setTimeout(r, 10));
      const slowReq = transport.sent.find((f) => f.op === "search" && f.query === "slow");
      expect(slowReq).toBeDefined();
      abort.abort();
      await expect(cancelledPromise).rejects.toMatchObject({ code: "cancelled" });
      expect(transport.sent.some((f) => f.op === "cancel" && f.targetId === slowReq?.id)).toBe(
        true,
      );

      // Out-of-order chunk seq rejects with protocol_error.
      const badPromise = client.search("root-1", "bad-seq");
      await new Promise((r) => setTimeout(r, 10));
      const badReq = transport.sent.find((f) => f.op === "search" && f.query === "bad-seq");
      if (!badReq || badReq.op !== "search") throw new Error("Expected bad-seq request");
      transport.pushDown({
        id: badReq.id,
        op: "search.chunk",
        root: "root-1",
        seq: 2,
        entries: [],
        ancestors: [],
        done: true,
        totalMatches: 0,
        truncated: false,
      });
      await expect(badPromise).rejects.toBeInstanceOf(FilesClientError);
    } finally {
      client.dispose();
    }
  });

  test("FilesTreeModel narrows tree in place on filter and restores expansion and scroll on close", () => {
    const model = createFilesTreeModel();
    model.setFocusedRoot("local:r1", {
      handle: "r1",
      name: "sigo",
      kind: "git",
      branch: "feat/sigo-425",
      isRemoteMachine: false,
      revision: 1,
    });
    model.setDirLoaded(
      "local:r1",
      "",
      [
        { name: "apps", path: "apps", kind: "dir" },
        { name: "docs", path: "docs", kind: "dir" },
        { name: "README.md", path: "README.md", kind: "file" },
      ],
      false,
    );
    model.setDirLoaded(
      "local:r1",
      "apps",
      [{ name: "web.ts", path: "apps/web.ts", kind: "file" }],
      false,
    );
    model.setRootChanges("local:r1", {
      root: "r1",
      isGitRepo: true,
      entries: [{ path: "docs/design/PaneCard.dc.html", status: "modified", added: 2, removed: 1 }],
      summary: { fileCount: 1, added: 2, removed: 1 },
      unavailable: false,
    });

    // Establish pre-filter state: expand "apps" and scroll to 180px.
    model.setExpanded("apps", true);
    model.setScrollOffset(180);
    const beforeRestoreVersion = model.getSnapshot().scrollRestoreVersion;

    // Open filter and narrow to an unexpanded directory ("docs/design/PaneCard.dc.html").
    model.openFilter();
    model.setFilterQuery("pane");
    model.setFilterLoading("local:r1", "pane");
    expect(model.getSnapshot().filterOpen).toBe(true);
    expect(model.getSnapshot().filterLoading).toBe(true);

    // Stale query results are ignored.
    model.setFilterResult("local:r1", "old-query", {
      entries: [{ path: "README.md", kind: "file" }],
      totalMatches: 1,
      truncated: false,
    });
    expect(model.getSnapshot().filterLoading).toBe(true);

    // Current query results narrow the tree in place with hierarchy, match spans, and Git change mark.
    model.setFilterResult("local:r1", "pane", {
      entries: [{ path: "docs/design/PaneCard.dc.html", kind: "file", matches: [[12, 16]] }],
      totalMatches: 2_500,
      truncated: true,
    });

    const filteredSnap = model.getSnapshot();
    expect(filteredSnap.filterLoading).toBe(false);
    expect(filteredSnap.filterTotalMatches).toBe(2_500);
    expect(filteredSnap.filterTruncated).toBe(true);
    expect(
      filteredSnap.rows.map((r) => (r.kind === "entry" ? `${r.level}:${r.entry.name}` : r.kind)),
    ).toEqual(["1:docs/design", "2:PaneCard.dc.html", "truncated"]);

    const fileRow = filteredSnap.rows[1];
    expect(fileRow?.kind).toBe("entry");
    if (fileRow?.kind !== "entry") throw new Error("Expected entry row.");
    expect(fileRow.matchSpans).toEqual([[0, 4]]);
    expect(fileRow.changeStatus).toBe("modified");

    // Collapsing a folder and scrolling during filter does NOT clobber pre-filter saved state.
    model.toggleExpanded("docs/design");
    expect(model.getSnapshot().rows).toHaveLength(2);
    model.setScrollOffset(12);

    // Closing filter restores original expansion ("apps" expanded) and scroll offset (180).
    model.closeFilter();
    const restored = model.getSnapshot();
    expect(restored.filterOpen).toBe(false);
    expect(restored.filterQuery).toBe("");
    expect(restored.expandedPaths.has("apps")).toBe(true);
    expect(restored.expandedPaths.has("docs/design")).toBe(false);
    expect(restored.scrollOffset).toBe(180);
    expect(restored.scrollRestoreVersion).toBeGreaterThan(beforeRestoreVersion);
    expect(
      restored.rows.map((r) => (r.kind === "entry" ? `${r.level}:${r.entry.name}` : r.kind)),
    ).toEqual(["1:apps", "2:web.ts", "1:docs", "1:README.md"]);
  });
});
