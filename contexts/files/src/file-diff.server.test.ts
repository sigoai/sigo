import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  CoreRpcError,
  createReadOnlyGitRunner,
  type CoreMachineTarget,
  type ReadOnlyGitResult,
  type ReadOnlyGitRunner,
} from "@sigo/environment/server";
import { afterEach, describe, expect, test } from "vitest";

import {
  decodeFilesFrame,
  encodeFilesFrame,
  FILES_DIFF_MAX_BYTES,
  filesDiffHunksSchema,
  type FilesFileDiffMeta,
  type FilesResponseHeader,
} from "./contract.ts";
import {
  createFilesChannelSession,
  createFilesReader,
  createLocalWorktreeSource,
  createMachineWorktreeSource,
  FilesServiceError,
  parseUnifiedDiff,
  synthesizeUntrackedDiff,
  type FilesChannelTransport,
} from "./server.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

function runGit(cwd: string, args: readonly string[]): void {
  execFileSync("git", [...args], {
    cwd,
    stdio: "ignore",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Diff Test",
      GIT_AUTHOR_EMAIL: "diff@sigo.local",
      GIT_COMMITTER_NAME: "Diff Test",
      GIT_COMMITTER_EMAIL: "diff@sigo.local",
    },
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("parseUnifiedDiff & synthesizeUntrackedDiff", () => {
  test("parses multi-hunk unified diff with context, additions, removals, single-line counts, and no-newline marker", () => {
    const patch = [
      "diff --git a/src/layout.ts b/src/layout.ts",
      "index 1111111..2222222 100644",
      "--- a/src/layout.ts",
      "+++ b/src/layout.ts",
      "@@ -1,4 +1,5 @@",
      " import { a } from './a';",
      "+import { b } from './b';",
      " ",
      "-const oldVal = 1;",
      "+const newVal = 2;",
      " export const ok = true;",
      "@@ -20 +21,2 @@ export function helper()",
      "-return 1;",
      "+return 2;",
      "+// trailing",
      "\\ No newline at end of file",
      "",
    ].join("\n");

    const parsed = parseUnifiedDiff(patch);
    expect(parsed.binary).toBe(false);
    expect(parsed.added).toBe(4);
    expect(parsed.removed).toBe(2);
    expect(parsed.hunks).toHaveLength(2);

    expect(parsed.hunks[0]).toEqual({
      header: "@@ -1,4 +1,5 @@",
      oldStart: 1,
      oldLines: 4,
      newStart: 1,
      newLines: 5,
      lines: [
        { kind: "context", oldLine: 1, newLine: 1, text: "import { a } from './a';" },
        { kind: "add", oldLine: null, newLine: 2, text: "import { b } from './b';" },
        { kind: "context", oldLine: 2, newLine: 3, text: "" },
        { kind: "remove", oldLine: 3, newLine: null, text: "const oldVal = 1;" },
        { kind: "add", oldLine: null, newLine: 4, text: "const newVal = 2;" },
        { kind: "context", oldLine: 4, newLine: 5, text: "export const ok = true;" },
      ],
    });

    expect(parsed.hunks[1]).toEqual({
      header: "@@ -20 +21,2 @@ export function helper()",
      oldStart: 20,
      oldLines: 1,
      newStart: 21,
      newLines: 2,
      lines: [
        { kind: "remove", oldLine: 20, newLine: null, text: "return 1;" },
        { kind: "add", oldLine: null, newLine: 21, text: "return 2;" },
        { kind: "add", oldLine: null, newLine: 22, text: "// trailing" },
      ],
    });
  });

  test("detects Git binary diff output and returns zero hunks", () => {
    const patch = [
      "diff --git a/assets/icon.bin b/assets/icon.bin",
      "index 0000000..1111111 100644",
      "Binary files a/assets/icon.bin and b/assets/icon.bin differ",
      "",
    ].join("\n");

    expect(parseUnifiedDiff(patch)).toEqual({
      binary: true,
      added: 0,
      removed: 0,
      hunks: [],
    });
  });

  test("synthesizes untracked text files as a single all-added hunk", () => {
    const empty = synthesizeUntrackedDiff("");
    expect(empty).toEqual({ hunks: [], added: 0, removed: 0 });

    const multi = synthesizeUntrackedDiff("first\r\nsecond\r\n");
    expect(multi).toEqual({
      added: 2,
      removed: 0,
      hunks: [
        {
          header: "@@ -0,0 +1,2 @@",
          oldStart: 0,
          oldLines: 0,
          newStart: 1,
          newLines: 2,
          lines: [
            { kind: "add", oldLine: null, newLine: 1, text: "first" },
            { kind: "add", oldLine: null, newLine: 2, text: "second" },
          ],
        },
      ],
    });
  });
});

describe("LocalWorktreeSource + FilesReader.readDiff", () => {
  test("computes diffs for modified, added, deleted, untracked, binary, oversized, unchanged, and unborn HEAD files with hardened git args", async () => {
    const base = makeTempDir("sigo-diff-local-");
    const repo = join(base, "repo");
    const outside = join(base, "outside");
    mkdirSync(repo, { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "secret.txt"), "top-secret\n");

    runGit(repo, ["init", "-b", "main"]);
    runGit(repo, ["config", "user.email", "diff@sigo.local"]);
    runGit(repo, ["config", "user.name", "Diff Test"]);

    writeFileSync(join(repo, "mod.ts"), "const a = 1;\nconst b = 2;\nconst c = 3;\n");
    writeFileSync(join(repo, "clean.ts"), "export const clean = true;\n");
    writeFileSync(join(repo, "gone.ts"), "export const oldOne = 1;\nexport const oldTwo = 2;\n");
    writeFileSync(join(repo, "blob.bin"), Buffer.from([0x00, 0x01, 0x02, 0x03]));
    const hugeBase = Array.from(
      { length: 2_600 },
      (_, i) => `line ${i + 1}: ${"x".repeat(220)}`,
    ).join("\n");
    writeFileSync(join(repo, "huge.txt"), `${hugeBase}\n`);
    writeFileSync(join(repo, ".env"), "KEY=old\n");
    runGit(repo, ["add", "-A"]);
    runGit(repo, ["commit", "-m", "initial"]);

    // Modify, stage-add, delete, untracked text, untracked binary, modified binary, modified oversized, sensitive, outside symlink.
    writeFileSync(
      join(repo, "mod.ts"),
      "const a = 1;\nconst b = 20;\nconst c = 3;\nconst d = 4;\n",
    );
    writeFileSync(join(repo, "staged.ts"), "export const staged = 1;\nexport const two = 2;\n");
    runGit(repo, ["add", "staged.ts"]);
    rmSync(join(repo, "gone.ts"));
    writeFileSync(join(repo, "untracked.ts"), "const fresh = true;\nconst ok = 2;\n");
    writeFileSync(join(repo, "untracked.bin"), Buffer.from([0x89, 0x50, 0x00, 0xff]));
    writeFileSync(join(repo, "blob.bin"), Buffer.from([0x00, 0x01, 0x02, 0x99, 0xaa]));
    writeFileSync(join(repo, "huge.txt"), `${hugeBase}\nextra modified line\n`);
    writeFileSync(join(repo, "huge-untracked.txt"), "y".repeat(FILES_DIFF_MAX_BYTES + 1024));
    writeFileSync(join(repo, ".env"), "KEY=new\n");
    symlinkSync(join(outside, "secret.txt"), join(repo, "escape.txt"));

    const baseGit = createReadOnlyGitRunner();
    const observedArgs: (readonly string[])[] = [];
    const spyingGit: ReadOnlyGitRunner = {
      async run(args, cwd, options): Promise<ReadOnlyGitResult> {
        observedArgs.push(args);
        return baseGit.run(args, cwd, options);
      },
    };

    const reader = createFilesReader({
      source: createLocalWorktreeSource({ gitRunner: spyingGit }),
      resolveTerminal: async () => ({ cwd: repo, isRemoteMachine: false }),
    });
    const ac = new AbortController();
    const rootInfo = await reader.openRoot(
      { environmentId: "env-1", coreId: "core-1", terminalId: "term-1" },
      ac.signal,
    );

    // 1. Modified file
    const modDiff = await reader.readDiff(rootInfo.handle, "mod.ts", ac.signal);
    expect(modDiff.meta).toMatchObject({
      root: rootInfo.handle,
      path: "mod.ts",
      status: "modified",
      added: 2,
      removed: 1,
      binary: false,
      oversized: false,
      untracked: false,
      sensitive: false,
    });
    expect(modDiff.hunks).toHaveLength(1);
    expect(modDiff.hunks[0]?.lines).toEqual([
      { kind: "context", oldLine: 1, newLine: 1, text: "const a = 1;" },
      { kind: "remove", oldLine: 2, newLine: null, text: "const b = 2;" },
      { kind: "add", oldLine: null, newLine: 2, text: "const b = 20;" },
      { kind: "context", oldLine: 3, newLine: 3, text: "const c = 3;" },
      { kind: "add", oldLine: null, newLine: 4, text: "const d = 4;" },
    ]);

    // Verify exact hardened git diff flags from SIGO-428 AC.
    expect(
      observedArgs.some(
        (args) =>
          args.includes("diff") &&
          args.includes("--no-ext-diff") &&
          args.includes("--no-textconv") &&
          args.includes("--no-color") &&
          args.includes("-U3") &&
          args.includes("HEAD") &&
          args.includes("mod.ts"),
      ),
    ).toBe(true);

    // 2. Staged added file
    const stagedDiff = await reader.readDiff(rootInfo.handle, "staged.ts", ac.signal);
    expect(stagedDiff.meta).toMatchObject({
      status: "added",
      added: 2,
      removed: 0,
      binary: false,
      oversized: false,
      untracked: false,
    });
    expect(stagedDiff.hunks[0]?.lines.every((line) => line.kind === "add")).toBe(true);

    // 3. Deleted tracked file (missing on disk, still produces removed hunk from HEAD)
    const deletedDiff = await reader.readDiff(rootInfo.handle, "gone.ts", ac.signal);
    expect(deletedDiff.meta).toMatchObject({
      status: "deleted",
      added: 0,
      removed: 2,
      binary: false,
      oversized: false,
    });
    expect(deletedDiff.hunks[0]?.lines).toEqual([
      { kind: "remove", oldLine: 1, newLine: null, text: "export const oldOne = 1;" },
      { kind: "remove", oldLine: 2, newLine: null, text: "export const oldTwo = 2;" },
    ]);

    // 4. Untracked text file (synthesized as all-added hunk)
    const untrackedDiff = await reader.readDiff(rootInfo.handle, "untracked.ts", ac.signal);
    expect(untrackedDiff.meta).toMatchObject({
      status: "untracked",
      added: 2,
      removed: 0,
      binary: false,
      oversized: false,
      untracked: true,
    });
    expect(untrackedDiff.hunks).toEqual([
      {
        header: "@@ -0,0 +1,2 @@",
        oldStart: 0,
        oldLines: 0,
        newStart: 1,
        newLines: 2,
        lines: [
          { kind: "add", oldLine: null, newLine: 1, text: "const fresh = true;" },
          { kind: "add", oldLine: null, newLine: 2, text: "const ok = 2;" },
        ],
      },
    ]);

    // 5. Binary changes (both modified tracked binary and untracked binary)
    const binMod = await reader.readDiff(rootInfo.handle, "blob.bin", ac.signal);
    expect(binMod.meta).toMatchObject({ binary: true, oversized: false, added: 0, removed: 0 });
    expect(binMod.hunks).toEqual([]);

    const binUntracked = await reader.readDiff(rootInfo.handle, "untracked.bin", ac.signal);
    expect(binUntracked.meta).toMatchObject({
      status: "untracked",
      binary: true,
      oversized: false,
      untracked: true,
    });
    expect(binUntracked.hunks).toEqual([]);

    // 6. Oversized > 512 KiB files (modified and untracked -> no diff hunks)
    const hugeMod = await reader.readDiff(rootInfo.handle, "huge.txt", ac.signal);
    expect(hugeMod.meta).toMatchObject({
      status: "modified",
      oversized: true,
      binary: false,
    });
    expect(hugeMod.hunks).toEqual([]);

    const hugeUntracked = await reader.readDiff(rootInfo.handle, "huge-untracked.txt", ac.signal);
    expect(hugeUntracked.meta).toMatchObject({
      status: "untracked",
      oversized: true,
      binary: false,
      untracked: true,
    });
    expect(hugeUntracked.hunks).toEqual([]);

    // 7. Sensitive file marks meta.sensitive = true
    const envDiff = await reader.readDiff(rootInfo.handle, ".env", ac.signal);
    expect(envDiff.meta.sensitive).toBe(true);
    expect(envDiff.meta.added).toBe(1);
    expect(envDiff.meta.removed).toBe(1);

    // 8. Unchanged file
    const cleanDiff = await reader.readDiff(rootInfo.handle, "clean.ts", ac.signal);
    expect(cleanDiff.meta).toMatchObject({ status: "unchanged", added: 0, removed: 0 });
    expect(cleanDiff.hunks).toEqual([]);

    // 9. Path safety: outside symlink & missing file fail closed
    await expect(reader.readDiff(rootInfo.handle, "escape.txt", ac.signal)).rejects.toThrow(
      FilesServiceError,
    );
    await expect(reader.readDiff(rootInfo.handle, "escape.txt", ac.signal)).rejects.toMatchObject({
      code: "outside_root",
    });
    await expect(reader.readDiff(rootInfo.handle, "missing.ts", ac.signal)).rejects.toMatchObject({
      code: "not_found",
    });
  });

  test("handles unborn HEAD repository cleanly for staged and untracked files", async () => {
    const base = makeTempDir("sigo-diff-unborn-");
    runGit(base, ["init", "-b", "main"]);
    writeFileSync(join(base, "staged.ts"), "export const a = 1;\n");
    runGit(base, ["add", "staged.ts"]);
    writeFileSync(join(base, "untracked.ts"), "export const b = 2;\n");

    const reader = createFilesReader({
      source: createLocalWorktreeSource(),
      resolveTerminal: async () => ({ cwd: base, isRemoteMachine: false }),
    });
    const ac = new AbortController();
    const rootInfo = await reader.openRoot(
      { environmentId: "env-1", coreId: "core-1", terminalId: "term-1" },
      ac.signal,
    );

    const staged = await reader.readDiff(rootInfo.handle, "staged.ts", ac.signal);
    expect(staged.meta).toMatchObject({ status: "added", added: 1, removed: 0 });
    expect(staged.hunks[0]?.lines).toEqual([
      { kind: "add", oldLine: null, newLine: 1, text: "export const a = 1;" },
    ]);

    const untracked = await reader.readDiff(rootInfo.handle, "untracked.ts", ac.signal);
    expect(untracked.meta).toMatchObject({ status: "untracked", added: 1, removed: 0 });
  });

  test("streams file.diff.meta + file.diff.chunk frames cleanly through FilesChannelSession", async () => {
    const base = makeTempDir("sigo-diff-session-");
    runGit(base, ["init", "-b", "main"]);
    runGit(base, ["config", "user.email", "diff@sigo.local"]);
    runGit(base, ["config", "user.name", "Diff Test"]);
    writeFileSync(join(base, "app.ts"), "const x = 1;\n");
    runGit(base, ["add", "-A"]);
    runGit(base, ["commit", "-m", "init"]);
    writeFileSync(join(base, "app.ts"), "const x = 2;\n");

    const reader = createFilesReader({
      source: createLocalWorktreeSource(),
      resolveTerminal: async () => ({ cwd: base, isRemoteMachine: false }),
    });

    const frames: { readonly header: FilesResponseHeader; readonly payload: Uint8Array }[] = [];
    const transport: FilesChannelTransport = {
      send(bytes) {
        frames.push(decodeFilesFrame(bytes, "down"));
        return 0;
      },
      async drained() {},
      close() {},
    };
    const session = createFilesChannelSession({ reader, transport });
    session.start();

    session.receive(
      encodeFilesFrame({
        id: 1,
        op: "root.open",
        reference: { environmentId: "env-1", coreId: "core-1", terminalId: "term-1" },
      }),
    );
    await expect.poll(() => frames.some((f) => f.header.op === "root.open.ok")).toBe(true);
    const rootFrame = frames.find((f) => f.header.op === "root.open.ok");
    if (!rootFrame || rootFrame.header.op !== "root.open.ok") {
      throw new Error("Expected root.open.ok");
    }

    session.receive(
      encodeFilesFrame({
        id: 2,
        op: "file.diff",
        root: rootFrame.header.root.handle,
        path: "app.ts",
      }),
    );

    await expect
      .poll(() => frames.some((f) => f.header.op === "file.diff.chunk" && f.header.done))
      .toBe(true);

    const metaFrame = frames.find((f) => f.header.op === "file.diff.meta");
    if (!metaFrame || metaFrame.header.op !== "file.diff.meta") {
      throw new Error("Expected file.diff.meta");
    }
    const meta: FilesFileDiffMeta = metaFrame.header.meta;
    expect(meta).toMatchObject({ path: "app.ts", status: "modified", added: 1, removed: 1 });

    const chunkPayloads = frames
      .filter((f) => f.header.op === "file.diff.chunk")
      .map((f) => f.payload);
    const merged = Buffer.concat(chunkPayloads).toString("utf8");
    const parsedHunks = filesDiffHunksSchema.parse(JSON.parse(merged));
    expect(parsedHunks).toHaveLength(1);
    expect(parsedHunks[0]?.lines).toEqual([
      { kind: "remove", oldLine: 1, newLine: null, text: "const x = 1;" },
      { kind: "add", oldLine: null, newLine: 1, text: "const x = 2;" },
    ]);
    session.close();
  });
});

describe("MachineWorktreeSource.readDiff", () => {
  test("computes modified, untracked, binary, and oversized diffs over CoreMachineTarget", async () => {
    const machine: CoreMachineTarget = {
      id: "machine-1",
      name: "dev-box",
      state: "connected",
      async exec(request) {
        const argv = request.argv;
        if (argv[0] === "realpath") {
          return {
            code: 0,
            timedOut: false,
            truncated: false,
            stdout: Buffer.from(`${argv[1]}\n`),
            stderr: Buffer.alloc(0),
          };
        }
        if (argv[0] === "wc" && argv[1] === "-c") {
          const target = argv[2] ?? "";
          const size = target.endsWith("huge.txt") ? FILES_DIFF_MAX_BYTES + 100 : 128;
          return {
            code: 0,
            timedOut: false,
            truncated: false,
            stdout: Buffer.from(` ${size} ${target}\n`),
            stderr: Buffer.alloc(0),
          };
        }
        if (argv[0] === "git") {
          if (argv.includes("rev-parse")) {
            return {
              code: 0,
              timedOut: false,
              truncated: false,
              stdout: Buffer.from("/srv/repo\n"),
              stderr: Buffer.alloc(0),
            };
          }
          if (argv.includes("symbolic-ref")) {
            return {
              code: 0,
              timedOut: false,
              truncated: false,
              stdout: Buffer.from("main\n"),
              stderr: Buffer.alloc(0),
            };
          }
          if (argv.includes("status")) {
            const pathArg = argv[argv.length - 1] ?? "";
            let out = "";
            if (pathArg === "mod.ts") {
              out = "1 .M N... 100644 100644 100644 aaa bbb mod.ts\0";
            } else if (pathArg === "untracked.ts") {
              out = "? untracked.ts\0";
            } else if (pathArg === "untracked.bin") {
              out = "? untracked.bin\0";
            } else if (pathArg === "huge.txt") {
              out = "1 .M N... 100644 100644 100644 aaa bbb huge.txt\0";
            }
            return {
              code: 0,
              timedOut: false,
              truncated: false,
              stdout: Buffer.from(out),
              stderr: Buffer.alloc(0),
            };
          }
          if (argv.includes("diff")) {
            const pathArg = argv[argv.length - 1] ?? "";
            const patch =
              pathArg === "mod.ts"
                ? [
                    "diff --git a/mod.ts b/mod.ts",
                    "--- a/mod.ts",
                    "+++ b/mod.ts",
                    "@@ -1,1 +1,1 @@",
                    "-const old = 1;",
                    "+const next = 2;",
                    "",
                  ].join("\n")
                : "";
            return {
              code: 0,
              timedOut: false,
              truncated: false,
              stdout: Buffer.from(patch),
              stderr: Buffer.alloc(0),
            };
          }
        }
        return {
          code: 1,
          timedOut: false,
          truncated: false,
          stdout: Buffer.alloc(0),
          stderr: Buffer.from("unexpected command"),
        };
      },
      async readFile(request) {
        if (request.path === "/srv/repo/untracked.ts") {
          return { text: "export const remote = true;\n", first: 1, last: 1, lines: 1 };
        }
        if (request.path === "/srv/repo/untracked.bin") {
          throw new CoreRpcError("not_text", "File is binary");
        }
        if (request.path === "/srv/repo/huge.txt") {
          return { text: "line 1\n", first: 1, last: 1, lines: 3_000 };
        }
        throw new CoreRpcError("not_found", "File not found");
      },
    };

    const source = createMachineWorktreeSource({
      machineId: "machine-1",
      resolveMachine: async () => machine,
    });
    const reader = createFilesReader({
      source: createLocalWorktreeSource(),
      resolveMachineSource: () => source,
      resolveTerminal: async () => ({
        cwd: "/srv/repo",
        isRemoteMachine: true,
        machineId: "machine-1",
        machineName: "dev-box",
      }),
    });

    const ac = new AbortController();
    const rootInfo = await reader.openRoot(
      { environmentId: "env-1", coreId: "machine-1", terminalId: "term-r" },
      ac.signal,
    );

    const mod = await reader.readDiff(rootInfo.handle, "mod.ts", ac.signal);
    expect(mod.meta).toMatchObject({ status: "modified", added: 1, removed: 1, binary: false });
    expect(mod.hunks[0]?.lines).toEqual([
      { kind: "remove", oldLine: 1, newLine: null, text: "const old = 1;" },
      { kind: "add", oldLine: null, newLine: 1, text: "const next = 2;" },
    ]);

    const untracked = await reader.readDiff(rootInfo.handle, "untracked.ts", ac.signal);
    expect(untracked.meta).toMatchObject({
      status: "untracked",
      added: 1,
      removed: 0,
      untracked: true,
    });

    const binary = await reader.readDiff(rootInfo.handle, "untracked.bin", ac.signal);
    expect(binary.meta).toMatchObject({ status: "untracked", binary: true, oversized: false });
    expect(binary.hunks).toEqual([]);

    const huge = await reader.readDiff(rootInfo.handle, "huge.txt", ac.signal);
    expect(huge.meta).toMatchObject({ status: "modified", oversized: true, binary: false });
    expect(huge.hunks).toEqual([]);
  });
});
