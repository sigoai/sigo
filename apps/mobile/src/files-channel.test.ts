import {
  DaemonRpcError,
  FilesChangeStatus,
  FilesDiffLineKind,
  FilesEntryKind,
  FilesFileKind,
  FilesRootKind,
  FilesService,
  StatusCode,
} from "@sigo/daemon-protocol";
import { serveTestRpc } from "@sigo/daemon-protocol/testing";
import { chatFileSearch, chatImageReadBytes, FilesClientError } from "@sigo/files/client";
import type { FilesChangesSnapshot } from "@sigo/files/contract";
import { afterEach, describe, expect, test, vi } from "vitest";

const { clearMobileEnvironmentMock } = vi.hoisted(() => ({
  clearMobileEnvironmentMock: vi.fn(async () => undefined),
}));

vi.mock("./security/access-scopes.ts", () => ({
  clearMobileEnvironment: clearMobileEnvironmentMock,
}));

import { filesClientFor } from "./files-channel.ts";
import { fakeEnvironmentConnection } from "./test/environment-connection.ts";

const reference = { environmentId: "env", coreId: "core", terminalId: "t1" };

const sampleRoot = {
  handle: "root-1",
  name: "repo",
  kind: FilesRootKind.GIT,
  branch: "main",
  hasBranch: true,
  isRemoteMachine: false,
  revision: 1,
  rootPath: "/tmp/repo",
  hasRootPath: true,
};

