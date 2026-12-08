import { createFilesTreeModel } from "@sigo/files/client";
import type { FilesAgentWrite, FilesFileReadMeta, FilesRootInfo } from "@sigo/files/contract";
import { useFilesTreeSnapshot } from "@sigo/files/headless";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";

import {
  buildAgentWriteStatusStrip,
  createLiveFileWriteState,
  reconcileLiveFileWriteState,
  useLiveFileAgentWrite,
} from "./file-agent-write.ts";
import { FilePeekSheet } from "./file-peek-view.tsx";
import type { FileReadViewState } from "./file-read-query.ts";
import { FilesTreeView } from "./files-tree-view.tsx";

const ROOT_INFO: FilesRootInfo = {
  handle: "root-handle-1",
  name: "sigo-13",
  kind: "git",
  branch: "feat/sigo-13",
  isRemoteMachine: false,
  revision: 1,
};

function makeReadyTextState(path: string, text: string): FileReadViewState {
  const lines = text.length === 0 ? [] : text.replace(/\n$/, "").split("\n");
  const meta: FilesFileReadMeta = {
    root: ROOT_INFO.handle,
    path,
    kind: "text",
    mime: "text/plain",
    size: text.length,
    lineCount: lines.length,
    totalLineCount: lines.length,
    truncated: false,
    sensitive: false,
    gitState: "M",
    mtimeMs: 1_000,
    revision: 1,
  };
  return {
    status: "ready",
    meta,
    document: {
      meta,
      text,
      lines,
      bytes: new TextEncoder().encode(text),
      readAt: 1_000,
      gone: false,
    },
    error: undefined,
  };
}

afterEach(() => {
  cleanup();
});

describe("reconcileLiveFileWriteState & buildAgentWriteStatusStrip", () => {
  const claudeWrite: FilesAgentWrite = {
    path: "src/app.ts",
    agentName: "claude",
    updatedAt: 10_000,
    expiresAt: 14_000,
  };

  test("tracks just-written ranges across both arrival orders, refreshes within a burst, and clears on expiry or non-agent edits", () => {
    const key = "env-1\0root-1\0src/app.ts";
    let state = createLiveFileWriteState();

    // Initial open.
    state = reconcileLiveFileWriteState(state, {
      key,
      text: "line 1\nline 2\nline 3\n",
      gone: false,
      agentWrite: undefined,
      nowMs: 9_000,
    });
    expect(state.justWrittenRanges).toEqual([]);

    // Non-agent write never tints lines.
    state = reconcileLiveFileWriteState(state, {
      key,
      text: "line 1\nline 2 edited by user\nline 3\n",
      gone: false,
      agentWrite: undefined,
      nowMs: 9_500,
    });
    expect(state.justWrittenRanges).toEqual([]);

    // Order A: agentWrite arrives first, then refreshed file content arrives.
    state = reconcileLiveFileWriteState(state, {
      key,
      text: "line 1\nline 2 edited by user\nline 3\n",
      gone: false,
      agentWrite: claudeWrite,
      nowMs: 12_000,
    });
    expect(state.justWrittenRanges).toEqual([]);

    state = reconcileLiveFileWriteState(state, {
      key,
      text: "line 1\nline 2 edited by user\nline 3\nline 4 added\nline 5 added\n",
      gone: false,
      agentWrite: claudeWrite,
      nowMs: 12_050,
    });
    expect(state.justWrittenRanges).toEqual([{ start: 4, end: 5 }]);

    // Second write during the same active burst keeps original burst baseline so both hunks stay tinted.
    state = reconcileLiveFileWriteState(state, {
      key,
      text: "line 1 updated\nline 2 edited by user\nline 3\nline 4 added\nline 5 added\n",
      gone: false,
      agentWrite: { ...claudeWrite, updatedAt: 13_000, expiresAt: 17_000 },
      nowMs: 13_050,
    });
    expect(state.justWrittenRanges).toEqual([
      { start: 1, end: 1 },
      { start: 4, end: 5 },
    ]);

    // Expiry clears tinting and resets baseline.
    state = reconcileLiveFileWriteState(state, {
      key,
      text: "line 1 updated\nline 2 edited by user\nline 3\nline 4 added\nline 5 added\n",
      gone: false,
      agentWrite: undefined,
      nowMs: 17_000,
    });
    expect(state.justWrittenRanges).toEqual([]);

    // Order B: refetch finishes slightly before agentWrite notification arrives.
    state = reconcileLiveFileWriteState(state, {
      key,
      text: "line 1 updated\nline 2 edited by user\nline 3\nline 4 added\nline 5 added\nline 6\n",
      gone: false,
      agentWrite: undefined,
      nowMs: 20_000,
    });
    expect(state.justWrittenRanges).toEqual([]);

    state = reconcileLiveFileWriteState(state, {
      key,
      text: "line 1 updated\nline 2 edited by user\nline 3\nline 4 added\nline 5 added\nline 6\n",
      gone: false,
      agentWrite: { ...claudeWrite, agentName: null, updatedAt: 20_050, expiresAt: 24_050 },
      nowMs: 20_050,
    });
    expect(state.justWrittenRanges).toEqual([{ start: 6, end: 6 }]);
  });

  test("formats named and unnamed live status strips and suppresses them when gone", () => {
    expect(buildAgentWriteStatusStrip(claudeWrite, false)).toEqual({
      live: true,
      text: "claude is writing this file",
      right: "Updated just now",
    });
    expect(buildAgentWriteStatusStrip({ ...claudeWrite, agentName: null }, false)).toEqual({
      live: true,
      text: "An agent is writing this file",
      right: "Updated just now",
    });
    expect(buildAgentWriteStatusStrip(claudeWrite, true)).toBeUndefined();
    expect(buildAgentWriteStatusStrip(undefined, false)).toBeUndefined();
  });
});

