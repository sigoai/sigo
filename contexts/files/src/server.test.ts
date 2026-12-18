import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import {
  decodeFilesFrame,
  encodeFilesFrame,
  FILES_CHANNEL_VERSION,
  type FilesResponseHeader,
} from "./contract.ts";
import {
  createFilesChannelSession,
  createFilesReader,
  createLocalWorktreeSource,
  FilesServiceError,
} from "./server.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function initGitRepo(dir: string): void {
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@sigo.local"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Sigo Test"], { cwd: dir, stdio: "ignore" });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("LocalWorktreeSource and FilesReader", () => {
  test("root.open resolves Git top-level from a nested cwd and reuses opaque handle for same root", async () => {
    const repo = makeTempDir("sigo-files-repo-");
    initGitRepo(repo);
    const nested = join(repo, "apps", "web", "src");
    mkdirSync(nested, { recursive: true });
    writeFileSync(join(repo, "README.md"), "# hello\n");

    const source = createLocalWorktreeSource();
    const reader = createFilesReader({
      source,
      resolveTerminal: async (ref) => {
        if (ref.terminalId === "t1") return { cwd: nested, isRemoteMachine: false };
        if (ref.terminalId === "t2") return { cwd: repo, isRemoteMachine: false };
        return undefined;
      },
    });

    const root1 = await reader.openRoot(
      { environmentId: "env-1", coreId: "core-1", terminalId: "t1" },
      new AbortController().signal,
    );
    const root2 = await reader.openRoot(
      { environmentId: "env-1", coreId: "core-1", terminalId: "t2" },
      new AbortController().signal,
    );

    expect(root1.kind).toBe("git");
    expect(root1.branch).toBe("main");
    expect(root1.isRemoteMachine).toBe(false);
    expect(root1.handle).toBe(root2.handle);
    // Handle must be opaque, not the filesystem path.
    expect(root1.handle).not.toContain(repo);
    expect(root1.handle).not.toContain("/");
  });

  test("root.open falls back to cwd outside a Git repository", async () => {
    const plainDir = makeTempDir("sigo-files-plain-");
    writeFileSync(join(plainDir, "notes.txt"), "plain\n");

    const reader = createFilesReader({
      source: createLocalWorktreeSource(),
      resolveTerminal: async () => ({ cwd: plainDir, isRemoteMachine: false }),
    });

    const root = await reader.openRoot(
      { environmentId: "env-1", coreId: "core-1", terminalId: "t1" },
      new AbortController().signal,
    );
    expect(root.kind).toBe("directory");
    expect(root.branch).toBeNull();

    const listing = await reader.listDir(root.handle, "", new AbortController().signal);
    expect(listing.entries).toEqual([{ name: "notes.txt", path: "notes.txt", kind: "file" }]);
  });

  test("dir.list compacts single-child folder chains up to 10 levels, marks ignored files, and lists symlinks as symlinks", async () => {
    const repo = makeTempDir("sigo-files-tree-");
    const outside = makeTempDir("sigo-files-outside-");
    initGitRepo(repo);
    writeFileSync(join(outside, "secret.txt"), "outside");
    writeFileSync(join(repo, ".gitignore"), "ignored-dir/\n*.log\n");
    mkdirSync(join(repo, "ignored-dir"), { recursive: true });
    writeFileSync(join(repo, "ignored-dir", "junk.txt"), "junk");
    writeFileSync(join(repo, "debug.log"), "log");
    writeFileSync(join(repo, ".env"), "SECRET=1\n");
    writeFileSync(join(repo, "README.md"), "readme\n");

    // 12-level single-child chain: c1/c2/.../c12/leaf.txt
    const chainParts = Array.from({ length: 12 }, (_, idx) => `c${idx + 1}`);
    const deepDir = join(repo, ...chainParts);
    mkdirSync(deepDir, { recursive: true });
    writeFileSync(join(deepDir, "leaf.txt"), "leaf");

    // Short 2-level chain with two files at bottom: apps/web -> [a.ts, b.ts]
    mkdirSync(join(repo, "apps", "web"), { recursive: true });
    writeFileSync(join(repo, "apps", "web", "a.ts"), "");
    writeFileSync(join(repo, "apps", "web", "b.ts"), "");

    // Inside and outside symlinks
    symlinkSync(join(repo, "README.md"), join(repo, "inside-link"));
    symlinkSync(outside, join(repo, "outside-link"));

    const reader = createFilesReader({
      source: createLocalWorktreeSource(),
      resolveTerminal: async () => ({ cwd: repo, isRemoteMachine: false }),
    });
    const root = await reader.openRoot(
      { environmentId: "env-1", coreId: "core-1", terminalId: "t1" },
      new AbortController().signal,
    );

    const rootList = await reader.listDir(root.handle, "", new AbortController().signal);
    expect(rootList.truncated).toBe(false);
    // .git is excluded from directory listings
    expect(rootList.entries.some((e) => e.name === ".git")).toBe(false);

    // Compacted 2-level chain
    expect(rootList.entries).toContainEqual({
      name: "apps/web",
      path: "apps/web",
      kind: "dir",
      chain: ["apps", "web"],
    });

    // 12-level chain stops at 10 levels on first listDir
    const c10 = chainParts.slice(0, 10);
    expect(rootList.entries).toContainEqual({
      name: c10.join("/"),
      path: c10.join("/"),
      kind: "dir",
      chain: c10,
    });

    // Expanding level 10 yields the remaining 2 levels compacted
    const restList = await reader.listDir(root.handle, c10.join("/"), new AbortController().signal);
    expect(restList.entries).toEqual([
      {
        name: "c11/c12",
        path: chainParts.join("/"),
        kind: "dir",
        chain: ["c11", "c12"],
      },
    ]);

    // Ignored directory and file are flagged, .env is listed normally
    expect(rootList.entries.find((e) => e.path === "ignored-dir")?.ignored).toBe(true);
    expect(rootList.entries.find((e) => e.path === "debug.log")?.ignored).toBe(true);
    expect(rootList.entries.find((e) => e.path === ".env")).toEqual({
      name: ".env",
      path: ".env",
      kind: "file",
    });

    // Symlinks are listed as symlinks and never followed as directory chains
    expect(rootList.entries.find((e) => e.path === "inside-link")?.kind).toBe("symlink");
    expect(rootList.entries.find((e) => e.path === "outside-link")?.kind).toBe("symlink");

    // Attempting to list through a symlink pointing outside the root is rejected with outside_root
    await expect(
      reader.listDir(root.handle, "outside-link", new AbortController().signal),
    ).rejects.toMatchObject({ code: "outside_root" });
  });

  test("dir.list rejects path traversal, unknown root handles, and enforces maxEntries truncation", async () => {
    const dir = makeTempDir("sigo-files-limit-");
    for (let i = 0; i < 12; i += 1) {
      writeFileSync(join(dir, `file-${String(i).padStart(2, "0")}.txt`), "");
    }

    const reader = createFilesReader({
      source: createLocalWorktreeSource(),
      resolveTerminal: async () => ({ cwd: dir, isRemoteMachine: false }),
      maxDirEntries: 5,
    });
    const root = await reader.openRoot(
      { environmentId: "env-1", coreId: "core-1", terminalId: "t1" },
      new AbortController().signal,
    );

    const listed = await reader.listDir(root.handle, "", new AbortController().signal);
    expect(listed.entries).toHaveLength(5);
    expect(listed.truncated).toBe(true);

    await expect(
      reader.listDir(root.handle, "../outside", new AbortController().signal),
    ).rejects.toMatchObject({ code: "invalid_path" });
    await expect(
      reader.listDir(root.handle, "/etc", new AbortController().signal),
    ).rejects.toMatchObject({ code: "invalid_path" });
    await expect(
      reader.listDir(root.handle, "a\0b", new AbortController().signal),
    ).rejects.toMatchObject({ code: "invalid_path" });
    await expect(
      reader.listDir("unknown-handle", "", new AbortController().signal),
    ).rejects.toMatchObject({ code: "root_not_found" });
  });

  test("dir.list respects cancellation and server-side deadline", async () => {
    const dir = makeTempDir("sigo-files-timeout-");
    const reader = createFilesReader({
      source: {
        resolveRoot: async () => ({
          rootPath: realpathSync(dir),
          name: "slow",
          kind: "directory",
          branch: null,
          isRemoteMachine: false,
        }),
        listDir: async (_root, _path, { signal }) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => {
              reject(new FilesServiceError("cancelled", "Aborted"));
            });
          }),
      },
      resolveTerminal: async () => ({ cwd: dir, isRemoteMachine: false }),
      dirListDeadlineMs: 40,
    });

    const root = await reader.openRoot(
      { environmentId: "env-1", coreId: "core-1", terminalId: "t1" },
      new AbortController().signal,
    );

    // Server deadline triggers timeout error
    await expect(
      reader.listDir(root.handle, "", new AbortController().signal),
    ).rejects.toMatchObject({ code: "timeout" });

    // Explicit caller abort triggers cancelled error
    const caller = new AbortController();
    const pending = reader.listDir(root.handle, "", caller.signal);
    caller.abort();
    await expect(pending).rejects.toMatchObject({ code: "cancelled" });
  });
});

