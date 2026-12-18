import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";

import { CoreRpcError, type CoreMachineTarget } from "@sigo/environment/server";
import { afterEach, describe, expect, test } from "vitest";

import { createTestRepoFixture, type TestRepoFixture } from "../test/remote-fixture.ts";
import { FILES_TEXT_MAX_LINES } from "./contract.ts";
import {
  createFilesReader,
  createLocalWorktreeSource,
  createMachineWorktreeSource,
  FilesServiceError,
} from "./server.ts";

const fixtures: TestRepoFixture[] = [];

function makeFixture(): TestRepoFixture {
  const fx = createTestRepoFixture("sigo-machine-source-");
  fixtures.push(fx);
  return fx;
}

afterEach(() => {
  for (const fx of fixtures.splice(0)) {
    fx.cleanup();
  }
});

interface MockMachineOptions {
  readonly id?: string;
  readonly name?: string;
  state?: string;
  readonly windowsRoot?: string;
  readonly localRepoDir?: string;
  readonly recordExec?: {
    argv: readonly string[];
    cwd?: string | null;
    env?: Readonly<Record<string, string>>;
  }[];
  readonly recordRead?: { path: string; offset?: number; limit?: number }[];
}

function createLocalBackedMachine(options: MockMachineOptions): CoreMachineTarget {
  const id = options.id ?? "machine-box-1";
  const name = options.name ?? "box";
  const windowsRoot = options.windowsRoot;
  const localRepoDir = options.localRepoDir;

  function toLocalPath(remotePath: string): string {
    if (windowsRoot && localRepoDir && remotePath.startsWith(windowsRoot)) {
      const rest = remotePath.slice(windowsRoot.length).replaceAll("\\", "/").replace(/^\/+/, "");
      return rest ? resolve(localRepoDir, rest) : localRepoDir;
    }
    return remotePath;
  }

  return {
    id,
    name,
    get state() {
      return options.state ?? "connected";
    },
    sourceCoreId: "host-core",
    since_ms: null,
    why: null,
    host: name,
    version: "0.1.23",
    async exec(request, signal) {
      options.recordExec?.push({
        argv: request.argv,
        ...(request.cwd !== undefined && { cwd: request.cwd }),
        ...(request.env && { env: request.env }),
      });
      if (signal.aborted) {
        return {
          code: null,
          timedOut: false,
          truncated: false,
          stdout: Buffer.alloc(0),
          stderr: Buffer.from("aborted"),
        };
      }
      if ((options.state ?? "connected") !== "connected") {
        throw new CoreRpcError("unavailable", "machine disconnected");
      }

      const [bin, ...args] = request.argv;
      if (!bin) {
        return {
          code: 1,
          timedOut: false,
          truncated: false,
          stdout: Buffer.alloc(0),
          stderr: Buffer.alloc(0),
        };
      }

      const cwd = request.cwd ? toLocalPath(request.cwd) : undefined;
      const mappedArgs = args.map((arg) =>
        windowsRoot && arg.startsWith(windowsRoot) ? toLocalPath(arg) : arg,
      );
      try {
        let stdout = execFileSync(bin, mappedArgs, {
          cwd,
          input: request.input,
          stdio: ["pipe", "pipe", "pipe"],
          maxBuffer: 16 * 1024 * 1024,
        });
        if (windowsRoot && localRepoDir && bin === "git" && args.includes("--show-toplevel")) {
          stdout = Buffer.from(`${windowsRoot}\n`, "utf8");
        }
        return {
          code: 0,
          timedOut: false,
          truncated: false,
          stdout,
          stderr: Buffer.alloc(0),
        };
      } catch (error) {
        const err = error as { status?: number; stdout?: Buffer; stderr?: Buffer };
        return {
          code: typeof err.status === "number" ? err.status : 1,
          timedOut: false,
          truncated: false,
          stdout: err.stdout ?? Buffer.alloc(0),
          stderr: err.stderr ?? Buffer.alloc(0),
        };
      }
    },
    async readFile(request) {
      options.recordRead?.push({
        path: request.path,
        ...(request.offset !== undefined && { offset: request.offset }),
        ...(request.limit !== undefined && { limit: request.limit }),
      });
      if ((options.state ?? "connected") !== "connected") {
        throw new CoreRpcError("unavailable", "machine disconnected");
      }
      const localPath = toLocalPath(request.path);
      let st;
      try {
        st = statSync(localPath);
      } catch {
        throw new CoreRpcError("not_found", `no file ${request.path}`);
      }
      if (!st.isFile()) {
        throw new CoreRpcError("invalid_params", `${request.path} is not a regular file`);
      }
      const raw = readFileSync(localPath);
      if (raw.includes(0)) {
        throw new CoreRpcError("not_text", `${request.path} is not UTF-8 text`);
      }
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
      } catch {
        throw new CoreRpcError("not_text", `${request.path} is not UTF-8 text`);
      }
      if (text.length === 0) {
        return { text: "", first: 1, last: 0, lines: 0 };
      }
      const rawLines = text.match(/[^\n]*\n|[^\n]+/g) ?? [];
      const total = rawLines.length;
      const offset = request.offset ?? 1;
      const limit = request.limit ?? total;
      const startIndex = Math.max(0, offset - 1);
      const slice = rawLines.slice(startIndex, startIndex + limit);
      return {
        text: slice.join(""),
        first: offset,
        last: slice.length > 0 ? startIndex + slice.length : offset - 1,
        lines: total,
      };
    },
  };
}

