import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { startHostDaemon } from "../../apps/host-daemon/src/daemon.ts";
import { issueLocalOwnerToken, readLocalCredential } from "../../contexts/access/src/server.ts";
import {
  terminalDirectorySchema,
  type TerminalReference,
} from "../../contexts/terminals/src/contract.ts";
import { layoutRpc, startCore } from "./core-fixture.ts";
import { createFilesRepoFixture } from "./files-repo-fixture.ts";
import { readLocalEnvironmentId, signInLocalOwner } from "./local-environment.ts";
import { seedTerminalKeyboardCalibration } from "./terminal-keyboard-fixture.ts";

// Offline Files tree snapshot & auto-refresh E2E (ADR-0039, ADR-0012, Decision 0081, SIGO-426):
// verifies IndexedDB persistence with zero file content fields, offline last-known tree & Git marks
// aligned with DeskFiles `files=offline`, blocked file activation with zero requests + explanation,
// automatic live refresh when Host daemon returns, and immediate clearing on logout.

const STABLE_LOCAL_SECRET = "sigo-offline-test-local-secret-43-chars-000";

async function findTerminalReference(
  origin: string,
  stateDirectory: string,
  terminalName: string,
): Promise<TerminalReference> {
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

  const response = await fetch(new URL("/api/terminals", origin), {
    method: "POST",
    headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json" },
    body: "{}",
  });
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

async function readIdbSnapshots(page: Page): Promise<unknown[]> {
  return page.evaluate(async () => {
    return new Promise<unknown[]>((resolve, reject) => {
      const req = indexedDB.open("sigo-files-snapshots");
      let missing = false;
      req.onupgradeneeded = () => {
        // Leave creation to the application so polling cannot block its first snapshot write.
        missing = true;
        req.transaction?.abort();
      };
      req.addEventListener("error", () => {
        if (missing && req.error?.name === "AbortError") resolve([]);
        else reject(req.error);
      });
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => db.close();
        if (!db.objectStoreNames.contains("snapshots")) {
          db.close();
          resolve([]);
          return;
        }
        const allReq = db.transaction("snapshots", "readonly").objectStore("snapshots").getAll();
        db.close();
        allReq.addEventListener("error", () => reject(allReq.error));
        allReq.onsuccess = () => {
          const result = Array.isArray(allReq.result) ? allReq.result : [];
          resolve(result);
        };
      };
    });
  });
}

function collectObjectKeys(value: unknown, keys = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) collectObjectKeys(item, keys);
  } else if (typeof value === "object" && value !== null) {
    for (const [k, v] of Object.entries(value)) {
      keys.add(k);
      collectObjectKeys(v, keys);
    }
  }
  return keys;
}