describe("FilesChannelSession", () => {
  test("sends hello on start, executes root.open and dir.list, and supports cancel", async () => {
    const dir = makeTempDir("sigo-files-chan-");
    writeFileSync(join(dir, "hello.ts"), "export const x = 1;\n");

    const reader = createFilesReader({
      source: createLocalWorktreeSource(),
      resolveTerminal: async () => ({ cwd: dir, isRemoteMachine: false }),
    });

    const received: FilesResponseHeader[] = [];
    let closedReason: string | undefined;
    const session = createFilesChannelSession({
      reader,
      transport: {
        send(bytes) {
          received.push(decodeFilesFrame(bytes, "down").header);
          return 0;
        },
        drained: () => Promise.resolve(),
        close(reason) {
          closedReason = reason;
        },
      },
    });
    session.start();

    expect(received[0]).toMatchObject({ id: 0, op: "hello", version: FILES_CHANNEL_VERSION });

    session.receive(
      encodeFilesFrame({
        id: 1,
        op: "root.open",
        reference: { environmentId: "env-1", coreId: "core-1", terminalId: "t1" },
      }),
    );

    await expect
      .poll(() => received.find((msg) => msg.id === 1))
      .toMatchObject({ id: 1, op: "root.open.ok" });
    const opened = received.find((msg) => msg.id === 1);
    if (!opened || opened.op !== "root.open.ok") throw new Error("Expected root.open.ok");

    session.receive(
      encodeFilesFrame({ id: 2, op: "dir.list", root: opened.root.handle, path: "" }),
    );
    await expect
      .poll(() => received.find((msg) => msg.id === 2))
      .toEqual({
        id: 2,
        op: "dir.list.ok",
        root: opened.root.handle,
        path: "",
        entries: [{ name: "hello.ts", path: "hello.ts", kind: "file" }],
        truncated: false,
      });

    // Malformed binary frame ends channel with protocol_error
    session.receive(new Uint8Array([0, 0, 0, 1]));
    expect(closedReason).toBe("protocol_error");
    expect(received.at(-1)).toEqual({ id: 0, op: "end", reason: "protocol_error" });
  });
});
