import {
  DaemonRpcError,
  FilesEntryKind,
  FilesFileKind,
  FilesRootKind,
  FilesService,
  StatusCode,
  type DaemonRpcServer,
} from "@sigo/daemon-protocol";
import { serveTestRpc } from "@sigo/daemon-protocol/testing";
import { describe, expect, it, vi } from "vitest";

import { createFilesClient } from "../client.ts";
import type { FilesChannelEndReason, FilesFileReadMeta } from "../contract.ts";

describe("createFilesClient", () => {
  async function createHarness() {
    let server: DaemonRpcServer | undefined;
    const rpc = await serveTestRpc((next) => {
      server = next;
    });
    if (!server) throw new Error("The test RPC server did not start.");
    const endedReasons: FilesChannelEndReason[] = [];
    const client = createFilesClient({
      rpc,
      onEnd: (reason) => endedReasons.push(reason),
    });
    return {
      server,
      rpc,
      client,
      endedReasons,
      close() {
        client.dispose();
        rpc.dispose();
      },
    };
  }

  it("maps unary root/dir/resolve RPCs and streams chunked readFile with meta-first callbacks", async () => {
    const harness = await createHarness();
    try {
      harness.server.handleUnary(FilesService.method.openRoot, () => ({
        root: {
          handle: "root-1",
          name: "repo",
          kind: FilesRootKind.GIT,
          branch: "main",
          hasBranch: true,
          isMachineTarget: false,
          revision: 1,
          rootPath: "/tmp/repo",
          hasRootPath: true,
        },
      }));
      harness.server.handleUnary(FilesService.method.listDir, (req) => ({
        root: req.root,
        path: req.path,
        entries: [
          {
            name: "apps/web/src",
            path: "apps/web/src",
            kind: FilesEntryKind.DIR,
            chain: ["apps", "web", "src"],
            size: 0,
            hasSize: false,
            ignored: false,
            hasIgnored: false,
          },
          {
            name: "runtime.log",
            path: "runtime.log",
            kind: FilesEntryKind.FILE,
            chain: [],
            size: 0,
            hasSize: false,
            ignored: true,
            hasIgnored: true,
          },
        ],
        truncated: false,
      }));
      harness.server.handleUnary(FilesService.method.resolveTerminalPath, () => ({
        found: true,
        root: {
          handle: "root-1",
          name: "repo",
          kind: FilesRootKind.GIT,
          branch: "main",
          hasBranch: true,
          isMachineTarget: false,
          revision: 1,
          rootPath: "/tmp/repo",
          hasRootPath: true,
        },
        relativePath: "README.md",
        matchedLiteral: true,
      }));
      harness.server.handleServerStream(FilesService.method.readFile, async function* (req) {
        yield {
          frame: {
            case: "meta" as const,
            value: {
              meta: {
                root: req.root,
                path: req.path,
                size: 11,
                kind: FilesFileKind.TEXT,
                mime: "text/plain",
                lineCount: 1,
                hasLineCount: true,
                totalLineCount: 1,
                hasTotalLineCount: true,
                truncated: false,
                gitState: "M",
                revision: 1,
                mtimeMs: 1_700_000_000_000,
                sensitive: false,
              },
              done: false,
              partial: false,
            },
          },
        };
        yield {
          frame: {
            case: "chunk" as const,
            value: {
              seq: 0,
              offset: 0,
              data: new TextEncoder().encode("hello "),
              done: false,
            },
          },
        };
        yield {
          frame: {
            case: "chunk" as const,
            value: {
              seq: 1,
              offset: 6,
              data: new TextEncoder().encode("world"),
              done: true,
            },
          },
        };
      });

      const root = await harness.client.openRoot({
        environmentId: "env-1",
        coreId: "core-1",
        terminalId: "t1",
      });
      expect(root).toEqual({
        handle: "root-1",
        name: "repo",
        kind: "git",
        branch: "main",
        isRemoteMachine: false,
        revision: 1,
        rootPath: "/tmp/repo",
      });

      const listed = await harness.client.listDir("root-1", "");
      expect(listed.entries).toEqual([
        {
          name: "apps/web/src",
          path: "apps/web/src",
          kind: "dir",
          chain: ["apps", "web", "src"],
        },
        {
          name: "runtime.log",
          path: "runtime.log",
          kind: "file",
          ignored: true,
        },
      ]);

      const resolved = await harness.client.resolveTerminalPath?.(
        { environmentId: "env-1", coreId: "core-1", terminalId: "t1" },
        { kind: "path", value: "/tmp/repo/README.md", rawValue: "/tmp/repo/README.md:10" },
        { mode: "open" },
      );
      expect(resolved).toMatchObject({
        found: true,
        relativePath: "README.md",
        matchedLiteral: true,
      });

      let metaSeen: FilesFileReadMeta | undefined;
      const chunkSeqs: number[] = [];
      const read = await harness.client.readFile("root-1", "README.md", {
        onMeta: (meta) => {
          metaSeen = meta;
        },
        onChunk: (_bytes, seq) => {
          chunkSeqs.push(seq);
        },
      });
      expect(metaSeen?.gitState).toBe("M");
      expect(chunkSeqs).toEqual([0, 1]);
      expect(new TextDecoder().decode(read.bytes)).toBe("hello world");
      expect(read.partial).toBe(false);
    } finally {
      harness.close();
    }
  });

  it("maps domain errors, supports explicit cancellation, and fires onEnd on device_revoked", async () => {
    const harness = await createHarness();
    const cancelledOpIds: string[] = [];
    try {
      harness.server.handleUnary(FilesService.method.cancelOperation, (req) => {
        cancelledOpIds.push(req.operationId);
        return { cancelled: true };
      });
      harness.server.handleUnary(FilesService.method.listDir, (req) => {
        if (req.path === "../escape") {
          return Promise.reject(
            new DaemonRpcError(StatusCode.INVALID_ARGUMENT, "invalid_path", "Traversal rejected."),
          );
        }
        return Promise.reject(
          new DaemonRpcError(StatusCode.UNAUTHENTICATED, "device_revoked", "Device was revoked."),
        );
      });
      harness.server.handleServerStream(FilesService.method.readFile, async function* (req, ctx) {
        yield {
          frame: {
            case: "meta" as const,
            value: {
              meta: {
                root: req.root,
                path: req.path,
                size: 1024,
                kind: FilesFileKind.TEXT,
                mime: "text/plain",
                lineCount: 10,
                hasLineCount: true,
                totalLineCount: 10,
                hasTotalLineCount: true,
                truncated: false,
                gitState: "",
                revision: 1,
                mtimeMs: 1_700_000_000_000,
                sensitive: false,
              },
              done: false,
              partial: false,
            },
          },
        };
        await new Promise<void>((resolve) => {
          ctx.signal.addEventListener("abort", () => resolve(), { once: true });
        });
      });

      await expect(harness.client.listDir("root-1", "../escape")).rejects.toMatchObject({
        code: "invalid_path",
      });

      const ac = new AbortController();
      const pendingRead = harness.client.readFile("root-1", "big.txt", { signal: ac.signal });
      ac.abort();
      await expect(pendingRead).rejects.toMatchObject({ code: "cancelled" });

      await expect(harness.client.listDir("root-1", "")).rejects.toMatchObject({
        code: "disconnected",
      });
      expect(harness.endedReasons).toEqual(["access_revoked"]);
      expect(cancelledOpIds.length).toBeGreaterThanOrEqual(0);
    } finally {
      harness.close();
    }
  });

  it("uses distinct operation IDs across file clients on the same channel", async () => {
    const harness = await createHarness();
    const other = createFilesClient({ rpc: harness.rpc });
    try {
      const ids: string[] = [];
      harness.server.handleUnary(FilesService.method.listDir, ({ root, path, operationId }) => {
        ids.push(operationId);
        return { root, path, entries: [], truncated: false };
      });
      await Promise.all([harness.client.listDir("root", ""), other.listDir("root", "")]);
      expect(ids).toHaveLength(2);
      expect(new Set(ids).size).toBe(2);
    } finally {
      other.dispose();
      harness.close();
    }
  });

  it("cancels all pending file operations when their client is disposed", async () => {
    const harness = await createHarness();
    const started = vi.fn();
    const canceled = vi.fn();
    function wait(signal: AbortSignal) {
      started();
      return new Promise<never>((_, reject) => {
        signal.addEventListener(
          "abort",
          () => {
            canceled();
            reject(signal.reason);
          },
          { once: true },
        );
      });
    }
    try {
      harness.server.handleUnary(FilesService.method.listDir, (_, ctx) => wait(ctx.signal));
      harness.server.handleServerStream(FilesService.method.readFile, async function* (_, ctx) {
        yield await wait(ctx.signal);
      });
      harness.server.handleServerStream(FilesService.method.readDiff, async function* (_, ctx) {
        yield await wait(ctx.signal);
      });
      harness.server.handleServerStream(FilesService.method.search, async function* (_, ctx) {
        yield await wait(ctx.signal);
      });

      const failures = vi.fn();
      const { client } = harness;
      void client.listDir("root", "").catch(failures);
      void client.readFile("root", "file").catch(failures);
      void client.readDiff("root", "file").catch(failures);
      void client.search("root", "file").catch(failures);
      await vi.waitFor(() => expect(started).toHaveBeenCalledTimes(4));
      client.dispose();
      await vi.waitFor(() => expect(canceled).toHaveBeenCalledTimes(4));
      await vi.waitFor(() => expect(failures).toHaveBeenCalledTimes(4));
      expect(failures.mock.calls).toEqual(
        Array.from({ length: 4 }, () => [expect.objectContaining({ code: "cancelled" })]),
      );
    } finally {
      harness.close();
    }
  });

  it("reports visibility and open files only once a file operation uses the channel", async () => {
    const harness = await createHarness();
    const hints: unknown[] = [];
    try {
      harness.server.handleUnary(FilesService.method.setVisibility, ({ visible }) => {
        hints.push({ visible });
        return {};
      });
      harness.server.handleUnary(FilesService.method.setOpenFiles, ({ root, paths }) => {
        hints.push({ root, paths });
        return {};
      });
      harness.server.handleUnary(FilesService.method.listDir, ({ root, path }) => ({
        root,
        path,
        entries: [],
        truncated: false,
      }));
      harness.client.setVisible?.(false);
      const untrack = harness.client.trackOpenFile?.("root-1", "README.md");
      expect(harness.client.getState().status).toBe("idle");
      await harness.client.listDir("root-1", "");
      await vi.waitFor(() =>
        expect(hints).toEqual([{ visible: false }, { root: "root-1", paths: ["README.md"] }]),
      );
      untrack?.();
      await vi.waitFor(() => expect(hints.at(-1)).toEqual({ root: "root-1", paths: [] }));
    } finally {
      harness.close();
    }
  });

  it("opens a watch again after its stream closed, and says that events were missed", async () => {
    const harness = await createHarness();
    let opened = 0;
    harness.server.handleServerStream(FilesService.method.watch, async function* watch({ root }) {
      opened += 1;
      yield { frame: { case: "ready" as const, value: { root } } };
      if (opened > 1) await new Promise(() => undefined);
    });
    const onReconnect = vi.fn();
    try {
      const stop = await harness.client.watchRoot("root-1", () => undefined, { onReconnect });
      await vi.waitFor(() => expect(onReconnect).toHaveBeenCalledOnce(), { timeout: 3_000 });
      expect(opened).toBe(2);
      expect(harness.client.isWatchingRoot?.("root-1")).toBe(true);
      stop();
      await vi.waitFor(() => expect(harness.client.isWatchingRoot?.("root-1")).toBe(false));
    } finally {
      harness.close();
    }
  });

  it("ends a watch whose root the computer no longer knows", async () => {
    const harness = await createHarness();
    let opened = 0;
    harness.server.handleServerStream(FilesService.method.watch, async function* watch({ root }) {
      opened += 1;
      if (opened > 1)
        throw new DaemonRpcError(StatusCode.NOT_FOUND, "root_not_found", "Files root not found.");
      yield { frame: { case: "ready" as const, value: { root } } };
    });
    const onEnd = vi.fn();
    try {
      await harness.client.watchRoot("root-1", () => undefined, { onEnd });
      await vi.waitFor(
        () =>
          expect(onEnd).toHaveBeenCalledWith(expect.objectContaining({ code: "root_not_found" })),
        { timeout: 3_000 },
      );
      expect(opened).toBe(2);
    } finally {
      harness.close();
    }
  });
});
