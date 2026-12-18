import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import {
  nodeFiles,
  nodeTerminals,
  type LayoutSnapshot,
} from "../../contexts/layout/src/contract.ts";
import { terminalDirectorySchema } from "../../contexts/terminals/src/contract.ts";
import { layoutRpc, startCore } from "./core-fixture.ts";
import { startLocalEnvironment } from "./local-environment.ts";

// Shared-layout File pane E2E suite (ADR-0039, Decision 0081, FilePeek `pane` board, SIGO-432):
// verifies all 4 pin triggers (Open as pane button, Enter, double-click, dragging Peek header),
// binary file pin rejection, duplicate-path focus (no duplicate block in doc.get), Markdown links
// inside a File pane opening in Peek, closing a File pane without killing terminals, and live sync
// to a second independent browser context whose Files rail is closed.

function createFilePaneRepo(): {
  readonly repoDir: string;
  readonly realRepoDir: string;
} {
  const repoDir = mkdtempSync("/tmp/sigo-fp-repo-");
  execFileSync("git", ["init", "-q", "-b", "feat/sigo-432"], { cwd: repoDir });
  execFileSync("git", ["config", "user.name", "Sigo Test"], { cwd: repoDir });
  execFileSync("git", ["config", "user.email", "test@sigo.local"], { cwd: repoDir });

  mkdirSync(join(repoDir, "src"), { recursive: true });
  mkdirSync(join(repoDir, "docs"), { recursive: true });
  mkdirSync(join(repoDir, "assets"), { recursive: true });

  writeFileSync(
    join(repoDir, "README.md"),
    "# Sigo Workspace\n\nSee [Guide](docs/guide.md) for details.\n",
  );
  writeFileSync(join(repoDir, "docs", "guide.md"), "# Guide\n\nOpened in Peek from File pane.\n");
  writeFileSync(
    join(repoDir, "src", "workspace-layout.tsx"),
    [
      "import { useState } from 'react';",
      "const GAP = 6;",
      "export function WorkbenchLayout() {",
      "  const [count] = useState(0);",
      "  return count + GAP;",
      "}",
      "",
    ].join("\n"),
  );
  writeFileSync(join(repoDir, "src", "helper.ts"), "export const helper = 'ready';\n");
  writeFileSync(
    join(repoDir, "assets", "blob.bin"),
    Buffer.from([0x00, 0x01, 0x02, 0x03, 0xff, 0xfe, 0x00, 0x42]),
  );

  execFileSync("git", ["add", "."], { cwd: repoDir });
  execFileSync("git", ["commit", "-q", "-m", "initial"], { cwd: repoDir });

  // Modify workspace-layout.tsx in working tree so +N −M stats and File | Diff toggle appear.
  writeFileSync(
    join(repoDir, "src", "workspace-layout.tsx"),
    [
      "import { useState } from 'react';",
      "import { PaneFrame } from './pane-frame';",
      "// Grid tracks follow the layout tree; a pane never resizes on focus.",
      "const GAP = 6;",
      "export function WorkbenchLayout() {",
      "  const [count] = useState(1);",
      "  return { frame: PaneFrame, count, gap: GAP };",
      "}",
      "",
    ].join("\n"),
  );

  return { repoDir, realRepoDir: realpathSync(repoDir) };
}

async function readLayoutDoc(coreSocketPath: string): Promise<{
  readonly version: number;
  readonly value: LayoutSnapshot;
}> {
  const reply = await layoutRpc(coreSocketPath, "doc.get");
  return reply.result as { readonly version: number; readonly value: LayoutSnapshot };
}

async function seedSingleTerminalLayout(
  coreSocketPath: string,
  folder: string,
  terminalAddress: string,
): Promise<void> {
  const current = await readLayoutDoc(coreSocketPath);
  const layoutDoc = {
    spaces: [
      {
        id: "space-fp",
        name: "sigo-432",
        folder,
        tabs: [
          {
            id: "tab-fp",
            name: "Main",
            root: {
              id: "tab-fp",
              type: "row",
              children: [
                { id: "pane-term", type: "block", content: { terminal: terminalAddress } },
              ],
            },
          },
        ],
      },
    ],
  };
  const reply = await layoutRpc(coreSocketPath, "doc.set", {
    version: current.version,
    value: layoutDoc,
  });
  expect(reply.result).toEqual({ version: current.version + 1 });
}

