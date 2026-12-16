import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { startHostDaemon } from "../../apps/host-daemon/src/daemon.ts";
import { issueLocalOwnerToken, readLocalCredential } from "../../contexts/access/src/server.ts";
import {
  createReadOnlyGitRunner,
  type ReadOnlyGitResult,
  type ReadOnlyGitRunner,
} from "../../contexts/environment/src/server.ts";
import { FILES_SEARCH_MAX_RESULTS } from "../../contexts/files/src/contract.ts";
import {
  terminalDirectorySchema,
  type TerminalReference,
} from "../../contexts/terminals/src/contract.ts";
import { layoutRpc, startCore } from "./core-fixture.ts";
import { createDevice } from "./environment-client.ts";
import { openLoopbackFilesChannel, openRelayFilesChannel } from "./files-channel.ts";
import { createFilesRepoFixture } from "./files-repo-fixture.ts";
import { startLinkedEnvironment } from "./linked-environment.ts";
import { startLocalEnvironment } from "./local-environment.ts";

// Repository-wide path search protocol, 100k-file Relay streaming benchmark,
// and Files rail filter UI E2E (ADR-0038, ADR-0039, Decision 0081, SIGO-425).

function runGit(cwd: string, args: readonly string[], input?: string): string {
  return execFileSync("git", [...args], {
    cwd,
    input,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Sigo Benchmark",
      GIT_AUTHOR_EMAIL: "bench@sigo.local",
      GIT_COMMITTER_NAME: "Sigo Benchmark",
      GIT_COMMITTER_EMAIL: "bench@sigo.local",
    },
  });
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

/**
 * Create a real Git repository whose index and HEAD tree contain `count` paths plus 4 `pane` needle files
 * using `git update-index --index-info` (authentic `git ls-files -z` at 100k scale in <1s).
 */
function createLargeGitRepoFixture(count: number): {
  readonly repoDir: string;
  cleanup(): void;
} {
  const baseDir = realpathSync(mkdtempSync(join(tmpdir(), "sigo-files-100k-")));
  const repoDir = join(baseDir, "large-repo");
  mkdirSync(repoDir, { recursive: true });
  runGit(repoDir, ["init", "-b", "main"]);

  const emptyBlob = runGit(repoDir, ["hash-object", "-w", "--stdin"], "").trim();
  const lines: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const pkg = String(Math.floor(i / 1_000)).padStart(3, "0");
    const mod = String(Math.floor((i % 1_000) / 100)).padStart(2, "0");
    const idx = String(i % 100).padStart(2, "0");
    lines.push(`100644 ${emptyBlob}\tpackages/pkg-${pkg}/src/mod-${mod}/file-${idx}.ts`);
  }
  lines.push(`100644 ${emptyBlob}\tapps/web/src/features/workbench/pane-drop.ts`);
  lines.push(`100644 ${emptyBlob}\tapps/web/src/ui/pane-frame.tsx`);
  lines.push(`100644 ${emptyBlob}\tdocs/design/PaneCard.dc.html`);
  lines.push(`100644 ${emptyBlob}\tpackages/terminal-view/src/pane-viewport.ts`);

  runGit(repoDir, ["update-index", "--index-info"], `${lines.join("\n")}\n`);
  const treeHash = runGit(repoDir, ["write-tree"]).trim();
  const commitHash = runGit(repoDir, ["commit-tree", treeHash, "-m", "100k fixture"]).trim();
  runGit(repoDir, ["update-ref", "refs/heads/main", commitHash]);

  return {
    repoDir,
    cleanup() {
      rmSync(baseDir, { recursive: true, force: true });
    },
  };
}

