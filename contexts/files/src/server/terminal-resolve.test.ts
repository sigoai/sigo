import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import type { CoreMachineTarget } from "@sigo/environment/server";
import { afterEach, describe, expect, test } from "vitest";

import { decodeFilesFrame, encodeFilesFrame, type FilesResponseHeader } from "../contract.ts";
import { createFilesChannelSession } from "./files-channel-session.ts";
import { createFilesReader } from "./files-reader.ts";
import { createLocalWorktreeSource } from "./local-worktree-source.ts";
import { createMachineWorktreeSource } from "./machine-worktree-source.ts";

// Terminal path resolution on the Environment (ADR-0038, SIGO-429):
// - Resolves local and remote machine (`hc machine`) terminal paths against per-row output directories (`directoryUri`).
// - Returns the terminal's Files root handle when inside root, or a single-file scoped handle when outside root.
// - Rejects missing files, directories, and foreign hosts; remote machines never read the local host filesystem.

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function createTempRepo(prefix = "sigo-tr-"): {
  readonly rawDir: string;
  readonly realDir: string;
} {
  const rawDir = mkdtempSync(`/tmp/${prefix}`);
  tempDirs.push(rawDir);
  execFileSync("git", ["init", "-q"], { cwd: rawDir });
  mkdirSync(join(rawDir, "src"), { recursive: true });
  writeFileSync(join(rawDir, "src", "app.ts"), "export const answer = 42;\n");
  return { rawDir, realDir: realpathSync(rawDir) };
}

