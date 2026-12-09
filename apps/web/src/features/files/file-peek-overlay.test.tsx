import {
  createFilesTreeModel,
  type FilesChannelClient,
  type FilesFileReadReply,
} from "@sigo/files/client";
import type { FilesFileReadMeta, FilesRootInfo, FilesWatchEvent } from "@sigo/files/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import { WorkbenchContext, type Workbench } from "../workbench/workbench-context.ts";
import { createWorkbenchStores, WorkbenchStoresProvider } from "../workbench/workbench-stores.tsx";
import { FilePeekOverlay } from "./file-peek-overlay.tsx";
import type { FilePeekTarget } from "./file-peek-state.ts";

let activeChannelClient: FilesChannelClient;

vi.mock("./files-channel-registry.ts", () => ({
  getFilesChannelClient: () => activeChannelClient,
  disposeFilesChannelClient: vi.fn(),
}));

vi.mock("../desktop/use-desktop-bridge.ts", () => ({
  useDesktopBridge: () => undefined,
}));

vi.mock("../workbench/focused-terminal.ts", () => ({
  useFocusedTerminal: () => undefined,
}));

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const ROOT_A: FilesRootInfo = {
  handle: "root-A",
  name: "repo-a",
  kind: "git",
  branch: "main",
  isRemoteMachine: false,
  revision: 1,
  rootPath: "/repos/repo-a",
};

const ROOT_B: FilesRootInfo = {
  handle: "root-B",
  name: "repo-b",
  kind: "git",
  branch: "main",
  isRemoteMachine: false,
  revision: 1,
  rootPath: "/repos/repo-b",
};

function makeMeta(root: string, path: string): FilesFileReadMeta {
  return {
    root,
    path,
    size: 16,
    kind: "text",
    mime: "text/plain",
    lineCount: 1,
    totalLineCount: 1,
    truncated: false,
    gitState: null,
    revision: 1,
    mtimeMs: 1_700_000_000_000,
    sensitive: false,
  };
}

function makeWorkbench(): Workbench {
  const client = {
    target: { via: "local", environmentId: "env-1" },
  } as unknown as EnvironmentClient;
  return {
    environmentId: "env-1",
    localEnvironmentId: "env-1",
    local: true,
    client,
    computer: () => client,
  } as unknown as Workbench;
}

