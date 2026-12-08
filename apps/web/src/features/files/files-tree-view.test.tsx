import { createFilesTreeModel } from "@sigo/files/client";
import { useFilesTreeRow } from "@sigo/files/headless";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { FilesTreeView } from "./files-tree-view.tsx";

afterEach(cleanup);

function Harness({
  model,
  onActivateFile,
  onOpenAsPane,
}: {
  readonly model: ReturnType<typeof createFilesTreeModel>;
  readonly onActivateFile?: (path: string) => void;
  readonly onOpenAsPane?: (path: string) => void;
}) {
  return (
    <FilesTreeView
      model={model}

      onActivateFile={onActivateFile}
      onOpenAsPane={onOpenAsPane}
    />
  );
}

describe("FilesTreeView WAI-ARIA adapter", () => {
  test("renders treeitem semantics, skeleton rows while loading, and supports arrow, Home, End, and type-ahead keys", () => {
    const model = createFilesTreeModel();
    model.setFocusedRoot("local:r1", {
      handle: "r1",
      name: "sigo",
      kind: "git",
      branch: "main",
      isRemoteMachine: false,
      revision: 1,
    });
    model.setDirLoaded(
      "local:r1",
      "",
      [
        { name: "apps/web", path: "apps/web", kind: "dir", chain: ["apps", "web"] },
        { name: "docs", path: "docs", kind: "dir" },
        { name: "AGENTS.md", path: "AGENTS.md", kind: "file" },
        { name: "README.md", path: "README.md", kind: "file" },
      ],
      false,
    );
    model.setDirLoaded(
      "local:r1",
      "apps/web",
      [
        { name: "src", path: "apps/web/src", kind: "dir" },
        { name: "main.tsx", path: "apps/web/main.tsx", kind: "file" },
      ],
      false,
    );

    const onActivate = vi.fn();
    render(<Harness model={model} onActivateFile={onActivate} />);

    const tree = screen.getByRole("tree", { name: "sigo files" });
    const firstItem = screen.getByRole("treeitem", { name: "apps/web" });
    expect(firstItem).toHaveAttribute("aria-level", "1");
    expect(firstItem).toHaveAttribute("aria-expanded", "false");
    expect(firstItem).toHaveAttribute("tabindex", "0");

    // ArrowRight expands apps/web
    fireEvent.keyDown(tree, { key: "ArrowRight" });
    expect(screen.getByRole("treeitem", { name: "apps/web" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(screen.getByRole("treeitem", { name: "main.tsx" })).toHaveAttribute("aria-level", "2");

    // ArrowRight again moves focus into first child ("src")
    fireEvent.keyDown(tree, { key: "ArrowRight" });
    expect(screen.getByRole("treeitem", { name: "src" })).toHaveAttribute("tabindex", "0");

    // ArrowDown moves to main.tsx; Enter selects and activates it
    fireEvent.keyDown(tree, { key: "ArrowDown" });
    fireEvent.keyDown(tree, { key: "Enter" });
    expect(screen.getByRole("treeitem", { name: "main.tsx" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(onActivate).toHaveBeenCalledWith("apps/web/main.tsx");

    // End jumps to README.md; Home jumps back to apps/web
    fireEvent.keyDown(tree, { key: "End" });
    expect(screen.getByRole("treeitem", { name: "README.md" })).toHaveAttribute("tabindex", "0");
    fireEvent.keyDown(tree, { key: "Home" });
    expect(screen.getByRole("treeitem", { name: "apps/web" })).toHaveAttribute("tabindex", "0");

    // Type-ahead "d" jumps to docs
    fireEvent.keyDown(tree, { key: "d" });
    expect(screen.getByRole("treeitem", { name: "docs" })).toHaveAttribute("tabindex", "0");

    // Expanding a loading directory displays 3 skeleton rows
    act(() => {
      model.setExpanded("docs", true);
      model.markDirLoading("local:r1", "docs");
    });
    const skeletons = screen.getAllByRole("treeitem", { name: "Loading folder" });
    expect(skeletons).toHaveLength(3);
    expect(skeletons[0]).toHaveAttribute("aria-level", "2");
    expect(skeletons[0]).toHaveAttribute("aria-busy", "true");
  });

  test("triggers onOpenAsPane on Enter and double-click while Space and single-click trigger Peek", () => {
    const model = createFilesTreeModel();
    model.setFocusedRoot("local:r1", {
      handle: "r1",
      name: "sigo",
      kind: "git",
      branch: "main",
      isRemoteMachine: false,
      revision: 1,
    });
    model.setDirLoaded(
      "local:r1",
      "",
      [{ name: "README.md", path: "README.md", kind: "file" }],
      false,
    );

    const onActivate = vi.fn();
    const onOpenAsPane = vi.fn();
    render(<Harness model={model} onActivateFile={onActivate} onOpenAsPane={onOpenAsPane} />);

    const tree = screen.getByRole("tree", { name: "sigo files" });
    const row = screen.getByRole("treeitem", { name: "README.md" });

    fireEvent.click(row);
    expect(onActivate).toHaveBeenCalledWith("README.md");
    expect(onOpenAsPane).not.toHaveBeenCalled();

    fireEvent.keyDown(tree, { key: " " });
    expect(onActivate).toHaveBeenCalledTimes(2);
    expect(onOpenAsPane).not.toHaveBeenCalled();

    fireEvent.keyDown(tree, { key: "Enter" });
    expect(onOpenAsPane).toHaveBeenCalledWith("README.md");

    fireEvent.doubleClick(row);
    expect(onOpenAsPane).toHaveBeenCalledTimes(2);
  });
});

test("row selectors leave sibling subscribers idle during a local tree interaction", () => {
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
  const renders = vi.fn<(path: string) => void>();

  function RowSubscriber({ path }: { readonly path: string }) {
    const row = useFilesTreeRow(model, `entry:${path}`);
    renders(path);
    return <span>{row?.kind === "entry" ? row.entry.name : ""}</span>;
  }

  render(
    <>
      <RowSubscriber path="src" />
      <RowSubscriber path="README.md" />
      <RowSubscriber path="other.ts" />
    </>,
  );
  renders.mockClear();
  act(() => model.setExpanded("src", true));
  expect(renders.mock.calls).toEqual([["src"]]);

  renders.mockClear();
  act(() => model.select("README.md"));
  expect(renders.mock.calls).toEqual([["src"], ["README.md"]]);

  renders.mockClear();
  act(() =>
    model.setRootAgentWrites("local:root", [
      { path: "README.md", agentName: "Agent", updatedAt: 100, expiresAt: 4000 },
    ]),
  );
  expect(renders.mock.calls).toEqual([["README.md"]]);
});

test("an unrelated tree control update leaves mounted row views idle", () => {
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
      { name: "README.md", path: "README.md", kind: "file" },
      { name: "other.ts", path: "other.ts", kind: "file" },
    ],
    false,
  );
  const getRow = vi.spyOn(model.rows, "get");
  const view = render(<FilesTreeView model={model} />);
  expect(screen.getByRole("treeitem", { name: "other.ts" })).toBeVisible();
  getRow.mockClear();

  view.rerender(<FilesTreeView model={model} peekOpen />);
  expect(getRow).not.toHaveBeenCalled();
});
