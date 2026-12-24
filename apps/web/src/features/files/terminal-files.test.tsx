import { createFilesTreeModel, type FilesChannelClient } from "@sigo/files/client";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, test, vi } from "vitest";

import { PeekProvider, usePeek } from "../peek/peek-slot.tsx";
import { SpaceFilesContext, type SpaceFiles } from "./space-files.ts";
import { useNamedFiles } from "./terminal-files.ts";

const terminal = { environmentId: "e", coreId: "c", terminalId: "t1" };
const root = {
  handle: "h",
  environmentId: "e",
  machineTarget: "local",
  machineLabel: "This computer",
  name: "repo",
  rootPath: "/home/ada/repo",
  branch: "main",
  isGitRepo: true,
};

function setup(resolved: unknown) {
  const resolve = vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => resolved);
  const tree = createFilesTreeModel();
  const client = { resolveTerminalPath: resolve } as unknown as FilesChannelClient;
  const space: SpaceFiles = {
    files: { client, treeOf: () => tree, key: "e" },
    tree,
    environmentId: "e",
    coreId: "c",
    openAsPane: () => undefined,
    insertPath: () => undefined,
  };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={createTestQueryClient()}>
      <PeekProvider>
        <SpaceFilesContext value={space}>{children}</SpaceFilesContext>
      </PeekProvider>
    </QueryClientProvider>
  );
  const { result } = renderHook(() => ({ named: useNamedFiles(terminal), peek: usePeek() }), {
    wrapper,
  });
  return { result, resolve };
}

test("a file that a message names counts from the folder of its agent", () => {
  const { result } = setup({ found: false });
  act(() => result.current.named?.openNamed("/home/ada/repo")({ file: "src/a.ts", line: 3 }));
  expect(result.current.peek.target).toMatchObject({
    kind: "file",
    reference: { environmentId: "e", coreId: "c", path: "/home/ada/repo/src/a.ts" },
    line: 3,
  });
  act(() => result.current.named?.openNamed(undefined)({ file: "/etc/hosts", diff: true }));
  expect(result.current.peek.target).toMatchObject({
    reference: { path: "/etc/hosts" },
    changes: true,
  });
});

test("only the computer knows the home folder", async () => {
  const { result, resolve } = setup({ found: true, root, relativePath: "b.md" });
  act(() => result.current.named?.openNamed("/x")({ file: "~/repo/b.md" }));
  await waitFor(() =>
    expect(result.current.peek.target).toMatchObject({
      reference: { path: "/home/ada/repo/b.md" },
    }),
  );
  expect(resolve.mock.calls[0]?.[1]).toMatchObject({ kind: "path", value: "~/repo/b.md" });
});

test("a number that is part of the name of a file is no line", async () => {
  const file = { kind: "path", value: "/r/a", rawValue: "/r/a:3", line: 3 } as const;
  const { result } = setup({ found: true, root, relativePath: "a:3", matchedLiteral: true });
  await act(async () => result.current.named?.terminal.open(file));
  expect(result.current.peek.target).toMatchObject({ reference: { path: "/home/ada/repo/a:3" } });
  expect(result.current.peek.target).not.toHaveProperty("line", 3);
});
