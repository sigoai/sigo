import {
  createFilesTreeModel,
  type FilesChannelClient,
  type FilesSearchReply,
} from "@sigo/files/client";
import { useFilesSearch, useFilesTreeSnapshot } from "@sigo/files/headless";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { FilesFilterBar } from "./files-filter-bar.tsx";
import { FilesTreeView } from "./files-tree-view.tsx";

afterEach(cleanup);

function FilterHarness({
  model,
  client,
  debounceMs = 0,
}: {
  readonly model: ReturnType<typeof createFilesTreeModel>;
  readonly client: FilesChannelClient;
  readonly debounceMs?: number;
}) {
  const snapshot = useFilesTreeSnapshot(model);
  const inputRef = useRef<HTMLInputElement>(null);
  const treeRef = useRef<HTMLDivElement>(null);

  useFilesSearch({
    enabled: true,
    client,
    model,
    rootKey: snapshot.activeRootKey,
    rootHandle: snapshot.activeRoot?.handle,
    debounceMs,
  });

  const focusTree = () => {
    const active = treeRef.current?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]');
    active?.focus();
  };

  return (
    <div>
      <button
        type="button"
        aria-label="Filter files"
        aria-pressed={snapshot.filterOpen}
        onClick={() => {
          const opened = model.toggleFilter();
          if (!opened) focusTree();
        }}
      >
        Filter
      </button>
      {snapshot.filterOpen && (
        <FilesFilterBar
          inputRef={inputRef}
          query={snapshot.filterQuery}
          loading={snapshot.filterLoading}
          totalMatches={snapshot.filterTotalMatches}
          truncated={snapshot.filterTruncated}
          onChangeQuery={(q) => model.setFilterQuery(q)}
          onClose={() => {
            model.closeFilter();
            focusTree();
          }}
          onFocusTree={() => {
            model.moveFocus("first");
            focusTree();
          }}
        />
      )}
      <FilesTreeView
        treeRef={treeRef}
        model={model}
        snapshot={snapshot}
        onOpenFilter={() => model.openFilter()}
        onCloseFilter={() => {
          model.closeFilter();
          focusTree();
        }}
      />
    </div>
  );
}

function makeStubClient(searchImpl: FilesChannelClient["search"]): FilesChannelClient {
  return {
    openRoot: vi.fn(),
    listDir: vi.fn(),
    readFile: vi.fn(),
    readDiff: vi.fn(),
    search: searchImpl,
    watchRoot: async () => () => undefined,
    watchChanges: async () => () => undefined,
    getState: () => ({ status: "open", endReason: undefined }),
    subscribe: () => () => undefined,
    dispose: vi.fn(),
  };
}

describe("FilesFilterBar and FilesTreeView filter mode", () => {
  test("opens via '/', streams narrowed hierarchy with match highlights and hit count, cancels stale queries, and restores state on Esc", async () => {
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
    model.setExpanded("apps", true);

    const abortedQueries: string[] = [];
    const searchCalls: string[] = [];
    const client = makeStubClient((root, query, options) => {
      searchCalls.push(query);
      if (query === "pa") {
        return new Promise<FilesSearchReply>((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () => {
            abortedQueries.push(query);
            reject(new Error("aborted"));
          });
        });
      }
      const entries = [
        {
          path: "docs/design/PaneCard.dc.html",
          kind: "file" as const,
          matches: [[12, 16]] as const,
        },
        {
          path: "apps/web/src/ui/pane-frame.tsx",
          kind: "file" as const,
          matches: [[16, 20]] as const,
        },
      ];
      options?.onChunk?.({
        root,
        seq: 0,
        entries,
        ancestors: ["apps", "apps/web", "apps/web/src", "apps/web/src/ui", "docs", "docs/design"],
        done: true,
        totalMatches: 2,
        truncated: false,
      });
      return Promise.resolve({
        root,
        query,
        entries,
        ancestors: ["apps", "apps/web", "apps/web/src", "apps/web/src/ui", "docs", "docs/design"],
        totalMatches: 2,
        truncated: false,
      });
    });

    render(<FilterHarness model={model} client={client} debounceMs={0} />);

    const tree = screen.getByRole("tree", { name: "sigo files" });
    fireEvent.keyDown(tree, { key: "/" });

    const input = screen.getByRole("textbox", { name: "Filter files" });
    expect(document.activeElement).toBe(input);

    // First query ("pa") starts in-flight; typing "pane" cancels "pa" and shows 2 hits.
    fireEvent.change(input, { target: { value: "pa" } });
    fireEvent.change(input, { target: { value: "pane" } });

    await act(async () => {
      await Promise.resolve();
    });

    expect(abortedQueries).toEqual(["pa"]);
    expect(searchCalls).toEqual(["pa", "pane"]);
    expect(screen.getByText("2 files")).toBeInTheDocument();

    // Unexpanded directory "docs/design" is expanded in place and "Pane" / "pane" are highlighted.
    expect(screen.getByRole("treeitem", { name: "docs/design" })).toBeInTheDocument();
    const hits = Array.from(document.querySelectorAll('[data-files-hit="true"]')).map(
      (el) => el.textContent,
    );
    expect(hits).toEqual(["pane", "Pane"]);

    // Pressing Esc closes filter and restores pre-filter expansion ("apps" expanded, "docs/design" gone).
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "Filter files" })).toBeNull();
    expect(screen.getByRole("treeitem", { name: "apps" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.queryByRole("treeitem", { name: "docs/design" })).toBeNull();
  });
});
