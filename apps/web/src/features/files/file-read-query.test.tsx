import {
  FilesClientError,
  type FilesChannelClient,
  type FilesFileReadOptions,
  type FilesFileReadReply,
} from "@sigo/files/client";
import type { FilesFileReadMeta } from "@sigo/files/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { focusManager, type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, test, vi } from "vitest";

import {
  filesReadAllKey,
  filesReadQueryKey,
  getLastReadFile,
  prefetchFilePreview,
  useFileRead,
} from "./file-read-query.ts";
import { publishFilesWatchEvent } from "./files-watch.ts";

function makeMeta(overrides: Partial<FilesFileReadMeta> = {}): FilesFileReadMeta {
  return {
    root: "r1",
    path: "src/app.ts",
    size: 12,
    kind: "text",
    mime: "text/plain",
    lineCount: 1,
    totalLineCount: 1,
    truncated: false,
    gitState: null,
    revision: 1,
    mtimeMs: 1_700_000_000_000,
    sensitive: false,
    ...overrides,
  };
}

function createStubClient(
  readImpl: (
    root: string,
    path: string,
    options?: FilesFileReadOptions,
  ) => Promise<FilesFileReadReply>,
): FilesChannelClient {
  return {
    openRoot: vi.fn(),
    listDir: vi.fn(),
    readFile: vi.fn(readImpl),
    readDiff: vi.fn(),
    search: vi.fn(),
    watchRoot: vi.fn(),
    watchChanges: vi.fn(),
    getState: () => ({ status: "open", endReason: undefined }),
    subscribe: () => () => undefined,
    dispose: () => undefined,
  };
}

function Harness({
  client,
  path,
  revision,
}: {
  readonly client: FilesChannelClient;
  readonly path: string;
  readonly revision: number;
}) {
  const state = useFileRead({
    enabled: true,
    client,
    environmentKey: "env-1",
    rootHandle: "r1",
    path,
    revision,
  });
  return (
    <div>
      <span data-testid="status">{state.status}</span>
      <span data-testid="meta-kind">{state.meta?.kind ?? "none"}</span>
      <span data-testid="text">{state.document?.text ?? ""}</span>
      <span data-testid="gone">{String(Boolean(state.document?.gone))}</span>
    </div>
  );
}

function withQueryClient(queryClient: QueryClient, node: ReactNode) {
  return <QueryClientProvider client={queryClient}>{node}</QueryClientProvider>;
}