describe("FilesTreeView & FilePeekSheet live agent write UI", () => {
  test("renders live dot with canonical accessible name in ready and changed-only trees, hides when offline or expired", () => {
    const model = createFilesTreeModel();
    model.setFocusedRoot("env-1:root-1", ROOT_INFO);
    model.setDirLoaded(
      "env-1:root-1",
      "",
      [
        { name: "workspace-layout.tsx", path: "workspace-layout.tsx", kind: "file" },
        { name: "README.md", path: "README.md", kind: "file" },
      ],
      false,
    );
    model.setRootChanges("env-1:root-1", {
      root: ROOT_INFO.handle,
      isGitRepo: true,
      entries: [{ path: "workspace-layout.tsx", status: "modified", added: 6, removed: 1 }],
      summary: { fileCount: 1, added: 6, removed: 1 },
      unavailable: false,
    });

    function TreeHarness() {
      const snapshot = useFilesTreeSnapshot(model);
      return <FilesTreeView model={model} snapshot={snapshot} />;
    }

    render(<TreeHarness />);
    expect(screen.queryByRole("img", { name: "An agent is writing this file" })).toBeNull();

    act(() => {
      model.setRootAgentWrites("env-1:root-1", [
        {
          path: "workspace-layout.tsx",
          agentName: "claude",
          updatedAt: 1_000,
          expiresAt: 5_000,
        },
      ]);
    });
    expect(screen.getByRole("img", { name: "An agent is writing this file" })).toBeTruthy();

    // Visible in Changed files only mode too (DeskFiles `files=changed`).
    act(() => {
      model.setChangedOnly(true);
    });
    expect(screen.getByRole("img", { name: "An agent is writing this file" })).toBeTruthy();

    // Hidden while offline (DeskFiles `files=offline`).
    act(() => {
      model.setOffline(true);
    });
    expect(screen.queryByRole("img", { name: "An agent is writing this file" })).toBeNull();

    // Restored when online, then cleared on expiry.
    act(() => {
      model.setOffline(false);
    });
    expect(screen.getByRole("img", { name: "An agent is writing this file" })).toBeTruthy();

    act(() => {
      model.setRootAgentWrites("env-1:root-1", []);
    });
    expect(screen.queryByRole("img", { name: "An agent is writing this file" })).toBeNull();
  });

  test("shows Peek live status strip and tints just-written lines via CodeLineViewer", () => {
    const model = createFilesTreeModel();
    model.setFocusedRoot("env-1:root-1", ROOT_INFO);

    function PeekHarness({ readState }: { readonly readState: FileReadViewState }) {
      const liveWrite = useLiveFileAgentWrite({
        model,
        environmentId: "env-1",
        rootHandle: ROOT_INFO.handle,
        path: "workspace-layout.tsx",
        readState,
      });
      return (
        <FilePeekSheet
          path="workspace-layout.tsx"
          rootName={ROOT_INFO.name}
          readState={readState}
          isRemoteComputer={false}
          onClose={() => {}}
          statusStrip={liveWrite.statusStrip}
          justWrittenRanges={
            liveWrite.justWrittenRanges.length > 0 ? liveWrite.justWrittenRanges : undefined
          }
        />
      );
    }

    const v0 = "const a = 1;\nconst b = 2;\nconst c = 3;\n";
    const v1 = "const a = 1;\nconst b = 20;\nconst d = 4;\nconst c = 3;\n";

    const { rerender, container } = render(
      <PeekHarness readState={makeReadyTextState("workspace-layout.tsx", v0)} />,
    );
    expect(screen.queryByText(/is writing this file/)).toBeNull();
    expect(container.querySelectorAll('[data-just-written="true"]')).toHaveLength(0);

    act(() => {
      model.setRootAgentWrites("env-1:root-1", [
        {
          path: "workspace-layout.tsx",
          agentName: "claude",
          updatedAt: 10_000,
          expiresAt: 14_000,
        },
      ]);
    });
    rerender(<PeekHarness readState={makeReadyTextState("workspace-layout.tsx", v1)} />);

    expect(screen.getByText("claude is writing this file")).toBeTruthy();
    expect(screen.getByText("Updated just now")).toBeTruthy();
    const tinted = Array.from(container.querySelectorAll('[data-just-written="true"]')).map((el) =>
      Number(el.getAttribute("data-line-number")),
    );
    expect(tinted).toEqual([2, 3]);

    // Clearing agentWrite removes both status strip and line tinting.
    act(() => {
      model.setRootAgentWrites("env-1:root-1", []);
    });
    expect(screen.queryByText(/is writing this file/)).toBeNull();
    expect(container.querySelectorAll('[data-just-written="true"]')).toHaveLength(0);
  });
});
