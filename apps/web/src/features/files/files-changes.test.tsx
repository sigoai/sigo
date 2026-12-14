import { createFilesTreeModel, type FilesChannelClient } from "@sigo/files/client";
import type { FilesChangesSnapshot } from "@sigo/files/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { environmentClient } from "../environment/environment-api.ts";
import { publishFocusedTerminal } from "../workbench/focused-terminal.ts";
import { WorkbenchContext } from "../workbench/workbench-context.ts";
import { createWorkbenchStores, WorkbenchStoresProvider } from "../workbench/workbench-stores.tsx";
import { FilesChangesList } from "./files-changes-list.tsx";
import { FilesRail } from "./files-rail.tsx";
import { FilesTreeView } from "./files-tree-view.tsx";

// Inject a controllable FilesChannelClient at the transport seam for the rail-level test.
let activeChannelClient: FilesChannelClient | undefined;
vi.mock("./files-channel-registry.ts", () => ({
  getFilesChannelClient: () => activeChannelClient,
  disposeFilesChannelClient: vi.fn(),
}));

afterEach(() => {
  cleanup();
  activeChannelClient = undefined;
});

const ROOT_INFO = {
  handle: "r1",
  name: "sigo",
  kind: "git",
  branch: "feat/sigo-422",
  isRemoteMachine: false,
  revision: 1,
} as const;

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

