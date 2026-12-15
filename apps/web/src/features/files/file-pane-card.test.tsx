import type { FilesChannelClient } from "@sigo/files/client";
import type { FilesChangeEntry, FilesFileReadMeta } from "@sigo/files/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { createWorkbenchStores, WorkbenchStoresProvider } from "../workbench/workbench-stores.tsx";
import { FilePaneView, UnknownPaneCard } from "./file-pane-card.tsx";
import { pinFileTargetAsPane } from "./file-pane-pin.ts";
import {
  isFilePanePinningEnabled,
  joinAbsoluteFilePath,
  useProvideOpenFilePane,
} from "./file-pane-requests.ts";
import { FilePeekSheet } from "./file-peek-view.tsx";
import type { FileReadViewState } from "./file-read-query.ts";

afterEach(cleanup);

function makeMeta(overrides: Partial<FilesFileReadMeta> = {}): FilesFileReadMeta {
  return {
    root: "r1",
    path: "apps/web/src/features/workbench/workbench-layout.tsx",
    size: 840,
    kind: "text",
    mime: "text/plain",
    lineCount: 3,
    totalLineCount: 3,
    truncated: false,
    gitState: "M",
    revision: 1,
    mtimeMs: 1_700_000_000_000,
    sensitive: false,
    ...overrides,
  };
}

