import {
  createFilesTreeModel,
  type FilesChannelClient,
  type FilesFileReadReply,
} from "@sigo/files/client";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, test, vi } from "vitest";

import { deferred } from "../../testing/deferred.ts";
import { fileReadQuery, refreshChanged, useLiveRoot } from "./file-queries.ts";

function reply(revision: number): FilesFileReadReply {
  return {
    meta: {
      root: "root",
      path: "file",
      size: 1,
      kind: "text",
      mime: "text/plain",
      lineCount: 1,
      totalLineCount: 1,
      truncated: false,
      gitState: null,
      revision,
      mtimeMs: revision,
      sensitive: false,
    },
    bytes: Uint8Array.of(revision),
    partial: false,
  };
}

test.each(["change", "overflow", "watch started"])(
  "%s during the first file read cannot leave stale content",
  async (cause) => {
    const first = deferred<FilesFileReadReply>();
    const watch = deferred<() => void>();
    const readFile = vi
      .fn<FilesChannelClient["readFile"]>()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue(reply(2));
    const files = {
      key: "computer",
      treeOf: createFilesTreeModel,
      client: {
        readFile,
        watchRoot: () => watch.promise,
        getState: () => ({ status: "open" }),
        subscribe: () => () => undefined,
      } as unknown as FilesChannelClient,
    };
    const queryClient = createTestQueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const view = renderHook(
      () => {
        const data = useQuery(fileReadQuery(files, "root", "file"));
        useLiveRoot(files, cause === "watch started" ? "root" : undefined, vi.fn());
        return data.data;
      },
      { wrapper },
    );
    await waitFor(() => expect(readFile).toHaveBeenCalledOnce());
    await act(async () => {
      if (cause === "watch started") watch.resolve(() => undefined);
      else
        refreshChanged(queryClient, files, "root", {
          overflow: cause === "overflow",
          gitMetaChanged: false,
          files: [{ path: "file", kind: "update" }],
        });
    });
    expect(readFile.mock.calls[0]?.[2]?.signal?.aborted).toBe(true);
    first.resolve(reply(1));
    await waitFor(() => expect(view.result.current?.meta.revision).toBe(2));
    expect(readFile).toHaveBeenCalledTimes(2);
    view.unmount();
    queryClient.clear();
  },
);
