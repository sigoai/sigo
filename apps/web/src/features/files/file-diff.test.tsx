import { createCodeHighlighter } from "@sigo/code-view";
import { createCodeViewJsEngine } from "@sigo/code-view/js-engine";
import type { FilesChannelClient, FilesFileDiffReply } from "@sigo/files/client";
import type { FilesChangeEntry, FilesFileReadMeta } from "@sigo/files/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

import {
  filesDiffAllKey,
  filesDiffQueryKey,
  useFileDiff,
  type FileDiffViewState,
} from "./file-diff-query.ts";
import { FileDiffCounts, FileDiffView } from "./file-diff-view.tsx";
import { FilePeekSheet } from "./file-peek-view.tsx";
import type { FileReadDocument, FileReadViewState } from "./file-read-query.ts";
import { publishFilesWatchEvent } from "./files-watch.ts";
import type { SyntaxHighlightClient } from "./syntax-highlight-client.ts";

afterEach(() => {
  cleanup();
});

function makeStubClient(readDiffImpl: FilesChannelClient["readDiff"]): FilesChannelClient {
  return {
    openRoot: vi.fn(),
    listDir: vi.fn(),
    readFile: vi.fn(),
    readDiff: vi.fn(readDiffImpl),
    search: vi.fn(),
    watchRoot: vi.fn(),
    watchChanges: vi.fn(),
    getState: () => ({ status: "open", endReason: undefined }),
    subscribe: () => () => undefined,
    dispose: () => undefined,
  };
}

function makeTextReadState(
  path: string,
  text: string,
  overrides: Partial<FilesFileReadMeta> = {},
): FileReadViewState {
  const lines = text.split("\n");
  const meta: FilesFileReadMeta = {
    root: "r1",
    path,
    size: text.length,
    kind: "text",
    mime: "text/plain",
    lineCount: lines.length,
    totalLineCount: lines.length,
    truncated: false,
    gitState: "M",
    revision: 1,
    mtimeMs: 1_700_000_000_000,
    sensitive: false,
    ...overrides,
  };
  const document: FileReadDocument = {
    meta,
    text,
    lines,
    bytes: new TextEncoder().encode(text),
    readAt: 1_700_000_000_000,
    gone: false,
  };
  return { status: "ready", meta, document, error: undefined };
}

const SAMPLE_DIFF: FilesFileDiffReply = {
  meta: {
    root: "r1",
    path: "apps/web/src/features/workbench/workspace-layout.tsx",
    status: "modified",
    added: 2,
    removed: 1,
    binary: false,
    oversized: false,
    untracked: false,
    sensitive: false,
    revision: 1,
  },
  hunks: [
    {
      header: "@@ -1,3 +1,4 @@",
      oldStart: 1,
      oldLines: 3,
      newStart: 1,
      newLines: 4,
      lines: [
        { kind: "context", oldLine: 1, newLine: 1, text: "const gap = 6;" },
        { kind: "remove", oldLine: 2, newLine: null, text: "const oldLabel = 'before';" },
        { kind: "add", oldLine: null, newLine: 2, text: "const nextLabel = 'after';" },
        { kind: "add", oldLine: null, newLine: 3, text: "// added note" },
        { kind: "context", oldLine: 3, newLine: 4, text: "export { gap };" },
      ],
    },
  ],
};

function DiffQueryHarness({
  client,
  path,
  enabled = true,
}: {
  readonly client: FilesChannelClient;
  readonly path: string;
  readonly enabled?: boolean;
}) {
  const state = useFileDiff({
    enabled,
    client,
    environmentId: "env-1",
    rootHandle: "r1",
    path,
    revision: 1,
  });
  return (
    <div data-testid="diff-status" data-status={state.status}>
      {state.status === "ready" ? `+${state.diff.meta.added}/-${state.diff.meta.removed}` : ""}
    </div>
  );
}

