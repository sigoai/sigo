import { createFilesTreeModel, formatFilesChangesSummary } from "@sigo/files/client";
import type { FilesChangesSnapshot } from "@sigo/files/contract";
import { useFilesTreeSnapshot } from "@sigo/files/headless";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";

import { FilesTreeView } from "./files-tree-view.tsx";

afterEach(cleanup);

function Harness({ model }: { readonly model: ReturnType<typeof createFilesTreeModel> }) {
  const snapshot = useFilesTreeSnapshot(model);
  const summary = snapshot.changes ? formatFilesChangesSummary(snapshot.changes.summary) : null;
  return (
    <div>
      {snapshot.changedOnly && summary && (
        <p data-slot="files-changes-summary">
          <span>{summary.text}</span>
          <span>{summary.added}</span>
          <span>{summary.removed}</span>
        </p>
      )}
      <FilesTreeView model={model} snapshot={snapshot} />
    </div>
  );
}

const SAMPLE_CHANGES: FilesChangesSnapshot = {
  root: "r1",
  isGitRepo: true,
  entries: [
    { path: "apps/web/src/pane-drop.ts", status: "added", added: 20, removed: 0 },
    { path: "apps/web/src/workspace-layout.tsx", status: "modified", added: 12, removed: 4 },
    { path: "apps/web/src/pane-legacy.tsx", status: "deleted", added: 0, removed: 6 },
    { path: "package.json", status: "modified", added: 4, removed: 0 },
  ],
  summary: { fileCount: 4, added: 36, removed: 10 },
  unavailable: false,
};

describe("FilesTreeView working-tree change markers and changed-only mode", () => {
  test("renders A/M/D marks, Contains changes on dirty folders, and subtle ignored markers", () => {
    const model = createFilesTreeModel();
    model.setFocusedRoot("local:r1", {
      handle: "r1",
      name: "sigo",
      kind: "git",
      branch: "feat/sigo-422",
      isRemoteMachine: false,
      revision: 1,
    });
    model.setDirLoaded(
      "local:r1",
      "",
      [
        { name: "apps/web/src", path: "apps/web/src", kind: "dir", chain: ["apps", "web", "src"] },
        { name: "docs", path: "docs", kind: "dir" },
        { name: "node_modules", path: "node_modules", kind: "dir", ignored: true },
        { name: "package.json", path: "package.json", kind: "file" },
      ],
      false,
    );
    model.setDirLoaded(
      "local:r1",
      "apps/web/src",
      [
        { name: "pane-drop.ts", path: "apps/web/src/pane-drop.ts", kind: "file" },
        { name: "workspace-layout.tsx", path: "apps/web/src/workspace-layout.tsx", kind: "file" },
      ],
      false,
    );
    model.setRootChanges("local:r1", SAMPLE_CHANGES);

    render(<Harness model={model} />);

    // Collapsed dirty folder exposes accessible name "Contains changes" with trailing dot mark
    const collapsedDirtyDir = screen.getByRole("treeitem", {
      name: /apps\/web\/src.*Contains changes/,
    });
    expect(
      within(collapsedDirtyDir).getByRole("img", { name: "Contains changes" }),
    ).toHaveTextContent("\u2022");

    // Clean folder does NOT have "Contains changes"
    const cleanDir = screen.getByRole("treeitem", { name: "docs" });
    expect(within(cleanDir).queryByLabelText("Contains changes")).toBeNull();

    // Ignored entry uses data-quiet="true"
    const ignoredRow = screen.getByRole("treeitem", { name: "node_modules" });
    expect(ignoredRow).toHaveAttribute("data-quiet", "true");

    // Modified root file shows trailing M
    const pkgRow = screen.getByRole("treeitem", { name: /package\.json.*Modified/ });
    expect(within(pkgRow).getByRole("img", { name: "Modified" })).toHaveTextContent("M");

    // Expand dirty folder: keeps "Contains changes" accessible name, drops collapsed dot, shows A/M/D files
    act(() => {
      model.setExpanded("apps/web/src", true);
    });
    const expandedDirtyDir = screen.getByRole("treeitem", {
      name: /apps\/web\/src.*Contains changes/,
    });
    expect(within(expandedDirtyDir).queryByRole("img", { name: "Contains changes" })).toBeNull();

    const addedRow = screen.getByRole("treeitem", { name: /pane-drop\.ts.*Added/ });
    expect(within(addedRow).getByRole("img", { name: "Added" })).toHaveTextContent("A");
    expect(addedRow.querySelector('[data-change="added"]')).not.toBeNull();

    const modifiedRow = screen.getByRole("treeitem", { name: /workspace-layout\.tsx.*Modified/ });
    expect(within(modifiedRow).getByRole("img", { name: "Modified" })).toHaveTextContent("M");
    expect(modifiedRow.querySelector('[data-change="modified"]')).not.toBeNull();

    // Deleted file (not on disk) is synthesized with D mark and data-change="deleted"
    const deletedRow = screen.getByRole("treeitem", { name: /pane-legacy\.tsx.*Deleted/ });
    expect(within(deletedRow).getByRole("img", { name: "Deleted" })).toHaveTextContent("D");
    expect(deletedRow.querySelector('[data-change="deleted"]')).not.toBeNull();
  });

  test("renders changed-only hierarchy directly from changes without directory listing", () => {
    const model = createFilesTreeModel();
    model.setFocusedRoot("local:r1", {
      handle: "r1",
      name: "sigo",
      kind: "git",
      branch: "feat/sigo-422",
      isRemoteMachine: false,
      revision: 1,
    });
    model.setRootChanges("local:r1", SAMPLE_CHANGES);
    model.setChangedOnly(true);

    render(<Harness model={model} />);

    expect(screen.getByText("4 changed files")).toBeInTheDocument();
    expect(screen.getByText("+36")).toBeInTheDocument();
    expect(screen.getByText("\u221210")).toBeInTheDocument();

    expect(screen.getByRole("treeitem", { name: /apps\/web\/src/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(screen.getByRole("treeitem", { name: /pane-drop\.ts.*Added/ })).toBeInTheDocument();
    expect(screen.getByRole("treeitem", { name: /pane-legacy\.tsx.*Deleted/ })).toBeInTheDocument();
    expect(screen.getByRole("treeitem", { name: /package\.json.*Modified/ })).toBeInTheDocument();
  });
});