async function collectBytes(chunks: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of chunks) {
    parts.push(chunk);
    total += chunk.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

describe("MachineWorktreeSource", () => {
  test("resolves Git repo roots via hardened git and rejects non-repo directories with remote_machine_unsupported", async () => {
    const fx = makeFixture();
    const execCalls: {
      argv: readonly string[];
      cwd?: string | null;
      env?: Readonly<Record<string, string>>;
    }[] = [];
    const machine = createLocalBackedMachine({ recordExec: execCalls });
    const source = createMachineWorktreeSource({
      machineId: machine.id,
      resolveMachine: async () => machine,
    });

    const resolved = await source.resolveRoot(fx.nestedDir, new AbortController().signal);
    expect(resolved.rootPath).toBe(fx.repoDir);
    expect(resolved.kind).toBe("git");
    expect(resolved.branch).toBe("main");
    expect(resolved.isRemoteMachine).toBe(true);
    expect(resolved.machineId).toBe(machine.id);
    expect(resolved.platform).toBe("posix");

    // Verify hardened git flags + env were used.
    expect(
      execCalls.some(
        (call) =>
          call.argv[0] === "git" &&
          call.argv.includes("core.fsmonitor=false") &&
          call.argv.includes("core.hooksPath=/dev/null") &&
          call.env?.GIT_OPTIONAL_LOCKS === "0" &&
          call.env?.GIT_TERMINAL_PROMPT === "0",
      ),
    ).toBe(true);

    // Non-repo root on remote machine returns remote_machine_unsupported ("Not available on remote machines").
    await expect(
      source.resolveRoot(fx.nonRepoDir, new AbortController().signal),
    ).rejects.toMatchObject({
      name: "FilesServiceError",
      code: "remote_machine_unsupported",
      message: "Not available on remote machines",
    });
  });

  test("lists directories via hardened git ls-files + check-ignore with single-child compaction, symlinks, spaces/CJK, and excludes deleted files", async () => {
    const fx = makeFixture();
    const machine = createLocalBackedMachine({});
    const source = createMachineWorktreeSource({
      machineId: machine.id,
      resolveMachine: async () => machine,
    });
    const signal = new AbortController().signal;
    const root = await source.resolveRoot(fx.repoDir, signal);

    const top = await source.listDir(root, "", { maxEntries: 5000, maxChainDepth: 10, signal });
    const byName = new Map(top.entries.map((entry) => [entry.name, entry]));

    // Compacted 4-level chain: packages/deep/nested/chain
    expect(byName.get("packages/deep/nested/chain")).toMatchObject({
      kind: "dir",
      path: "packages/deep/nested/chain",
      chain: ["packages", "deep", "nested", "chain"],
    });
    // Compacted 12-level chain capped at 10 segments
    const deepEntry = top.entries.find((entry) => entry.path.startsWith("deepchain/"));
    expect(deepEntry?.chain).toHaveLength(10);
    // Ignored dir and ignored file are flagged ignored
    expect(byName.get("ignored-dir")).toMatchObject({ kind: "dir", ignored: true });
    expect(byName.get("runtime.log")).toMatchObject({ kind: "file", ignored: true });
    // Spaces + CJK directory exists
    expect(byName.get("notes with spaces")).toMatchObject({
      kind: "dir",
      path: "notes with spaces",
    });

    // `src` includes untracked + added, excludes deleted file
    const src = await source.listDir(root, "src", { maxEntries: 5000, maxChainDepth: 10, signal });
    const srcNames = src.entries.map((entry) => entry.name);
    expect(srcNames).toContain("added.ts");
    expect(srcNames).toContain("untracked.ts");
    expect(srcNames).not.toContain("deleted.ts");

    // `links` reports tracked symlinks as kind "symlink"
    const links = await source.listDir(root, "links", {
      maxEntries: 5000,
      maxChainDepth: 10,
      signal,
    });
    expect(links.entries.find((e) => e.name === "to-readme")?.kind).toBe("symlink");
    expect(links.entries.find((e) => e.name === "to-outside")?.kind).toBe("symlink");
  });

  test("reads text via core file.read (with 512 KiB / 2000-line truncation), POSIX images via argv cat, rejects symlink escape, and reports Windows images unavailable", async () => {
    const fx = makeFixture();
    const execCalls: { argv: readonly string[] }[] = [];
    const readCalls: { path: string; offset?: number; limit?: number }[] = [];
    const posixMachine = createLocalBackedMachine({ recordExec: execCalls, recordRead: readCalls });
    const posixSource = createMachineWorktreeSource({
      machineId: posixMachine.id,
      resolveMachine: async () => posixMachine,
    });
    const signal = new AbortController().signal;
    const root = await posixSource.resolveRoot(fx.repoDir, signal);

    // Normal UTF-8 + CJK text file via core file.read
    const readme = await posixSource.readFile!(root, fx.paths.cjkFile, {
      rootHandle: "r1",
      revision: 1,
      signal,
    });
    expect(readme.meta.kind).toBe("text");
    expect(new TextDecoder().decode(await collectBytes(readme.chunks))).toContain("中文标题");
    expect(readCalls.length).toBeGreaterThan(0);

    // Oversized text file (> 512 KiB) returns first 2,000 lines with totalLineCount
    const large = await posixSource.readFile!(root, fx.paths.oversized, {
      rootHandle: "r1",
      revision: 1,
      signal,
    });
    expect(large.meta.kind).toBe("text");
    expect(large.meta.truncated).toBe(true);
    expect(large.meta.lineCount).toBe(FILES_TEXT_MAX_LINES);
    expect(large.meta.totalLineCount).toBe(2600);

    // POSIX PNG image via argv ["cat", absPath] (never shell interpolation)
    execCalls.length = 0;
    const png = await posixSource.readFile!(root, fx.paths.image, {
      rootHandle: "r1",
      revision: 1,
      signal,
    });
    expect(png.meta.kind).toBe("image");
    expect(png.meta.mime).toBe("image/png");
    const pngBytes = await collectBytes(png.chunks);
    expect(pngBytes.byteLength).toBe(png.meta.size);
    expect(execCalls.some((c) => c.argv[0] === "cat" && c.argv.length === 2)).toBe(true);

    // Binary file returns metadata only, zero chunks
    const bin = await posixSource.readFile!(root, fx.paths.binary, {
      rootHandle: "r1",
      revision: 1,
      signal,
    });
    expect(bin.meta.kind).toBe("binary");
    expect((await collectBytes(bin.chunks)).byteLength).toBe(0);

    // Symlink pointing outside root is refused with outside_root
    await expect(
      posixSource.readFile!(root, fx.paths.outsideFileSymlink, {
        rootHandle: "r1",
        revision: 1,
        signal,
      }),
    ).rejects.toMatchObject({ name: "FilesServiceError", code: "outside_root" });

    // Windows remote machine: text works, image preview reports remote_machine_unsupported without invoking cat
    const winExecCalls: { argv: readonly string[] }[] = [];
    const winMachine = createLocalBackedMachine({
      id: "machine-win",
      name: "winbox",
      windowsRoot: "C:/workspace/repo",
      localRepoDir: fx.repoDir,
      recordExec: winExecCalls,
    });
    const winSource = createMachineWorktreeSource({
      machineId: winMachine.id,
      resolveMachine: async () => winMachine,
    });
    const winRoot = await winSource.resolveRoot("C:/workspace/repo", signal);
    expect(winRoot.platform).toBe("windows");

    const winReadme = await winSource.readFile!(winRoot, "README.md", {
      rootHandle: "r-win",
      revision: 1,
      signal,
    });
    expect(winReadme.meta.kind).toBe("text");

    winExecCalls.length = 0;
    await expect(
      winSource.readFile!(winRoot, fx.paths.image, {
        rootHandle: "r-win",
        revision: 1,
        signal,
      }),
    ).rejects.toMatchObject({
      name: "FilesServiceError",
      code: "remote_machine_unsupported",
    });
    expect(winExecCalls.some((c) => c.argv[0] === "cat")).toBe(false);
  });

  test("disconnecting a remote machine affects only its own roots while local and other remote roots stay healthy", async () => {
    const fx = makeFixture();
    const machineAState = { state: "connected" };
    const machineA = createLocalBackedMachine({ id: "m-a", name: "box-a", state: "connected" });
    Object.defineProperty(machineA, "state", {
      get: () => machineAState.state,
    });
    const machineB = createLocalBackedMachine({ id: "m-b", name: "box-b", state: "connected" });
    const machines = new Map<string, CoreMachineTarget>([
      [machineA.id, machineA],
      [machineB.id, machineB],
    ]);

    const reader = createFilesReader({
      source: createLocalWorktreeSource(),
      resolveMachineSource: (machineId) =>
        createMachineWorktreeSource({
          machineId,
          resolveMachine: async (id) => machines.get(id),
        }),
      resolveTerminal: async (ref) => {
        if (ref.coreId === "local") {
          return { cwd: fx.repoDir, isRemoteMachine: false };
        }
        if (ref.coreId === "m-a") {
          return { cwd: fx.repoDir, isRemoteMachine: true, machineId: "m-a", machineName: "box-a" };
        }
        if (ref.coreId === "m-b") {
          return { cwd: fx.repoDir, isRemoteMachine: true, machineId: "m-b", machineName: "box-b" };
        }
        return undefined;
      },
    });

    const signal = new AbortController().signal;
    const localRoot = await reader.openRoot(
      { environmentId: "env1", coreId: "local", terminalId: "t1" },
      signal,
    );
    const rootA = await reader.openRoot(
      { environmentId: "env1", coreId: "m-a", terminalId: "t1" },
      signal,
    );
    const rootB = await reader.openRoot(
      { environmentId: "env1", coreId: "m-b", terminalId: "t1" },
      signal,
    );

    // Same path on local, machine A, and machine B must get distinct root handles.
    expect(new Set([localRoot.handle, rootA.handle, rootB.handle]).size).toBe(3);

    // Disconnect machine A -> only rootA fails with unavailable; localRoot and rootB keep working.
    machineAState.state = "disconnected";
    await expect(reader.listDir(rootA.handle, "", signal)).rejects.toBeInstanceOf(
      FilesServiceError,
    );
    await expect(reader.listDir(rootA.handle, "", signal)).rejects.toMatchObject({
      code: "unavailable",
    });

    const localListing = await reader.listDir(localRoot.handle, "", signal);
    expect(localListing.entries.length).toBeGreaterThan(0);
    const bListing = await reader.listDir(rootB.handle, "", signal);
    expect(bListing.entries.length).toBeGreaterThan(0);
  });
});