describe("Mobile FilesService Protobuf contract", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  test("Files reads roots, directories, changes, diffs, chat mentions, and chat images over RPC", async () => {
    const calls: Array<{ method: string; input: unknown }> = [];
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(FilesService.method.openRoot, (input) => {
        calls.push({ method: "OpenRoot", input });
        return { root: sampleRoot };
      });
      server.handleUnary(FilesService.method.listDir, (input) => {
        calls.push({ method: "ListDir", input });
        return {
          root: input.root,
          path: input.path,
          entries: [
            {
              name: "README.md",
              path: "README.md",
              kind: FilesEntryKind.FILE,
              chain: [],
              size: 12,
              hasSize: true,
              ignored: true,
              hasIgnored: true,
            },
          ],
          truncated: false,
        };
      });
      server.handleServerStream(FilesService.method.watchChanges, async function* (input) {
        calls.push({ method: "WatchChanges", input });
        yield { frame: { case: "ready", value: { root: input.root } } };
        yield {
          frame: {
            case: "event",
            value: {
              root: input.root,
              seq: 1,
              snapshot: {
                root: input.root,
                isGitRepo: true,
                entries: [
                  {
                    path: "README.md",
                    status: FilesChangeStatus.MODIFIED,
                    added: 3,
                    hasAdded: true,
                    removed: 1,
                    hasRemoved: true,
                    binary: false,
                    hasBinary: true,
                  },
                ],
                summary: { fileCount: 1, added: 3, removed: 1 },
                unavailable: false,
              },
            },
          },
        };
      });
      server.handleServerStream(FilesService.method.readDiff, async function* (input) {
        calls.push({ method: "ReadDiff", input });
        yield {
          frame: {
            case: "meta",
            value: {
              meta: {
                root: input.root,
                path: input.path,
                status: FilesChangeStatus.MODIFIED,
                binary: false,
                oversized: false,
                sensitive: false,
                added: 1,
                removed: 0,
              },
              done: false,
            },
          },
        };
        yield {
          frame: {
            case: "hunks",
            value: {
              seq: 0,
              done: true,
              hunks: [
                {
                  oldStart: 1,
                  oldLines: 1,
                  newStart: 1,
                  newLines: 2,
                  header: "@@ -1,1 +1,2 @@",
                  lines: [
                    {
                      kind: FilesDiffLineKind.ADD,
                      text: "new line",
                      hasOldLine: false,
                      oldLine: 0,
                      hasNewLine: true,
                      newLine: 2,
                    },
                  ],
                },
              ],
            },
          },
        };
      });
      server.handleServerStream(FilesService.method.search, async function* (input) {
        calls.push({ method: "Search", input });
        yield {
          root: input.root,
          seq: 0,
          entries: [
            {
              path: "apps/mobile/src/files-channel.ts",
              name: "files-channel.ts",
              kind: FilesEntryKind.FILE,
              ignored: false,
              matches: [],
            },
          ],
          ancestors: ["apps/mobile/src"],
          done: true,
          totalMatches: 1,
          truncated: false,
        };
      });
      server.handleUnary(FilesService.method.resolveTerminalPath, (input) => {
        calls.push({ method: "ResolveTerminalPath", input });
        return { found: true, root: sampleRoot, relativePath: "diagram.png", matchedLiteral: true };
      });
      server.handleServerStream(FilesService.method.readFile, async function* (input) {
        calls.push({ method: "ReadFile", input });
        yield {
          frame: {
            case: "meta",
            value: {
              meta: {
                root: input.root,
                path: input.path,
                size: pngBytes.byteLength,
                kind: FilesFileKind.IMAGE,
                mime: "image/png",
                lineCount: 0,
                hasLineCount: false,
                totalLineCount: 0,
                hasTotalLineCount: false,
                truncated: false,
                gitState: "",
                revision: 1,
                mtimeMs: 1_790_000_000_000,
                sensitive: false,
              },
              done: false,
              partial: false,
            },
          },
        };
        yield {
          frame: {
            case: "chunk",
            value: { seq: 0, offset: 0, data: pngBytes, done: true },
          },
        };
      });
    });
    const environment = fakeEnvironmentConnection({ rpc });

    try {
      const client = filesClientFor(environment);
      expect(filesClientFor(environment)).toBe(client);
      const root = await client.openRoot(reference);
      expect(root).toEqual({
        handle: "root-1",
        name: "repo",
        kind: "git",
        branch: "main",
        isRemoteMachine: false,
        revision: 1,
        rootPath: "/tmp/repo",
      });

      const listed = await client.listDir(root.handle, "");
      expect(listed.entries).toEqual([
        { name: "README.md", path: "README.md", kind: "file", size: 12, ignored: true },
      ]);

      const snapshots: FilesChangesSnapshot[] = [];
      const stopChanges = await client.watchChanges(root.handle, (snap) => snapshots.push(snap));
      await vi.waitFor(() => expect(snapshots).toHaveLength(1));
      expect(snapshots[0]?.summary).toEqual({ fileCount: 1, added: 3, removed: 1 });
      stopChanges();

      const diff = await client.readDiff(root.handle, "README.md");
      expect(diff.hunks).toMatchObject([
        { header: "@@ -1,1 +1,2 @@", lines: [{ kind: "add", text: "new line", newLine: 2 }] },
      ]);

      const found = await chatFileSearch(
        client,
        reference,
        "/tmp/repo",
      )("files-channel", AbortSignal.timeout(5_000));
      expect(found.map((entry) => entry.mention)).toEqual(["apps/mobile/src/files-channel.ts"]);

      const image = await chatImageReadBytes(client, reference)(
        "/tmp/repo/diagram.png",
        AbortSignal.timeout(5_000),
      );
      expect(image).toEqual({ mime: "image/png", bytes: pngBytes });

      expect(calls.map((c) => c.method)).toEqual([
        "OpenRoot",
        "ListDir",
        "WatchChanges",
        "ReadDiff",
        "OpenRoot",
        "Search",
        "ResolveTerminalPath",
        "ReadFile",
      ]);
      client.dispose();
    } finally {
      rpc.dispose();
    }
  });

  test("maps domain errors, clears mobile access on device_revoked, and disposes on lease abort", async () => {
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(FilesService.method.listDir, (input) => {
        if (input.path === "../escape") {
          throw new DaemonRpcError(StatusCode.INVALID_ARGUMENT, "invalid_path", "Bad path.");
        }
        throw new DaemonRpcError(StatusCode.UNAUTHENTICATED, "device_revoked", "Revoked.");
      });
    });
    const controller = new AbortController();
    const lease = {
      scope: { origin: "https://sigo.example", environmentId: "env" },
      signal: controller.signal,
    } as NonNullable<ReturnType<typeof fakeEnvironmentConnection>["access"]>;
    const environment = fakeEnvironmentConnection({ rpc, access: lease });

    try {
      const client = filesClientFor(environment);
      await expect(client.listDir("root-1", "../escape")).rejects.toSatisfy(
        (error: unknown) => error instanceof FilesClientError && error.code === "invalid_path",
      );

      await expect(client.listDir("root-1", "")).rejects.toMatchObject({ code: "disconnected" });
      expect(clearMobileEnvironmentMock).toHaveBeenCalledExactlyOnceWith(lease);

      controller.abort();
      expect(client.getState().status).toBe("closed");
    } finally {
      rpc.dispose();
    }
  });
});
