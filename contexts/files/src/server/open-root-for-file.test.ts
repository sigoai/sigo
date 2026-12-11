import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import { createFilesChannelClient, type FilesClientTransport } from "../client.ts";
import { createFilesChannelSession } from "./files-channel-session.ts";
import { createFilesReader } from "./files-reader.ts";
import { createLocalWorktreeSource } from "./local-worktree-source.ts";

// File pane root resolution (ADR-0039, SIGO-432):
// verifies `FilesRootInfo.rootPath` and `root.open_file` resolve absolute paths on the target core
// to the same opaque root handle as terminal `root.open`, returning canonical POSIX `relativePath`.

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function createTempRepo(): { readonly rawDir: string; readonly realDir: string } {
  const rawDir = mkdtempSync("/tmp/sigo-open-file-");
  tempDirs.push(rawDir);
  execFileSync("git", ["init", "-q"], { cwd: rawDir });
  mkdirSync(join(rawDir, "apps", "web"), { recursive: true });
  writeFileSync(join(rawDir, "apps", "web", "app.tsx"), "export const x = 1;\n");
  return { rawDir, realDir: realpathSync(rawDir) };
}

describe("FilesReader.openRootForFile and FilesChannelClient.openRootForFile (SIGO-432)", () => {
  test("resolves absolute file path inside a Git repo to the same root handle as openRoot and handles symlink prefixes", async () => {
    const { rawDir, realDir } = createTempRepo();
    const reader = createFilesReader({
      source: createLocalWorktreeSource(),
      resolveTerminal: async () => ({ cwd: join(rawDir, "apps", "web"), isRemoteMachine: false }),
      resolveFileTarget: async () => ({ isRemoteMachine: false }),
    });

    const controller = new AbortController();
    const termRoot = await reader.openRoot(
      { environmentId: "env-1", coreId: "core-1", address: "t1" },
      controller.signal,
    );
    expect(termRoot.rootPath).toBe(realDir);

    // Passing the pre-realpath `/tmp/...` path resolves to the exact same handle and canonical relativePath.
    const opened = await reader.openRootForFile?.(
      { environmentId: "env-1", coreId: "core-1", path: join(rawDir, "apps", "web", "app.tsx") },
      controller.signal,
    );
    expect(opened).toBeDefined();
    expect(opened?.root.handle).toBe(termRoot.handle);
    expect(opened?.root.rootPath).toBe(realDir);
    expect(opened?.relativePath).toBe("apps/web/app.tsx");

    // Deleted file whose parent directory still exists still resolves cleanly.
    const deleted = await reader.openRootForFile?.(
      { environmentId: "env-1", coreId: "core-1", path: join(rawDir, "apps", "web", "gone.tsx") },
      controller.signal,
    );
    expect(deleted?.root.handle).toBe(termRoot.handle);
    expect(deleted?.relativePath).toBe("apps/web/gone.tsx");

    // Rejects relative paths.
    await expect(
      reader.openRootForFile?.(
        { environmentId: "env-1", coreId: "core-1", path: "apps/web/app.tsx" },
        controller.signal,
      ),
    ).rejects.toMatchObject({ code: "invalid_path" });
  });

  test("round-trips root.open_file over FilesChannelSession and FilesChannelClient and reads the file", async () => {
    const { rawDir, realDir } = createTempRepo();
    const targetPath = join(rawDir, "apps", "web", "app.tsx");
    const reader = createFilesReader({
      source: createLocalWorktreeSource(),
      resolveTerminal: async () => undefined,
      resolveFileTarget: async () => ({ isRemoteMachine: false }),
      authorizeFilePanePath: async (target) => (target.path === targetPath ? "layout" : undefined),
    });

    let clientEvents: { open(): void; message(bytes: Uint8Array): void; close(): void } | undefined;

    const session = createFilesChannelSession({
      reader,
      transport: {
        send(bytes) {
          queueMicrotask(() => clientEvents?.message(bytes));
          return 0;
        },
        drained: async () => undefined,
        close() {
          queueMicrotask(() => clientEvents?.close());
        },
      },
    });

    const client = createFilesChannelClient({
      connect(events): FilesClientTransport {
        clientEvents = events;
        queueMicrotask(() => {
          events.open();
          session.start();
        });
        return {
          send(bytes) {
            queueMicrotask(() => session.receive(bytes));
          },
          close() {
            session.close();
          },
        };
      },
    });

    try {
      const opened = await client.openRootForFile?.(
        {
          environmentId: "env-1",
          coreId: "core-1",
          path: join(rawDir, "apps", "web", "app.tsx"),
        },
        { priority: "pane" },
      );
      expect(opened).toBeDefined();
      expect(opened?.root.rootPath).toBe(realDir);
      expect(opened?.relativePath).toBe("apps/web/app.tsx");

      const reply = await client.readFile(opened!.root.handle, opened!.relativePath, {
        priority: "pane",
      });
      expect(new TextDecoder().decode(reply.bytes)).toBe("export const x = 1;\n");
    } finally {
      client.dispose();
    }
  });

  test("rejects arbitrary paths outside authorized terminal roots and LayoutSnapshot file panes", async () => {
    const { rawDir } = createTempRepo();
    const outsideDir = mkdtempSync("/tmp/sigo-outside-");
    tempDirs.push(outsideDir);
    const outsideFile = join(outsideDir, "secret.txt");
    writeFileSync(outsideFile, "top-secret\n");

    const reader = createFilesReader({
      source: createLocalWorktreeSource(),
      resolveTerminal: async () => ({ cwd: join(rawDir, "apps", "web"), isRemoteMachine: false }),
      resolveFileTarget: async () => ({ isRemoteMachine: false }),
      authorizeFilePanePath: async () => undefined,
    });

    const controller = new AbortController();
    // Open a legitimate terminal root first.
    await reader.openRoot(
      { environmentId: "env-1", coreId: "core-1", address: "t1" },
      controller.signal,
    );

    // Arbitrary paths outside that root and not in LayoutSnapshot must fail closed with outside_root.
    await expect(
      reader.openRootForFile?.(
        { environmentId: "env-1", coreId: "core-1", path: "/etc/passwd" },
        controller.signal,
      ),
    ).rejects.toMatchObject({ code: "outside_root" });

    await expect(
      reader.openRootForFile?.(
        { environmentId: "env-1", coreId: "core-1", path: outsideFile },
        controller.signal,
      ),
    ).rejects.toMatchObject({ code: "outside_root" });
  });

  test("scopes non-repo LayoutSnapshot file panes strictly to the pinned file without exposing dirname(path) to dir.list", async () => {
    const standaloneDir = mkdtempSync("/tmp/sigo-standalone-");
    tempDirs.push(standaloneDir);
    const pinnedFile = join(standaloneDir, "notes.md");
    const siblingFile = join(standaloneDir, "sibling.txt");
    writeFileSync(pinnedFile, "# Pinned note\n");
    writeFileSync(siblingFile, "do not expose\n");

    const reader = createFilesReader({
      source: createLocalWorktreeSource(),
      resolveTerminal: async () => undefined,
      resolveFileTarget: async () => ({ isRemoteMachine: false }),
      authorizeFilePanePath: async (target) => (target.path === pinnedFile ? "layout" : undefined),
    });

    const controller = new AbortController();
    const opened = await reader.openRootForFile?.(
      { environmentId: "env-1", coreId: "core-1", path: pinnedFile },
      controller.signal,
    );
    expect(opened).toBeDefined();
    expect(opened?.relativePath).toBe("notes.md");

    // Reading the pinned file succeeds.
    const read = await reader.readFile(
      opened!.root.handle,
      opened!.relativePath,
      {},
      controller.signal,
    );
    const chunks: Uint8Array[] = [];
    for await (const chunk of read.chunks) chunks.push(chunk);
    expect(Buffer.concat(chunks).toString("utf8")).toBe("# Pinned note\n");

    // Listing dirname(path) or reading a sibling file through that handle is rejected.
    await expect(reader.listDir(opened!.root.handle, "", controller.signal)).rejects.toMatchObject({
      code: "outside_root",
    });

    await expect(
      reader.readFile(opened!.root.handle, "sibling.txt", {}, controller.signal),
    ).rejects.toMatchObject({ code: "outside_root" });
  });
});

