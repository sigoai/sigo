import {
  buildFilesRootSnapshot,
  createFilesTreeModel,
  createMemoryFilesSnapshotCache,
  type FilesChannelClient,
  type FilesChannelState,
  type FilesDirListReply,
} from "@sigo/files/client";
import type { FilesChangesSnapshot, FilesRootInfo } from "@sigo/files/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { environmentClient } from "../environment/environment-api.ts";
import { publishFocusedTerminal } from "../workbench/focused-terminal.ts";
import { WorkbenchContext, type Workbench } from "../workbench/workbench-context.ts";
import { createWorkbenchStores, WorkbenchStoresProvider } from "../workbench/workbench-stores.tsx";
import { FilesRail } from "./files-rail.tsx";
import {
  clearAllFilesSnapshots,
  clearEnvironmentFilesSnapshots,
  setBrowserFilesSnapshotCacheForTests,
} from "./files-snapshot-idb.ts";

// Mock only the channel registry so we can inject a controllable FilesChannelClient at the transport seam.
let activeChannelClient: FilesChannelClient | undefined;
vi.mock("./files-channel-registry.ts", () => ({
  getFilesChannelClient: () => activeChannelClient,
  disposeFilesChannelClient: vi.fn(),
}));

let stores: ReturnType<typeof createWorkbenchStores>;
beforeEach(() => {
  stores = createWorkbenchStores();
});

afterEach(() => {
  cleanup();

  setBrowserFilesSnapshotCacheForTests(undefined);
  activeChannelClient = undefined;
});

function createWorkbenchFixture(environmentId = "env-offline-test"): Workbench {
  return {
    host: false,
    environmentId,
    local: true,
    localEnvironmentId: environmentId,
    service: undefined,
    relayAccount: undefined,
    client: environmentClient({ via: "local", environmentId }),
  };
}

interface ControllableChannel {
  readonly client: FilesChannelClient;
  readonly openRoot: ReturnType<typeof vi.fn>;
  readonly listDir: ReturnType<typeof vi.fn>;
  readonly readFile: ReturnType<typeof vi.fn>;
  readonly watchChanges: ReturnType<typeof vi.fn>;
  setState(next: FilesChannelState): void;
  pushChanges(snapshot: FilesChangesSnapshot): void;
}

function createControllableChannel(options: {
  rootFactory: () => FilesRootInfo;
  dirsFactory: (rootHandle: string, path: string) => FilesDirListReply;
  changesFactory: (rootHandle: string) => FilesChangesSnapshot;
}): ControllableChannel {
  let state: FilesChannelState = { status: "open", endReason: undefined };
  const listeners = new Set<() => void>();
  const changesListeners = new Set<(snap: FilesChangesSnapshot) => void>();

  const openRoot = vi.fn(async () => options.rootFactory());
  const listDir = vi.fn(async (rootHandle: string, path: string) =>
    options.dirsFactory(rootHandle, path),
  );
  const readFile = vi.fn(async () => {
    throw new Error("readFile must not be called while offline");
  });
  const watchRoot = vi.fn(async () => () => {});
  const search = vi.fn(async (rootHandle: string, query: string) => ({
    root: rootHandle,
    query,
    entries: [],
    ancestors: [],
    totalMatches: 0,
    truncated: false,
  }));
  const watchChanges = vi.fn(
    async (rootHandle: string, onSnapshot: (snap: FilesChangesSnapshot) => void) => {
      changesListeners.add(onSnapshot);
      onSnapshot(options.changesFactory(rootHandle));
      return () => {
        changesListeners.delete(onSnapshot);
      };
    },
  );

  const client: FilesChannelClient = {
    openRoot,
    listDir,
    readFile,
    readDiff: vi.fn(),
    search,
    watchRoot,
    watchChanges,
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose: vi.fn(),
  };

  return {
    client,
    openRoot,
    listDir,
    readFile,
    watchChanges,
    setState(next) {
      state = next;
      for (const listener of listeners) listener();
    },
    pushChanges(snapshot) {
      for (const listener of changesListeners) listener(snapshot);
    },
  };
}