test.describe("File pane in shared layout (SIGO-432)", () => {
  test("pins files via all triggers, rejects binary files, deduplicates by focusing existing pane, opens links in Peek, and syncs live to a second client", async ({
    browser,
  }) => {
    const root = mkdtempSync("/tmp/sf-pane-");
    const { repoDir, realRepoDir } = createFilePaneRepo();
    const core = await startCore(join(root, "c"), "files-pane", undefined, {
      extraTerminals: [{ name: "repo-term", cwd: repoDir }],
    });
    const env = await startLocalEnvironment({ root, coreSocket: core.socketPath });

    const captureDir = process.env.SIGO_CAPTURE_FILE_PANE_DIR;
    const context1 = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      ...(captureDir ? { deviceScaleFactor: 2 } : {}),
    });
    const context2 = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page1 = await context1.newPage();
    const page2 = await context2.newPage();

    try {
      const owner = await env.owner();
      const dirRes = await owner("/api/terminals");
      expect(dirRes.status).toBe(200);
      const directory = terminalDirectorySchema.parse(await dirRes.json());
      const term = directory.cores[0]?.terminals.find(
        (item) => item.name === "repo-term" || item.title === "repo-term",
      );
      expect(term).toBeDefined();
      const termAddress = term!.terminalId;
      await seedSingleTerminalLayout(core.socketPath, repoDir, termAddress);

      await env.signIn(page1);
      await env.signIn(page2);
      await page1.goto(env.href);
      await page2.goto(env.href);

      // Both clients land on the seeded Space/Tab.
      await expect(page1.locator('[data-layout-pane="pane-term"]')).toBeVisible({
        timeout: 15_000,
      });
      await expect(page2.locator('[data-layout-pane="pane-term"]')).toBeVisible({
        timeout: 15_000,
      });

      // Open Files rail on client 1 only (client 2 keeps its Files rail CLOSED).
      await page1.getByRole("button", { name: "Show files" }).click();
      const rail1 = page1.locator('[data-slot="files-rail"]');
      await expect(rail1).toBeVisible();
      await expect(rail1.locator('[data-files-path="README.md"]')).toBeVisible({ timeout: 10_000 });
      await expect(page2.getByRole("button", { name: "Show files" })).toBeVisible();
      await expect(page2.getByRole("tree", { name: /files$/ })).toHaveCount(0);

      // 1. Trigger: "Open as pane" button in Peek header (on README.md).
      await rail1.locator('[data-files-path="README.md"]').click();
      const peek1 = page1.locator('[data-slot="file-peek"]');
      await expect(peek1).toBeVisible();
      await expect(peek1.getByRole("heading", { name: "Sigo Workspace" })).toBeVisible();
      await peek1.getByRole("button", { name: /Open as pane/ }).click();

      // Peek closes and README.md File pane mounts in client 1.
      await expect(peek1).toHaveCount(0);
      const readmePane1 = page1.getByRole("region", { name: "README.md file pane" });
      await expect(readmePane1).toBeVisible({ timeout: 10_000 });
      await expect(readmePane1.getByRole("heading", { name: "Sigo Workspace" })).toBeVisible();

      // Verify LayoutSnapshot in core contains the exact absolute path.
      const readmeAbsPath = join(realRepoDir, "README.md");
      await expect
        .poll(async () => {
          const doc = await readLayoutDoc(core.socketPath);
          const tabRoot = doc.value.spaces[0]?.tabs[0]?.root;
          return tabRoot ? nodeFiles(tabRoot) : [];
        })
        .toEqual([readmeAbsPath]);

      // 2. Second browser context (Files rail closed) sees the File pane live via shared layout sync!
      const readmePane2 = page2.getByRole("region", { name: "README.md file pane" });
      await expect(readmePane2).toBeVisible({ timeout: 10_000 });
      await expect(readmePane2.getByRole("heading", { name: "Sigo Workspace" })).toBeVisible();

      // 3. Clicking a Markdown link inside the File pane opens it in Peek (without replacing the File pane).
      await readmePane1.getByRole("link", { name: "Guide" }).click();
      await expect(peek1).toBeVisible();
      await expect(peek1.getByRole("heading", { name: "guide.md" })).toBeVisible();
      await expect(peek1.getByText("Opened in Peek from File pane.")).toBeVisible();
      await page1.keyboard.press("Escape");
      await expect(peek1).toHaveCount(0);
      await expect(readmePane1).toBeVisible();

      // 4. Duplicate-path deduplication: focus terminal pane, then re-open README.md -> focuses existing File pane without duplicating.
      const versionBeforeDup = (await readLayoutDoc(core.socketPath)).version;
      await page1.locator('[data-layout-pane="pane-term"]').click();
      await expect(readmePane1).toHaveAttribute("data-focused", "false");
      await rail1.locator('[data-files-path="README.md"]').dblclick();
      await expect(readmePane1).toHaveAttribute("data-focused", "true");
      const docAfterDup = await readLayoutDoc(core.socketPath);
      expect(docAfterDup.version).toBe(versionBeforeDup);
      expect(nodeFiles(docAfterDup.value.spaces[0]!.tabs[0]!.root)).toEqual([readmeAbsPath]);

      // 5. Reject binary file across triggers (Peek button hidden, Enter/double-click rejected, never enters LayoutSnapshot).
      await rail1.locator('[data-files-path="assets"]').click();
      const binaryRow = rail1.locator('[data-files-path="assets/blob.bin"]');
      await expect(binaryRow).toBeVisible();
      await binaryRow.click();
      await expect(peek1).toBeVisible();
      await expect(peek1.getByText("Binary file, no preview")).toBeVisible();
      await expect(peek1.getByRole("button", { name: /Open as pane/ })).toHaveCount(0);
      await page1.keyboard.press("Enter");
      await page1.keyboard.press("Escape");
      await expect(peek1).toHaveCount(0);
      await binaryRow.dblclick();
      await expect(page1.getByText("Binary files cannot be opened as a pane.")).toBeVisible();
      const docAfterBinary = await readLayoutDoc(core.socketPath);
      expect(nodeFiles(docAfterBinary.value.spaces[0]!.tabs[0]!.root)).toEqual([readmeAbsPath]);

      // 6. Trigger: Enter on tree row -> pins modified `src/workspace-layout.tsx`, showing +N −M and File | Diff toggle.
      await rail1.locator('[data-files-path="src"]').click();
      const tsxRow = rail1.locator('[data-files-path="src/workspace-layout.tsx"]');
      await expect(tsxRow).toBeVisible();
      await tsxRow.focus();
      await page1.keyboard.press("Enter");
      const tsxPane1 = page1.getByRole("region", { name: "workspace-layout.tsx file pane" });
      await expect(tsxPane1).toBeVisible({ timeout: 10_000 });
      await expect(tsxPane1.locator('[data-slot="file-pane-diff-stats"]')).toBeVisible({
        timeout: 10_000,
      });
      await expect(tsxPane1.getByRole("tab", { name: "File" })).toBeVisible();
      await expect(tsxPane1.getByRole("tab", { name: "Diff" })).toBeVisible();

      // Optional design-review screenshot capture when SIGO_CAPTURE_FILE_PANE_DIR is set.
      if (captureDir) {
        // Close README pane first so the screenshot shows terminal + workspace-layout.tsx file pane cleanly.
        await readmePane1.getByRole("button", { name: "Pane actions" }).click();
        await page1.getByRole("menuitem", { name: "Close pane" }).click();
        await expect(readmePane1).toHaveCount(0);
        await expect(tsxPane1).toBeVisible();
        await page1.emulateMedia({ colorScheme: "dark" });
        await page1.waitForTimeout(200);
        await page1.screenshot({ path: join(captureDir, "FilePeek__peek-pane.dark.impl.png") });
        await page1.emulateMedia({ colorScheme: "light" });
        await page1.waitForTimeout(200);
        await page1.screenshot({ path: join(captureDir, "FilePeek__peek-pane.light.impl.png") });
        await page1.emulateMedia({ colorScheme: "dark" });
      }

      // 7. Trigger: dragging Peek header onto the pane grid (for src/helper.ts).
      const helperRow = rail1.locator('[data-files-path="src/helper.ts"]');
      await expect(helperRow).toBeVisible();
      await helperRow.click();
      await expect(peek1).toBeVisible();
      await expect(peek1.getByText("export const helper = 'ready';")).toBeVisible();

      const headerBox = await peek1.locator('[data-slot="file-peek-header"]').boundingBox();
      const termBox = await page1.locator('[data-layout-pane="pane-term"]').boundingBox();
      expect(headerBox).not.toBeNull();
      expect(termBox).not.toBeNull();
      await page1.mouse.move(headerBox!.x + 80, headerBox!.y + headerBox!.height / 2);
      await page1.mouse.down();
      await page1.mouse.move(termBox!.x + termBox!.width / 2, termBox!.y + termBox!.height / 2, {
        steps: 8,
      });
      await expect(page1.locator('[data-slot="file-peek-pin-drop"]')).toBeVisible();
      await page1.mouse.up();

      const helperPane1 = page1.getByRole("region", { name: "helper.ts file pane" });
      await expect(helperPane1).toBeVisible({ timeout: 10_000 });
      await expect(page2.getByRole("region", { name: "helper.ts file pane" })).toBeVisible({
        timeout: 10_000,
      });

      // 8. Closing a File pane removes it from LayoutSnapshot without killing the terminal.
      await helperPane1.getByRole("button", { name: "Pane actions" }).click();
      await page1.getByRole("menuitem", { name: "Close pane" }).click();
      await expect(helperPane1).toHaveCount(0);
      await expect(page2.getByRole("region", { name: "helper.ts file pane" })).toHaveCount(0);

      const finalDoc = await readLayoutDoc(core.socketPath);
      expect(nodeTerminals(finalDoc.value.spaces[0]!.tabs[0]!.root)).toEqual([termAddress]);
      const finalDir = terminalDirectorySchema.parse(await (await owner("/api/terminals")).json());
      const liveTerm = finalDir.cores[0]?.terminals.find((item) => item.terminalId === termAddress);
      expect(liveTerm?.state).toBe("live");
    } finally {
      await context1.close().catch(() => undefined);
      await context2.close().catch(() => undefined);
      await env.dispose();
      await core.stop();
      rmSync(repoDir, { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
  });
});