describe("useFileDiff", () => {
  test("caches non-sensitive diffs in memory QueryClient and never caches sensitive .env diffs", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const client = makeStubClient(async (_root, path) => ({
      meta: {
        ...SAMPLE_DIFF.meta,
        path,
        sensitive: path === ".env",
      },
      hunks: SAMPLE_DIFF.hunks,
    }));

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <DiffQueryHarness client={client} path="src/app.ts" />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("diff-status").getAttribute("data-status")).toBe("ready");
    });
    expect(screen.getByTestId("diff-status").textContent).toBe("+2/-1");
    expect(
      queryClient.getQueryData(filesDiffQueryKey("env-1", "r1", "src/app.ts", 1)),
    ).toBeDefined();

    // Sensitive `.env` must resolve via ephemeral state without polluting QueryClient cache.
    rerender(
      <QueryClientProvider client={queryClient}>
        <DiffQueryHarness client={client} path=".env" />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("diff-status").getAttribute("data-status")).toBe("ready");
    });
    expect(queryClient.getQueryData(filesDiffQueryKey("env-1", "r1", ".env", 1))).toBeUndefined();
    const cachedKeys = queryClient
      .getQueryCache()
      .getAll()
      .map((q) => JSON.stringify(q.queryKey));
    expect(cachedKeys.some((key) => key.includes(".env"))).toBe(false);
  });
});