describe("FilesTreeView working-tree change markers", () => {
  test("renders A/M/D marks, Contains changes on dirty folders, and subtle ignored markers", () => {
    const model = createFilesTreeModel();
    model.setFocusedRoot("local:r1", ROOT_INFO);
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

    render(<FilesTreeView model={model} />);

    // Collapsed dirty folder exposes accessible name "Contains changes" with trailing dot mark
    const collapsedDirtyDir = screen.getByRole("treeitem", {
      name: /apps\/web\/src.*Contains changes/,
    });
    expect(
      within(collapsedDirtyDir).getByRole("img", { name: "Contains changes" }),
    ).toHaveTextContent("•");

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
});

describe("FilesChangesList (DeskFiles files=changed)", () => {
  test("lists changed files flat with summary, folder, per-file counts, and live dot; selecting opens the file", () => {
    const model = createFilesTreeModel();
    model.setFocusedRoot("local:r1", ROOT_INFO);
    model.setRootChanges("local:r1", SAMPLE_CHANGES);
    model.setRootAgentWrites("local:r1", [
      { path: "package.json", agentName: "claude", updatedAt: 1_000, expiresAt: 5_000 },
    ]);
    const onActivateFile = vi.fn();

    render(<FilesChangesList model={model} onActivateFile={onActivateFile} />);

    const summary = screen.getByText("4 files · relative to HEAD").parentElement;
    expect(summary).toHaveTextContent("+36");
    expect(summary).toHaveTextContent("−10");

    const list = screen.getByRole("list", { name: "Changed files" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(4);

    const added = within(list).getByRole("button", { name: /^pane-drop\.ts/ });
    expect(added).toHaveTextContent("apps/web/src");
    expect(added).toHaveTextContent("+20");
    expect(added).toHaveTextContent("−0");

    const deletedName = within(list).getByText("pane-legacy.tsx");
    expect(deletedName).toHaveClass("line-through");

    const rootFile = within(list).getByRole("button", { name: /^package\.json/ });
    expect(rootFile).toHaveTextContent("Folder root");
    expect(
      within(rootFile).getByRole("img", { name: "An agent is writing this file" }),
    ).toBeTruthy();
    expect(within(added).queryByRole("img", { name: "An agent is writing this file" })).toBeNull();

    fireEvent.click(added);
    expect(onActivateFile).toHaveBeenCalledWith("apps/web/src/pane-drop.ts");
    expect(added).toHaveAttribute("aria-current", "true");
    expect(within(added).getByText("pane-drop.ts")).toHaveClass("font-medium");
  });

  test("shows the empty states for a clean repository and a folder outside Git", () => {
    const model = createFilesTreeModel();
    model.setFocusedRoot("local:r1", ROOT_INFO);
    model.setRootChanges("local:r1", {
      ...SAMPLE_CHANGES,
      entries: [],
      summary: { fileCount: 0, added: 0, removed: 0 },
    });

    render(<FilesChangesList model={model} onActivateFile={vi.fn()} />);
    expect(screen.getByRole("status")).toHaveTextContent("No working-tree changes");

    act(() => {
      model.setRootChanges("local:r1", {
        ...SAMPLE_CHANGES,
        isGitRepo: false,
        entries: [],
        summary: { fileCount: 0, added: 0, removed: 0 },
      });
    });
    expect(screen.getByRole("status")).toHaveTextContent("Not a Git repository");
  });
});

function stubChannel(): FilesChannelClient {
  return {
    openRoot: vi.fn(async () => ROOT_INFO),
    listDir: vi.fn(async (root: string, path: string) => ({
      root,
      path,
      entries:
        path === "" ? [{ name: "package.json", path: "package.json", kind: "file" as const }] : [],
      truncated: false,
    })),
    readFile: vi.fn(),
    readDiff: vi.fn(),
    search: vi.fn(async (root: string, query: string) => ({
      root,
      query,
      entries: [],
      ancestors: [],
      totalMatches: 0,
      truncated: false,
    })),
    watchRoot: vi.fn(async () => () => {}),
    watchChanges: vi.fn(async (_root: string, onSnapshot: (s: FilesChangesSnapshot) => void) => {
      onSnapshot(SAMPLE_CHANGES);
      return () => {};
    }),
    getState: () => ({ status: "open", endReason: undefined }),
    subscribe: () => () => {},
    dispose: vi.fn(),
  } satisfies FilesChannelClient;
}

describe("FilesRail Files / Changes tabs", () => {
  test("switches views, counts changes, opens Changes rows in Diff, and the filter returns to Files", async () => {
    activeChannelClient = stubChannel();
    const stores = createWorkbenchStores();
    publishFocusedTerminal(stores, {
      environmentId: "env-tabs",
      coreId: "core-1",
      address: "%1",
      cwd: null,
    });
    const model = createFilesTreeModel();
    const onPeekFile = vi.fn();

    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <WorkbenchStoresProvider stores={stores}>
          <WorkbenchContext
            value={{
              host: false,
              environmentId: "env-tabs",
              local: true,
              localEnvironmentId: "env-tabs",
              service: undefined,
              relayAccount: undefined,
              client: environmentClient({ via: "local", environmentId: "env-tabs" }),
            }}
          >
            <FilesRail open={true} model={model} onPeekFile={onPeekFile} />
          </WorkbenchContext>
        </WorkbenchStoresProvider>
      </QueryClientProvider>,
    );

    const tabs = screen.getByRole("tablist", { name: "Right rail view" });
    const filesTab = within(tabs).getByRole("tab", { name: "Files" });
    const changesTab = await within(tabs).findByRole("tab", { name: "Changes, 4 files" });
    expect(filesTab).toHaveAttribute("aria-selected", "true");
    expect(changesTab).toHaveTextContent("4");
    expect(screen.queryByRole("button", { name: "Show changed files only" })).toBeNull();

    fireEvent.click(changesTab);
    expect(changesTab).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("tree")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^pane-drop\.ts/ }));
    expect(onPeekFile).toHaveBeenCalledWith(
      expect.objectContaining({ path: "apps/web/src/pane-drop.ts", defaultView: "diff" }),
    );

    // The filter sits in the root row and narrows the Files tree, so it returns to the Files view.
    fireEvent.click(screen.getByRole("button", { name: "Filter files" }));
    expect(filesTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("textbox", { name: "Filter files" })).toBeTruthy();

    fireEvent.click(changesTab);
    expect(screen.queryByRole("textbox", { name: "Filter files" })).toBeNull();
    expect(screen.getByRole("list", { name: "Changed files" })).toBeTruthy();
  });
});