describe("FilePaneView & UnknownPaneCard (SIGO-432)", () => {
  test("renders pane card shell with filename, meta, +N −M stats, File | Diff toggle, and Diff slot", () => {
    const meta = makeMeta();
    const state: FileReadViewState = {
      status: "ready",
      meta,
      document: {
        meta,
        text: "import { useState } from 'react';\nconst GAP = 6;\nexport const ok = true;\n",
        lines: ["import { useState } from 'react';", "const GAP = 6;", "export const ok = true;"],
        bytes: new TextEncoder().encode(
          "import { useState } from 'react';\nconst GAP = 6;\nexport const ok = true;\n",
        ),
        readAt: 1_700_000_000_000,
        gone: false,
      },
      error: undefined,
    };
    const change: FilesChangeEntry = {
      path: meta.path,
      status: "modified",
      added: 18,
      removed: 4,
    };
    const renderDiffContent = vi.fn(({ path }: { path: string }) => (
      <div data-testid="custom-diff-slot">Diff for {path}</div>
    ));

    render(
      <FilePaneView
        absolutePath="/repos/sigo/apps/web/src/features/workbench/workbench-layout.tsx"
        path={meta.path}
        rootName="sigo-13"
        branch="feat/sigo-13"
        readState={state}
        change={change}
        focused={true}
        expanded={false}
        zoomDisabled={false}
        closeDisabled={false}
        onFocus={() => undefined}
        onToggleExpand={() => undefined}
        onClose={() => undefined}
        renderDiffContent={renderDiffContent}
        diffContext={{ environmentId: "env-1", rootHandle: "r1", revision: 1 }}
      />,
    );

    const card = screen.getByRole("region", { name: "workbench-layout.tsx file pane" });
    expect(card).toHaveAttribute("data-slot", "file-pane-card");
    expect(card).toHaveAttribute("data-pane-frame", "");
    expect(card).toHaveAttribute("data-focused", "true");
    expect(card).toHaveClass("bg-surface-pane", "rounded-panel", "z-1");
    expect(card).not.toHaveClass("shadow-rest", "ring-1");
    expect(screen.getByRole("heading", { name: "workbench-layout.tsx" })).toBeTruthy();
    expect(screen.getByText("sigo-13 · feat/sigo-13")).toBeTruthy();
    expect(screen.getByLabelText("18 lines added, 4 removed")).toBeTruthy();
    expect(screen.getByText("+18")).toBeTruthy();
    expect(screen.getByText("−4")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Pane actions" })).toBeTruthy();

    // File | Diff segmented control (no tabs / no history).
    const fileTab = screen.getByRole("tab", { name: "File" });
    const diffTab = screen.getByRole("tab", { name: "Diff" });
    expect(fileTab).toHaveAttribute("aria-selected", "true");
    expect(diffTab).toHaveAttribute("aria-selected", "false");
    expect(screen.getByRole("region", { name: "File content" })).toBeTruthy();

    // Switching to Diff delegates to the SIGO-428 integration slot.
    fireEvent.click(diffTab);
    expect(diffTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("custom-diff-slot")).toHaveTextContent(
      "Diff for apps/web/src/features/workbench/workbench-layout.tsx",
    );
    expect(renderDiffContent).toHaveBeenCalledTimes(1);
  });

  test("opens Markdown links inside a File pane via onOpenFileLink (Peek) without changing the File pane", () => {
    const onOpenFileLink = vi.fn();
    const md = "# Notes\n\nSee [Guide](docs/guide.md).\n";
    const meta = makeMeta({
      path: "README.md",
      gitState: null,
      lineCount: 3,
      totalLineCount: 3,
    });
    const state: FileReadViewState = {
      status: "ready",
      meta,
      document: {
        meta,
        text: md,
        lines: ["# Notes", "", "See [Guide](docs/guide.md)."],
        bytes: new TextEncoder().encode(md),
        readAt: 1_700_000_000_000,
        gone: false,
      },
      error: undefined,
    };

    render(
      <FilePaneView
        absolutePath="/repos/sigo/README.md"
        path="README.md"
        rootName="sigo"
        branch="main"
        readState={state}
        focused={true}
        expanded={false}
        zoomDisabled={false}
        closeDisabled={false}
        onFocus={() => undefined}
        onToggleExpand={() => undefined}
        onClose={() => undefined}
        onOpenFileLink={onOpenFileLink}
      />,
    );

    fireEvent.click(screen.getByRole("link", { name: "Guide" }));
    expect(onOpenFileLink).toHaveBeenCalledWith("docs/guide.md");
    expect(screen.getByRole("heading", { name: "README.md" })).toBeTruthy();
  });

  test("UnknownPaneCard renders a clean non-destructive placeholder on shared PaneCardFrame tokens", () => {
    const { rerender } = render(
      <UnknownPaneCard
        title={null}
        focused={false}
        expanded={false}
        zoomDisabled={false}
        closeDisabled={false}
        draggable
        onFocus={() => undefined}
        onToggleExpand={() => undefined}
        onClose={() => undefined}
      />,
    );

    const card = screen.getByRole("region", { name: "Unsupported pane" });
    expect(card).toHaveAttribute("data-slot", "unknown-pane-card");
    expect(card).toHaveAttribute("data-pane-frame", "");
    expect(card).toHaveClass("bg-surface-pane-dim", "rounded-panel");
    expect(card).not.toHaveClass("shadow-rest");
    expect(screen.getByRole("img", { name: "Drag to move pane" })).toBeTruthy();
    expect(
      screen.getByText(
        "This version of Sigo cannot display this pane. Its layout position is preserved.",
      ),
    ).toBeTruthy();

    rerender(
      <UnknownPaneCard
        title={null}
        focused
        solo
        expanded={false}
        zoomDisabled={false}
        closeDisabled={false}
        onFocus={() => undefined}
        onToggleExpand={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(card).toHaveClass("bg-surface-pane-solo");
    expect(card).toHaveAttribute("data-solo", "true");
  });

  test("pinFileTargetAsPane rejects binary files across triggers and pins text files via absolute path", async () => {
    const openFilePane = vi.fn(async () => true);
    function Provider() {
      useProvideOpenFilePane({ environmentId: "env-1", coreId: "core-1" }, openFilePane);
      return null;
    }
    const stores = createWorkbenchStores();
    render(
      <WorkbenchStoresProvider stores={stores}>
        <Provider />
      </WorkbenchStoresProvider>,
    );
    const workbenchTarget = () => stores.layoutInteractionStore.getState().filePane;

    const queryClient = createTestQueryClient();
    const channelClient = {
      readFile: vi.fn(async (_root: string, path: string) => ({
        meta: makeMeta({
          path,
          kind: path.endsWith(".sqlite") ? "binary" : "text",
          mime: path.endsWith(".sqlite") ? "application/x-sqlite3" : "text/plain",
        }),
        bytes: new Uint8Array(0),
        partial: false,
      })),
    } as unknown as FilesChannelClient;

    const onPinned = vi.fn();
    const binaryResult = await pinFileTargetAsPane({
      environmentKey: "local:env",
      workbenchTarget,
      target: {
        environmentId: "env-1",
        rootHandle: "r1",
        rootName: "sigo",
        rootPath: "/repos/sigo",
        path: "data/core-history.sqlite",
        revision: 1,
        isRemoteComputer: false,
        origin: "rail",
      },
      channelClient,
      queryClient,
      onPinned,
    });
    expect(binaryResult).toBe("rejected_binary");
    expect(openFilePane).not.toHaveBeenCalled();
    expect(onPinned).not.toHaveBeenCalled();

    const textResult = await pinFileTargetAsPane({
      environmentKey: "local:env",
      workbenchTarget,
      target: {
        environmentId: "env-1",
        rootHandle: "r1",
        rootName: "sigo",
        rootPath: "/repos/sigo",
        path: "src/app.tsx",
        revision: 1,
        isRemoteComputer: false,
        origin: "rail",
      },
      channelClient,
      queryClient,
      paneOptions: { direction: "down" },
      onPinned,
    });
    expect(textResult).toBe("pinned");
    expect(openFilePane).toHaveBeenCalledWith(joinAbsoluteFilePath("/repos/sigo", "src/app.tsx"), {
      direction: "down",
    });
    expect(onPinned).toHaveBeenCalledTimes(1);
  });

  test("renders Preview | Source | Diff tabs for changed Markdown and switches cleanly across all 3 modes", () => {
    const md = "# Release Notes\n\nUpdated body.\n";
    const meta = makeMeta({
      path: "README.md",
      gitState: "M",
      lineCount: 3,
      totalLineCount: 3,
    });
    const state: FileReadViewState = {
      status: "ready",
      meta,
      document: {
        meta,
        text: md,
        lines: ["# Release Notes", "", "Updated body."],
        bytes: new TextEncoder().encode(md),
        readAt: 1_700_000_000_000,
        gone: false,
      },
      error: undefined,
    };
    const renderDiffContent = vi.fn(() => <div data-testid="md-diff-view">Markdown Diff</div>);

    render(
      <FilePaneView
        absolutePath="/repos/sigo/README.md"
        path="README.md"
        rootName="sigo"
        branch="main"
        readState={state}
        change={{ path: "README.md", status: "modified", added: 2, removed: 1 }}
        focused={true}
        expanded={false}
        zoomDisabled={false}
        closeDisabled={false}
        onFocus={() => undefined}
        onToggleExpand={() => undefined}
        onClose={() => undefined}
        renderDiffContent={renderDiffContent}
        diffContext={{ environmentId: "env-1", rootHandle: "r1", revision: 1 }}
      />,
    );

    const previewTab = screen.getByRole("tab", { name: "Preview" });
    const sourceTab = screen.getByRole("tab", { name: "Source" });
    const diffTab = screen.getByRole("tab", { name: "Diff" });
    expect(previewTab).toHaveAttribute("aria-selected", "true");
    expect(sourceTab).toHaveAttribute("aria-selected", "false");
    expect(diffTab).toHaveAttribute("aria-selected", "false");

    fireEvent.click(sourceTab);
    expect(sourceTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("region", { name: "File content" })).toBeTruthy();

    fireEvent.click(diffTab);
    expect(diffTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("md-diff-view")).toBeTruthy();

    fireEvent.click(previewTab);
    expect(previewTab).toHaveAttribute("aria-selected", "true");
  });

  test("renders live agent-write status strip and tints justWrittenRanges lines in FilePaneView", () => {
    const meta = makeMeta({ path: "src/app.ts", gitState: null });
    const text = "line 1\nline 2\nline 3\n";
    const state: FileReadViewState = {
      status: "ready",
      meta,
      document: {
        meta,
        text,
        lines: ["line 1", "line 2", "line 3"],
        bytes: new TextEncoder().encode(text),
        readAt: 1_700_000_000_000,
        gone: false,
      },
      error: undefined,
    };

    const { container } = render(
      <FilePaneView
        absolutePath="/repos/sigo/src/app.ts"
        path="src/app.ts"
        rootName="sigo"
        branch="main"
        readState={state}
        focused={true}
        expanded={false}
        zoomDisabled={false}
        closeDisabled={false}
        onFocus={() => undefined}
        onToggleExpand={() => undefined}
        onClose={() => undefined}
        statusStrip={{ live: true, text: "Claude is writing this file", right: "Updated just now" }}
        justWrittenRanges={[{ start: 2, end: 2 }]}
      />,
    );

    expect(screen.getByText("Claude is writing this file")).toBeTruthy();
    expect(container.querySelector(".file-peek-strip-live-dot")).not.toBeNull();
    const writtenLines = container.querySelectorAll('[data-just-written="true"]');
    expect(writtenLines.length).toBe(1);
    expect(writtenLines[0]?.textContent).toContain("line 2");
  });

  test("isFilePanePinningEnabled gates production builds off by default until herdr-app schema coordination lands", () => {
    expect(isFilePanePinningEnabled({ DEV: false })).toBe(false);
    expect(isFilePanePinningEnabled({ DEV: false, VITE_SIGO_ENABLE_FILE_PANES: "1" })).toBe(true);
    expect(isFilePanePinningEnabled({ DEV: true })).toBe(true);
    expect(isFilePanePinningEnabled({ DEV: false, VITE_SIGO_TEST_HOOKS: "1" })).toBe(true);
    expect(isFilePanePinningEnabled({ DEV: true, VITE_SIGO_ENABLE_FILE_PANES: "0" })).toBe(false);
    expect(
      isFilePanePinningEnabled({
        DEV: false,
        VITE_SIGO_TEST_HOOKS: "1",
        VITE_SIGO_ENABLE_FILE_PANES: "0",
      }),
    ).toBe(false);

    // FilePeekSheet hides Open as pane button and footer hint when release-gated off.
    const meta = makeMeta({ path: "src/app.ts", gitState: null });
    render(
      <FilePeekSheet
        path="src/app.ts"
        rootName="sigo"
        readState={{
          status: "ready",
          meta,
          document: {
            meta,
            text: "export const a = 1;\n",
            lines: ["export const a = 1;"],
            bytes: new TextEncoder().encode("export const a = 1;\n"),
            readAt: 1_700_000_000_000,
            gone: false,
          },
          error: undefined,
        }}
        isRemoteComputer={false}
        canOpenAsPane={false}
        onClose={() => undefined}
      />,
    );
    expect(screen.queryByRole("button", { name: /Open as pane/ })).toBeNull();
  });
});