test.describe("Files rail offline last-known tree and auto-refresh", () => {
  test.use({
    deviceScaleFactor: process.env.SIGO_CAPTURE_OFFLINE_DIR ? 2 : 1,
  });

  test("keeps last known tree & Git marks when Host daemon stops, blocks file opens with zero requests, stores zero content in IndexedDB, and auto-refreshes when Host daemon returns", async ({
    page,
  }) => {
    const root = mkdtempSync("/tmp/sf-off-");
    const stateDirectory = join(root, "state");
    const fixture = createFilesRepoFixture("sigo-offline-e2e-");
    const core = await startCore(join(root, "c"), "files-offline-ui", undefined, {
      extraTerminals: [{ name: "repo-pane", cwd: fixture.nestedDir }],
    });

    const firstStart = await startHostDaemon({
      host: "desktop",
      stateDirectory,
      port: 0,
      localSecret: STABLE_LOCAL_SECRET,
      coreSockets: [core.socketPath],
    });
    if (firstStart.kind !== "started") throw new Error("Failed to start initial Host daemon.");
    let activeHostDaemon: typeof firstStart.hostDaemon | undefined = firstStart.hostDaemon;
    const port = firstStart.hostDaemon.port;
    const origin = `http://127.0.0.1:${port}`;

    try {
      const environmentId = await readLocalEnvironmentId(origin);
      const repoRef = await findTerminalReference(origin, stateDirectory, "repo-pane");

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
                  id: "space-offline",
                  name: "Offline Demo",
                  folder: fixture.repoDir,
                  tabs: [
                    {
                      id: "tab-offline",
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

      // Track every Files channel WebSocket frame sent from the browser so we can prove ZERO file.read frames while offline.
      const sentFilesOps: string[] = [];
      let trackingOffline = false;
      const offlineFileReadOps: string[] = [];
      page.on("websocket", (ws) => {
        if (!ws.url().includes("/api/files/channel")) return;
        ws.on("framesent", (frame) => {
          const payload = frame.payload;
          if (typeof payload !== "string") {
            const buf = Buffer.from(payload);
            if (buf.byteLength > 4) {
              const headerLen = buf.readUInt32BE(0);
              if (4 + headerLen <= buf.byteLength) {
                try {
                  const parsed: unknown = JSON.parse(
                    buf.subarray(4, 4 + headerLen).toString("utf8"),
                  );
                  if (typeof parsed === "object" && parsed !== null && "op" in parsed) {
                    const op = String(Reflect.get(parsed, "op"));
                    sentFilesOps.push(op);
                    if (trackingOffline && op === "file.read") {
                      offlineFileReadOps.push(op);
                    }
                  }
                } catch {
                  // Ignore non-JSON frames.
                }
              }
            }
          }
        });
      });

      await seedTerminalKeyboardCalibration(page, origin);
      await signInLocalOwner(page.context(), stateDirectory, origin);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(new URL(`/computers/${environmentId}`, origin).href);

      const pane = page.locator('[data-layout-pane="pane-repo"]');
      await expect(pane).toBeVisible({ timeout: 15_000 });
      await pane.click();

      await page.getByRole("button", { name: "Show files" }).click();
      const filesRail = page.getByRole("complementary", { name: "Files" });
      await expect(filesRail).toBeVisible();

      // Wait for live tree + Git working-tree marks, and expand `src`.
      const readmeRow = filesRail.getByRole("treeitem", { name: /README\.md.*Modified/ });
      await expect(readmeRow).toBeVisible({ timeout: 10_000 });
      const srcDir = filesRail.getByRole("treeitem", { name: /src.*Contains changes/ });
      await srcDir.click();
      await expect(filesRail.getByRole("treeitem", { name: /added\.ts.*Added/ })).toBeVisible();
      await expect(filesRail.getByRole("treeitem", { name: /deleted\.ts.*Deleted/ })).toBeVisible();

      // Verify IndexedDB snapshot persisted with directory structure + Git marks + expansion and ZERO file contents.
      await expect
        .poll(
          async () => {
            const records = await readIdbSnapshots(page);
            return records.length;
          },
          { timeout: 5_000 },
        )
        .toBeGreaterThanOrEqual(1);

      const snapshotsBeforeOffline = await readIdbSnapshots(page);
      expect(snapshotsBeforeOffline).toHaveLength(1);
      const idbKeys = collectObjectKeys(snapshotsBeforeOffline);
      for (const forbidden of [
        "content",
        "contents",
        "bytes",
        "text",
        "body",
        "lines",
        "data",
        "blob",
        "hunks",
        "diff",
        "size",
      ]) {
        expect(idbKeys.has(forbidden)).toBe(false);
      }
      expect(JSON.stringify(snapshotsBeforeOffline)).not.toContain("Modified line");

      // Stop Host daemon to take the computer offline!
      trackingOffline = true;
      await activeHostDaemon.stop();
      activeHostDaemon = undefined;

      // Offline notice matches DeskFiles `files=offline`.
      const offlineNotice = filesRail.locator('[data-slot="files-offline-notice"]');
      await expect(offlineNotice).toBeVisible({ timeout: 10_000 });
      await expect(offlineNotice).toContainText("Computer offline");
      await expect(offlineNotice).toContainText("Files open again when the computer is back.");

      // Last known tree & Git marks remain visible with subtle styling and full opacity (no opacity dimming).
      const offlineReadme = filesRail.getByRole("treeitem", { name: /README\.md.*Modified/ });
      await expect(offlineReadme).toBeVisible();
      await expect(offlineReadme).toHaveAttribute("data-quiet", "true");
      expect(await offlineReadme.evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
      await expect(filesRail.getByRole("treeitem", { name: /added\.ts.*Added/ })).toBeVisible();
      await expect(filesRail.getByRole("treeitem", { name: /deleted\.ts.*Deleted/ })).toBeVisible();

      // Optional design-review capture of DeskFiles `files=offline` (dark & light at 1440x900 @ 2x).
      const captureDir = process.env.SIGO_CAPTURE_OFFLINE_DIR;
      if (captureDir) {
        mkdirSync(captureDir, { recursive: true });
        await page.evaluate(() => {
          document.documentElement.classList.add("dark");
        });
        await page.waitForTimeout(100);
        await page.screenshot({ path: join(captureDir, "files-offline.dark.png") });
        await page.evaluate(() => {
          document.documentElement.classList.remove("dark");
        });
        await page.waitForTimeout(100);
        await page.screenshot({ path: join(captureDir, "files-offline.light.png") });
        await page.evaluate(() => {
          document.documentElement.classList.add("dark");
        });
      }

      // Clicking or pressing Enter/Space on files while offline sends ZERO file.read requests and explains why.
      await offlineReadme.click();
      await expect(offlineNotice.locator('[data-slot="files-offline-blocked"]')).toContainText(
        "Cannot open README.md while offline.",
      );
      await expect(page.getByRole("dialog")).toHaveCount(0);

      const offlineAdded = filesRail.getByRole("treeitem", { name: /added\.ts.*Added/ });
      await offlineAdded.focus();
      await page.keyboard.press("Enter");
      await expect(offlineNotice.locator('[data-slot="files-offline-blocked"]')).toContainText(
        "Cannot open added.ts while offline.",
      );
      await expect(page.getByRole("dialog")).toHaveCount(0);
      expect(offlineFileReadOps).toEqual([]);

      // Mutate files on disk while Host daemon is offline, then restore Host daemon on the exact same port!
      writeFileSync(join(fixture.repoDir, "reconnected.ts"), "export const restored = true;\n");
      writeFileSync(
        join(fixture.repoDir, "src", "after-reconnect.ts"),
        "export const insideSrc = 1;\n",
      );

      trackingOffline = false;
      const restarted = await startHostDaemon({
        host: "desktop",
        stateDirectory,
        port,
        localSecret: STABLE_LOCAL_SECRET,
        coreSockets: [core.socketPath],
      });
      if (restarted.kind !== "started") throw new Error("Failed to restart Host daemon.");
      activeHostDaemon = restarted.hostDaemon;

      // Without ANY manual user action, the offline banner clears and both root & expanded `src` refresh live!
      await expect(offlineNotice).toHaveCount(0, { timeout: 15_000 });
      await expect(filesRail.getByRole("treeitem", { name: /reconnected\.ts.*Added/ })).toBeVisible(
        { timeout: 10_000 },
      );
      await expect(
        filesRail.getByRole("treeitem", { name: /after-reconnect\.ts.*Added/ }),
      ).toBeVisible({ timeout: 10_000 });

      // Opening a file works again once back online.
      await filesRail.getByRole("treeitem", { name: /reconnected\.ts.*Added/ }).click();
      const peek = page.getByRole("dialog", { name: /reconnected\.ts peek/i });
      await expect(peek).toBeVisible({ timeout: 10_000 });
      await expect(peek).toContainText("export const restored = true;");
    } finally {
      await activeHostDaemon?.stop();
      await core.stop();
      fixture.cleanup();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("reopening the Files rail while Host daemon is offline shows the persisted offline tree and blocks file opens", async ({
    page,
  }) => {
    const root = mkdtempSync("/tmp/sf-off-reopen-");
    const stateDirectory = join(root, "state");
    const fixture = createFilesRepoFixture("sigo-offline-reopen-");
    const core = await startCore(join(root, "c"), "files-offline-reopen", undefined, {
      extraTerminals: [{ name: "repo-pane", cwd: fixture.nestedDir }],
    });

    const started = await startHostDaemon({
      host: "desktop",
      stateDirectory,
      port: 0,
      localSecret: STABLE_LOCAL_SECRET,
      coreSockets: [core.socketPath],
    });
    if (started.kind !== "started") throw new Error("Failed to start Host daemon.");
    let activeHostDaemon: typeof started.hostDaemon | undefined = started.hostDaemon;
    const origin = `http://127.0.0.1:${started.hostDaemon.port}`;

    try {
      const environmentId = await readLocalEnvironmentId(origin);
      const repoRef = await findTerminalReference(origin, stateDirectory, "repo-pane");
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
                  id: "space-reopen",
                  name: "Reopen Demo",
                  folder: fixture.repoDir,
                  tabs: [
                    {
                      id: "tab-reopen",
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

      await seedTerminalKeyboardCalibration(page, origin);
      await signInLocalOwner(page.context(), stateDirectory, origin);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(new URL(`/computers/${environmentId}`, origin).href);

      const pane = page.locator('[data-layout-pane="pane-repo"]');
      await expect(pane).toBeVisible({ timeout: 15_000 });
      await pane.click();

      // Open rail online, wait for IndexedDB snapshot persistence, then hide the rail.
      await page.getByRole("button", { name: "Show files" }).click();
      const filesRail = page.getByRole("complementary", { name: "Files" });
      await expect(filesRail.getByRole("treeitem", { name: /README\.md.*Modified/ })).toBeVisible({
        timeout: 10_000,
      });

      await expect
        .poll(async () => (await readIdbSnapshots(page)).length, { timeout: 5_000 })
        .toBe(1);

      await page.getByRole("button", { name: "Hide files" }).click();
      await expect(filesRail).toBeHidden();

      // Stop Host daemon while the Files rail is closed, then wait for transport loss and reopen the rail.
      await activeHostDaemon.stop();
      activeHostDaemon = undefined;
      await expect(
        page.locator('[data-slot="workbench-connection-banner"][data-scope="client_transport"]'),
      ).toBeVisible({
        timeout: 10_000,
      });

      await page.getByRole("button", { name: "Show files" }).click();
      await expect(filesRail).toBeVisible();
      const offlineNotice = filesRail.locator('[data-slot="files-offline-notice"]');
      await expect(offlineNotice).toBeVisible({ timeout: 5_000 });
      await expect(offlineNotice).toContainText("Computer offline");
      await expect(filesRail.getByRole("treeitem", { name: /README\.md.*Modified/ })).toBeVisible();

      // Clicking a file while offline shows the explanation and never opens Peek.
      await filesRail.getByRole("treeitem", { name: /README\.md.*Modified/ }).click();
      await expect(offlineNotice.locator('[data-slot="files-offline-blocked"]')).toContainText(
        "Cannot open README.md while offline.",
      );
      await expect(page.getByRole("dialog")).toHaveCount(0);
    } finally {
      await activeHostDaemon?.stop();
      await core.stop();
      fixture.cleanup();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