describe("FilesRail offline last-known tree & auto-refresh", () => {
  test("keeps last known tree & Git marks when offline, blocks file opens with zero requests + explanation, and auto-refreshes on reconnect", async () => {
    const envId = "env-offline-1";
    const store = createMemoryFilesSnapshotCache({ now: () => 1_700_000_000_000 });
    setBrowserFilesSnapshotCacheForTests(store);

    let generation = 1;
    const channel = createControllableChannel({
      rootFactory: () => ({
        handle: `handle-gen-${generation}`,
        name: "sigo-13",
        kind: "git",
        branch: generation === 1 ? "feat/sigo-13" : "feat/reconnected",
        isRemoteMachine: false,
        revision: generation,
      }),
      dirsFactory: (rootHandle, dirPath) => {
        if (dirPath === "") {
          const base = [
            { name: "src", path: "src", kind: "dir" as const },
            { name: "README.md", path: "README.md", kind: "file" as const },
          ];
          if (generation >= 2) {
            base.push({ name: "reconnected.ts", path: "reconnected.ts", kind: "file" as const });
          }
          return { root: rootHandle, path: "", entries: base, truncated: false };
        }
        if (dirPath === "src") {
          const srcEntries = [{ name: "added.ts", path: "src/added.ts", kind: "file" as const }];
          if (generation >= 2) {
            srcEntries.push({
              name: "after-reconnect.ts",
              path: "src/after-reconnect.ts",
              kind: "file" as const,
            });
          }
          return { root: rootHandle, path: "src", entries: srcEntries, truncated: false };
        }
        return { root: rootHandle, path: dirPath, entries: [], truncated: false };
      },
      changesFactory: (rootHandle) => ({
        root: rootHandle,
        isGitRepo: true,
        entries:
          generation === 1
            ? [
                { path: "README.md", status: "modified", added: 2, removed: 0 },
                { path: "src/added.ts", status: "added", added: 5, removed: 0 },
              ]
            : [
                { path: "README.md", status: "modified", added: 2, removed: 0 },
                { path: "src/added.ts", status: "added", added: 5, removed: 0 },
                { path: "reconnected.ts", status: "added", added: 8, removed: 0 },
              ],
        summary:
          generation === 1
            ? { fileCount: 2, added: 7, removed: 0 }
            : { fileCount: 3, added: 15, removed: 0 },
        unavailable: false,
      }),
    });
    activeChannelClient = channel.client;

    publishFocusedTerminal(stores, {
      environmentId: envId,
      coreId: "core-1",
      address: "%1",
      cwd: null,
    });

    const queryClient = createTestQueryClient();
    const model = createFilesTreeModel();
    const workbench = createWorkbenchFixture(envId);
    const onPeekFile = vi.fn();

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <WorkbenchStoresProvider stores={stores}>
          <WorkbenchContext value={workbench}>
            <FilesRail
              open={true}
              computerOffline={false}
              onClose={() => {}}
              model={model}
              onPeekFile={onPeekFile}
            />
          </WorkbenchContext>
        </WorkbenchStoresProvider>
      </QueryClientProvider>,
    );

    // Wait for live tree + Git marks, then expand `src`.
    const readmeRow = await screen.findByRole("treeitem", { name: /README\.md.*Modified/ });
    expect(readmeRow).toBeTruthy();

    const srcRow = screen.getByRole("treeitem", { name: /src.*Contains changes/ });
    fireEvent.click(srcRow);
    await screen.findByRole("treeitem", { name: /added\.ts.*Added/ });

    // Wait for snapshot persistence to complete.
    await waitFor(async () => {
      const saved = await store.loadLatestForEnvironment(envId);
      expect(saved?.expandedPaths).toContain("src");
    });

    // Transition computer offline (simulating Host daemon disconnect).
    act(() => {
      channel.setState({ status: "reconnecting", endReason: undefined });
    });
    rerender(
      <QueryClientProvider client={queryClient}>
        <WorkbenchStoresProvider stores={stores}>
          <WorkbenchContext value={workbench}>
            <FilesRail
              open={true}
              computerOffline={true}
              onClose={() => {}}
              model={model}
              onPeekFile={onPeekFile}
            />
          </WorkbenchContext>
        </WorkbenchStoresProvider>
      </QueryClientProvider>,
    );

    // Offline notice matches DeskFiles `files=offline`.
    const notice = await screen.findByRole("status");
    expect(notice).toHaveTextContent("Computer offline");
    expect(notice).toHaveTextContent("Files open again when the computer is back.");

    // Tree rows and Git marks remain visible and muted (`data-quiet="true"`).
    const offlineReadme = screen.getByRole("treeitem", { name: /README\.md.*Modified/ });
    expect(offlineReadme).toHaveAttribute("data-quiet", "true");
    expect(within(offlineReadme).getByRole("img", { name: "Modified" })).toHaveTextContent("M");

    const offlineAdded = screen.getByRole("treeitem", { name: /added\.ts.*Added/ });
    expect(offlineAdded).toHaveAttribute("data-quiet", "true");

    // Hovering, clicking, or pressing Enter/Space on files sends ZERO file.read requests and shows explanation.
    fireEvent.pointerEnter(offlineReadme);
    fireEvent.click(offlineReadme);
    expect(channel.readFile).not.toHaveBeenCalled();
    expect(onPeekFile).not.toHaveBeenCalled();
    expect(screen.getByText(/Cannot open README\.md while offline/i)).toBeTruthy();

    fireEvent.keyDown(screen.getByRole("tree"), { key: "Enter" });
    fireEvent.keyDown(screen.getByRole("tree"), { key: " " });
    expect(channel.readFile).not.toHaveBeenCalled();
    expect(onPeekFile).not.toHaveBeenCalled();

    // Computer comes back online with a new Host daemon root handle and newly created files.
    generation = 2;
    act(() => {
      channel.setState({ status: "open", endReason: undefined });
    });
    rerender(
      <QueryClientProvider client={queryClient}>
        <WorkbenchStoresProvider stores={stores}>
          <WorkbenchContext value={workbench}>
            <FilesRail
              open={true}
              computerOffline={false}
              onClose={() => {}}
              model={model}
              onPeekFile={onPeekFile}
            />
          </WorkbenchContext>
        </WorkbenchStoresProvider>
      </QueryClientProvider>,
    );

    // Automatically refreshes without user action: offline banner disappears, expanded `src` preserved, new files appear!
    await screen.findByRole("treeitem", { name: /reconnected\.ts.*Added/ });
    await screen.findByRole("treeitem", { name: /after-reconnect\.ts/ });
    expect(screen.queryByText("Computer offline")).toBeNull();
    expect(screen.queryByText(/Cannot open README\.md while offline/i)).toBeNull();

    // Clicking a file now activates peek again.
    fireEvent.click(screen.getByRole("treeitem", { name: /README\.md.*Modified/ }));
    expect(onPeekFile).toHaveBeenCalledTimes(1);
  });

  test("hydrates last saved snapshot when mounted directly while offline and clears immediately on sign-out/revocation", async () => {
    const envId = "env-offline-hydrate";
    const fourMinAgo = Date.now() - 4 * 60_000;
    const store = createMemoryFilesSnapshotCache();
    await store.save(
      buildFilesRootSnapshot({
        rootKey: `${envId}:old-handle`,
        environmentId: envId,
        terminalKey: "core-1:%1",
        root: {
          handle: "old-handle",
          name: "sigo-13",
          kind: "git",
          branch: "feat/sigo-13",
          isRemoteMachine: false,
          revision: 1,
        },
        isRemoteComputer: false,
        directories: [
          {
            path: "",
            entries: [
              { name: "package.json", path: "package.json", kind: "file" },
              { name: "node_modules", path: "node_modules", kind: "dir", ignored: true },
            ],
            truncated: false,
          },
        ],
        expandedPaths: [],
        changes: {
          root: "old-handle",
          isGitRepo: true,
          entries: [{ path: "package.json", status: "modified", added: 1, removed: 0 }],
          summary: { fileCount: 1, added: 1, removed: 0 },
          unavailable: false,
        },
        savedAt: fourMinAgo,
      }),
    );
    setBrowserFilesSnapshotCacheForTests(store);

    const channel = createControllableChannel({
      rootFactory: () => {
        throw new Error("openRoot must not be called while offline");
      },
      dirsFactory: () => {
        throw new Error("listDir must not be called while offline");
      },
      changesFactory: () => {
        throw new Error("watchChanges must not be called while offline");
      },
    });
    channel.setState({ status: "reconnecting", endReason: undefined });
    activeChannelClient = channel.client;

    publishFocusedTerminal(stores, {
      environmentId: envId,
      coreId: "core-1",
      address: "%1",
      cwd: null,
    });

    const queryClient = createTestQueryClient();
    const model = createFilesTreeModel();
    const workbench = createWorkbenchFixture(envId);

    render(
      <QueryClientProvider client={queryClient}>
        <WorkbenchStoresProvider stores={stores}>
          <WorkbenchContext value={workbench}>
            <FilesRail open={true} computerOffline={true} onClose={() => {}} model={model} />
          </WorkbenchContext>
        </WorkbenchStoresProvider>
      </QueryClientProvider>,
    );

    // Hydrates from snapshot store without hitting the channel!
    await screen.findByRole("treeitem", { name: /package\.json.*Modified/ });
    expect(channel.openRoot).not.toHaveBeenCalled();
    expect(channel.listDir).not.toHaveBeenCalled();
    expect(
      screen.getByText("Showing files from 4 min ago. Files open again when the computer is back."),
    ).toBeTruthy();

    // Revocation clears both IndexedDB and in-memory tree immediately.
    await act(async () => {
      await clearEnvironmentFilesSnapshots(envId);
    });
    await waitFor(() => {
      expect(screen.queryByRole("treeitem", { name: /package\.json/ })).toBeNull();
    });
    expect(await store.list()).toEqual([]);

    // Sign-out clears everything cleanly too.
    await clearAllFilesSnapshots();
    expect(await store.list()).toEqual([]);
  });
});
