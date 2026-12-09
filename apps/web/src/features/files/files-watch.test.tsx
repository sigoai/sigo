import {
  createFilesTreeModel,
  FilesClientError,
  filesDiffFilePrefixKey,
  filesReadFilePrefixKey,
  filesReadQueryKey,
  type FilesChannelClient,
  type FilesDirListReply,
} from "@sigo/files/client";
import type { FilesRootInfo, FilesWatchEvent } from "@sigo/files/contract";
import { useFilesWatch } from "@sigo/files/headless";
import { createTestQueryClient } from "@sigo/state/testing";
import { act, render } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import {
  filesChangesQueryKey,
  invalidateFilesQueriesOnWatchEvent,
  publishFilesWatchEvent,
  subscribeFilePathChanged,
} from "./files-watch.ts";

const ROOT_INFO: FilesRootInfo = {
  handle: "root-1",
  name: "repo",
  kind: "git",
  branch: "main",
  isRemoteMachine: false,
  revision: 1,
};

function createStubChannelClient(
  listHandler: (root: string, path: string) => Promise<FilesDirListReply>,
) {
  let pushEvent: ((event: FilesWatchEvent) => void) | undefined;
  const unsubscribed = vi.fn();
  const listCalls: string[] = [];

  const client: FilesChannelClient = {
    openRoot: vi.fn(),
    readFile: vi.fn(),
    readDiff: vi.fn(),
    search: vi.fn(),
    async listDir(root, path) {
      listCalls.push(path);
      return listHandler(root, path);
    },
    async watchRoot(_root, onEvent) {
      pushEvent = onEvent;
      return () => {
        pushEvent = undefined;
        unsubscribed();
      };
    },
    watchChanges: async () => () => undefined,
    getState: () => ({ status: "open", endReason: undefined }),
    subscribe: () => () => undefined,
    dispose: () => undefined,
  };

  return {
    client,
    listCalls,
    unsubscribed,
    emit(event: FilesWatchEvent) {
      pushEvent?.(event);
    },
  };
}

function WatchHarness(props: {
  readonly enabled: boolean;
  readonly client: FilesChannelClient;
  readonly model: ReturnType<typeof createFilesTreeModel>;
  readonly onWatchEvent?: (event: FilesWatchEvent) => void;
}) {
  useFilesWatch({
    enabled: props.enabled,
    client: props.client,
    model: props.model,
    rootKey: "local:root-1",
    rootHandle: "root-1",
    onWatchEvent: props.onWatchEvent,
  });
  return null;
}