describe("FilesReader.openRootForSpace and FilesChannelClient.openRootForSpace (SIGO-606)", () => {
  test("round-trips root.open_space over FilesChannelSession and returns the same handle as terminal root.open", async () => {
    const { rawDir, realDir } = createTempRepo();
    const reader = createFilesReader({
      source: createLocalWorktreeSource(),
      resolveTerminal: async () => ({ cwd: join(rawDir, "apps", "web"), isRemoteMachine: false }),
      resolveSpace: async (target) =>
        target.spaceId === "space-1"
          ? { cwd: join(rawDir, "apps", "web"), isRemoteMachine: false }
          : undefined,
    });

    let clientEvents: { open(): void; message(bytes: Uint8Array): void; close(): void } | undefined;
    const session = createFilesChannelSession({
      reader,
      transport: {
        send(bytes) {
          queueMicrotask(() => clientEvents?.message(bytes));
          return 0;
        },
        drained: async () => undefined,
        close() {
          queueMicrotask(() => clientEvents?.close());
        },
      },
    });
    const client = createFilesChannelClient({
      connect(events): FilesClientTransport {
        clientEvents = events;
        queueMicrotask(() => {
          events.open();
          session.start();
        });
        return {
          send(bytes) {
            queueMicrotask(() => session.receive(bytes));
          },
          close() {
            session.close();
          },
        };
      },
    });

    try {
      const termRoot = await client.openRoot({
        environmentId: "env-1",
        coreId: "core-1",
        address: "t1",
      });
      const spaceRoot = await client.openRootForSpace?.({
        environmentId: "env-1",
        coreId: "core-1",
        spaceId: "space-1",
      });
      expect(spaceRoot).toBeDefined();
      expect(spaceRoot?.handle).toBe(termRoot.handle);
      expect(spaceRoot?.rootPath).toBe(realDir);

      await expect(
        client.openRootForSpace?.({
          environmentId: "env-1",
          coreId: "core-1",
          spaceId: "missing-space",
        }),
      ).rejects.toMatchObject({ code: "root_not_found" });
    } finally {
      client.dispose();
    }
  });
});