describe("FileDiffView & FilePeekSheet diff integration", () => {
  test("renders hunks, sign column, +N −M counts, and syntax tokens on both added and removed lines", async () => {
    const highlighter = createCodeHighlighter({ engine: createCodeViewJsEngine });
    const highlightClient: SyntaxHighlightClient = {
      async highlight(code, pathOrLang) {
        const res = await highlighter.tokenize(code, pathOrLang);
        return {
          tokens: res.degraded ? null : res.lines,
          state: res.degraded ? "degraded" : "ready",
          language: res.language,
        };
      },
      dispose() {},
    };

    try {
      const diffState: FileDiffViewState = {
        status: "ready",
        diff: SAMPLE_DIFF,
        error: undefined,
      };
      const { container } = render(
        <div>
          <FileDiffCounts added={18} removed={4} />
          <FileDiffView
            path={SAMPLE_DIFF.meta.path}
            diffState={diffState}
            highlightClient={highlightClient}
          />
        </div>,
      );

      const counts = screen.getByLabelText("18 lines added, 4 removed");
      expect(counts.textContent).toBe("+18−4");

      await waitFor(() => {
        expect(
          container
            .querySelector('[data-slot="file-peek-code"]')
            ?.getAttribute("data-highlight-state"),
        ).toBe("ready");
      });

      const hunkRow = container.querySelector('.file-peek-code-line[data-kind="hunk"]');
      const addRows = container.querySelectorAll('.file-peek-code-line[data-kind="add"]');
      const removeRows = container.querySelectorAll('.file-peek-code-line[data-kind="remove"]');
      expect(hunkRow?.textContent).toContain("@@ -1,3 +1,4 @@");
      expect(addRows).toHaveLength(2);
      expect(removeRows).toHaveLength(1);

      expect(addRows[0]?.querySelector('[data-sign="+"]')?.textContent).toBe("+");
      expect(removeRows[0]?.querySelector('[data-sign="-"]')?.textContent).toBe("-");
      // Both added and removed lines carry --syntax-* token spans.
      expect(addRows[0]?.querySelector('.code-tok[data-syntax="keyword"]')).toBeTruthy();
      expect(removeRows[0]?.querySelector('.code-tok[data-syntax="keyword"]')).toBeTruthy();
      expect(removeRows[0]?.querySelector('.code-tok[data-syntax="string"]')).toBeTruthy();
    } finally {
      highlighter.dispose();
    }
  });

  test("renders oversized, binary, and unchanged diff fallback notices cleanly", () => {
    const oversized: FileDiffViewState = {
      status: "ready",
      diff: {
        meta: { ...SAMPLE_DIFF.meta, oversized: true, added: 0, removed: 0 },
        hunks: [],
      },
      error: undefined,
    };
    const { rerender } = render(<FileDiffView path="data/large.txt" diffState={oversized} />);
    expect(screen.getByText("Diff unavailable for large files")).toBeTruthy();

    const binary: FileDiffViewState = {
      status: "ready",
      diff: {
        meta: { ...SAMPLE_DIFF.meta, binary: true, added: 0, removed: 0 },
        hunks: [],
      },
      error: undefined,
    };
    rerender(<FileDiffView path="assets/sample.bin" diffState={binary} />);
    expect(screen.getByText("Binary file, no diff")).toBeTruthy();

    const empty: FileDiffViewState = {
      status: "ready",
      diff: {
        meta: { ...SAMPLE_DIFF.meta, status: "unchanged", added: 0, removed: 0 },
        hunks: [],
      },
      error: undefined,
    };
    rerender(<FileDiffView path="clean.ts" diffState={empty} />);
    expect(screen.getByText("No changes relative to HEAD")).toBeTruthy();
  });

  test("FilePeekSheet shows File | Diff toggle + header counts for changed files and defaults to Diff from Changed-files-only", () => {
    const changeEntry: FilesChangeEntry = {
      path: SAMPLE_DIFF.meta.path,
      status: "modified",
      added: 2,
      removed: 1,
    };
    const readState = makeTextReadState(
      SAMPLE_DIFF.meta.path,
      "const gap = 6;\nconst nextLabel = 'after';\n// added note\nexport { gap };",
    );
    const diffState: FileDiffViewState = {
      status: "ready",
      diff: SAMPLE_DIFF,
      error: undefined,
    };

    const { rerender } = render(
      <FilePeekSheet
        path={SAMPLE_DIFF.meta.path}
        rootName="sigo"
        readState={readState}
        changeEntry={changeEntry}
        diffState={diffState}
        defaultView="diff"
        isRemoteComputer={false}
        onClose={() => undefined}
      />,
    );

    // Header displays +2 −1 and File | Diff with Diff selected by default.
    expect(screen.getByLabelText("2 lines added, 1 removed").textContent).toBe("+2−1");
    const fileTab = screen.getByRole("tab", { name: "File" });
    const diffTab = screen.getByRole("tab", { name: "Diff" });
    expect(diffTab.getAttribute("aria-selected")).toBe("true");
    expect(fileTab.getAttribute("aria-selected")).toBe("false");
    expect(screen.getByText("@@ -1,3 +1,4 @@")).toBeTruthy();

    // Switching to File renders full code lines without hunk header.
    fireEvent.click(fileTab);
    expect(fileTab.getAttribute("aria-selected")).toBe("true");
    expect(diffTab.getAttribute("aria-selected")).toBe("false");
    expect(screen.queryByText("@@ -1,3 +1,4 @@")).toBeNull();

    // Oversized > 512 KiB file suppresses File | Diff tabs and diff counts.
    const oversizedRead = makeTextReadState("data/large.txt", "line 1\nline 2", {
      truncated: true,
      size: 620_000,
      lineCount: 2_000,
      totalLineCount: 2_600,
    });
    rerender(
      <FilePeekSheet
        path="data/large.txt"
        rootName="sigo"
        readState={oversizedRead}
        changeEntry={{ path: "data/large.txt", status: "modified", added: 1, removed: 0 }}
        diffState={{
          status: "ready",
          diff: {
            meta: { ...SAMPLE_DIFF.meta, path: "data/large.txt", oversized: true },
            hunks: [],
          },
          error: undefined,
        }}
        defaultView="diff"
        isRemoteComputer={false}
        onClose={() => undefined}
      />,
    );
    expect(screen.queryByRole("tab", { name: "Diff" })).toBeNull();
    expect(screen.queryByLabelText(/lines added/)).toBeNull();
  });

  test("FilePeekSheet renders changed Markdown with Preview | Source | Diff and supports deleted-file diffs", () => {
    const mdRead = makeTextReadState("README.md", "# Repo\n\nUpdated line.");
    const mdChange: FilesChangeEntry = {
      path: "README.md",
      status: "modified",
      added: 1,
      removed: 0,
    };
    const mdDiff: FileDiffViewState = {
      status: "ready",
      diff: {
        meta: { ...SAMPLE_DIFF.meta, path: "README.md", added: 1, removed: 0 },
        hunks: [
          {
            header: "@@ -1,2 +1,3 @@",
            oldStart: 1,
            oldLines: 2,
            newStart: 1,
            newLines: 3,
            lines: [
              { kind: "context", oldLine: 1, newLine: 1, text: "# Repo" },
              { kind: "add", oldLine: null, newLine: 3, text: "Updated line." },
            ],
          },
        ],
      },
      error: undefined,
    };

    const { rerender } = render(
      <FilePeekSheet
        path="README.md"
        rootName="sigo"
        readState={mdRead}
        changeEntry={mdChange}
        diffState={mdDiff}
        defaultView="file"
        isRemoteComputer={false}
        onClose={() => undefined}
      />,
    );

    expect(screen.getByRole("tab", { name: "Preview" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "Source" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Diff" })).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "Diff" }));
    expect(screen.getByRole("tab", { name: "Diff" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("@@ -1,2 +1,3 @@")).toBeTruthy();

    // Deleted file where `file.read` returned not_found still shows its Diff hunk cleanly.
    const deletedRead: FileReadViewState = {
      status: "error",
      meta: undefined,
      document: undefined,
      error: { code: "not_found", message: "This file was deleted." },
    };
    const deletedDiff: FileDiffViewState = {
      status: "ready",
      diff: {
        meta: {
          ...SAMPLE_DIFF.meta,
          path: "src/deleted.ts",
          status: "deleted",
          added: 0,
          removed: 1,
        },
        hunks: [
          {
            header: "@@ -1,1 +0,0 @@",
            oldStart: 1,
            oldLines: 1,
            newStart: 0,
            newLines: 0,
            lines: [
              { kind: "remove", oldLine: 1, newLine: null, text: "export const legacy = true;" },
            ],
          },
        ],
      },
      error: undefined,
    };
    rerender(
      <FilePeekSheet
        path="src/deleted.ts"
        rootName="sigo"
        readState={deletedRead}
        changeEntry={{ path: "src/deleted.ts", status: "deleted", added: 0, removed: 1 }}
        diffState={deletedDiff}
        defaultView="diff"
        isRemoteComputer={false}
        onClose={() => undefined}
      />,
    );
    expect(screen.getByLabelText("0 lines added, 1 removed").textContent).toBe("+0−1");
    expect(screen.getByText("export const legacy = true;")).toBeTruthy();
  });

  test("useFileDiff live-refreshes open sensitive files on watch updates while keeping QueryClient empty", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let added = 1;
    const client = makeStubClient(async () => ({
      meta: {
        root: "r1",
        path: ".env",
        status: "modified",
        added,
        removed: 0,
        binary: false,
        oversized: false,
        truncated: false,
        untracked: false,
        sensitive: true,
        revision: 1,
      },
      hunks: [
        {
          oldStart: 1,
          oldLines: 0,
          newStart: 1,
          newLines: added,
          header: `@@ -0,0 +1,${added} @@`,
          lines: [{ kind: "add", oldLine: null, newLine: 1, text: `KEY=v${added}` }],
        },
      ],
    }));

    function SensitiveDiffHarness() {
      const state = useFileDiff({
        enabled: true,
        client,
        environmentId: "env-1",
        rootHandle: "r1",
        path: ".env",
        revision: 1,
      });
      return (
        <span data-testid="diff-added">
          {state.status === "ready" ? String(state.diff.meta.added) : state.status}
        </span>
      );
    }

    render(
      <QueryClientProvider client={queryClient}>
        <SensitiveDiffHarness />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(screen.getByTestId("diff-added").textContent).toBe("1");
    });

    added = 3;
    publishFilesWatchEvent("env-1", {
      root: "r1",
      seq: 1,
      dirs: [""],
      files: [{ path: ".env", kind: "update" }],
      gitMetaChanged: false,
      changesChanged: true,
    });
    await waitFor(() => {
      expect(screen.getByTestId("diff-added").textContent).toBe("3");
    });
    expect(queryClient.getQueriesData({ queryKey: filesDiffAllKey() })).toEqual([]);
  });
});