describe("useFileRead and prefetchFilePreview", () => {
  test("surfaces first metadata frame immediately before chunks finish and caches in memory only", async () => {
    const queryClient = createTestQueryClient();
    let finishRead!: (reply: FilesFileReadReply) => void;

    const meta = makeMeta({ path: "src/demo.ts", lineCount: 2, totalLineCount: 2 });
    const client = createStubClient((_root, _path, opts) => {
      opts?.onMeta?.(meta);
      return new Promise<FilesFileReadReply>((resolve) => {
        finishRead = resolve;
      });
    });

    render(
      withQueryClient(queryClient, <Harness client={client} path="src/demo.ts" revision={1} />),
    );

    // Before chunks resolve, status is loading AND first-frame metadata is already available.
    await waitFor(() => {
      expect(screen.getByTestId("meta-kind").textContent).toBe("text");
    });
    expect(screen.getByTestId("status").textContent).toBe("loading");

    finishRead({ meta, bytes: new TextEncoder().encode("line1\nline2\n"), partial: false });
    await waitFor(() => {
      expect(screen.getByTestId("status").textContent).toBe("ready");
    });
    expect(screen.getByTestId("text").textContent).toBe("line1\nline2\n");

    // Stored in TanStack Query memory cache under canonical key and NEVER in localStorage.
    expect(
      queryClient.getQueryData(filesReadQueryKey("env-1", "r1", "src/demo.ts", 1)),
    ).toBeDefined();
    expect(localStorage.length).toBe(0);
  });

  test("never prefetches or caches sensitive files in TanStack Query", async () => {
    const queryClient = createTestQueryClient();
    const meta = makeMeta({ path: ".env", sensitive: true });
    const client = createStubClient(async () => ({
      meta,
      bytes: new TextEncoder().encode("SECRET=placeholder\n"),
      partial: false,
    }));

    // Prefetch is skipped completely for `.env`.
    await prefetchFilePreview(
      queryClient,
      client,
      { environmentKey: "env-1", rootHandle: "r1", path: ".env", revision: 1 },
      65_536,
      new AbortController().signal,
    );
    expect(client.readFile).not.toHaveBeenCalled();

    // Explicit open loads into ephemeral component state and NEVER populates QueryClient cache.
    render(withQueryClient(queryClient, <Harness client={client} path=".env" revision={1} />));
    await waitFor(() => {
      expect(screen.getByTestId("status").textContent).toBe("ready");
    });
    expect(screen.getByTestId("text").textContent).toBe("SECRET=placeholder\n");
    expect(queryClient.getQueriesData({ queryKey: filesReadAllKey("env-1") })).toEqual([]);
  });

  test("retains last read version in memory and transitions to gone when deleted on subsequent revision", async () => {
    const queryClient = createTestQueryClient();
    const meta = makeMeta({ path: "src/legacy.ts" });
    let deleted = false;
    const client = createStubClient(async () => {
      if (deleted) {
        throw new FilesClientError("not_found", "File not found.");
      }
      return {
        meta,
        bytes: new TextEncoder().encode("export const old = 1;\n"),
        partial: false,
      };
    });

    const { rerender } = render(
      withQueryClient(queryClient, <Harness client={client} path="src/legacy.ts" revision={1} />),
    );
    await waitFor(() => {
      expect(screen.getByTestId("status").textContent).toBe("ready");
    });
    expect(screen.getByTestId("text").textContent).toBe("export const old = 1;\n");

    // File is deleted and revision increments -> retains last read content with gone status.
    deleted = true;
    rerender(
      withQueryClient(queryClient, <Harness client={client} path="src/legacy.ts" revision={2} />),
    );
    await waitFor(() => {
      expect(screen.getByTestId("status").textContent).toBe("gone");
    });
    expect(screen.getByTestId("gone").textContent).toBe("true");
    expect(screen.getByTestId("text").textContent).toBe("export const old = 1;\n");
  });

  test("live-refreshes open sensitive files on watch update and transitions to gone on delete with zero cache", async () => {
    const queryClient = createTestQueryClient();
    const meta = makeMeta({ path: ".env", sensitive: true });
    let content = "SECRET=v1\n";
    const client = createStubClient(async () => ({
      meta,
      bytes: new TextEncoder().encode(content),
      partial: false,
    }));

    render(withQueryClient(queryClient, <Harness client={client} path=".env" revision={1} />));
    await waitFor(() => {
      expect(screen.getByTestId("status").textContent).toBe("ready");
    });
    expect(screen.getByTestId("text").textContent).toBe("SECRET=v1\n");

    // Watch update triggers live refetch into component state while QueryClient and lastReadMap stay empty.
    content = "SECRET=v2\n";
    publishFilesWatchEvent("env-1", {
      root: "r1",
      seq: 1,
      dirs: [""],
      files: [{ path: ".env", kind: "update" }],
      gitMetaChanged: false,
      changesChanged: false,
    });
    await waitFor(() => {
      expect(screen.getByTestId("text").textContent).toBe("SECRET=v2\n");
    });
    expect(queryClient.getQueriesData({ queryKey: filesReadAllKey("env-1") })).toEqual([]);
    expect(getLastReadFile(queryClient, "env-1", "r1", ".env")).toBeUndefined();

    // Watch delete retains last-read in-memory content in component state with gone status and zero cache.
    publishFilesWatchEvent("env-1", {
      root: "r1",
      seq: 2,
      dirs: [""],
      files: [{ path: ".env", kind: "delete" }],
      gitMetaChanged: false,
      changesChanged: false,
    });
    await waitFor(() => {
      expect(screen.getByTestId("status").textContent).toBe("gone");
    });
    expect(screen.getByTestId("gone").textContent).toBe("true");
    expect(screen.getByTestId("text").textContent).toBe("SECRET=v2\n");
    expect(queryClient.getQueriesData({ queryKey: filesReadAllKey("env-1") })).toEqual([]);
    expect(getLastReadFile(queryClient, "env-1", "r1", ".env")).toBeUndefined();
  });
});

test("window focus refetches an unwatched file but leaves an acknowledged watch in charge", async () => {
  const queryClient = createTestQueryClient();
  const path = "src/app.ts";
  const read = vi.fn(async () => ({
    meta: makeMeta(),
    bytes: new TextEncoder().encode("workspace"),
    partial: false,
  }));
  let ready = true;
  const client = { ...createStubClient(read), isWatchingRoot: () => ready };
  const view = render(
    withQueryClient(queryClient, <Harness client={client} path={path} revision={1} />),
  );

  try {
    await waitFor(() => expect(screen.getByTestId("status").textContent).toBe("ready"));
    const key = filesReadQueryKey("env-1", "r1", path, 1);
    const previous = queryClient.getQueryData(key);
    queryClient.setQueryData(key, previous, { updatedAt: 1 });

    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    expect(read).toHaveBeenCalledTimes(1);

    ready = false;
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  } finally {
    view.unmount();
    focusManager.setFocused(undefined);
    queryClient.clear();
  }
});
