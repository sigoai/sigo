import { describe, expect, test } from "vitest";

import {
  createFilesTreeModel,
  filesReadQueryKey,
  type FilesDirEntry,
  type FilesRootInfo,
} from "./client.ts";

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
