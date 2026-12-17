import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import type { FilesChangesSnapshot } from "../../contexts/files/src/contract.ts";
import {
  terminalDirectorySchema,
  type TerminalReference,
} from "../../contexts/terminals/src/contract.ts";
import { layoutRpc, startCore } from "./core-fixture.ts";
import { openLoopbackFilesChannel } from "./files-channel.ts";
import { createGitSpy } from "./files-git-spy.ts";
import { createFilesRepoFixture } from "./files-repo-fixture.ts";
import { startLocalEnvironment } from "./local-environment.ts";
import { isProtoTestBackend, openProtoUnixFilesChannel } from "./proto-backend/index.ts";

// Working-tree change markers, per-directory ignored classification, demand-driven shared computation,
// timeout fallback ("changes unavailable"), and the Files rail Changes list E2E (ADR-0038, Decision 0081, SIGO-422, SIGO-858).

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
        terminalId: terminal.terminalId,
      };
    }
  }
  throw new Error(`Terminal "${terminalName}" not found in directory.`);
}

test.describe("Files working-tree changes protocol", () => {
  test("reports A/M/D/untracked statuses, +N/-M counts, and per-dir ignored flags without whole-tree ignored scans", async () => {
    const root = mkdtempSync("/tmp/sf-chg-");
    const fixture = createFilesRepoFixture("sigo-changes-proto-");

    // Add a large ignored directory to prove per-directory check-ignore works cleanly without whole-tree status --ignored.
    writeFileSync(join(fixture.repoDir, ".gitignore"), "ignored-dir/\n*.log\nnode_modules/\n");
    const nmPkg = join(fixture.repoDir, "node_modules", "big-pkg");
    mkdirSync(nmPkg, { recursive: true });
    for (let i = 0; i < 100; i += 1) {
      writeFileSync(join(nmPkg, `f-${i}.js`), `export const v = ${i};\n`);
    }

    const gitSpy = createGitSpy(root);
    const core = await startCore(join(root, "c"), "files-changes-proto", undefined, {
      extraTerminals: [{ name: "repo-term", cwd: fixture.nestedDir }],
    });
    const env = await startLocalEnvironment({
      root,
      coreSocket: core.socketPath,
      env: gitSpy.env,
    });

    try {
      const owner = await env.owner();
      const repoRef = await findTerminalReference(() => owner("/api/terminals"), "repo-term");

      const opened = await openLoopbackFilesChannel(env.origin, owner.cookie);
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
        const observedGitArgs = gitSpy.readInvocations();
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
      await env.dispose();
      await core.stop();
      fixture.cleanup();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("shares one status computation across two clients watching the same root and stops computing once all clients disconnect", async () => {
    const root = mkdtempSync("/tmp/sf-shr-");
    const stateDirectory = join(root, "state");
    const fixture = createFilesRepoFixture("sigo-changes-share-");

    const gitSpy = createGitSpy(root);
    const core = await startCore(join(root, "c"), "files-changes-share", undefined, {
      extraTerminals: [{ name: "repo-term", cwd: fixture.nestedDir }],
    });
    const env = await startLocalEnvironment({
      root,
      coreSocket: core.socketPath,
      env: gitSpy.env,
    });

    try {
      const owner = await env.owner();
      const repoRef = await findTerminalReference(() => owner("/api/terminals"), "repo-term");

      const wsOpened = await openLoopbackFilesChannel(env.origin, owner.cookie);
      const secondOpened = isProtoTestBackend()
        ? await openProtoUnixFilesChannel(stateDirectory)
        : await openLoopbackFilesChannel(env.origin, owner.cookie);
      expect(wsOpened.status).toBe(200);
      expect(secondOpened.status).toBe(200);
      if (!wsOpened.channel || !secondOpened.channel) {
        throw new Error("Expected both channels to open.");
      }

      const wsSnapshots: FilesChangesSnapshot[] = [];
      const secondSnapshots: FilesChangesSnapshot[] = [];
      let stopWs: (() => void) | undefined;
      let stopSecond: (() => void) | undefined;

      try {
        const wsRoot = await wsOpened.channel.client.openRoot(repoRef);
        const secondRoot = await secondOpened.channel.client.openRoot(repoRef);
        expect(wsRoot.handle).toBe(secondRoot.handle);

        // Demand-driven: opening roots without observing changes runs zero git status calls.
        expect(gitSpy.statusRunCount()).toBe(0);

        stopWs = await wsOpened.channel.client.watchChanges(wsRoot.handle, (s) =>
          wsSnapshots.push(s),
        );
        stopSecond = await secondOpened.channel.client.watchChanges(secondRoot.handle, (s) =>
          secondSnapshots.push(s),
        );

        await expect.poll(() => wsSnapshots.length, { timeout: 6_000 }).toBeGreaterThanOrEqual(1);
        await expect
          .poll(() => secondSnapshots.length, { timeout: 6_000 })
          .toBeGreaterThanOrEqual(1);

        // Allow watcher startup to settle, then confirm only ONE shared status run happened for both clients.
        await sleep(350);
        expect(gitSpy.statusRunCount()).toBe(1);
        expect(wsSnapshots[0]).toEqual(secondSnapshots[0]);

        // Mutate a file -> ONE shared recomputation updates BOTH clients.
        const countBeforeEdit = gitSpy.statusRunCount();
        writeFileSync(
          join(fixture.repoDir, "README.md"),
          "# Fixture Repo\n\nInitial line.\nModified line.\nSecond edit.\n",
        );

        await expect
          .poll(
            () =>
              wsSnapshots.at(-1)?.entries.find((e) => e.path === "README.md")?.added === 2 &&
              secondSnapshots.at(-1)?.entries.find((e) => e.path === "README.md")?.added === 2,
            { timeout: 6_000 },
          )
          .toBe(true);
        await sleep(400);
        expect(gitSpy.statusRunCount()).toBe(countBeforeEdit + 1);

        // Disconnect both clients -> tracker must stop computing on subsequent mutations.
        stopWs();
        stopWs = undefined;
        wsOpened.channel.close();
        stopSecond();
        stopSecond = undefined;
        secondOpened.channel.close();

        await sleep(300);
        const countAfterAllLeft = gitSpy.statusRunCount();
        writeFileSync(
          join(fixture.repoDir, "README.md"),
          "# Fixture Repo\n\nAfter everyone disconnected.\n",
        );
        await sleep(1_500);
        expect(gitSpy.statusRunCount()).toBe(countAfterAllLeft);
      } finally {
        stopWs?.();
        stopSecond?.();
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

  test("timeout surfaces changes unavailable while preserving previous change set and leaving terminals unaffected", async () => {
    test.setTimeout(40_000);
    const root = mkdtempSync("/tmp/sf-to-");
    const fixture = createFilesRepoFixture("sigo-changes-timeout-");

    const gitSpy = createGitSpy(root, { stallStatusFromAttempt: 2, stallSeconds: 15 });
    const core = await startCore(join(root, "c"), "files-changes-timeout", undefined, {
      extraTerminals: [{ name: "repo-term", cwd: fixture.nestedDir }],
    });
    const env = await startLocalEnvironment({
      root,
      coreSocket: core.socketPath,
      env: gitSpy.env,
    });

    try {
      const owner = await env.owner();
      const repoRef = await findTerminalReference(() => owner("/api/terminals"), "repo-term");

      const opened = await openLoopbackFilesChannel(env.origin, owner.cookie);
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

        // Wait for watcher startup + 1s rate limit window, then mutate a file to trigger the timed-out 2nd run.
        await sleep(1_100);
        writeFileSync(join(fixture.repoDir, "README.md"), "# Trigger timeout\n");

        await expect
          .poll(() => snapshots.some((s) => s.unavailable), { timeout: 18_000 })
          .toBe(true);
        const unavailableSnap = snapshots.find((s) => s.unavailable);
        expect(unavailableSnap?.unavailableReason).toBe("timeout");
        expect(unavailableSnap?.entries).toEqual(first.entries);
        expect(unavailableSnap?.summary).toEqual(first.summary);

        // Terminals and directory browsing remain completely healthy.
        const terminalsRes = await owner("/api/terminals");
        expect(terminalsRes.status).toBe(200);
        const dirList = await opened.channel.client.listDir(repoRoot.handle, "");
        expect(dirList.entries.length).toBeGreaterThan(0);
      } finally {
        stopChanges?.();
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