describe("useFilesWatch and Web live-refresh integration", () => {
  test("refetches only affected loaded directories without flashing skeletons and unsubscribes on close", async () => {
    const model = createFilesTreeModel();
    model.setFocusedRoot("local:root-1", ROOT_INFO);
    model.setDirLoaded(
      "local:root-1",
      "",
      [
        { name: "src", path: "src", kind: "dir" },
        { name: "unloaded", path: "unloaded", kind: "dir" },
        { name: "README.md", path: "README.md", kind: "file" },
      ],
      false,
    );
    model.setExpanded("src", true);
    model.setDirLoaded(
      "local:root-1",
      "src",
      [{ name: "index.ts", path: "src/index.ts", kind: "file" }],
      false,
    );

    const observedEvents: FilesWatchEvent[] = [];
    const stub = createStubChannelClient(async (root, path) => {
      if (path === "src") {
        return {
          root,
          path,
          entries: [
            { name: "index.ts", path: "src/index.ts", kind: "file" },
            { name: "new-file.ts", path: "src/new-file.ts", kind: "file" },
          ],
          truncated: false,
        };
      }
      throw new FilesClientError("not_found", "Missing directory");
    });

    const rendered = render(
      <WatchHarness
        enabled={true}
        client={stub.client}
        model={model}
        onWatchEvent={(event) => observedEvents.push(event)}
      />,
    );

    // Wait for watchRoot promise to attach.
    await act(async () => {
      await Promise.resolve();
    });

    // Event touching loaded "src" and unloaded "unloaded": only "src" must be refetched.
    await act(async () => {
      stub.emit({
        root: "root-1",
        seq: 1,
        dirs: ["src", "unloaded"],
        files: [{ path: "src/new-file.ts", kind: "create" }],
        gitMetaChanged: true,
        changesChanged: true,
        branch: "feat/watch-live",
      });
      await Promise.resolve();
    });

    expect(stub.listCalls).toEqual(["src"]);
    expect(model.getDirState("local:root-1", "unloaded")).toBeUndefined();
    expect(model.getSnapshot().activeRoot?.branch).toBe("feat/watch-live");
    expect(
      model
        .getSnapshot()
        .rows.some((row) => row.kind === "entry" && row.entry.path === "src/new-file.ts"),
    ).toBe(true);
    expect(observedEvents).toHaveLength(1);

    // Closing rail unsubscribes immediately.
    rendered.rerender(<WatchHarness enabled={false} client={stub.client} model={model} />);
    expect(stub.unsubscribed).toHaveBeenCalledTimes(1);
    rendered.unmount();
  });

  test("invalidates only affected open-file queries and notifies subscribed open Peek paths", () => {
    const queryClient = createTestQueryClient();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    const openFileChanges: string[] = [];
    const otherFileChanges: string[] = [];

    const stopOpen = subscribeFilePathChanged("local", "root-1", "src/app.ts", (change) => {
      openFileChanges.push(`${change.kind}:${change.path}`);
    });
    const stopOther = subscribeFilePathChanged("local", "root-1", "README.md", (change) => {
      otherFileChanges.push(`${change.kind}:${change.path}`);
    });

    const event: FilesWatchEvent = {
      root: "root-1",
      seq: 2,
      dirs: ["src"],
      files: [{ path: "src/app.ts", kind: "update" }],
      gitMetaChanged: false,
      changesChanged: true,
    };

    invalidateFilesQueriesOnWatchEvent(queryClient, "local", event);
    publishFilesWatchEvent("local", event);

    expect(openFileChanges).toEqual(["update:src/app.ts"]);
    expect(otherFileChanges).toEqual([]);
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: filesReadFilePrefixKey("local", "root-1", "src/app.ts"),
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: filesDiffFilePrefixKey("local", "root-1", "src/app.ts"),
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: filesChangesQueryKey("local", "root-1"),
    });
    expect(invalidateSpy).not.toHaveBeenCalledWith({
      queryKey: filesReadFilePrefixKey("local", "root-1", "README.md"),
    });

    stopOpen();
    stopOther();
  });
});

test("watch invalidation cannot cross Services with the same Environment ID and root", () => {
  const queryClient = createTestQueryClient();
  const target = "browser:https://first.test:computer";
  const neighbor = "browser:https://second.test:computer";
  for (const env of [target, neighbor]) {
    queryClient.setQueryData(filesReadQueryKey(env, "root-1", "src/app.ts", 1), "read");
    queryClient.setQueryData([...filesDiffFilePrefixKey(env, "root-1", "src/app.ts"), 1], "diff");
    queryClient.setQueryData(filesChangesQueryKey(env, "root-1"), "changes");
  }
  invalidateFilesQueriesOnWatchEvent(queryClient, target, {
    root: "root-1",
    seq: 1,
    dirs: ["src"],
    files: [{ path: "src/app.ts", kind: "update" }],
    gitMetaChanged: true,
    changesChanged: true,
  });
  expect(
    queryClient.getQueryState(filesReadQueryKey(target, "root-1", "src/app.ts", 1))?.isInvalidated,
  ).toBe(true);
  expect(
    queryClient.getQueryState([...filesDiffFilePrefixKey(target, "root-1", "src/app.ts"), 1])
      ?.isInvalidated,
  ).toBe(true);
  expect(queryClient.getQueryState(filesChangesQueryKey(target, "root-1"))?.isInvalidated).toBe(
    true,
  );
  expect(
    queryClient.getQueryState(filesReadQueryKey(neighbor, "root-1", "src/app.ts", 1))
      ?.isInvalidated,
  ).toBe(false);
  expect(
    queryClient.getQueryState([...filesDiffFilePrefixKey(neighbor, "root-1", "src/app.ts"), 1])
      ?.isInvalidated,
  ).toBe(false);
  expect(queryClient.getQueryState(filesChangesQueryKey(neighbor, "root-1"))?.isInvalidated).toBe(
    false,
  );
});
