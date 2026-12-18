import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import type { FilesWatchEvent } from "../../contexts/files/src/contract.ts";
import {
  terminalDirectorySchema,
  type TerminalReference,
} from "../../contexts/terminals/src/contract.ts";
import { layoutRpc, startCore } from "./core-fixture.ts";
import { openLoopbackFilesChannel } from "./files-channel.ts";
import { createFilesRepoFixture } from "./files-repo-fixture.ts";
import { startLocalEnvironment } from "./local-environment.ts";
import { isProtoTestBackend, openProtoUnixFilesChannel } from "./proto-backend/index.ts";

// Files channel `watch` protocol tests (real filesystem + Git mutations, multi-client ref-counting,
// `node_modules`-scale ignored directory stress test) and real-core Playwright live-refresh E2E
// (ADR-0038, SIGO-423, SIGO-858).

function runGit(cwd: string, args: readonly string[]): void {
  execFileSync("git", [...args], {
    cwd,
    stdio: "ignore",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Sigo E2E",
      GIT_AUTHOR_EMAIL: "e2e@sigo.local",
      GIT_COMMITTER_NAME: "Sigo E2E",
      GIT_COMMITTER_EMAIL: "e2e@sigo.local",
    },
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readProcessCpuMs(pid: number | undefined): number | undefined {
  if (pid === undefined) return undefined;
  try {
    const raw = execFileSync("ps", ["-o", "time=", "-p", String(pid)], {
      encoding: "utf8",
    }).trim();
    const parts = raw.split(":");
    if (parts.length === 2) {
      const mins = Number.parseFloat(parts[0] ?? "0");
      const secs = Number.parseFloat(parts[1] ?? "0");
      if (Number.isFinite(mins) && Number.isFinite(secs)) return (mins * 60 + secs) * 1_000;
    } else if (parts.length === 3) {
      const hrs = Number.parseFloat(parts[0] ?? "0");
      const mins = Number.parseFloat(parts[1] ?? "0");
      const secs = Number.parseFloat(parts[2] ?? "0");
      if (Number.isFinite(hrs) && Number.isFinite(mins) && Number.isFinite(secs)) {
        return (hrs * 3600 + mins * 60 + secs) * 1_000;
      }
    }
  } catch {
    // Process may not support `ps -o time=` on non-POSIX hosts.
  }
  return undefined;
}

async function findTerminalReference(
  fetchDirectory: () => Promise<Response>,
  terminalName: string,
): Promise<TerminalReference> {
  const response = await fetchDirectory();
  expect(response.status).toBe(200);
  const directory = terminalDirectorySchema.parse(await response.json());
  for (const core of directory.cores) {
    const terminal = core.terminals.find(
      (item) => item.name === terminalName || item.title === terminalName,
    );
    if (terminal) {
      return {
        environmentId: directory.environmentId,
        coreId: core.coreId,
        terminalId: terminal.terminalId,
      };
    }
  }
  throw new Error(`Terminal "${terminalName}" not found in directory.`);
}

test.describe("Files watch protocol (real filesystem and Git)", () => {
  test("pushes ordered coalesced events across create, modify, delete, commit, checkout, and stash with multi-client ref-counting", async () => {
    const root = mkdtempSync("/tmp/sf-wt-");
    const stateDirectory = join(root, "state");
    const fixture = createFilesRepoFixture("sigo-watch-proto-");
    const core = await startCore(join(root, "c"), "files-watch-proto", undefined, {
      extraTerminals: [{ name: "repo-term", cwd: fixture.nestedDir }],
    });
    const env = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    try {
      const owner = await env.owner();
      const repoRef = await findTerminalReference(() => owner("/api/terminals"), "repo-term");

      // Open two independent clients (loopback WebSocket + Unix socket / second loopback) watching the same root.
      const wsOpened = await openLoopbackFilesChannel(env.origin, owner.cookie);
      const secondOpened = isProtoTestBackend()
        ? await openProtoUnixFilesChannel(stateDirectory)
        : await openLoopbackFilesChannel(env.origin, owner.cookie);
      expect(wsOpened.status).toBe(200);
      expect(secondOpened.status).toBe(200);
      if (!wsOpened.channel || !secondOpened.channel) {
        throw new Error("Expected both Files channels to open.");
      }

      const wsEvents: FilesWatchEvent[] = [];
      const secondEvents: FilesWatchEvent[] = [];
      let stopWsWatch: (() => void) | undefined;
      let stopSecondWatch: (() => void) | undefined;

      try {
        const wsRoot = await wsOpened.channel.client.openRoot(repoRef);
        const secondRoot = await secondOpened.channel.client.openRoot(repoRef);
        expect(wsRoot.handle).toBe(secondRoot.handle);

        stopWsWatch = await wsOpened.channel.client.watchRoot(wsRoot.handle, (ev) =>
          wsEvents.push(ev),
        );
        stopSecondWatch = await secondOpened.channel.client.watchRoot(secondRoot.handle, (ev) =>
          secondEvents.push(ev),
        );

        // Allow OS watcher stream to settle before mutating.
        await sleep(200);
        wsEvents.length = 0;
        secondEvents.length = 0;

        // 1. Create and modify files -> both clients receive coalesced notices.
        writeFileSync(join(fixture.repoDir, "created-live.txt"), "v1\n");
        writeFileSync(
          join(fixture.repoDir, "apps", "web", "src", "index.ts"),
          "export const v = 2;\n",
        );

        await expect
          .poll(
            () =>
              wsEvents.some((e) => e.files.some((f) => f.path === "created-live.txt")) &&
              wsEvents.some((e) => e.files.some((f) => f.path === "apps/web/src/index.ts")),
            { timeout: 6_000 },
          )
          .toBe(true);
        await expect
          .poll(
            () => secondEvents.some((e) => e.files.some((f) => f.path === "created-live.txt")),
            {
              timeout: 6_000,
            },
          )
          .toBe(true);

        // 2. Delete file -> later strictly monotonic seq.
        const beforeDeleteSeq = wsEvents.at(-1)?.seq ?? 0;
        rmSync(join(fixture.repoDir, "created-live.txt"));
        await expect
          .poll(
            () =>
              wsEvents.some(
                (e) =>
                  e.seq > beforeDeleteSeq &&
                  e.files.some((f) => f.path === "created-live.txt" && f.kind === "delete"),
              ),
            { timeout: 6_000 },
          )
          .toBe(true);

        // 3. Git commit -> triggers gitMetaChanged + changesChanged without leaking .git paths.
        const beforeCommitCount = wsEvents.length;
        runGit(fixture.repoDir, ["add", "apps/web/src/index.ts"]);
        runGit(fixture.repoDir, ["commit", "-m", "watch commit"]);
        await expect
          .poll(
            () =>
              wsEvents.slice(beforeCommitCount).some((e) => e.gitMetaChanged && e.changesChanged),
            { timeout: 6_000 },
          )
          .toBe(true);

        // 4. Git checkout -b -> triggers gitMetaChanged and emits updated branch name.
        const beforeCheckoutCount = wsEvents.length;
        runGit(fixture.repoDir, ["checkout", "-b", "feat/protocol-watch"]);
        await expect
          .poll(
            () =>
              wsEvents
                .slice(beforeCheckoutCount)
                .some((e) => e.gitMetaChanged && e.branch === "feat/protocol-watch"),
            { timeout: 6_000 },
          )
          .toBe(true);

        // 5. Git stash -> triggers gitMetaChanged + changesChanged.
        writeFileSync(join(fixture.repoDir, "README.md"), "# dirty for stash\n");
        await sleep(150);
        const beforeStashCount = wsEvents.length;
        runGit(fixture.repoDir, ["stash", "push", "-m", "stash-test"]);
        await expect
          .poll(
            () =>
              wsEvents.slice(beforeStashCount).some((e) => e.gitMetaChanged && e.changesChanged),
            { timeout: 6_000 },
          )
          .toBe(true);

        // Verify strict monotonic sequence ordering and no `.git` path leaks.
        for (let i = 0; i < wsEvents.length; i += 1) {
          const curr = wsEvents[i];
          if (!curr) continue;
          expect(curr.dirs.every((d) => !d.startsWith(".git"))).toBe(true);
          expect(curr.files.every((f) => !f.path.startsWith(".git"))).toBe(true);
          if (i > 0) {
            const prev = wsEvents[i - 1];
            if (prev) expect(curr.seq).toBeGreaterThan(prev.seq);
          }
        }

        // 6. Close first client -> second client continues receiving live events (ref-count stayed > 0).
        stopWsWatch();
        stopWsWatch = undefined;
        wsOpened.channel.close();

        const secondCountBefore = secondEvents.length;
        writeFileSync(join(fixture.repoDir, "second-client-still-alive.txt"), "ok\n");
        await expect
          .poll(
            () =>
              secondEvents
                .slice(secondCountBefore)
                .some((e) => e.files.some((f) => f.path === "second-client-still-alive.txt")),
            { timeout: 6_000 },
          )
          .toBe(true);

        // Close last client -> subscription releases cleanly.
        stopSecondWatch();
        stopSecondWatch = undefined;
      } finally {
        stopWsWatch?.();
        stopSecondWatch?.();
        wsOpened.channel.close();
        secondOpened.channel.close();
      }
    } finally {
      await env.dispose();
      await core.stop();
      fixture.cleanup();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("node_modules-scale ignored directory batch writes produce zero push events and no sustained Host daemon CPU spike", async () => {
    const root = mkdtempSync("/tmp/sf-nm-");
    const fixture = createFilesRepoFixture("sigo-watch-nm-");

    // Add `node_modules/` to .gitignore and seed the directory before root watch opens.
    writeFileSync(join(fixture.repoDir, ".gitignore"), "ignored-dir/\n*.log\nnode_modules/\n");
    const nodeModules = join(fixture.repoDir, "node_modules");
    mkdirSync(join(nodeModules, "seed-pkg"), { recursive: true });
    writeFileSync(join(nodeModules, "seed-pkg", "index.js"), "module.exports = 0;\n");

    const core = await startCore(join(root, "c"), "files-watch-nm", undefined, {
      extraTerminals: [{ name: "repo-term", cwd: fixture.nestedDir }],
    });
    const env = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    try {
      const owner = await env.owner();
      const repoRef = await findTerminalReference(() => owner("/api/terminals"), "repo-term");

      const opened = await openLoopbackFilesChannel(env.origin, owner.cookie);
      expect(opened.status).toBe(200);
      if (!opened.channel) throw new Error("Expected loopback Files channel.");

      const events: FilesWatchEvent[] = [];
      let stopWatch: (() => void) | undefined;
      try {
        const repoRoot = await opened.channel.client.openRoot(repoRef);
        stopWatch = await opened.channel.client.watchRoot(repoRoot.handle, (ev) => events.push(ev));

        await sleep(200);
        events.length = 0;

        // Write 1,000 files across 50 nested packages under ignored `node_modules/`.
        for (let pkg = 0; pkg < 50; pkg += 1) {
          const pkgDir = join(nodeModules, `pkg-${pkg}`, "lib");
          mkdirSync(pkgDir, { recursive: true });
          for (let file = 0; file < 20; file += 1) {
            writeFileSync(
              join(pkgDir, `mod-${file}.js`),
              `export const x = ${pkg * 100 + file};\n`,
            );
          }
        }

        // Measure Host daemon idle CPU after the write burst completes to confirm no sustained spike.
        await sleep(200);
        const cpuBefore = readProcessCpuMs(env.hostDaemon.pid);
        await sleep(500);
        const cpuAfter = readProcessCpuMs(env.hostDaemon.pid);

        // Exact pushed event count for all 1,000 ignored writes must be 0.
        expect(events.length).toBe(0);
        if (cpuBefore !== undefined && cpuAfter !== undefined) {
          expect(cpuAfter - cpuBefore).toBeLessThan(250);
        }

        // Confirm tracked writes still flow immediately after the stress burst.
        writeFileSync(join(fixture.repoDir, "post-stress.txt"), "live\n");
        await expect
          .poll(() => events.some((e) => e.files.some((f) => f.path === "post-stress.txt")), {
            timeout: 6_000,
          })
          .toBe(true);
      } finally {
        stopWatch?.();
        opened.channel.close();
      }
    } finally {
      await env.dispose();
      await core.stop();
      fixture.cleanup();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

test.describe("Files rail live refresh E2E", () => {
  test("external file create, delete, and git checkout update the Files rail tree and branch live without manual refresh", async ({
    page,
  }) => {
    const root = mkdtempSync("/tmp/sf-lr-");
    const fixture = createFilesRepoFixture("sigo-watch-e2e-");
    const core = await startCore(join(root, "c"), "files-live-ui", undefined, {
      extraTerminals: [{ name: "repo-pane", cwd: fixture.nestedDir }],
    });
    const env = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    try {
      const owner = await env.owner();
      const repoRef = await findTerminalReference(() => owner("/api/terminals"), "repo-pane");

      const currentDoc = (await layoutRpc(core.socketPath, "doc.get")).result as {
        version: number;
      };
      expect(
        (
          await layoutRpc(core.socketPath, "doc.set", {
            version: currentDoc.version,
            value: {
              spaces: [
                {
                  id: "space-watch",
                  name: "Watch Demo",
                  folder: fixture.repoDir,
                  tabs: [
                    {
                      id: "tab-watch",
                      name: "Main",
                      root: {
                        type: "block",
                        id: "pane-repo",
                        content: { terminal: repoRef.terminalId },
                      },
                    },
                  ],
                },
              ],
            },
          })
        ).result,
      ).toEqual({ version: currentDoc.version + 1 });

      await env.signIn(page);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(env.href);

      const pane = page.locator('[data-layout-pane="pane-repo"]');
      await expect(pane).toBeVisible({ timeout: 15_000 });
      await pane.click();

      await page.getByRole("button", { name: "Show files" }).click();
      const filesRail = page.getByRole("complementary", { name: "Files" });
      await expect(filesRail).toBeVisible();
      await expect(filesRail.locator('[data-slot="files-root-row"]')).toContainText("repo");
      await expect(filesRail.locator('[data-slot="files-root-row"]')).toContainText("main");

      // Expand `apps/web/src` so both root ("") and "apps/web/src" are loaded, while "notes with spaces" stays collapsed/unloaded.
      const appsWebSrc = filesRail.getByRole("treeitem", { name: "apps/web/src" });
      await expect(appsWebSrc).toBeVisible();
      await appsWebSrc.click();
      await expect(filesRail.getByRole("treeitem", { name: "index.ts" })).toBeVisible();

      // Allow watcher subscription to become active.
      await sleep(250);

      // 1. Externally create files in root and expanded subfolder -> appear live without manual refresh.
      writeFileSync(join(fixture.repoDir, "external-root.txt"), "created externally\n");
      writeFileSync(
        join(fixture.repoDir, "apps", "web", "src", "live-widget.ts"),
        "export const live = true;\n",
      );
      // Also write inside an unloaded folder -> must NOT auto-expand or crash.
      writeFileSync(join(fixture.repoDir, "notes with spaces", "unloaded-note.md"), "note\n");

      await expect(filesRail.getByRole("treeitem", { name: "external-root.txt" })).toBeVisible({
        timeout: 8_000,
      });
      await expect(filesRail.getByRole("treeitem", { name: "live-widget.ts" })).toBeVisible({
        timeout: 8_000,
      });
      await expect(filesRail.getByRole("treeitem", { name: "unloaded-note.md" })).toHaveCount(0);

      // 2. Externally delete root file -> disappears live without manual refresh.
      rmSync(join(fixture.repoDir, "external-root.txt"));
      await expect(filesRail.getByRole("treeitem", { name: "external-root.txt" })).toHaveCount(0, {
        timeout: 8_000,
      });

      // 3. Externally switch Git branch -> root header updates live without manual refresh.
      runGit(fixture.repoDir, ["checkout", "-b", "feat/live-ui"]);
      await expect(filesRail.locator('[data-slot="files-root-row"]')).toContainText(
        "feat/live-ui",
        {
          timeout: 8_000,
        },
      );
    } finally {
      await env.dispose();
      await core.stop();
      fixture.cleanup();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