describe("FilePeekOverlay fallback watch and unmount cleanup", () => {
  test("watches target root B when Files rail is open on a different root A, refreshing content and agent-write status live", async () => {
    const model = createFilesTreeModel();
    model.setFocusedRoot("core-1:t1", ROOT_A);

    let fileText = "const version = 1;\n";
    let watchHandler: ((event: FilesWatchEvent) => void) | undefined;
    const stopWatch = vi.fn();
    const watchRoot = vi.fn(async (_root: string, onEvent: (event: FilesWatchEvent) => void) => {
      watchHandler = onEvent;
      return stopWatch;
    });
    const readFile = vi.fn(async (root: string, path: string): Promise<FilesFileReadReply> => ({
      meta: makeMeta(root, path),
      bytes: new TextEncoder().encode(fileText),
      partial: false,
    }));

    activeChannelClient = {
      openRoot: vi.fn(),
      listDir: vi.fn(),
      readFile,
      readDiff: vi.fn(),
      search: vi.fn(),
      watchRoot,
      watchChanges: vi.fn(),
      trackOpenFile: vi.fn(() => () => undefined),
      getState: () => ({ status: "open", endReason: undefined }),
      subscribe: () => () => undefined,
      dispose: () => undefined,
    };

    const targetB: FilePeekTarget = {
      environmentId: "env-1",
      rootHandle: ROOT_B.handle,
      rootName: ROOT_B.name,
      rootPath: ROOT_B.rootPath,
      path: "src/b.ts",
      revision: 1,
      isRemoteComputer: false,
      origin: "rail",
    };

    const queryClient = createTestQueryClient();
    const rendered = render(
      <QueryClientProvider client={queryClient}>
        <WorkbenchStoresProvider stores={createWorkbenchStores()}>
          <WorkbenchContext value={makeWorkbench()}>
            <FilePeekOverlay
              target={targetB}
              model={model}
              railOpen={true}
              sidebarCollapsed={false}
              onSelectPath={() => undefined}
              onClose={() => undefined}
            />
          </WorkbenchContext>
        </WorkbenchStoresProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("const version = 1;")).toBeTruthy();
    });
    expect(watchRoot).toHaveBeenCalledWith(ROOT_B.handle, expect.any(Function), expect.any(Object));

    // Deliver a live watch event with agentWrites + file update on root-B while rail stays open on root-A.
    fileText = "const version = 2;\n";
    act(() => {
      watchHandler?.({
        root: ROOT_B.handle,
        seq: 1,
        dirs: ["src"],
        files: [{ path: "src/b.ts", kind: "update" }],
        gitMetaChanged: false,
        changesChanged: false,
        agentWrites: [
          {
            path: "src/b.ts",
            agentName: "Claude",
            updatedAt: Date.now(),
            expiresAt: Date.now() + 4_000,
          },
        ],
      });
    });

    await waitFor(() => {
      expect(screen.getByText("const version = 2;")).toBeTruthy();
    });
    expect(screen.getByText("Claude is writing this file")).toBeTruthy();

    rendered.unmount();
    expect(stopWatch).toHaveBeenCalledTimes(1);
  });

  test("does not duplicate watchRoot when Files rail is open on the same root, and cleans up resize drag listeners on unmount", async () => {
    const model = createFilesTreeModel();
    model.setFocusedRoot("core-1:t1", ROOT_A);

    const watchRoot = vi.fn(async () => () => undefined);
    activeChannelClient = {
      openRoot: vi.fn(),
      listDir: vi.fn(),
      readFile: vi.fn(async (root: string, path: string) => ({
        meta: makeMeta(root, path),
        bytes: new TextEncoder().encode("const ok = true;\n"),
        partial: false,
      })),
      readDiff: vi.fn(),
      search: vi.fn(),
      watchRoot,
      watchChanges: vi.fn(),
      trackOpenFile: vi.fn(() => () => undefined),
      getState: () => ({ status: "open", endReason: undefined }),
      subscribe: () => () => undefined,
      dispose: () => undefined,
    };

    const targetA: FilePeekTarget = {
      environmentId: "env-1",
      rootHandle: ROOT_A.handle,
      rootName: ROOT_A.name,
      rootPath: ROOT_A.rootPath,
      path: "src/a.ts",
      revision: 1,
      isRemoteComputer: false,
      origin: "rail",
    };

    const queryClient = createTestQueryClient();
    const rendered = render(
      <QueryClientProvider client={queryClient}>
        <WorkbenchStoresProvider stores={createWorkbenchStores()}>
          <WorkbenchContext value={makeWorkbench()}>
            <FilePeekOverlay
              target={targetA}
              model={model}
              railOpen={true}
              sidebarCollapsed={false}
              onSelectPath={() => undefined}
              onClose={() => undefined}
            />
          </WorkbenchContext>
        </WorkbenchStoresProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("const ok = true;")).toBeTruthy();
    });
    expect(watchRoot).not.toHaveBeenCalled();

    // Start a resize drag and unmount before pointerup: detached listeners must NOT persist width after unmount.
    const resizeHandle = rendered.container.querySelector('[data-slot="file-peek-resize"]');
    expect(resizeHandle).not.toBeNull();
    fireEvent.pointerDown(resizeHandle!, { clientX: 500 });
    fireEvent.pointerMove(window, { clientX: 420 });
    rendered.unmount();

    fireEvent.pointerUp(window, { clientX: 420 });
    expect(localStorage.getItem("sigo:files:peek-width")).toBeNull();
  });
});