test.describe("Files path search protocol", () => {
  test("streams matches + ancestors, enforces 2,000 cap, cancels in-flight search, bounds non-repo walk, and invalidates via watcher", async () => {
    const root = mkdtempSync("/tmp/sf-srch-");
    const stateDirectory = join(root, "state");
    const fixture = createFilesRepoFixture("sigo-search-proto-");

    // Add 2,100 indexed files into a subdirectory so we exercise the 2,000 cap over the wire.
    const bulkDir = join(fixture.repoDir, "bulk");
    mkdirSync(bulkDir, { recursive: true });
    for (let i = 0; i < 2_100; i += 1) {
      writeFileSync(join(bulkDir, `cap-item-${String(i).padStart(4, "0")}.ts`), "");
    }

    // Add nested files in non-repo dir to verify bounded non-repo walk.
    mkdirSync(join(fixture.nonRepoDir, "nested", "sub"), { recursive: true });
    writeFileSync(join(fixture.nonRepoDir, "nested", "sub", "plain-needle.txt"), "hello\n");

    const baseGit = createReadOnlyGitRunner();
    let holdNextLsFiles = false;
    let lsFilesStarted: (() => void) | undefined;
    let lsFilesAborted = false;
    let lsFilesCalls = 0;

    const controlledGit: ReadOnlyGitRunner = {
      async run(args, cwd, opts): Promise<ReadOnlyGitResult> {
        if (args.includes("ls-files") && args.includes("--cached")) {
          lsFilesCalls += 1;
          if (holdNextLsFiles) {
            holdNextLsFiles = false;
            lsFilesStarted?.();
            return new Promise<ReadOnlyGitResult>((resolve) => {
              opts?.signal?.addEventListener(
                "abort",
                () => {
                  lsFilesAborted = true;
                  resolve({ ok: false, reason: "aborted" });
                },
                { once: true },
              );
            });
          }
        }
        return baseGit.run(args, cwd, opts);
      },
    };

    const core = await startCore(join(root, "c"), "files-search-proto", undefined, {
      extraTerminals: [
        { name: "repo-term", cwd: fixture.nestedDir },
        { name: "plain-term", cwd: fixture.nonRepoDir },
      ],
    });
    const started = await startHostDaemon({
      host: "desktop",
      stateDirectory,
      port: 0,
      coreSockets: [core.socketPath],
      files: { gitRunner: controlledGit },
    });
    if (started.kind !== "started") throw new Error("Failed to start Host daemon.");
    const { hostDaemon } = started;

    try {
      const origin = `http://127.0.0.1:${hostDaemon.port}`;
      const cookie = await redeemLocalOwnerCookie(origin, stateDirectory);
      const fetchDir = () =>
        fetch(new URL("/api/terminals", origin), {
          method: "POST",
          headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json" },
          body: "{}",
        });
      const repoRef = await findTerminalReference(fetchDir, "repo-term");
      const plainRef = await findTerminalReference(fetchDir, "plain-term");

      const opened = await openLoopbackFilesChannel(origin, cookie);
      expect(opened.status).toBe(200);
      if (!opened.channel) throw new Error("Expected loopback Files channel.");

      let stopWatch: (() => void) | undefined;
      try {
        const repoRoot = await opened.channel.client.openRoot(repoRef);
        const plainRoot = await opened.channel.client.openRoot(plainRef);

        // Start watching repo root so the server maintains and invalidates its in-memory path index.
        stopWatch = await opened.channel.client.watchRoot(repoRoot.handle, () => undefined);

        // 1. Repo-wide search finds deeply nested unexpanded files and omits ignored files.
        const leafReply = await opened.channel.client.search(repoRoot.handle, "leaf");
        expect(leafReply.entries.map((e) => e.path)).toEqual([
          "packages/deep/nested/chain/leaf.ts",
        ]);
        expect(leafReply.ancestors).toEqual([
          "packages",
          "packages/deep",
          "packages/deep/nested",
          "packages/deep/nested/chain",
        ]);
        expect(leafReply.totalMatches).toBe(1);
        expect(leafReply.truncated).toBe(false);
        expect(lsFilesCalls).toBe(1);

        // Ignored paths never appear in search.
        const ignoredReply = await opened.channel.client.search(repoRoot.handle, "cache.txt");
        expect(ignoredReply.entries).toEqual([]);
        expect(lsFilesCalls).toBe(1); // Warm index reused!

        // 2. 2,000 result cap with exact totalMatches and multi-chunk streaming.
        let capChunks = 0;
        const capReply = await opened.channel.client.search(repoRoot.handle, "cap-item-", {
          onChunk: () => {
            capChunks += 1;
          },
        });
        expect(capReply.entries).toHaveLength(FILES_SEARCH_MAX_RESULTS);
        expect(capReply.totalMatches).toBe(2_100);
        expect(capReply.truncated).toBe(true);
        expect(capReply.ancestors).toEqual(["bulk"]);
        expect(capChunks).toBeGreaterThanOrEqual(10);

        // 3. Live index invalidation on file create and delete via real @parcel/watcher.
        const createdPath = join(fixture.repoDir, "src", "live-created-needle.ts");
        writeFileSync(createdPath, "export const live = true;\n");
        await expect
          .poll(
            async () => {
              const res = await opened.channel?.client.search(
                repoRoot.handle,
                "live-created-needle",
              );
              return res?.entries.map((e) => e.path) ?? [];
            },
            { timeout: 6_000 },
          )
          .toEqual(["src/live-created-needle.ts"]);

        rmSync(createdPath);
        await expect
          .poll(
            async () => {
              const res = await opened.channel?.client.search(
                repoRoot.handle,
                "live-created-needle",
              );
              return res?.entries.length ?? -1;
            },
            { timeout: 6_000 },
          )
          .toBe(0);

        // 4. Unsubscribing watch evicts cached index; next search triggers fresh build and supports cancellation.
        const callsBeforeUnwatch = lsFilesCalls;
        stopWatch();
        stopWatch = undefined;
        // Wait briefly for the watcher release frame to process, then verify next search rebuilds (index was evicted) and can be cancelled.
        await new Promise((resolve) => setTimeout(resolve, 150));

        holdNextLsFiles = true;
        const startedPromise = new Promise<void>((resolve) => {
          lsFilesStarted = resolve;
        });
        const abort = new AbortController();
        const pendingSearch = opened.channel.client.search(repoRoot.handle, "leaf", {
          signal: abort.signal,
        });
        await startedPromise;
        expect(lsFilesCalls).toBe(callsBeforeUnwatch + 1);
        abort.abort();
        await expect(pendingSearch).rejects.toMatchObject({ code: "cancelled" });
        await expect.poll(() => lsFilesAborted, { timeout: 3_000 }).toBe(true);

        // 5. Non-repository bounded walk finds nested files outside Git.
        const plainReply = await opened.channel.client.search(plainRoot.handle, "plain-needle");
        expect(plainReply.entries.map((e) => e.path)).toEqual(["nested/sub/plain-needle.txt"]);
        expect(plainReply.ancestors).toEqual(["nested", "nested/sub"]);
      } finally {
        stopWatch?.();
        opened.channel.close();
      }
    } finally {
      await hostDaemon.stop();
      await core.stop();
      fixture.cleanup();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("measures query-to-results latency over Relay streaming tunnel on a 100,000-file repository fixture", async ({
    browser,
  }) => {
    const root = mkdtempSync("/tmp/sf-100k-");
    const largeRepo = createLargeGitRepoFixture(100_000);
    const core = await startCore(join(root, "c"), "files-search-100k", undefined, {
      extraTerminals: [{ name: "large-term", cwd: largeRepo.repoDir }],
    });
    const linked = await startLinkedEnvironment({
      browser,
      root,
      coreSocket: core.socketPath,
    });

    try {
      const trusted = await createDevice();
      const session = await linked.trust(trusted, { name: "Benchmark Device", kind: "phone" });

      const origin = await linked.hostDaemon.origin;
      const cookie = await redeemLocalOwnerCookie(origin, join(root, "state"));
      const largeRef = await findTerminalReference(
        () =>
          fetch(new URL("/api/terminals", origin), {
            method: "POST",
            headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json" },
            body: "{}",
          }),
        "large-term",
      );

      const opened = await openRelayFilesChannel(linked.target, trusted, session);
      expect(opened.status).toBe(200);
      if (!opened.channel) throw new Error("Expected Relay Files channel.");

      let stopWatch: (() => void) | undefined;
      try {
        const openedRoot = await opened.channel.client.openRoot(largeRef);
        stopWatch = await opened.channel.client.watchRoot(openedRoot.handle, () => undefined);

        // Cold search over Relay (includes initial `git ls-files -z` across 100,004 paths + matching + Relay E2EE framing).
        const coldStart = performance.now();
        let coldFirstChunkMs = 0;
        const coldReply = await opened.channel.client.search(openedRoot.handle, "pane", {
          onChunk: () => {
            if (coldFirstChunkMs === 0) coldFirstChunkMs = performance.now() - coldStart;
          },
        });
        const coldTotalMs = performance.now() - coldStart;
        expect(coldReply.entries).toHaveLength(4);
        expect(coldReply.totalMatches).toBe(4);
        expect(coldReply.truncated).toBe(false);

        // Warm narrow search over Relay (in-memory 100k index scan + E2EE stream).
        const warmStart = performance.now();
        let warmFirstChunkMs = 0;
        const warmReply = await opened.channel.client.search(openedRoot.handle, "pane-frame", {
          onChunk: () => {
            if (warmFirstChunkMs === 0) warmFirstChunkMs = performance.now() - warmStart;
          },
        });
        const warmTotalMs = performance.now() - warmStart;
        expect(warmReply.entries.map((e) => e.path)).toEqual(["apps/web/src/ui/pane-frame.tsx"]);

        // Warm broad capped search over Relay (2,000 cap out of 100,000 matching paths, streamed in chunks).
        const broadStart = performance.now();
        let broadFirstChunkMs = 0;
        let broadChunks = 0;
        const broadReply = await opened.channel.client.search(openedRoot.handle, "file-", {
          onChunk: () => {
            broadChunks += 1;
            if (broadFirstChunkMs === 0) broadFirstChunkMs = performance.now() - broadStart;
          },
        });
        const broadTotalMs = performance.now() - broadStart;
        expect(broadReply.entries).toHaveLength(FILES_SEARCH_MAX_RESULTS);
        expect(broadReply.totalMatches).toBe(100_000);
        expect(broadReply.truncated).toBe(true);
        expect(broadChunks).toBeGreaterThanOrEqual(10);

        console.log(
          `[SIGO-425 100k Relay Benchmark] cold_pane_first=${coldFirstChunkMs.toFixed(1)}ms cold_pane_total=${coldTotalMs.toFixed(1)}ms ` +
            `warm_narrow_first=${warmFirstChunkMs.toFixed(1)}ms warm_narrow_total=${warmTotalMs.toFixed(1)}ms ` +
            `warm_broad_2k_first=${broadFirstChunkMs.toFixed(1)}ms warm_broad_2k_total=${broadTotalMs.toFixed(1)}ms chunks=${broadChunks}`,
        );
      } finally {
        stopWatch?.();
        opened.channel.close();
      }
    } finally {
      await linked.dispose();
      await core.stop();
      largeRepo.cleanup();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

test.describe("Files rail filter browser E2E", () => {
  test("opens filter via '/', Cmd+F, and search button, narrows unexpanded subdirectories with highlights, and restores expansion and scroll on close", async ({
    page,
  }) => {
    const root = mkdtempSync("/tmp/sf-fui-");
    const fixture = createFilesRepoFixture("sigo-files-filter-ui-");

    // Populate DeskFiles-like nested files and enough top-level files to test scroll restore.
    mkdirSync(join(fixture.repoDir, "apps", "web", "src", "features", "workbench"), {
      recursive: true,
    });
    mkdirSync(join(fixture.repoDir, "apps", "web", "src", "ui"), { recursive: true });
    mkdirSync(join(fixture.repoDir, "docs", "design"), { recursive: true });
    mkdirSync(join(fixture.repoDir, "packages", "terminal-view", "src"), { recursive: true });

    writeFileSync(
      join(fixture.repoDir, "apps", "web", "src", "features", "workbench", "pane-drop.ts"),
      "export const drop = true;\n",
    );
    writeFileSync(
      join(fixture.repoDir, "apps", "web", "src", "ui", "pane-frame.tsx"),
      "export const PaneFrame = () => null;\n",
    );
    writeFileSync(
      join(fixture.repoDir, "docs", "design", "PaneCard.dc.html"),
      "<div>PaneCard</div>\n",
    );
    writeFileSync(
      join(fixture.repoDir, "packages", "terminal-view", "src", "pane-viewport.ts"),
      "export const viewport = true;\n",
    );
    for (let i = 0; i < 40; i += 1) {
      writeFileSync(
        join(fixture.repoDir, `zz-scroll-item-${String(i).padStart(2, "0")}.txt`),
        "x\n",
      );
    }

    const core = await startCore(join(root, "c"), "files-filter-ui", undefined, {
      extraTerminals: [{ name: "repo-term", cwd: fixture.nestedDir }],
    });
    const env = await startLocalEnvironment({ root, coreSocket: core.socketPath });

    try {
      const origin = await env.hostDaemon.origin;
      const cookie = await redeemLocalOwnerCookie(origin, join(root, "state"));
      const repoRef = await findTerminalReference(
        () =>
          fetch(new URL("/api/terminals", origin), {
            method: "POST",
            headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json" },
            body: "{}",
          }),
        "repo-term",
      );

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
                  id: "space-filter",
                  name: "Filter Demo",
                  folder: fixture.repoDir,
                  tabs: [
                    {
                      id: "tab-filter",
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

      // Expand `src` (leave `docs` and `packages` unexpanded) and scroll the tree down.
      const srcRow = filesRail.getByRole("treeitem", { name: /src/ }).first();
      await expect(srcRow).toBeVisible({ timeout: 10_000 });
      const scrollContainer = filesRail.locator(".files-tree-scroll");
      const contentWidth = await scrollContainer.evaluate((el) => el.clientWidth);
      await srcRow.click();
      await expect(srcRow).toHaveAttribute("aria-expanded", "true");

      await scrollContainer.hover();
      const thumb = filesRail.locator('[data-slot="rail-scrollbar-thumb"]');
      await expect(thumb).toBeVisible();
      const thumbBox = (await thumb.boundingBox())!;
      const railBox = (await filesRail.boundingBox())!;
      expect(thumbBox.x + thumbBox.width).toBeCloseTo(railBox.x + railBox.width);
      expect(await scrollContainer.evaluate((el) => el.clientWidth)).toBe(contentWidth);

      await scrollContainer.evaluate((el) => {
        el.scrollTop = 260;
        el.dispatchEvent(new Event("scroll"));
      });
      const savedScrollTop = await scrollContainer.evaluate((el) => el.scrollTop);
      expect(savedScrollTop).toBeGreaterThan(100);

      // 1. Open filter via `/` while tree is focused, then close via `Esc` and verify scroll + expansion restored.
      const firstVisibleItem = filesRail.locator('[role="treeitem"][tabindex="0"]').first();
      await firstVisibleItem.focus();
      await page.keyboard.press("/");
      const filterInput = filesRail.getByRole("textbox", { name: "Filter files" });
      await expect(filterInput).toBeVisible();
      await expect(filterInput).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(filterInput).toHaveCount(0);

      // 2. Open filter via Cmd+F / Ctrl+F while rail is focused.
      await filesRail.getByRole("button", { name: "Keep this folder" }).focus();
      await page.keyboard.press(process.platform === "darwin" ? "Meta+f" : "Control+f");
      await expect(filterInput).toBeVisible();
      await expect(filterInput).toBeFocused();

      // Type "pane": narrows unexpanded subdirectories preserving hierarchy and highlighting matched segments.
      await filterInput.fill("pane");
      const countBadge = filesRail.locator('[data-slot="files-filter-count"]');
      await expect(countBadge).toHaveText("4 files", { timeout: 10_000 });

      await expect(filesRail.getByRole("treeitem", { name: "docs/design" })).toBeVisible();
      await expect(filesRail.getByRole("treeitem", { name: "PaneCard.dc.html" })).toBeVisible();
      await expect(
        filesRail.getByRole("treeitem", { name: "packages/terminal-view/src" }),
      ).toBeVisible();
      await expect(filesRail.getByRole("treeitem", { name: "pane-viewport.ts" })).toBeVisible();
      await expect(filesRail.getByRole("treeitem", { name: "pane-frame.tsx" })).toBeVisible();

      const hitTexts = await filesRail
        .locator('[data-files-hit="true"]')
        .evaluateAll((els) => els.map((el) => el.textContent));
      expect(hitTexts.length).toBeGreaterThanOrEqual(4);
      expect(hitTexts).toContain("Pane");
      expect(hitTexts).toContain("pane");

      // 3. Close filter via header search button -> restores original expansion (`src` expanded) and scroll position!
      const filterBtn = filesRail.getByRole("button", { name: "Filter files" });
      await expect(filterBtn).toHaveAttribute("aria-pressed", "true");
      await filterBtn.click();
      await expect(filterInput).toHaveCount(0);
      await expect(filterBtn).toHaveAttribute("aria-pressed", "false");

      await expect
        .poll(() => scrollContainer.evaluate((el) => el.scrollTop), { timeout: 3_000 })
        .toBeCloseTo(savedScrollTop, -1);

      // Scroll back to top to confirm `src` remained expanded and `docs/design` is not expanded.
      await scrollContainer.evaluate((el) => {
        el.scrollTop = 0;
        el.dispatchEvent(new Event("scroll"));
      });
      await expect(filesRail.getByRole("treeitem", { name: /src/ }).first()).toHaveAttribute(
        "aria-expanded",
        "true",
      );
      await expect(filesRail.getByRole("treeitem", { name: "docs/design" })).toHaveAttribute(
        "aria-expanded",
        "false",
      );
      await expect(filesRail.getByRole("treeitem", { name: "PaneCard.dc.html" })).toHaveCount(0);
    } finally {
      await env.dispose();
      await core.stop();
      fixture.cleanup();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
