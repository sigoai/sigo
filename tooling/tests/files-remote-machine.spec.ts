import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

import { expect, test } from "@playwright/test";

import { startHostDaemon } from "../../apps/host-daemon/src/daemon.ts";
import { issueLocalOwnerToken, readLocalCredential } from "../../contexts/access/src/server.ts";
import { FilesClientError } from "../../contexts/files/src/client.ts";
import {
  FILES_TEXT_MAX_LINES,
  type FilesChangesSnapshot,
  type FilesWatchEvent,
} from "../../contexts/files/src/contract.ts";
import {
  terminalDirectorySchema,
  type TerminalReference,
} from "../../contexts/terminals/src/contract.ts";
import { cleanUp, coreRpc, startCore, type FixtureMachineOption } from "./core-fixture.ts";
import { openLoopbackFilesChannel } from "./files-channel.ts";
import { createFilesRepoFixture } from "./files-repo-fixture.ts";
import { startLocalEnvironment } from "./local-environment.ts";

// Remote machine Files protocol & UI acceptance suite (ADR-0038, ADR-0024, SIGO-427):
// 1. Protocol fixture suite: verifies directory listing, core file.read text + 2,000-line truncation,
//    POSIX argv `cat` image preview, Windows image-unavailable handling, working-tree change markers,
//    non-repo "Not available on remote machines", 2 s single-flight polling lifecycle (stops on
//    visibility=false or all clients leaving), and remote-disconnect isolation.
// 2. Real isolated `hc machine` suite (when SIGO_TEST_HC is set): links two isolated `hc` cores via
//    `hc machine add --via` and verifies the complete wire path end-to-end against real `hc`.

const hc = process.env.SIGO_TEST_HC;

async function mintLocalOwnerCookie(origin: string, stateDirectory: string): Promise<string> {
  const credential = readLocalCredential(stateDirectory);
  if (!credential) throw new Error("Missing local credential.");
  const redeemed = await fetch(new URL("/api/local/session", origin), {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ token: issueLocalOwnerToken(credential) }),
  });
  expect(redeemed.status).toBe(200);
  const cookie = redeemed.headers.getSetCookie()[0]?.split(";")[0];
  if (!cookie) throw new Error("Missing local owner cookie.");
  return cookie;
}

async function findTerminalReference(
  fetchDirectory: () => Promise<Response>,
  matcher: (
    core: { coreId: string; name: string },
    terminal: { name: string | null; address: string },
  ) => boolean,
): Promise<TerminalReference> {
  const response = await fetchDirectory();
  expect(response.status).toBe(200);
  const directory = terminalDirectorySchema.parse(await response.json());
  for (const core of directory.cores) {
    for (const terminal of core.terminals) {
      if (matcher(core, terminal)) {
        return {
          environmentId: directory.environmentId,
          coreId: core.coreId,
          address: terminal.address,
        };
      }
    }
  }
  throw new Error("Matching terminal not found in directory.");
}