function readExecError(error: unknown): {
  readonly code: number;
  readonly stdout: Buffer;
  readonly stderr: Buffer;
} {
  if (typeof error !== "object" || error === null) {
    return { code: 1, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
  }
  const status = "status" in error && typeof error.status === "number" ? error.status : 1;
  const stdout =
    "stdout" in error && Buffer.isBuffer(error.stdout) ? error.stdout : Buffer.alloc(0);
  const stderr =
    "stderr" in error && Buffer.isBuffer(error.stderr) ? error.stderr : Buffer.alloc(0);
  return { code: status, stdout, stderr };
}

function createFakeRemoteMachine(options: {
  readonly id: string;
  readonly name: string;
  readonly remoteRoot: string;
  readonly homeDir: string;
  readonly hostname?: string | undefined;
  readonly hideRealpath?: boolean | undefined;
  readonly extraPathPrefix?: string | undefined;
  readonly gitTopLevelOverride?: string | undefined;
  readonly execLog?: string[][];
}): CoreMachineTarget {
  const {
    id,
    name,
    remoteRoot,
    homeDir,
    hostname,
    hideRealpath,
    extraPathPrefix,
    gitTopLevelOverride,
    execLog,
  } = options;
  const virtualPrefix = "/remote-host";
  let hostnameBinDir: string | undefined;
  if (hostname) {
    hostnameBinDir = mkdtempSync("/tmp/sigo-tr-hostbin-");
    tempDirs.push(hostnameBinDir);
    const scriptPath = join(hostnameBinDir, "hostname");
    writeFileSync(scriptPath, `#!/bin/sh\nprintf '%s\\n' '${hostname}'\n`);
    chmodSync(scriptPath, 0o755);
  }

  function mapVirtualToLocal(value: string): string {
    if (value === virtualPrefix) return remoteRoot;
    if (value.startsWith(`${virtualPrefix}/`)) {
      return join(remoteRoot, value.slice(virtualPrefix.length + 1));
    }
    if (value.startsWith(homeDir)) return value;
    // Isolate all other absolute paths so the simulated remote machine NEVER sees the local host filesystem.
    if (value.startsWith("/")) return `/nonexistent-remote-fs${value}`;
    return value;
  }

  function mapLocalOutputToVirtual(output: Buffer): Buffer {
    const realRemote = realpathSync(remoteRoot);
    const text = output.toString("utf8");
    if (!text.includes(realRemote)) return output;
    return Buffer.from(text.replaceAll(realRemote, virtualPrefix), "utf8");
  }

  return {
    id,
    name,
    state: "connected",
    async exec(request) {
      execLog?.push([...request.argv]);
      const [bin, ...args] = request.argv;
      if (!bin)
        return {
          code: 1,
          stdout: Buffer.alloc(0),
          stderr: Buffer.alloc(0),
          timedOut: false,
          truncated: false,
        };
      if (hideRealpath && bin === "realpath") {
        return {
          code: 127,
          stdout: Buffer.alloc(0),
          stderr: Buffer.from("realpath: command not found\n"),
          timedOut: false,
          truncated: false,
        };
      }
      if (gitTopLevelOverride && bin === "git" && args.includes("--show-toplevel")) {
        return {
          code: 0,
          stdout: Buffer.from(`${gitTopLevelOverride}\n`, "utf8"),
          stderr: Buffer.alloc(0),
          timedOut: false,
          truncated: false,
        };
      }
      const mappedArgs = args.map((arg) => mapVirtualToLocal(arg));
      const mappedCwd = request.cwd ? mapVirtualToLocal(request.cwd) : undefined;
      const pathEntries = [
        ...(hostnameBinDir ? [hostnameBinDir] : []),
        ...(extraPathPrefix ? [extraPathPrefix] : []),
        process.env.PATH ?? "/usr/bin:/bin",
      ];
      try {
        const rawOut = execFileSync(bin, mappedArgs, {
          cwd: mappedCwd,
          env: {
            ...process.env,
            ...request.env,
            PATH: pathEntries.join(":"),
            HOME: homeDir,
          },
          input: request.input,
          stdio: ["pipe", "pipe", "pipe"],
        });
        return {
          code: 0,
          stdout: mapLocalOutputToVirtual(rawOut),
          stderr: Buffer.alloc(0),
          timedOut: false,
          truncated: false,
        };
      } catch (error) {
        const err = readExecError(error);
        return {
          code: err.code,
          stdout: err.stdout,
          stderr: err.stderr,
          timedOut: false,
          truncated: false,
        };
      }
    },
    async readFile(request) {
      const localPath = mapVirtualToLocal(request.path);
      const st = statSync(localPath);
      if (!st.isFile()) throw new Error("not a file");
      const text = readFileSync(localPath, "utf8");
      const lines = text.split("\n").length;
      return { text, first: 1, last: lines, lines };
    },
  };
}

describe("FilesReader.resolveTerminalPath & FilesChannelClient.resolveTerminalPath (SIGO-429)", () => {
  test("resolves local repo paths, per-row relative directoryUri across cwd changes, outside-root scoped files, and rejects dirs/missing/foreign hosts", async () => {
    const { rawDir, realDir } = createTempRepo();
    const dirA = join(rawDir, "dir-a");
    const dirB = join(rawDir, "dir-b");
    mkdirSync(join(dirA, "sub"), { recursive: true });
    mkdirSync(join(dirB, "sub"), { recursive: true });
    writeFileSync(join(dirA, "sub", "same.ts"), "// from A\n");
    writeFileSync(join(dirB, "sub", "same.ts"), "// from B\n");

    const outsideDir = mkdtempSync("/tmp/sigo-tr-out-");
    tempDirs.push(outsideDir);
    const outsideFile = join(outsideDir, "printed.txt");
    const siblingFile = join(outsideDir, "sibling.txt");
    writeFileSync(outsideFile, "outside output\n");
    writeFileSync(siblingFile, "must stay private\n");
    symlinkSync(outsideFile, join(outsideDir, "link-to-printed.txt"));
    symlinkSync(join(outsideDir, "missing-target.txt"), join(outsideDir, "broken-link.txt"));

    const reader = createFilesReader({
      source: createLocalWorktreeSource(),
      // Terminal's CURRENT cwd is dirB, while an older printed row came from dirA.
      resolveTerminal: async () => ({ cwd: dirB, isRemoteMachine: false }),
    });

    const controller = new AbortController();
    const ref = { environmentId: "env-1", coreId: "core-1", terminalId: "t1" };

    // 1. Relative path resolves against its per-row directoryUri (dirA), NOT current cwd (dirB).
    const oldRow = await reader.resolveTerminalPath?.(
      ref,
      { kind: "relative", value: "sub/same.ts", directoryUri: pathToFileURL(dirA).href },
      "open",
      controller.signal,
    );
    expect(oldRow).toMatchObject({
      found: true,
      relativePath: "dir-a/sub/same.ts",
    });
    expect(oldRow?.found && oldRow.root?.rootPath).toBe(realDir);

    // 2. kitty-shell-cwd:// directoryUri works identically.
    const kittyRow = await reader.resolveTerminalPath?.(
      ref,
      {
        kind: "relative",
        value: "sub/same.ts",
        directoryUri: `kitty-shell-cwd://localhost${dirA}`,
      },
      "open",
      controller.signal,
    );
    expect(kittyRow).toMatchObject({
      found: true,
      relativePath: "dir-a/sub/same.ts",
    });

    // 3. Foreign hostname in directoryUri or file-uri is rejected.
    const foreignRel = await reader.resolveTerminalPath?.(
      ref,
      { kind: "relative", value: "sub/same.ts", directoryUri: `file://elsewhere.invalid${dirA}` },
      "open",
      controller.signal,
    );
    expect(foreignRel).toEqual({ found: false });

    const foreignUri = await reader.resolveTerminalPath?.(
      ref,
      { kind: "file-uri", value: `file://elsewhere.invalid${join(dirA, "sub", "same.ts")}` },
      "open",
      controller.signal,
    );
    expect(foreignUri).toEqual({ found: false });

    // 4. Local file://localhost URI succeeds.
    const localUri = pathToFileURL(join(rawDir, "src", "app.ts")).href.replace(
      "file://",
      "file://localhost",
    );
    const uriResolved = await reader.resolveTerminalPath?.(
      ref,
      { kind: "file-uri", value: localUri },
      "open",
      controller.signal,
    );
    expect(uriResolved).toMatchObject({
      found: true,
      relativePath: "src/app.ts",
    });

    // 5. Outside-root regular file gets a single-file scoped handle: readable, but dirname/siblings blocked!
    const outsideCheck = await reader.resolveTerminalPath?.(
      ref,
      { kind: "path", value: outsideFile },
      "check",
      controller.signal,
    );
    expect(outsideCheck).toEqual({ found: true });

    const outsideOpened = await reader.resolveTerminalPath?.(
      ref,
      { kind: "path", value: outsideFile },
      "open",
      controller.signal,
    );
    expect(outsideOpened?.found).toBe(true);
    if (!outsideOpened?.found || !outsideOpened.root || !outsideOpened.relativePath) {
      throw new Error("Expected resolved outside-root file.");
    }
    expect(outsideOpened.relativePath).toBe("printed.txt");
    const readOut = await reader.readFile(
      outsideOpened.root.handle,
      outsideOpened.relativePath,
      {},
      controller.signal,
    );
    const outChunks: Uint8Array[] = [];
    for await (const chunk of readOut.chunks) outChunks.push(chunk);
    expect(Buffer.concat(outChunks).toString("utf8")).toBe("outside output\n");

    await expect(
      reader.listDir(outsideOpened.root.handle, "", controller.signal),
    ).rejects.toMatchObject({ code: "outside_root" });
    await expect(
      reader.readFile(outsideOpened.root.handle, "sibling.txt", {}, controller.signal),
    ).rejects.toMatchObject({ code: "outside_root" });

    // 6. Symlink to file works; broken symlink, missing file, and directory return found: false.
    const symOk = await reader.resolveTerminalPath?.(
      ref,
      { kind: "path", value: join(outsideDir, "link-to-printed.txt") },
      "check",
      controller.signal,
    );
    expect(symOk).toEqual({ found: true });

    expect(
      await reader.resolveTerminalPath?.(
        ref,
        { kind: "path", value: join(outsideDir, "broken-link.txt") },
        "check",
        controller.signal,
      ),
    ).toEqual({ found: false });

    expect(
      await reader.resolveTerminalPath?.(
        ref,
        { kind: "path", value: join(rawDir, "does-not-exist.ts") },
        "open",
        controller.signal,
      ),
    ).toEqual({ found: false });

    expect(
      await reader.resolveTerminalPath?.(
        ref,
        { kind: "path", value: dirA },
        "open",
        controller.signal,
      ),
    ).toEqual({ found: false });
  });

  test("resolves remote machine paths strictly on the remote machine and never opens a same-named local file", async () => {
    // Local file exists at this exact path on THIS computer, NOT on the remote machine.
    const localOnlyDir = mkdtempSync("/tmp/sigo-tr-localonly-");
    tempDirs.push(localOnlyDir);
    const localOnlyFile = join(localOnlyDir, "local-trap.txt");
    writeFileSync(localOnlyFile, "LOCAL TRAP DO NOT OPEN\n");

    // Remote machine has its own repo and outside-root file under virtual prefix `/remote-host`.
    const remoteBacking = createTempRepo("sigo-tr-remote-");
    const remoteHome = join(remoteBacking.rawDir, "home");
    mkdirSync(remoteHome, { recursive: true });
    writeFileSync(join(remoteHome, "remote-note.txt"), "from remote home\n");
    writeFileSync(join(remoteBacking.rawDir, "src", "app.ts"), "export const remote = true;\n");

    const execLog: string[][] = [];
    const machine = createFakeRemoteMachine({
      id: "machine-remote-1",
      name: "box",
      remoteRoot: remoteBacking.rawDir,
      homeDir: remoteHome,
      execLog,
    });
    const resolveMachine = async (machineId: string) =>
      machineId === machine.id ? machine : undefined;
    const machineSource = createMachineWorktreeSource({
      machineId: machine.id,
      resolveMachine,
    });

    const reader = createFilesReader({
      source: createLocalWorktreeSource(),
      resolveMachine,
      resolveMachineSource: (machineId) => (machineId === machine.id ? machineSource : undefined),
      resolveTerminal: async () => ({
        cwd: "/remote-host/src",
        isRemoteMachine: true,
        machineId: machine.id,
        machineName: machine.name,
      }),
    });

    const controller = new AbortController();
    const ref = { environmentId: "env-1", coreId: machine.id, terminalId: "t-remote" };

    // 1. A path existing ONLY on the local computer MUST NOT resolve for the remote terminal.
    const localTrapResult = await reader.resolveTerminalPath?.(
      ref,
      { kind: "path", value: localOnlyFile },
      "open",
      controller.signal,
    );
    expect(localTrapResult).toEqual({ found: false });

    // 2. Remote repo path resolves via machine.exec and returns a remote root handle.
    const remoteRepoFile = await reader.resolveTerminalPath?.(
      ref,
      { kind: "path", value: "/remote-host/src/app.ts" },
      "open",
      controller.signal,
    );
    expect(remoteRepoFile?.found).toBe(true);
    if (!remoteRepoFile?.found || !remoteRepoFile.root || !remoteRepoFile.relativePath) {
      throw new Error("Expected remote repo file to resolve.");
    }
    expect(remoteRepoFile.root.isRemoteMachine).toBe(true);
    expect(remoteRepoFile.relativePath).toBe("src/app.ts");
    expect(execLog.length).toBeGreaterThan(0);

    // 2. Reading that resolved remote file uses machine.readFile, returning remote content.
    const readRemote = await reader.readFile(
      remoteRepoFile.root.handle,
      remoteRepoFile.relativePath,
      {},
      controller.signal,
    );
    const chunks: Uint8Array[] = [];
    for await (const chunk of readRemote.chunks) chunks.push(chunk);
    expect(Buffer.concat(chunks).toString("utf8")).toBe("export const remote = true;\n");

    // 3. Tilde expansion uses the remote machine's $HOME, not local os.homedir().
    const remoteHomeRes = await reader.resolveTerminalPath?.(
      ref,
      { kind: "path", value: "~/remote-note.txt" },
      "open",
      controller.signal,
    );
    expect(remoteHomeRes?.found).toBe(true);
    if (!remoteHomeRes?.found || !remoteHomeRes.root || !remoteHomeRes.relativePath) {
      throw new Error("Expected remote home file to resolve.");
    }
    expect(remoteHomeRes.root.isRemoteMachine).toBe(true);
  });

  test("round-trips terminal.resolve over FilesChannelSession", async () => {
    const { rawDir, realDir } = createTempRepo("sigo-tr-wire-");
    const reader = createFilesReader({
      source: createLocalWorktreeSource(),
      resolveTerminal: async () => ({ cwd: join(rawDir, "src"), isRemoteMachine: false }),
    });

    const received: FilesResponseHeader[] = [];
    const session = createFilesChannelSession({
      reader,
      transport: {
        send(bytes) {
          received.push(decodeFilesFrame(bytes, "down").header);
          return 0;
        },
        drained: async () => undefined,
        close() {},
      },
    });
    session.start();

    try {
      const ref = { environmentId: "env-1", coreId: "core-1", terminalId: "t1" };
      session.receive(
        encodeFilesFrame({
          id: 1,
          op: "terminal.resolve",
          reference: ref,
          target: {
            kind: "relative",
            value: "app.ts",
            directoryUri: pathToFileURL(join(rawDir, "src")).href,
          },
          mode: "check",
        }),
      );
      await expect
        .poll(() => received.find((msg) => msg.id === 1))
        .toEqual({ id: 1, op: "terminal.resolve.ok", found: true });

      session.receive(
        encodeFilesFrame({
          id: 2,
          op: "terminal.resolve",
          reference: ref,
          target: {
            kind: "relative",
            value: "app.ts",
            directoryUri: pathToFileURL(join(rawDir, "src")).href,
          },
          mode: "open",
        }),
      );
      await expect
        .poll(() => received.find((msg) => msg.id === 2))
        .toMatchObject({ id: 2, op: "terminal.resolve.ok", found: true });
      const opened = received.find((msg) => msg.id === 2);
      if (!opened || opened.op !== "terminal.resolve.ok" || !opened.found) {
        throw new Error("Expected opened terminal path reply.");
      }
      expect(opened.root?.rootPath).toBe(realDir);
      expect(opened.relativePath).toBe("src/app.ts");

      session.receive(
        encodeFilesFrame({
          id: 3,
          op: "terminal.resolve",
          reference: ref,
          target: { kind: "path", value: join(rawDir, "nope.ts") },
          mode: "open",
        }),
      );
      await expect
        .poll(() => received.find((msg) => msg.id === 3))
        .toEqual({ id: 3, op: "terminal.resolve.ok", found: false });
    } finally {
      session.close();
    }
  });

  test("rejects foreign-domain hostname spoofing on remote machines while accepting exact FQDN and short hostname", async () => {
    const remoteBacking = createTempRepo("sigo-tr-host-");
    const remoteHome = join(remoteBacking.rawDir, "home");
    mkdirSync(remoteHome, { recursive: true });

    const machine = createFakeRemoteMachine({
      id: "machine-host-1",
      name: "box",
      remoteRoot: remoteBacking.rawDir,
      homeDir: remoteHome,
      hostname: "box.prod.internal",
    });
    const resolveMachine = async (machineId: string) =>
      machineId === machine.id ? machine : undefined;
    const machineSource = createMachineWorktreeSource({
      machineId: machine.id,
      resolveMachine,
    });
    const reader = createFilesReader({
      source: createLocalWorktreeSource(),
      resolveMachine,
      resolveMachineSource: (machineId) => (machineId === machine.id ? machineSource : undefined),
      resolveTerminal: async () => ({
        cwd: "/remote-host/src",
        isRemoteMachine: true,
        machineId: machine.id,
        machineName: machine.name,
      }),
    });

    const controller = new AbortController();
    const ref = { environmentId: "env-1", coreId: machine.id, terminalId: "t-host" };

    // Exact FQDN matches.
    const exact = await reader.resolveTerminalPath?.(
      ref,
      { kind: "file-uri", value: "file://box.prod.internal/remote-host/src/app.ts" },
      "check",
      controller.signal,
    );
    expect(exact).toEqual({ found: true });

    // Short hostname without domain matches `box.prod.internal`.
    const shortHost = await reader.resolveTerminalPath?.(
      ref,
      { kind: "file-uri", value: "file://box/remote-host/src/app.ts" },
      "check",
      controller.signal,
    );
    expect(shortHost).toEqual({ found: true });

    // Different domain sharing the same short label MUST be rejected!
    const spoofedUri = await reader.resolveTerminalPath?.(
      ref,
      { kind: "file-uri", value: "file://box.evil.invalid/remote-host/src/app.ts" },
      "check",
      controller.signal,
    );
    expect(spoofedUri).toEqual({ found: false });

    const spoofedRel = await reader.resolveTerminalPath?.(
      ref,
      {
        kind: "relative",
        value: "app.ts",
        directoryUri: "file://box.evil.invalid/remote-host/src",
      },
      "check",
      controller.signal,
    );
    expect(spoofedRel).toEqual({ found: false });
  });

  test("canonicalizes symlinked remote repo roots so terminal paths resolve inside the git root instead of degrading to a scoped file root", async () => {
    const baseDir = mkdtempSync("/tmp/sigo-tr-symrepo-");
    tempDirs.push(baseDir);
    const realRepo = join(baseDir, "real-repo");
    const linkRepo = join(baseDir, "link-repo");
    const remoteHome = join(baseDir, "home");
    mkdirSync(join(realRepo, "src"), { recursive: true });
    mkdirSync(remoteHome, { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: realRepo });
    writeFileSync(join(realRepo, "src", "app.ts"), "export const symlinked = true;\n");
    symlinkSync(realRepo, linkRepo);

    const machine = createFakeRemoteMachine({
      id: "machine-sym-1",
      name: "symbox",
      remoteRoot: baseDir,
      homeDir: remoteHome,
      gitTopLevelOverride: "/remote-host/link-repo",
    });
    const resolveMachine = async (machineId: string) =>
      machineId === machine.id ? machine : undefined;
    const machineSource = createMachineWorktreeSource({
      machineId: machine.id,
      resolveMachine,
    });
    const reader = createFilesReader({
      source: createLocalWorktreeSource(),
      resolveMachine,
      resolveMachineSource: (machineId) => (machineId === machine.id ? machineSource : undefined),
      resolveTerminal: async () => ({
        cwd: "/remote-host/link-repo/src",
        isRemoteMachine: true,
        machineId: machine.id,
        machineName: machine.name,
      }),
    });

    const controller = new AbortController();
    const ref = { environmentId: "env-1", coreId: machine.id, terminalId: "t-sym" };
    const resolved = await reader.resolveTerminalPath?.(
      ref,
      { kind: "path", value: "/remote-host/link-repo/src/app.ts" },
      "open",
      controller.signal,
    );

    expect(resolved?.found).toBe(true);
    if (!resolved?.found || !resolved.root || !resolved.relativePath) {
      throw new Error("Expected symlinked remote repo file to resolve.");
    }
    expect(resolved.root.kind).toBe("git");
    expect(resolved.root.rootPath).toBe("/remote-host/real-repo");
    expect(resolved.relativePath).toBe("src/app.ts");

    // Must be a full repo root (not a single-file scoped handle), so reading succeeds.
    const readRes = await reader.readFile(
      resolved.root.handle,
      resolved.relativePath,
      {},
      controller.signal,
    );
    const chunks: Uint8Array[] = [];
    for await (const chunk of readRes.chunks) chunks.push(chunk);
    expect(Buffer.concat(chunks).toString("utf8")).toBe("export const symlinked = true;\n");
  });

  test("refuses symlink escape on non-git remote scoped roots even when realpath binary is missing", async () => {
    const baseDir = mkdtempSync("/tmp/sigo-tr-norealpath-");
    tempDirs.push(baseDir);
    const scopedDir = join(baseDir, "scoped");
    const secretDir = join(baseDir, "secret");
    const remoteHome = join(baseDir, "home");
    mkdirSync(scopedDir, { recursive: true });
    mkdirSync(secretDir, { recursive: true });
    mkdirSync(remoteHome, { recursive: true });
    const scopedFile = join(scopedDir, "note.txt");
    const secretFile = join(secretDir, "private.txt");
    writeFileSync(scopedFile, "safe content\n");
    writeFileSync(secretFile, "TOP SECRET\n");

    // Also place a shim dir where `python3` is missing (returns 127) to exercise POSIX cd -P / fail-closed fallback.
    const noPythonBin = mkdtempSync("/tmp/sigo-tr-nopy-");
    tempDirs.push(noPythonBin);
    writeFileSync(join(noPythonBin, "python3"), "#!/bin/sh\nexit 127\n");
    chmodSync(join(noPythonBin, "python3"), 0o755);

    const machine = createFakeRemoteMachine({
      id: "machine-noreal-1",
      name: "minimal-box",
      remoteRoot: baseDir,
      homeDir: remoteHome,
      hideRealpath: true,
      extraPathPrefix: noPythonBin,
    });
    const resolveMachine = async (machineId: string) =>
      machineId === machine.id ? machine : undefined;
    const machineSource = createMachineWorktreeSource({
      machineId: machine.id,
      resolveMachine,
    });
    const reader = createFilesReader({
      source: createLocalWorktreeSource(),
      resolveMachine,
      resolveMachineSource: (machineId) => (machineId === machine.id ? machineSource : undefined),
      resolveTerminal: async () => ({
        cwd: "/remote-host/scoped",
        isRemoteMachine: true,
        machineId: machine.id,
        machineName: machine.name,
      }),
    });

    const controller = new AbortController();
    const ref = { environmentId: "env-1", coreId: machine.id, terminalId: "t-noreal" };
    const opened = await reader.resolveTerminalPath?.(
      ref,
      { kind: "path", value: "/remote-host/scoped/note.txt" },
      "open",
      controller.signal,
    );
    expect(opened?.found).toBe(true);
    if (!opened?.found || !opened.root || !opened.relativePath) {
      throw new Error("Expected scoped remote file handle.");
    }

    // Regular non-symlink file still reads cleanly via POSIX cd -P fallback when `realpath` is missing.
    const okRead = await reader.readFile(
      opened.root.handle,
      opened.relativePath,
      {},
      controller.signal,
    );
    const okChunks: Uint8Array[] = [];
    for await (const chunk of okRead.chunks) okChunks.push(chunk);
    expect(Buffer.concat(okChunks).toString("utf8")).toBe("safe content\n");

    // Now swap the scoped file for a symlink escaping outside the scoped directory!
    rmSync(scopedFile);
    symlinkSync(secretFile, scopedFile);

    await expect(
      reader.readFile(opened.root.handle, opened.relativePath, {}, controller.signal),
    ).rejects.toMatchObject({ code: "outside_root" });
  });

  test("prefers literal :digits filenames over stripped :line paths on both local and remote environments", async () => {
    const { rawDir } = createTempRepo("sigo-tr-literal-");
    writeFileSync(join(rawDir, "src", "foo:12"), "literal foo:12 content\n");
    writeFileSync(join(rawDir, "src", "foo"), "stripped foo content\n");
    writeFileSync(join(rawDir, "src", "only-base"), "only base content\n");

    const localReader = createFilesReader({
      source: createLocalWorktreeSource(),
      resolveTerminal: async () => ({ cwd: join(rawDir, "src"), isRemoteMachine: false }),
    });
    const controller = new AbortController();
    const localRef = { environmentId: "env-1", coreId: "core-1", terminalId: "t-lit" };

    // 1. Literal `/tmp/.../foo:12` exists: prefer it and mark `matchedLiteral: true` (no line jump).
    const localLiteral = await localReader.resolveTerminalPath?.(
      localRef,
      {
        kind: "path",
        value: join(rawDir, "src", "foo"),
        rawValue: join(rawDir, "src", "foo:12"),
      },
      "open",
      controller.signal,
    );
    expect(localLiteral).toMatchObject({
      found: true,
      relativePath: "src/foo:12",
      matchedLiteral: true,
    });

    // 2. Only `/tmp/.../only-base` exists: fall back to stripped path (line jump preserved).
    const localFallback = await localReader.resolveTerminalPath?.(
      localRef,
      {
        kind: "path",
        value: join(rawDir, "src", "only-base"),
        rawValue: join(rawDir, "src", "only-base:12"),
      },
      "open",
      controller.signal,
    );
    expect(localFallback).toMatchObject({
      found: true,
      relativePath: "src/only-base",
    });
    expect(localFallback?.found && localFallback.matchedLiteral).toBeFalsy();

    // 3. Neither exists: return `{ found: false }`.
    const localMissing = await localReader.resolveTerminalPath?.(
      localRef,
      {
        kind: "path",
        value: join(rawDir, "src", "ghost"),
        rawValue: join(rawDir, "src", "ghost:12"),
      },
      "open",
      controller.signal,
    );
    expect(localMissing).toEqual({ found: false });

    // 4. Remote machine exhibits the exact same precedence.
    const remoteHome = join(rawDir, "home");
    mkdirSync(remoteHome, { recursive: true });
    const machine = createFakeRemoteMachine({
      id: "machine-lit-1",
      name: "litbox",
      remoteRoot: rawDir,
      homeDir: remoteHome,
    });
    const resolveMachine = async (machineId: string) =>
      machineId === machine.id ? machine : undefined;
    const machineSource = createMachineWorktreeSource({
      machineId: machine.id,
      resolveMachine,
    });
    const remoteReader = createFilesReader({
      source: createLocalWorktreeSource(),
      resolveMachine,
      resolveMachineSource: (machineId) => (machineId === machine.id ? machineSource : undefined),
      resolveTerminal: async () => ({
        cwd: "/remote-host/src",
        isRemoteMachine: true,
        machineId: machine.id,
        machineName: machine.name,
      }),
    });
    const remoteRef = { environmentId: "env-1", coreId: machine.id, terminalId: "t-rlit" };

    const remoteLiteral = await remoteReader.resolveTerminalPath?.(
      remoteRef,
      {
        kind: "path",
        value: "/remote-host/src/foo",
        rawValue: "/remote-host/src/foo:12",
      },
      "open",
      controller.signal,
    );
    expect(remoteLiteral).toMatchObject({
      found: true,
      relativePath: "src/foo:12",
      matchedLiteral: true,
    });

    const remoteFallback = await remoteReader.resolveTerminalPath?.(
      remoteRef,
      {
        kind: "path",
        value: "/remote-host/src/only-base",
        rawValue: "/remote-host/src/only-base:12",
      },
      "open",
      controller.signal,
    );
    expect(remoteFallback).toMatchObject({
      found: true,
      relativePath: "src/only-base",
    });
    expect(remoteFallback?.found && remoteFallback.matchedLiteral).toBeFalsy();

    const remoteMissing = await remoteReader.resolveTerminalPath?.(
      remoteRef,
      {
        kind: "path",
        value: "/remote-host/src/ghost",
        rawValue: "/remote-host/src/ghost:12",
      },
      "open",
      controller.signal,
    );
    expect(remoteMissing).toEqual({ found: false });
  });
});
