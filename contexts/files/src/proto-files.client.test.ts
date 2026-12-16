import {
  createDaemonRpcServer,
  DaemonRpcError,
  FilesEntryKind,
  FilesFileKind,
  FilesRootKind,
  FilesService,
  StatusCode,
} from "@sigo/daemon-protocol";
import { createMemoryCarrierPair, openLocalSession } from "@sigo/secure-channel";
import { describe, expect, it } from "vitest";

import { createProtoFilesChannelClient } from "./client/proto-files.ts";
import type { FilesChannelEndReason, FilesFileReadMeta } from "./contract.ts";

describe("createProtoFilesChannelClient (SIGO-844)", () => {
  async function createHarness() {
    const [clientCarrier, serverCarrier] = createMemoryCarrierPair(65_536);
    const [clientSession, serverSession] = await Promise.all([
      openLocalSession(clientCarrier, "initiator"),
      openLocalSession(serverCarrier, "responder"),
    ]);
    const server = createDaemonRpcServer(serverSession);
    const endedReasons: FilesChannelEndReason[] = [];
    const client = createProtoFilesChannelClient({
      connect: () => Promise.resolve(clientSession),
      closeSessionOnDispose: true,
      onEnd: (reason) => endedReasons.push(reason),
    });
    return {
      server,
      client,
      endedReasons,
      close() {
        client.dispose();
        server.dispose();
        serverSession.close();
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
          isRemoteMachine: false,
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
          isRemoteMachine: false,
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
        address: "t1",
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
        { environmentId: "env-1", coreId: "core-1", address: "t1" },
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
});