function createFixtureMachineHandlers(options: {
  readonly windowsRoot?: string;
  readonly localRepoDir?: string;
  readonly execLog?: { argv: readonly string[]; cwd?: string | null }[];
  readonly readLog?: { path: string }[];
}): Pick<FixtureMachineOption, "exec" | "readFile"> {
  const { windowsRoot, localRepoDir, execLog, readLog } = options;

  function toLocal(remotePath: string): string {
    if (windowsRoot && localRepoDir && remotePath.startsWith(windowsRoot)) {
      const rest = remotePath.slice(windowsRoot.length).replaceAll("\\", "/").replace(/^\/+/, "");
      return rest ? resolve(localRepoDir, rest) : localRepoDir;
    }
    return remotePath;
  }

  return {
    exec(request) {
      execLog?.push({ argv: request.argv, ...(request.cwd !== undefined && { cwd: request.cwd }) });
      const [bin, ...args] = request.argv;
      if (!bin) return { code: 1, stdout: "", stderr: "" };
      const cwd = request.cwd ? toLocal(request.cwd) : undefined;
      const mappedArgs = args.map((arg) =>
        windowsRoot && arg.startsWith(windowsRoot) ? toLocal(arg) : arg,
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
        return { code: 0, stdout, stderr: "" };
      } catch (error) {
        const err = error as { status?: number; stdout?: Buffer; stderr?: Buffer };
        return {
          code: typeof err.status === "number" ? err.status : 1,
          stdout: err.stdout ?? Buffer.alloc(0),
          stderr: err.stderr ?? Buffer.alloc(0),
        };
      }
    },
    readFile(request) {
      readLog?.push({ path: request.path });
      const localPath = toLocal(request.path);
      let st;
      try {
        st = statSync(localPath);
      } catch {
        return { errorKind: "not_found", message: `no file ${request.path}` };
      }
      if (!st.isFile()) {
        return { errorKind: "invalid_params", message: `${request.path} is not a regular file` };
      }
      const raw = readFileSync(localPath);
      if (raw.includes(0)) {
        return { errorKind: "not_text", message: `${request.path} is not UTF-8 text` };
      }
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
      } catch {
        return { errorKind: "not_text", message: `${request.path} is not UTF-8 text` };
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

test.describe("Remote machine Files protocol & UI (SIGO-427, fixture)", () => {
  test.skip(Boolean(hc), "Fixture-only remote machine suite (see real hc machine suite below).");

  test("covers POSIX & Windows remote machines, polling lifecycle, non-repo rejection, and disconnect isolation", async () => {
    const root = mkdtempSync("/tmp/sf-rm-proto-");
    const fixtureA = createFilesRepoFixture("sigo-rm-a-");
    const fixtureB = createFilesRepoFixture("sigo-rm-b-");
    const boxExecLog: { argv: readonly string[]; cwd?: string | null }[] = [];
    const boxReadLog: { path: string }[] = [];
    const winExecLog: { argv: readonly string[]; cwd?: string | null }[] = [];

    const core = await startCore(join(root, "c"), "local-term", undefined, {
      extraTerminals: [{ name: "local-repo", cwd: fixtureA.repoDir }],
      machines: [
        {
          name: "box",
          id: "machine-box",
          state: "connected",
          terminals: [
            { address: "t1", name: "remote-repo", cwd: fixtureA.nestedDir },
            { address: "t2", name: "remote-plain", cwd: fixtureA.nonRepoDir },
          ],
          ...createFixtureMachineHandlers({ execLog: boxExecLog, readLog: boxReadLog }),
        },
        {
          name: "box-b",
          id: "machine-box-b",
          state: "connected",
          terminals: [{ address: "t1", name: "remote-b", cwd: fixtureB.repoDir }],
          ...createFixtureMachineHandlers({}),
        },
        {
          name: "winbox",
          id: "machine-win",
          state: "connected",
          terminals: [{ address: "t1", name: "win-repo", cwd: "C:/workspace/repo" }],
          ...createFixtureMachineHandlers({
            windowsRoot: "C:/workspace/repo",
            localRepoDir: fixtureA.repoDir,
            execLog: winExecLog,
          }),
        },
      ],
    });

    const stateDirectory = join(root, "state");
    mkdirSync(stateDirectory, { recursive: true, mode: 0o700 });
    const started = await startHostDaemon({
      host: "desktop",
      port: 0,
      stateDirectory,
      coreSockets: [core.socketPath],
      files: { remotePollIntervalMs: 80 },
    });
    if (started.kind !== "started") throw new Error("Failed to start in-process Host daemon.");
    const { hostDaemon } = started;

    try {
      const origin = `http://127.0.0.1:${hostDaemon.port}`;
      const cookie = await mintLocalOwnerCookie(origin, stateDirectory);
      const ownerFetch = (path: string) =>
        fetch(new URL(path, origin), {
          method: "POST",
          headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json" },
          body: "{}",
        });

      const localRef = await findTerminalReference(
        () => ownerFetch("/api/terminals"),
        (c, t) => c.coreId !== "machine-box" && t.name === "local-repo",
      );
      const boxRepoRef = await findTerminalReference(
        () => ownerFetch("/api/terminals"),
        (c, t) => c.coreId === "machine-box" && t.name === "remote-repo",
      );
      const boxPlainRef = await findTerminalReference(
        () => ownerFetch("/api/terminals"),
        (c, t) => c.coreId === "machine-box" && t.name === "remote-plain",
      );
      const boxBRef = await findTerminalReference(
        () => ownerFetch("/api/terminals"),
        (c, t) => c.coreId === "machine-box-b" && t.name === "remote-b",
      );
      const winRef = await findTerminalReference(
        () => ownerFetch("/api/terminals"),
        (c, t) => c.coreId === "machine-win" && t.name === "win-repo",
      );

      const opened = await openLoopbackFilesChannel(origin, cookie);
      expect(opened.status).toBe(200);
      if (!opened.channel) throw new Error("Expected open loopback Files channel.");

      try {
        const client = opened.channel.client;

        // 1. Open remote repo root vs non-repo root.
        const boxRoot = await client.openRoot(boxRepoRef);
        expect(boxRoot.isRemoteMachine).toBe(true);
        expect(boxRoot.kind).toBe("git");
        expect(boxRoot.branch).toBe("main");

        const plainErr = await client.openRoot(boxPlainRef).catch((err: unknown) => err);
        expect(plainErr).toBeInstanceOf(FilesClientError);
        expect((plainErr as FilesClientError).code).toBe("remote_machine_unsupported");
        expect((plainErr as FilesClientError).message).toBe("Not available on remote machines");

        // 2. Directory listing with compaction, ignored, symlinks, and deleted exclusion.
        const top = await client.listDir(boxRoot.handle, "");
        expect(
          top.entries.some((e) => e.path === "packages/deep/nested/chain" && e.chain?.length === 4),
        ).toBe(true);
        expect(top.entries.some((e) => e.name === "ignored-dir" && e.ignored === true)).toBe(true);
        const src = await client.listDir(boxRoot.handle, "src");
        expect(src.entries.map((e) => e.name)).toContain("added.ts");
        expect(src.entries.map((e) => e.name)).toContain("untracked.ts");
        expect(src.entries.map((e) => e.name)).not.toContain("deleted.ts");

        // 3. Text read via core file.read (CJK + oversized 2,000-line truncation).
        const cjk = await client.readFile(boxRoot.handle, fixtureA.paths.cjkFile);
        expect(cjk.meta.kind).toBe("text");
        expect(new TextDecoder().decode(cjk.bytes)).toContain("# 中文标题");
        expect(boxReadLog.length).toBeGreaterThan(0);

        const oversized = await client.readFile(boxRoot.handle, fixtureA.paths.oversized);
        expect(oversized.meta.kind).toBe("text");
        expect(oversized.meta.truncated).toBe(true);
        expect(oversized.meta.lineCount).toBe(FILES_TEXT_MAX_LINES);
        expect(oversized.meta.totalLineCount).toBe(2_600);

        // 4. POSIX image read via argv `["cat", absPath]`, binary metadata-only, symlink escape rejected.
        boxExecLog.length = 0;
        const img = await client.readFile(boxRoot.handle, fixtureA.paths.image);
        expect(img.meta.kind).toBe("image");
        expect(img.meta.mime).toBe("image/png");
        expect(img.bytes.byteLength).toBe(img.meta.size);
        expect(boxExecLog.some((e) => e.argv[0] === "cat" && e.argv.length === 2)).toBe(true);

        const bin = await client.readFile(boxRoot.handle, fixtureA.paths.binary);
        expect(bin.meta.kind).toBe("binary");
        expect(bin.bytes.byteLength).toBe(0);

        const escapeErr = await client
          .readFile(boxRoot.handle, fixtureA.paths.outsideFileSymlink)
          .catch((err: unknown) => err);
        expect(escapeErr).toBeInstanceOf(FilesClientError);
        expect((escapeErr as FilesClientError).code).toBe("outside_root");

        // 5. Windows remote machine: text works, image preview reports remote_machine_unsupported without `cat`.
        const winRoot = await client.openRoot(winRef);
        const winText = await client.readFile(winRoot.handle, "README.md");
        expect(winText.meta.kind).toBe("text");
        winExecLog.length = 0;
        const winImgErr = await client
          .readFile(winRoot.handle, fixtureA.paths.image)
          .catch((err: unknown) => err);
        expect(winImgErr).toBeInstanceOf(FilesClientError);
        expect((winImgErr as FilesClientError).code).toBe("remote_machine_unsupported");
        expect(winExecLog.some((e) => e.argv[0] === "cat")).toBe(false);

        // 6. Working-tree changes + 2 s polling lifecycle (open file edit, visibility pause/resume, unsubscribe stop).
        const snapshots: FilesChangesSnapshot[] = [];
        const events: FilesWatchEvent[] = [];
        const untrackReadme = client.trackOpenFile?.(boxRoot.handle, "README.md");
        const stopChanges = await client.watchChanges(boxRoot.handle, (snap) =>
          snapshots.push(snap),
        );
        const stopWatch = await client.watchRoot(boxRoot.handle, (ev) => events.push(ev));

        await expect.poll(() => snapshots.length).toBeGreaterThanOrEqual(1);
        const firstSnap = snapshots[0]!;
        expect(
          firstSnap.entries.some((e) => e.path === "README.md" && e.status === "modified"),
        ).toBe(true);
        expect(
          firstSnap.entries.some((e) => e.path === "src/added.ts" && e.status === "added"),
        ).toBe(true);
        expect(
          firstSnap.entries.some((e) => e.path === "src/deleted.ts" && e.status === "deleted"),
        ).toBe(true);
        expect(
          firstSnap.entries.some((e) => e.path === "src/untracked.ts" && e.untracked === true),
        ).toBe(true);

        // Modify open watched file README.md -> poller pushes watch.event update.
        writeFileSync(join(fixtureA.repoDir, "README.md"), "# Remote poll edit\nLine 2\n");
        await expect
          .poll(() =>
            events.some((ev) =>
              ev.files.some((f) => f.path === "README.md" && f.kind === "update"),
            ),
          )
          .toBe(true);

        // Hide client -> polling stops immediately (zero new execs).
        client.setVisible?.(false);
        await new Promise((r) => setTimeout(r, 120));
        const execCountHidden = boxExecLog.length;
        await new Promise((r) => setTimeout(r, 260));
        expect(boxExecLog.length).toBe(execCountHidden);

        // Become visible again -> polling resumes.
        client.setVisible?.(true);
        await expect
          .poll(() => boxExecLog.length, { timeout: 5_000 })
          .toBeGreaterThan(execCountHidden);

        // 7. Disconnect isolation: disconnect `box` while local root and `box-b` stay healthy.
        const localRoot = await client.openRoot(localRef);
        const boxBRoot = await client.openRoot(boxBRef);
        core.setMachineState?.("box", "disconnected", Date.now());

        await expect
          .poll(() => snapshots.at(-1)?.unavailable === true, { timeout: 5_000 })
          .toBe(true);
        expect(snapshots.at(-1)?.entries.length).toBeGreaterThan(0);

        const discErr = await client.listDir(boxRoot.handle, "").catch((err: unknown) => err);
        expect(discErr).toBeInstanceOf(FilesClientError);
        expect((discErr as FilesClientError).code).toBe("unavailable");

        // Local root and box-b keep working completely unaffected.
        expect((await client.listDir(localRoot.handle, "")).entries.length).toBeGreaterThan(0);
        expect((await client.listDir(boxBRoot.handle, "")).entries.length).toBeGreaterThan(0);

        // Reconnect box, unsubscribe all clients, and confirm polling stops completely.
        core.setMachineState?.("box", "connected", null);
        untrackReadme?.();
        stopWatch();
        stopChanges();
        await new Promise((r) => setTimeout(r, 120));
        const execCountAfterStop = boxExecLog.length;
        await new Promise((r) => setTimeout(r, 260));
        expect(boxExecLog.length).toBe(execCountAfterStop);
      } finally {
        opened.channel.close();
      }
    } finally {
      await cleanUp(
        () => hostDaemon.stop(),
        () => core.stop(),
        () => fixtureA.cleanup(),
        () => fixtureB.cleanup(),
        () => rmSync(root, { recursive: true, force: true }),
      );
    }
  });

  test("Web Files rail shows 'Not available on remote machines' for non-repo remote roots and browses remote repo roots", async ({
    page,
  }) => {
    const root = mkdtempSync("/tmp/sf-rm-ui-");
    const fixture = createFilesRepoFixture("sigo-rm-ui-");
    const core = await startCore(join(root, "c"), "local-term", undefined, {
      machines: [
        {
          name: "box",
          id: "machine-box-ui",
          state: "connected",
          terminals: [
            { address: "t1", name: "remote-plain", cwd: fixture.nonRepoDir },
            { address: "t2", name: "remote-repo", cwd: fixture.repoDir },
          ],
          document: {
            version: 1,
            value: {
              spaces: [
                {
                  id: "sp-plain",
                  name: "Remote Plain",
                  folder: fixture.nonRepoDir,
                  tabs: [
                    {
                      id: "tb-plain",
                      name: "Shell",
                      root: {
                        id: "p-plain",
                        type: "block",
                        content: { terminal: "t1" },
                      },
                    },
                  ],
                },
                {
                  id: "sp-repo",
                  name: "Remote Repo",
                  folder: fixture.repoDir,
                  tabs: [
                    {
                      id: "tb-repo",
                      name: "Repo",
                      root: {
                        id: "p-repo",
                        type: "block",
                        content: { terminal: "t2" },
                      },
                    },
                  ],
                },
              ],
            },
          },
          ...createFixtureMachineHandlers({}),
        },
      ],
    });
    const env = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    try {
      await env.signIn(page);
      await page.goto(env.href);

      // Select Remote Plain Space -> Files rail shows "Not available on remote machines".
      await page
        .locator('[data-slot="sidebar-spaces"] [data-slot="space-row"]')
        .filter({ hasText: "Remote Plain" })
        .click();
      await page.locator("[data-right-rail-toggle]").click();
      await expect(page.locator('[data-slot="files-rail"]')).toContainText(
        "Not available on remote machines",
      );

      // Switch to Remote Repo Space -> Files rail loads remote Git tree and opens Peek for README.md.
      await page
        .locator('[data-slot="sidebar-spaces"] [data-slot="space-row"]')
        .filter({ hasText: "Remote Repo" })
        .click();
      const readmeRow = page
        .locator('[data-slot="files-rail"] [role="treeitem"]')
        .filter({ hasText: "README.md" });
      await expect(readmeRow).toBeVisible({ timeout: 10_000 });
      await readmeRow.click();
      await expect(page.locator('[data-slot="file-peek"]')).toContainText("Fixture Repo");
      await expect(page.locator('[data-slot="file-peek"]')).toContainText("Modified line.");
    } finally {
      await cleanUp(
        () => env.dispose(),
        () => core.stop(),
        () => fixture.cleanup(),
        () => rmSync(root, { recursive: true, force: true }),
      );
    }
  });
});

test.describe("Remote machine Files via real isolated hc machine (SIGO-427, SIGO_TEST_HC)", () => {
  test.skip(!hc, "Requires SIGO_TEST_HC pointing to the real `hc` binary.");

  test("verifies dir.list, file.read, POSIX cat image, working-tree changes, non-repo notice, 2s polling, and real remote core disconnect", async () => {
    const base = mkdtempSync("/tmp/sf-rm-hc-");
    const hostRoot = join(base, "host");
    const remoteRoot = join(base, "remote");
    const hostSock = join(hostRoot, "core.sock");
    const remoteSock = join(remoteRoot, "core.sock");
    mkdirSync(hostRoot, { recursive: true, mode: 0o700 });
    mkdirSync(remoteRoot, { recursive: true, mode: 0o700 });

    const mkEnv = (dir: string, sock: string) => ({
      ...process.env,
      HOME: dir,
      XDG_RUNTIME_DIR: dir,
      XDG_CONFIG_HOME: dir,
      XDG_DATA_HOME: dir,
      XDG_STATE_HOME: dir,
      XDG_CACHE_HOME: dir,
      HC_SOCKET: sock,
    });
    const hostEnv = mkEnv(hostRoot, hostSock);
    const remoteEnv = mkEnv(remoteRoot, remoteSock);

    const offlineMarker = join(base, "remote.offline");
    const viaScript = join(base, "via.sh");
    writeFileSync(
      viaScript,
      `#!/bin/sh
if [ -f ${JSON.stringify(offlineMarker)} ]; then
  echo "remote machine offline" >&2
  exit 255
fi
export HOME=${JSON.stringify(remoteRoot)}
export XDG_RUNTIME_DIR=${JSON.stringify(remoteRoot)}
export XDG_CONFIG_HOME=${JSON.stringify(remoteRoot)}
export XDG_DATA_HOME=${JSON.stringify(remoteRoot)}
export XDG_STATE_HOME=${JSON.stringify(remoteRoot)}
export XDG_CACHE_HOME=${JSON.stringify(remoteRoot)}
export HC_SOCKET=${JSON.stringify(remoteSock)}
exec /bin/sh -c "$1"
`,
    );
    chmodSync(viaScript, 0o755);

    const fixture = createFilesRepoFixture("sigo-rm-real-");
    const stateDirectory = join(base, "state");
    mkdirSync(stateDirectory, { recursive: true, mode: 0o700 });

    let hostDaemon: Awaited<ReturnType<typeof startHostDaemon>> | undefined;
    try {
      execFileSync(hc!, ["server", "start"], { env: remoteEnv, stdio: "pipe" });
      execFileSync(hc!, ["server", "start"], { env: hostEnv, stdio: "pipe" });
      const added = JSON.parse(
        execFileSync(hc!, ["machine", "add", "--via", viaScript, "--name", "box", "--json"], {
          env: hostEnv,
          encoding: "utf8",
        }),
      ) as { id: string; name: string };
      expect(added.name).toBe("box");

      // Launch real terminals: 1 local + 2 on remote `box` (Git repo + non-repo folder).
      await coreRpc(hostSock, "terminal.run", {
        argv: ["/bin/sleep", "120"],
        cwd: fixture.repoDir,
        name: "local-repo",
        no_parent: true,
        no_notify: true,
      });
      await coreRpc(hostSock, "terminal.run", {
        argv: ["/bin/sleep", "120"],
        cwd: fixture.nestedDir,
        name: "remote-repo",
        on: "box",
        no_parent: true,
        no_notify: true,
      });
      await coreRpc(hostSock, "terminal.run", {
        argv: ["/bin/sleep", "120"],
        cwd: fixture.nonRepoDir,
        name: "remote-plain",
        on: "box",
        no_parent: true,
        no_notify: true,
      });

      hostDaemon = await startHostDaemon({
        host: "desktop",
        port: 0,
        stateDirectory,
        coreSockets: [hostSock],
        files: { remotePollIntervalMs: 150 },
      });
      if (hostDaemon.kind !== "started") throw new Error("Failed to start Host daemon.");
      const running = hostDaemon.hostDaemon;
      const origin = `http://127.0.0.1:${running.port}`;
      const cookie = await mintLocalOwnerCookie(origin, stateDirectory);

      const ownerFetch = (path: string) =>
        fetch(new URL(path, origin), {
          method: "POST",
          headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json" },
          body: "{}",
        });

      const localRef = await findTerminalReference(
        () => ownerFetch("/api/terminals"),
        (c, t) => c.coreId !== added.id && t.name === "local-repo",
      );
      const remoteRepoRef = await findTerminalReference(
        () => ownerFetch("/api/terminals"),
        (c, t) => c.coreId === added.id && t.name === "remote-repo",
      );
      const remotePlainRef = await findTerminalReference(
        () => ownerFetch("/api/terminals"),
        (c, t) => c.coreId === added.id && t.name === "remote-plain",
      );

      const opened = await openLoopbackFilesChannel(origin, cookie);
      expect(opened.status).toBe(200);
      if (!opened.channel) throw new Error("Expected open loopback Files channel.");

      try {
        const client = opened.channel.client;

        // 1. Real remote repo root + non-repo root rejection.
        const remoteRootInfo = await client.openRoot(remoteRepoRef);
        expect(remoteRootInfo.isRemoteMachine).toBe(true);
        expect(remoteRootInfo.kind).toBe("git");
        expect(remoteRootInfo.branch).toBe("main");

        const plainErr = await client.openRoot(remotePlainRef).catch((err: unknown) => err);
        expect(plainErr).toBeInstanceOf(FilesClientError);
        expect((plainErr as FilesClientError).code).toBe("remote_machine_unsupported");
        expect((plainErr as FilesClientError).message).toBe("Not available on remote machines");

        // 2. Real dir.list via hardened git ls-files + check-ignore.
        const top = await client.listDir(remoteRootInfo.handle, "");
        expect(top.entries.some((e) => e.path === "packages/deep/nested/chain")).toBe(true);
        expect(top.entries.some((e) => e.name === "runtime.log" && e.ignored === true)).toBe(true);

        // 3. Real core `file.read --on box` (CJK + >512 KiB truncation).
        const cjk = await client.readFile(remoteRootInfo.handle, fixture.paths.cjkFile);
        expect(cjk.meta.kind).toBe("text");
        expect(new TextDecoder().decode(cjk.bytes)).toContain("# 中文标题");

        const large = await client.readFile(remoteRootInfo.handle, fixture.paths.oversized);
        expect(large.meta.kind).toBe("text");
        expect(large.meta.truncated).toBe(true);
        expect(large.meta.lineCount).toBe(FILES_TEXT_MAX_LINES);
        expect(large.meta.totalLineCount).toBe(2_600);

        // 4. Real POSIX image via `machine.exec` argv `["cat", absPath]`, binary metadata-only, symlink escape rejected.
        const img = await client.readFile(remoteRootInfo.handle, fixture.paths.image);
        expect(img.meta.kind).toBe("image");
        expect(img.meta.mime).toBe("image/png");
        expect(img.bytes.byteLength).toBe(img.meta.size);

        const bin = await client.readFile(remoteRootInfo.handle, fixture.paths.binary);
        expect(bin.meta.kind).toBe("binary");
        expect(bin.bytes.byteLength).toBe(0);

        const escapeErr = await client
          .readFile(remoteRootInfo.handle, fixture.paths.outsideFileSymlink)
          .catch((err: unknown) => err);
        expect(escapeErr).toBeInstanceOf(FilesClientError);
        expect((escapeErr as FilesClientError).code).toBe("outside_root");

        // 5. Real working-tree changes + polling detects open file edit and stops when hidden.
        const snapshots: FilesChangesSnapshot[] = [];
        const events: FilesWatchEvent[] = [];
        const untrack = client.trackOpenFile?.(remoteRootInfo.handle, "README.md");
        const stopChanges = await client.watchChanges(remoteRootInfo.handle, (s) =>
          snapshots.push(s),
        );
        const stopWatch = await client.watchRoot(remoteRootInfo.handle, (e) => events.push(e));

        await expect.poll(() => snapshots.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
        expect(
          snapshots[0]!.entries.some((e) => e.path === "src/added.ts" && e.status === "added"),
        ).toBe(true);
        expect(
          snapshots[0]!.entries.some((e) => e.path === "src/deleted.ts" && e.status === "deleted"),
        ).toBe(true);

        writeFileSync(join(fixture.repoDir, "README.md"), "# Real hc remote edit\n");
        await expect
          .poll(
            () =>
              events.some((ev) =>
                ev.files.some((f) => f.path === "README.md" && f.kind === "update"),
              ),
            { timeout: 10_000 },
          )
          .toBe(true);

        // Hide client and verify edits while hidden produce zero watch.event notices until visible again.
        client.setVisible?.(false);
        await new Promise((r) => setTimeout(r, 250));
        const eventCountWhileHidden = events.length;
        writeFileSync(join(fixture.repoDir, "README.md"), "# Edited while hidden\n");
        await new Promise((r) => setTimeout(r, 400));
        expect(events.length).toBe(eventCountWhileHidden);

        client.setVisible?.(true);
        await expect
          .poll(() => events.length, { timeout: 10_000 })
          .toBeGreaterThan(eventCountWhileHidden);

        untrack?.();
        stopWatch();
        stopChanges();

        // 6. Real disconnect isolation: make remote machine unreachable and stop remote hc core ->
        //    only box's root fails with `unavailable`, while local root still works cleanly.
        const localRoot = await client.openRoot(localRef);
        writeFileSync(offlineMarker, "1");
        execFileSync(hc!, ["server", "stop"], { env: remoteEnv, stdio: "pipe" });
        const remoteErr = await client
          .listDir(remoteRootInfo.handle, "")
          .catch((err: unknown) => err);
        expect(remoteErr).toBeInstanceOf(FilesClientError);
        expect((remoteErr as FilesClientError).code).toBe("unavailable");

        const localEntries = await client.listDir(localRoot.handle, "");
        expect(localEntries.entries.length).toBeGreaterThan(0);
      } finally {
        opened.channel.close();
      }
    } finally {
      await cleanUp(
        () => (hostDaemon?.kind === "started" ? hostDaemon.hostDaemon.stop() : undefined),
        () => {
          try {
            execFileSync(hc!, ["server", "stop"], { env: hostEnv, stdio: "pipe" });
          } catch {
            // Host core may already be stopped.
          }
        },
        () => {
          try {
            execFileSync(hc!, ["server", "stop"], { env: remoteEnv, stdio: "pipe" });
          } catch {
            // Remote core may already be stopped.
          }
        },
        () => fixture.cleanup(),
        () => rmSync(base, { recursive: true, force: true }),
      );
    }
  });
});
