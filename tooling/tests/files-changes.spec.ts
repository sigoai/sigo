import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { startHostDaemon } from "../../apps/host-daemon/src/daemon.ts";
import { issueLocalOwnerToken, readLocalCredential } from "../../contexts/access/src/server.ts";
import {
  createReadOnlyGitRunner,
  type ReadOnlyGitResult,
  type ReadOnlyGitRunner,
} from "../../contexts/environment/src/server.ts";
import type { FilesChangesSnapshot } from "../../contexts/files/src/contract.ts";
import {
  terminalDirectorySchema,
  type TerminalReference,
} from "../../contexts/terminals/src/contract.ts";
import { layoutRpc, startCore } from "./core-fixture.ts";
import { openLoopbackFilesChannel, openPortFilesChannel } from "./files-channel.ts";
import { createFilesRepoFixture } from "./files-repo-fixture.ts";
import { startLocalEnvironment } from "./local-environment.ts";

// Working-tree change markers, per-directory ignored classification, demand-driven shared computation,
// timeout fallback ("changes unavailable"), and the Files rail Changes list E2E (ADR-0038, Decision 0081, SIGO-422).

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
        address: terminal.address,
      };
    }
  }
  throw new Error(`Terminal "${terminalName}" not found in directory.`);
}

async function redeemLocalOwnerCookie(origin: string, stateDirectory: string): Promise<string> {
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

test.describe("Files working-tree changes protocol", () => {
  test("reports A/M/D/untracked statuses, +N/-M counts, and per-dir ignored flags without whole-tree ignored scans", async () => {
    const root = mkdtempSync("/tmp/sf-chg-");
    const stateDirectory = join(root, "state");
    const fixture = createFilesRepoFixture("sigo-changes-proto-");

    // Add a large ignored directory to prove per-directory check-ignore works cleanly without whole-tree status --ignored.
    writeFileSync(join(fixture.repoDir, ".gitignore"), "ignored-dir/\n*.log\nnode_modules/\n");
    const nmPkg = join(fixture.repoDir, "node_modules", "big-pkg");
    mkdirSync(nmPkg, { recursive: true });
    for (let i = 0; i < 100; i += 1) {
      writeFileSync(join(nmPkg, `f-${i}.js`), `export const v = ${i};\n`);
    }

    const baseGit = createReadOnlyGitRunner();
    const observedGitArgs: (readonly string[])[] = [];
    const spyingGit: ReadOnlyGitRunner = {
      async run(args, cwd, options): Promise<ReadOnlyGitResult> {
        observedGitArgs.push(args);
        return baseGit.run(args, cwd, options);
      },
    };

    const core = await startCore(join(root, "c"), "files-changes-proto", undefined, {
      extraTerminals: [{ name: "repo-term", cwd: fixture.nestedDir }],
    });
    const started = await startHostDaemon({
      host: "desktop",
      stateDirectory,
      port: 0,
      coreSockets: [core.socketPath],
      files: { gitRunner: spyingGit },
    });
    if (started.kind !== "started") throw new Error("Failed to start Host daemon.");
    const { hostDaemon } = started;

    try {
      const origin = `http://127.0.0.1:${hostDaemon.port}`;
      const cookie = await redeemLocalOwnerCookie(origin, stateDirectory);
      const repoRef = await findTerminalReference(
        () =>
          fetch(new URL("/api/terminals", origin), {
            method: "POST",
            headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json" },
            body: "{}",
          }),
        "repo-term",
      );

      const opened = await openLoopbackFilesChannel(origin, cookie);
      expect(opened.status).toBe(200);
      if (!opened.channel) throw new Error("Expected loopback Files channel.");

      const snapshots: FilesChangesSnapshot[] = [];
      let stopChanges: (() => void) | undefined;

      try {
        const repoRoot = await opened.channel.client.openRoot(repoRef);

        // Per-directory ignored classification on root and inside ignored-dir.
        const rootDir = await opened.channel.client.listDir(repoRoot.handle, "");
        expect(rootDir.entries.find((e) => e.path === "ignored-dir")?.ignored).toBe(true);
        expect(rootDir.entries.find((e) => e.path === "runtime.log")?.ignored).toBe(true);
        expect(rootDir.entries.find((e) => e.path === "node_modules")?.ignored).toBe(true);
        expect(rootDir.entries.find((e) => e.path === "README.md")?.ignored).toBeUndefined();
        expect(rootDir.entries.find((e) => e.path === "src")?.ignored).toBeUndefined();

        const ignoredChildren = await opened.channel.client.listDir(repoRoot.handle, "ignored-dir");
        expect(
          ignoredChildren.entries.find((e) => e.path === "ignored-dir/cache.txt")?.ignored,
        ).toBe(true);

        // Subscribe to working-tree changes and verify A/M/D/untracked statuses + line counts.
        stopChanges = await opened.channel.client.watchChanges(repoRoot.handle, (snap) =>
          snapshots.push(snap),
        );
        await expect.poll(() => snapshots.length, { timeout: 6_000 }).toBeGreaterThanOrEqual(1);

        const snap = snapshots[0];
        expect(snap).toBeDefined();
        if (!snap) throw new Error("Expected snapshot.");
        expect(snap.isGitRepo).toBe(true);
        expect(snap.unavailable).toBe(false);

        const byPath = new Map(snap.entries.map((entry) => [entry.path, entry]));
        expect(byPath.get(".gitignore")).toEqual({
          path: ".gitignore",
          status: "modified",
          added: 1,
          removed: 0,
        });
        expect(byPath.get("README.md")).toEqual({
          path: "README.md",
          status: "modified",
          added: 1,
          removed: 0,
        });
        expect(byPath.get("src/added.ts")).toEqual({
          path: "src/added.ts",
          status: "added",
          added: 1,
          removed: 0,
        });
        expect(byPath.get("src/deleted.ts")).toEqual({
          path: "src/deleted.ts",
          status: "deleted",
          added: 0,
          removed: 1,
        });
        expect(byPath.get("src/untracked.ts")).toEqual({
          path: "src/untracked.ts",
          status: "added",
          untracked: true,
          added: 1,
          removed: 0,
        });
        expect(snap.summary).toEqual({ fileCount: 5, added: 4, removed: 1 });

        // Never runs `git status --ignored`; uses per-dir `check-ignore -z --stdin` and hardened `status --porcelain=v2 -z`.
        expect(
          observedGitArgs.some((args) => args.includes("status") && args.includes("--ignored")),
        ).toBe(false);
        expect(
          observedGitArgs.some(
            (args) =>
              args.includes("check-ignore") && args.includes("-z") && args.includes("--stdin"),
          ),
        ).toBe(true);
        expect(
          observedGitArgs.some(
            (args) =>
              args.includes("status") &&
              args.includes("--porcelain=v2") &&
              args.includes("-z") &&
              args.includes("--untracked-files=all") &&
              args.includes("--no-renames"),
          ),
        ).toBe(true);
        expect(
          observedGitArgs.some(
            (args) => args.includes("diff") && args.includes("--numstat") && args.includes("HEAD"),
          ),
        ).toBe(true);
      } finally {
        stopChanges?.();
        opened.channel.close();
      }
    } finally {
      await hostDaemon.stop();
      await core.stop();
      fixture.cleanup();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("shares one status computation across two clients watching the same root and stops computing once all clients disconnect", async () => {
    const root = mkdtempSync("/tmp/sf-shr-");
    const stateDirectory = join(root, "state");
    const fixture = createFilesRepoFixture("sigo-changes-share-");

    const baseGit = createReadOnlyGitRunner();
    let statusRunCount = 0;
    const countingGit: ReadOnlyGitRunner = {
      async run(args, cwd, options): Promise<ReadOnlyGitResult> {
        if (args.includes("status")) {
          statusRunCount += 1;
        }
        return baseGit.run(args, cwd, options);
      },
    };

    const core = await startCore(join(root, "c"), "files-changes-share", undefined, {
      extraTerminals: [{ name: "repo-term", cwd: fixture.nestedDir }],
    });
    const started = await startHostDaemon({
      host: "desktop",
      stateDirectory,
      port: 0,
      coreSockets: [core.socketPath],
      files: {
        gitRunner: countingGit,
        changesDebounceMs: 120,
        changesMinIntervalMs: 250,
      },
    });
    if (started.kind !== "started") throw new Error("Failed to start Host daemon.");
    const { hostDaemon } = started;

    try {
      const origin = `http://127.0.0.1:${hostDaemon.port}`;
      const cookie = await redeemLocalOwnerCookie(origin, stateDirectory);
      const repoRef = await findTerminalReference(
        () =>
          fetch(new URL("/api/terminals", origin), {
            method: "POST",
            headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json" },
            body: "{}",
          }),
        "repo-term",
      );

      const wsOpened = await openLoopbackFilesChannel(origin, cookie);
      const portOpened = openPortFilesChannel(hostDaemon, cookie);
      expect(wsOpened.status).toBe(200);
      expect(portOpened.status).toBe(200);
      if (!wsOpened.channel || !portOpened.channel) {
        throw new Error("Expected both channels to open.");
      }

      const wsSnapshots: FilesChangesSnapshot[] = [];
      const portSnapshots: FilesChangesSnapshot[] = [];
      let stopWs: (() => void) | undefined;
      let stopPort: (() => void) | undefined;

      try {
        const wsRoot = await wsOpened.channel.client.openRoot(repoRef);
        const portRoot = await portOpened.channel.client.openRoot(repoRef);
        expect(wsRoot.handle).toBe(portRoot.handle);

        // Demand-driven: opening roots without observing changes runs zero git status calls.
        expect(statusRunCount).toBe(0);

        stopWs = await wsOpened.channel.client.watchChanges(wsRoot.handle, (s) =>
          wsSnapshots.push(s),
        );
        stopPort = await portOpened.channel.client.watchChanges(portRoot.handle, (s) =>
          portSnapshots.push(s),
        );

        await expect.poll(() => wsSnapshots.length, { timeout: 6_000 }).toBeGreaterThanOrEqual(1);
        await expect.poll(() => portSnapshots.length, { timeout: 6_000 }).toBeGreaterThanOrEqual(1);

        // Allow FSEvents startup to settle, then confirm only ONE shared status run happened for both clients.
        await sleep(250);
        expect(statusRunCount).toBe(1);
        expect(wsSnapshots[0]).toEqual(portSnapshots[0]);

        // Mutate a file -> ONE shared recomputation updates BOTH clients.
        const countBeforeEdit = statusRunCount;
        writeFileSync(
          join(fixture.repoDir, "README.md"),
          "# Fixture Repo\n\nInitial line.\nModified line.\nSecond edit.\n",
        );

        await expect
          .poll(
            () =>
              wsSnapshots.at(-1)?.entries.find((e) => e.path === "README.md")?.added === 2 &&
              portSnapshots.at(-1)?.entries.find((e) => e.path === "README.md")?.added === 2,
            { timeout: 6_000 },
          )
          .toBe(true);
        await sleep(250);
        expect(statusRunCount).toBe(countBeforeEdit + 1);

        // Disconnect both clients -> tracker must stop computing on subsequent mutations.
        stopWs();
        stopWs = undefined;
        wsOpened.channel.close();
        stopPort();
        stopPort = undefined;
        portOpened.channel.close();

        await sleep(250);
        const countAfterAllLeft = statusRunCount;
        writeFileSync(
          join(fixture.repoDir, "README.md"),
          "# Fixture Repo\n\nAfter everyone disconnected.\n",
        );
        await sleep(700);
        expect(statusRunCount).toBe(countAfterAllLeft);
      } finally {
        stopWs?.();
        stopPort?.();
        wsOpened.channel.close();
        portOpened.channel.close();
      }
    } finally {
      await hostDaemon.stop();
      await core.stop();
      fixture.cleanup();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("timeout surfaces changes unavailable while preserving previous change set and leaving terminals unaffected", async () => {
    const root = mkdtempSync("/tmp/sf-to-");
    const stateDirectory = join(root, "state");
    const fixture = createFilesRepoFixture("sigo-changes-timeout-");

    const baseGit = createReadOnlyGitRunner();
    let statusAttempts = 0;
    const flakyGit: ReadOnlyGitRunner = {
      async run(args, cwd, options): Promise<ReadOnlyGitResult> {
        if (args.includes("status")) {
          statusAttempts += 1;
          if (statusAttempts >= 2) {
            return { ok: false, reason: "timeout" };
          }
        }
        return baseGit.run(args, cwd, options);
      },
    };

    const core = await startCore(join(root, "c"), "files-changes-timeout", undefined, {
      extraTerminals: [{ name: "repo-term", cwd: fixture.nestedDir }],
    });
    const started = await startHostDaemon({
      host: "desktop",
      stateDirectory,
      port: 0,
      coreSockets: [core.socketPath],
      files: {
        gitRunner: flakyGit,
        changesDebounceMs: 100,
        changesMinIntervalMs: 200,
      },
    });
    if (started.kind !== "started") throw new Error("Failed to start Host daemon.");
    const { hostDaemon } = started;

    try {
      const origin = `http://127.0.0.1:${hostDaemon.port}`;
      const cookie = await redeemLocalOwnerCookie(origin, stateDirectory);
      const repoRef = await findTerminalReference(
        () =>
          fetch(new URL("/api/terminals", origin), {
            method: "POST",
            headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json" },
            body: "{}",
          }),
        "repo-term",
      );

      const opened = await openLoopbackFilesChannel(origin, cookie);
      expect(opened.status).toBe(200);
      if (!opened.channel) throw new Error("Expected loopback Files channel.");

      const snapshots: FilesChangesSnapshot[] = [];
      let stopChanges: (() => void) | undefined;

      try {
        const repoRoot = await opened.channel.client.openRoot(repoRef);
        stopChanges = await opened.channel.client.watchChanges(repoRoot.handle, (s) =>
          snapshots.push(s),
        );
        await expect.poll(() => snapshots.length, { timeout: 6_000 }).toBeGreaterThanOrEqual(1);
        const first = snapshots[0];
        if (!first) throw new Error("Expected initial snapshot.");
        expect(first.unavailable).toBe(false);
        expect(first.summary).toEqual({ fileCount: 4, added: 3, removed: 1 });

        // Wait for watcher startup + rate limit window, then mutate a file to trigger the timed-out 2nd run.
        await sleep(350);
        writeFileSync(join(fixture.repoDir, "README.md"), "# Trigger timeout\n");

        await expect
          .poll(() => snapshots.some((s) => s.unavailable), { timeout: 6_000 })
          .toBe(true);
        const unavailableSnap = snapshots.find((s) => s.unavailable);
        expect(unavailableSnap?.unavailableReason).toBe("timeout");
        expect(unavailableSnap?.entries).toEqual(first.entries);
        expect(unavailableSnap?.summary).toEqual(first.summary);

        // Terminals and directory browsing remain completely healthy.
        const terminalsRes = await fetch(new URL("/api/terminals", origin), {
          method: "POST",
          headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json" },
          body: "{}",
        });
        expect(terminalsRes.status).toBe(200);
        const dirList = await opened.channel.client.listDir(repoRoot.handle, "");
        expect(dirList.entries.length).toBeGreaterThan(0);
      } finally {
        stopChanges?.();
        opened.channel.close();
      }
    } finally {
      await hostDaemon.stop();
      await core.stop();
      fixture.cleanup();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

test.describe("Files rail working-tree markers and Changes list E2E", () => {
  test("displays A/M/D markers, folder Contains changes, subtle ignored rows without opacity dimming, and the Changes list with summary", async ({
    page,
  }) => {
    const root = mkdtempSync("/tmp/sf-ce2e-");
    const fixture = createFilesRepoFixture("sigo-changes-e2e-");
    const core = await startCore(join(root, "c"), "files-changes-ui", undefined, {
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
                  id: "space-changes",
                  name: "Changes Demo",
                  folder: fixture.repoDir,
                  tabs: [
                    {
                      id: "tab-changes",
                      name: "Main",
                      root: {
                        type: "block",
                        id: "pane-repo",
                        content: { terminal: repoRef.address },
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

      // Wait for working-tree changes to land: README.md has Modified (M), collapsed `src` has "Contains changes".
      const readmeRow = filesRail.getByRole("treeitem", { name: /README\.md.*Modified/ });
      await expect(readmeRow).toBeVisible({ timeout: 10_000 });
      await expect(readmeRow.getByRole("img", { name: "Modified" })).toHaveText("M");

      const srcDir = filesRail.getByRole("treeitem", { name: /src.*Contains changes/ });
      await expect(srcDir).toBeVisible();
      await expect(srcDir.getByRole("img", { name: "Contains changes" })).toHaveText("\u2022");

      // Ignored rows use subtle text color without lowering opacity.
      const ignoredRow = filesRail.getByRole("treeitem", { name: "ignored-dir" });
      await expect(ignoredRow).toHaveAttribute("data-quiet", "true");
      const ignoredOpacity = await ignoredRow.evaluate((el) => getComputedStyle(el).opacity);
      expect(ignoredOpacity).toBe("1");

      // Expand `src` -> added.ts (A), untracked.ts (A), deleted.ts (D with line-through).
      await srcDir.click();
      const addedRow = filesRail.getByRole("treeitem", { name: /added\.ts.*Added/ });
      await expect(addedRow).toBeVisible();
      await expect(addedRow.getByRole("img", { name: "Added" })).toHaveText("A");

      const untrackedRow = filesRail.getByRole("treeitem", { name: /untracked\.ts.*Added/ });
      await expect(untrackedRow).toBeVisible();
      await expect(untrackedRow.getByRole("img", { name: "Added" })).toHaveText("A");

      const deletedRow = filesRail.getByRole("treeitem", { name: /deleted\.ts.*Deleted/ });
      await expect(deletedRow).toBeVisible();
      await expect(deletedRow.getByRole("img", { name: "Deleted" })).toHaveText("D");
      const deletedDecor = await deletedRow
        .locator(".files-tree-name")
        .evaluate((el) => getComputedStyle(el).textDecorationLine);
      expect(deletedDecor).toContain("line-through");

      // Changes tab: a flat list of changed files (name over folder, per-file counts) under a summary line; no tree.
      const changesTab = filesRail.getByRole("tab", { name: "Changes, 4 files" });
      await changesTab.click();
      await expect(changesTab).toHaveAttribute("aria-selected", "true");

      const summary = filesRail.locator('[data-slot="files-changes-summary"]');
      await expect(summary).toBeVisible();
      await expect(summary).toContainText("4 files · relative to HEAD");
      await expect(summary).toContainText("+3");
      await expect(summary).toContainText("\u22121");

      const changes = filesRail.getByRole("list", { name: "Changed files" });
      await expect(changes.getByRole("listitem")).toHaveCount(4);
      await expect(changes.getByRole("button", { name: /^added\.ts/ })).toContainText("src");
      await expect(changes.getByRole("button", { name: /^README\.md/ })).toContainText(
        "Folder root",
      );
      const deletedChange = changes.getByRole("button", { name: /^deleted\.ts/ });
      await expect(deletedChange).toContainText("\u22121");
      const deletedChangeDecor = await deletedChange
        .getByText("deleted.ts", { exact: true })
        .evaluate((el) => getComputedStyle(el).textDecorationLine);
      expect(deletedChangeDecor).toContain("line-through");
      await expect(filesRail.getByRole("tree")).toHaveCount(0);

      // Files tab -> full tree restores.
      await filesRail.getByRole("tab", { name: "Files", exact: true }).click();
      await expect(summary).toHaveCount(0);
      await expect(filesRail.getByRole("treeitem", { name: "ignored-dir" })).toBeVisible();
    } finally {
      await env.dispose();
      await core.stop();
      fixture.cleanup();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
