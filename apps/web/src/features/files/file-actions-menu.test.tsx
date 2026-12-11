import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { buildFileActionMenuItems, FilesRowContextMenu } from "./file-actions-menu.tsx";
import { FilePeekSheet } from "./file-peek-view.tsx";
import { FileSelectionToolbar } from "./file-selection-toolbar.tsx";

describe("file-actions-menu & selection toolbar (SIGO-431)", () => {
  test("buildFileActionMenuItems enforces exact Decision 0081 item order and local-only gating", () => {
    const localItems = buildFileActionMenuItems({
      surface: "rail",
      entryKind: "file",
      canOpenLocally: true,
      targetTerminalName: "SIGO-13 wrap-up",
      canInsertPath: true,
    });
    expect(
      localItems.map((entry) =>
        entry.kind === "separator"
          ? "---"
          : `${entry.label}${entry.note ? ` (${entry.note})` : ""}`,
      ),
    ).toEqual([
      "Peek (Space)",
      "Open as pane (↵)",
      "---",
      "Insert path (SIGO-13 wrap-up)",
      "Copy path (⌥⌘C)",
      "Copy relative path",
      "---",
      "Open in editor",
      "Reveal in Finder",
    ]);

    const remoteItems = buildFileActionMenuItems({
      surface: "rail",
      entryKind: "file",
      canOpenLocally: false,
      targetTerminalName: "zsh",
      canInsertPath: true,
    });
    expect(
      remoteItems.map((entry) =>
        entry.kind === "separator"
          ? "---"
          : `${entry.label}${entry.note ? ` (${entry.note})` : ""}`,
      ),
    ).toEqual([
      "Peek (Space)",
      "Open as pane (↵)",
      "---",
      "Insert path (zsh)",
      "Copy path (⌥⌘C)",
      "Copy relative path",
    ]);
  });

  test("binary files in Peek keep only Reveal in Finder (local only) and Copy path, never Open as pane", () => {
    const localBinary = buildFileActionMenuItems({
      surface: "peek",
      entryKind: "file",
      fileKind: "binary",
      canOpenLocally: true,
      targetTerminalName: "zsh",
      canInsertPath: true,
    });
    expect(localBinary.map((entry) => (entry.kind === "item" ? entry.label : "---"))).toEqual([
      "Reveal in Finder",
      "Copy path",
    ]);

    const webBinary = buildFileActionMenuItems({
      surface: "peek",
      entryKind: "file",
      fileKind: "binary",
      canOpenLocally: false,
      targetTerminalName: "zsh",
      canInsertPath: true,
    });
    expect(webBinary.map((entry) => (entry.kind === "item" ? entry.label : "---"))).toEqual([
      "Copy path",
    ]);
  });

  test("FilesRowContextMenu renders accessible menu items in exact order and dispatches handlers", () => {
    const onInsertPath = vi.fn();
    const onCopyRelativePath = vi.fn();
    const onClose = vi.fn();
    const items = buildFileActionMenuItems({
      surface: "rail",
      entryKind: "file",
      canOpenLocally: true,
      targetTerminalName: "SIGO-13 wrap-up",
      canInsertPath: true,
    });

    render(
      <FilesRowContextMenu
        name="pane-frame.tsx"
        x={120}
        y={180}
        items={items}
        handlers={{ onInsertPath, onCopyRelativePath }}
        onClose={onClose}
      />,
    );

    const menu = screen.getByRole("menu", { name: "pane-frame.tsx actions" });
    const renderedLabels = Array.from(menu.querySelectorAll('[role="menuitem"]')).map((el) =>
      el.querySelector(".files-action-menu-label")?.textContent?.trim(),
    );
    expect(renderedLabels).toEqual([
      "Peek",
      "Open as pane",
      "Insert path",
      "Copy path",
      "Copy relative path",
      "Open in editor",
      "Reveal in Finder",
    ]);
    expect(menu).toHaveTextContent("SIGO-13 wrap-up");

    fireEvent.click(screen.getByRole("menuitem", { name: /Insert path/ }));
    expect(onInsertPath).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("FileSelectionToolbar names the target terminal, formats range and single-line tooltips, and invokes Send/Copy", () => {
    const onSend = vi.fn();
    const onCopy = vi.fn();
    const { rerender } = render(
      <FileSelectionToolbar
        path="apps/web/src/features/workbench/workbench-layout.tsx"
        range={{ start: 18, end: 23 }}
        targetTerminalName="SIGO-13 wrap-up"
        canSend={true}
        onSend={onSend}
        onCopy={onCopy}
      />,
    );

    const toolbar = screen.getByRole("toolbar", { name: "Selection actions" });
    const sendBtn = screen.getByRole("button", { name: /Send to SIGO-13 wrap-up/ });
    expect(sendBtn).toHaveAttribute(
      "title",
      "Inserts apps/web/src/features/workbench/workbench-layout.tsx:18-23. Does not press Enter.",
    );
    fireEvent.click(sendBtn);
    expect(onSend).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(onCopy).toHaveBeenCalledTimes(1);
    expect(toolbar).toBeInTheDocument();

    rerender(
      <FileSelectionToolbar
        path="README.md"
        range={{ start: 7, end: 7 }}
        targetTerminalName="zsh"
        canSend={true}
        onSend={onSend}
        onCopy={onCopy}
      />,
    );
    expect(screen.getByRole("button", { name: /Send to zsh/ })).toHaveAttribute(
      "title",
      "Inserts README.md:7. Does not press Enter.",
    );
  });

  test("FilePeekSheet binary state hides Reveal in Finder when not local desktop host", () => {
    const binaryMeta = {
      root: "root-1",
      path: "tooling/fixtures/core-history.sqlite",
      kind: "binary" as const,
      size: 2048,
      mime: "application/octet-stream",
      lineCount: null,
      totalLineCount: null,
      truncated: false,
      sensitive: false,
      gitState: null,
      revision: 1,
      mtimeMs: 1_700_000_000_000,
    };
    render(
      <FilePeekSheet
        path="tooling/fixtures/core-history.sqlite"
        rootName="sigo"
        isRemoteComputer={false}
        canOpenLocally={false}
        readState={{
          status: "ready",
          meta: binaryMeta,
          error: undefined,
          document: {
            meta: binaryMeta,
            bytes: new Uint8Array(0),
            text: null,
            lines: null,
            gone: false,
            readAt: Date.now(),
          },
        }}
        onClose={() => {}}
      />,
    );

    expect(screen.getByText("Binary file, no preview")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reveal in Finder" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy path" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Open as pane/ })).not.toBeInTheDocument();
  });
});
