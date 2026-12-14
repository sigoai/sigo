import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import {
  terminalDirectorySchema,
  type ControlRecord,
} from "../../contexts/terminals/src/contract.ts";
import { captureScreen, layoutRpc, startCore } from "./core-fixture.ts";
import type { TestEnvironmentChannel } from "./environment-client.ts";
import {
  createDevice,
  environmentRequest,
  proveDevice,
  type EnvironmentTarget,
  type TestDevice,
} from "./environment-client.ts";
import { createFilesRepoFixture } from "./files-repo-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { startLocalEnvironment } from "./local-environment.ts";
import { openDeviceRecords } from "./records-channel.ts";

// SIGO-431 E2E & Real-Core PTY Probe Suite:
// - Line range selection in Peek -> Send to <terminal> (`<relativePath>:<from>-<to>` and `<relativePath>:<line>`),
//   ZERO Enter bytes (`0x0d` / `0x0a`), Peek stays open, closing Peek focuses target terminal, wide target dashed frame.
// - Guarded paste over terminal data channel (ADR-0028): implicit takeover when Observing (Decision 0012),
//   and clean abort with zero bytes sent when another device takes control right before send.
// - Dragging a file from Files rail onto a terminal pane: Decision 0045 dashed frame +
//   "will not press Enter automatically" hint, and guarded path insertion on drop (zero Enter).
// - Row context menu & Peek More actions menu: exact Decision 0081 item order, Insert path with target terminal name,
//   Copy path (absolute) vs Copy relative path, local-only gating for Open in editor & Reveal in Finder,
//   and Binary Peek keeping only Reveal in Finder (local only) and Copy path (never Open as pane).

test.setTimeout(120_000);

const SAMPLE_TS_PATH = "apps/web/src/features/workbench/workbench-layout.tsx";
const SAMPLE_TS_LINES = [
  "import { useState } from 'react';",
  "import { PaneFrame } from '../../ui/pane-frame';",
  "import { resolvePaneDrop } from './pane-drop';",
  "import type { PaneLayout, PaneNode } from '@sigo/layout/contract';",
  "",
  "// Grid tracks follow the layout tree; a pane never resizes on focus.",
  "const GAP = 6;",
  "",
  "export function WorkbenchLayout({ layout, focusId }: WorkbenchLayoutProps) {",
  "  const [dragging, setDragging] = useState<PaneNode | null>(null);",
  "  const tracks = toGridTracks(layout);",
  "",
  "  return (",
  '    <div className="workspace-grid" style={tracks.style}>',
  "      {layout.panes.map((pane) => (",
  "        <PaneFrame",
  "          key={pane.id}",
  "          pane={pane}",
  "          focused={pane.id === focusId}",
  "          onDragStart={() => setDragging(pane)}",
  "          onDrop={(target) => {",
  "            if (!dragging) return;",
  "            const next = resolvePaneDrop(layout, dragging, target);",
  "            commitLayout(next);",
  "            setDragging(null);",
  "          }}",
  "        />",
  "      ))}",
  "    </div>",
  "  );",
  "}",
];

function hexUtf8(text: string): string {
  return Buffer.from(text, "utf8").toString("hex");
}

function assertNoEnterBytes(hexKeys: string): void {
  const bytes = Buffer.from(hexKeys, "hex");
  expect(bytes.includes(0x0d)).toBe(false);
  expect(bytes.includes(0x0a)).toBe(false);
}

async function seedSampleFiles(repoDir: string): Promise<void> {
  mkdirSync(join(repoDir, "apps/web/src/features/workbench"), { recursive: true });
  writeFileSync(join(repoDir, SAMPLE_TS_PATH), `${SAMPLE_TS_LINES.join("\n")}\n`, "utf8");
  mkdirSync(join(repoDir, "apps/web/src/ui"), { recursive: true });
  writeFileSync(
    join(repoDir, "apps/web/src/ui/pane-frame.tsx"),
    "export function PaneFrame() { return null; }\n",
    "utf8",
  );
}

async function seedSplitLayout(
  coreSocketPath: string,
  folder: string,
  leftAddress: string,
  rightAddress: string,
): Promise<void> {
  const currentDoc = (await layoutRpc(coreSocketPath, "doc.get")).result as {
    version: number;
  };
  const layoutDoc = {
    spaces: [
      {
        id: "space-sigo-431",
        name: "sigo-13",
        folder,
        tabs: [
          {
            id: "tab-main",
            name: "SIGO-13 wrap-up",
            root: {
              type: "row",
              id: "tab-main",
              children: [
                {
                  id: "pane-left",
                  type: "block",
                  title: "SIGO-13 wrap-up",
                  content: { terminal: leftAddress },
                },
                {
                  id: "pane-right",
                  type: "block",
                  title: "zsh",
                  content: { terminal: rightAddress },
                },
              ],
            },
          },
        ],
      },
    ],
  };
  expect(
    (
      await layoutRpc(coreSocketPath, "doc.set", {
        version: currentDoc.version,
        value: layoutDoc,
      })
    ).result,
  ).toEqual({ version: currentDoc.version + 1 });
}

async function openFilesRailAndExpandToSample(page: Page): Promise<void> {
  const showFilesBtn = page.getByRole("button", { name: "Show files" });
  if (await showFilesBtn.isVisible()) {
    await showFilesBtn.click();
  }
  const rail = page.locator('[data-slot="files-rail"]');
  await expect(rail).toBeVisible({ timeout: 15_000 });
  const appsRow = rail.locator('[role="treeitem"][data-files-path="apps/web/src"]');
  await expect(appsRow).toBeVisible({ timeout: 15_000 });
  await appsRow.click();
  const workbenchRow = rail.locator(
    '[role="treeitem"][data-files-path="apps/web/src/features/workbench"]',
  );
  await expect(workbenchRow).toBeVisible({ timeout: 15_000 });
  await workbenchRow.click();
  await expect(rail.locator(`[role="treeitem"][data-files-path="${SAMPLE_TS_PATH}"]`)).toBeVisible({
    timeout: 15_000,
  });
}

async function readScreenKeysForPane(
  page: Page,
  screen: Awaited<ReturnType<typeof captureScreen>>,
  address: string,
): Promise<string | undefined> {
  const canvas = page.locator(`.terminal-viewport[data-scene-address="${address}"] canvas`);
  if ((await canvas.count()) === 0) return undefined;
  const text = (await screen(canvas.first())).replace(/\s+/g, "");
  return [...text.matchAll(/KEYS\[([0-9a-f]*)\]/g)].at(-1)?.[1];
}

async function observeRelayTerminal(
  target: EnvironmentTarget,
  device: TestDevice,
  session: TestEnvironmentChannel,
  coreId: string,
  address: string,
) {
  const reference = { environmentId: target.environmentId, coreId, address };
  const { status, channel } = await openDeviceRecords(target, device, session);
  expect(status).toBe(200);
  const records = channel!;
  const mountId = 1;
  records.send({ kind: "mount", mountId, visible: true, reference });
  const latestControl = () =>
    records.records.findLast(
      (record): record is ControlRecord => record.kind === "control" && record.mountId === mountId,
    );
  const state = {
    get control() {
      return latestControl();
    },
    get keys() {
      const output = records.output(mountId).toString();
      return [...output.matchAll(/KEYS\[([0-9a-f]*)\]/g)].at(-1)?.[1];
    },
  };
  await expect.poll(() => state.control, { timeout: 15_000 }).toBeDefined();
  let takeId = 0;
  return {
    state,
    async take() {
      takeId += 1;
      records.send({ kind: "take", mountId, takeId, cols: 80, rows: 24 });
      const control = await records.control(mountId, takeId);
      expect(control).toMatchObject({ take: "taken", owner: "self" });
      return control.epoch;
    },
    close: () => records.close(),
  };
}

test.describe("Files send-to-terminal, drag-to-pane, and path actions (SIGO-431)", () => {
  test("selects lines in Peek, shows target dashed frame on wide viewport, sends <relPath>:<from>-<to> without Enter, keeps Peek open, and focuses target on close", async ({
    browser,
  }) => {
    const root = mkdtempSync("/tmp/sf-send-");
    const fixture = createFilesRepoFixture();
    await seedSampleFiles(fixture.repoDir);

    const core = await startCore(join(root, "c"), "base-probe", undefined, {
      extraTerminals: [
        { name: "sigo-wrap-up", cwd: fixture.repoDir },
        { name: "zsh", cwd: fixture.repoDir },
      ],
    });
    const env = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const leftAddress = core.extraAddresses[0]!;
    const rightAddress = core.extraAddresses[1]!;
    await seedSplitLayout(core.socketPath, fixture.repoDir, leftAddress, rightAddress);

    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      colorScheme: "dark",
    });
    const page = await context.newPage();
    const screen = await captureScreen(page);
    try {
      await env.signIn(page);
      await page.goto(env.href);
      await expect(
        page.locator(`.terminal-viewport[data-scene-address="${leftAddress}"]`),
      ).toBeVisible({ timeout: 20_000 });
      // Ensure left pane ("SIGO-13 wrap-up") is focused and rendered.
      await page.locator('[data-layout-pane="pane-left"]').click();

      await openFilesRailAndExpandToSample(page);
      await page
        .locator(`[data-slot="files-rail"] [role="treeitem"][data-files-path="${SAMPLE_TS_PATH}"]`)
        .click();

      const peek = page.locator('[data-slot="file-peek"]');
      await expect(peek).toBeVisible({ timeout: 15_000 });
      await expect(peek.locator('[data-line-number="18"]')).toBeVisible({ timeout: 15_000 });

      // Select lines 18..23 using click + Shift+click.
      await peek.locator('[data-line-number="18"]').click();
      await peek.locator('[data-line-number="23"]').click({ modifiers: ["Shift"] });

      const toolbar = peek.getByRole("toolbar", { name: "Selection actions" });
      await expect(toolbar).toBeVisible();
      const sendBtn = toolbar.getByRole("button", { name: /Send to SIGO-13 wrap-up/ });
      await expect(sendBtn).toBeVisible();
      await expect(sendBtn).toHaveAttribute(
        "title",
        `Inserts ${SAMPLE_TS_PATH}:18-23. Does not press Enter.`,
      );

      if (process.env.SIGO_CAPTURE_DESIGN_REVIEW === "1") {
        const outDir = join(process.cwd(), ".scratch/ticket/SIGO-431/design-review");
        mkdirSync(outDir, { recursive: true });
        await page.screenshot({ path: join(outDir, "FilePeek__selection.dark.png") });
      }

      // Widen viewport to 1920x900 (FilePeekWide): Peek anchors to the right rail (820px wide) leaving pane-left visible with Decision 0045 dashed frame.
      await page.setViewportSize({ width: 1920, height: 900 });
      await expect
        .poll(async () => (await peek.boundingBox())?.x ?? 0, { timeout: 5_000 })
        .toBeGreaterThan(700);
      const targetFrame = page.locator(
        '[data-layout-pane="pane-left"] [data-slot="pane-send-target"]',
      );
      await expect(targetFrame).toBeVisible();

      if (process.env.SIGO_CAPTURE_DESIGN_REVIEW === "1") {
        const outDir = join(process.cwd(), ".scratch/ticket/SIGO-431/design-review");
        mkdirSync(outDir, { recursive: true });
        await page.screenshot({ path: join(outDir, "FilePeekWide__selection.dark.png") });
      }

      // Click Send -> inserts `<relativePath>:18-23`, ZERO Enter, and Peek stays open!
      await sendBtn.click();
      await expect(peek).toBeVisible();

      const expectedRange = `${SAMPLE_TS_PATH}:18-23`;
      const expectedRangeHex = hexUtf8(expectedRange);

      const probeExtra = core.probeExtra;
      if (probeExtra) {
        await expect
          .poll(async () => (await probeExtra(0)).keys, { timeout: 15_000 })
          .toBe(expectedRangeHex);
        assertNoEnterBytes((await probeExtra(0)).keys);
      } else {
        await expect
          .poll(() => readScreenKeysForPane(page, screen, leftAddress), { timeout: 15_000 })
          .toBe(expectedRangeHex);
        assertNoEnterBytes((await readScreenKeysForPane(page, screen, leftAddress)) ?? "");
      }

      // Select single line 7 and trigger Cmd+Enter shortcut -> appends `<relativePath>:7` without Enter.
      await peek.locator('[data-line-number="7"]').click();
      await page.keyboard.press(process.platform === "darwin" ? "Meta+Enter" : "Control+Enter");
      await expect(peek).toBeVisible();

      const expectedTotalHex = hexUtf8(`${expectedRange}${SAMPLE_TS_PATH}:7`);
      if (probeExtra) {
        await expect
          .poll(async () => (await probeExtra(0)).keys, { timeout: 15_000 })
          .toBe(expectedTotalHex);
        assertNoEnterBytes((await probeExtra(0)).keys);
      } else {
        await expect
          .poll(() => readScreenKeysForPane(page, screen, leftAddress), { timeout: 15_000 })
          .toBe(expectedTotalHex);
        assertNoEnterBytes((await readScreenKeysForPane(page, screen, leftAddress)) ?? "");
      }

      // Close Peek with Esc -> Peek closes, Esc never reaches PTY, and focus lands directly on target pane-left!
      await page.keyboard.press("Escape");
      await expect(peek).toBeHidden();
      await expect
        .poll(
          () =>
            page.evaluate(() =>
              Boolean(document.activeElement?.closest('[data-layout-pane="pane-left"]')),
            ),
          { timeout: 10_000 },
        )
        .toBe(true);

      // Verify Esc byte (0x1b) was NOT leaked into the PTY.
      if (core.probeExtra) {
        expect((await core.probeExtra(0)).keys).toBe(expectedTotalHex);
      }
    } finally {
      await context.close();
      await env.dispose();
      await core.stop();
      fixture.cleanup();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("implicitly takes control when Observing on Send, and aborts cleanly with zero bytes when another device takes control right before Send", async ({
    browser,
  }) => {
    const root = mkdtempSync("/tmp/sf-obs-");
    const fixture = createFilesRepoFixture();
    await seedSampleFiles(fixture.repoDir);

    let core: Awaited<ReturnType<typeof startCore>> | undefined;
    let linked: LinkedEnvironment | undefined;
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme: "dark",
    });
    const page = await context.newPage();
    try {
      core = await startCore(join(root, "core"), "obs-base", undefined, {
        extraTerminals: [
          { name: "sigo-wrap-up", cwd: fixture.repoDir },
          { name: "zsh", cwd: fixture.repoDir },
        ],
      });
      const leftAddress = core.extraAddresses[0]!;
      const rightAddress = core.extraAddresses[1]!;
      await seedSplitLayout(core.socketPath, fixture.repoDir, leftAddress, rightAddress);

      linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
      const phone = await createDevice();
      const phoneSession = await linked.trust(phone, { name: "Ada iPhone", kind: "phone" });

      // Resolve coreId for leftAddress via trusted device directory query.
      let coreId = "";
      await expect(async () => {
        const proof = await proveDevice(linked!.target, phone, "directory", phoneSession);
        const reply = await environmentRequest(
          linked!.target,
          "/api/terminals",
          proof,
          phoneSession,
        );
        expect(reply.status).toBe(200);
        const directory = terminalDirectorySchema.parse(reply.body);
        coreId =
          directory.cores.find((c) => c.terminals.some((t) => t.address === leftAddress))?.coreId ??
          "";
        expect(coreId).not.toBe("");
      }).toPass({ timeout: 20_000 });

      const phoneStream = await observeRelayTerminal(
        linked.target,
        phone,
        phoneSession,
        coreId,
        leftAddress,
      );
      try {
        // Local workbench opens the same split layout.
        const localHref = await linked.signInLocal(page);
        await page.goto(localHref);
        await expect(
          page.locator(`.terminal-viewport[data-scene-address="${leftAddress}"]`),
        ).toBeVisible({ timeout: 20_000 });
        await page.locator('[data-layout-pane="pane-left"]').click();

        // Trusted device takes control BEFORE the user selects lines -> local workbench is now Observing!
        await phoneStream.take();
        await expect(page.locator('[data-layout-pane="pane-left"]')).toContainText(
          "Ada iPhone just typed",
          { timeout: 15_000 },
        );

        // Open Files rail & Peek while Observing, select lines 10..12, and Send -> implicit takeover (Decision 0012)!
        await openFilesRailAndExpandToSample(page);
        await page
          .locator(
            `[data-slot="files-rail"] [role="treeitem"][data-files-path="${SAMPLE_TS_PATH}"]`,
          )
          .click();
        const peek = page.locator('[data-slot="file-peek"]');
        await expect(peek.locator('[data-line-number="10"]')).toBeVisible({ timeout: 15_000 });
        await peek.locator('[data-line-number="10"]').click();
        await peek.locator('[data-line-number="12"]').click({ modifiers: ["Shift"] });

        const sendBtn = peek.getByRole("button", { name: /Send to SIGO-13 wrap-up/ });
        await sendBtn.click();

        // Control must transfer from Ada iPhone to This computer!
        await expect
          .poll(() => phoneStream.state.control, { timeout: 15_000 })
          .toMatchObject({ owner: "other", holder: { kind: "computer" } });

        const expectedFirstHex = hexUtf8(`${SAMPLE_TS_PATH}:10-12`);
        if (core.probeExtra) {
          await expect
            .poll(async () => (await core!.probeExtra!(0)).keys, { timeout: 15_000 })
            .toBe(expectedFirstHex);
          assertNoEnterBytes((await core.probeExtra(0)).keys);
        } else {
          await expect
            .poll(() => phoneStream.state.keys, { timeout: 15_000 })
            .toBe(expectedFirstHex);
          assertNoEnterBytes(phoneStream.state.keys ?? "");
        }

        // Now local workbench holds control. Select lines 14..16, then have Ada iPhone take control RIGHT BEFORE clicking Send!
        await peek.locator('[data-line-number="14"]').click();
        await peek.locator('[data-line-number="16"]').click({ modifiers: ["Shift"] });

        await phoneStream.take();
        await expect(page.locator('[data-layout-pane="pane-left"]')).toContainText(
          "Ada iPhone just typed",
          { timeout: 15_000 },
        );

        // Clicking Send MUST abort cleanly without stealing control or sending any bytes!
        await sendBtn.click();
        await expect(
          page.getByText(/Ada iPhone just took control.*Nothing was sent\./),
        ).toBeVisible({
          timeout: 10_000,
        });

        // Give any stray wire messages a brief settle window and assert zero new bytes & iPhone still owns control.
        await page.waitForTimeout(400);
        expect(phoneStream.state.control).toMatchObject({ owner: "self" });
        if (core.probeExtra) {
          expect((await core.probeExtra(0)).keys).toBe(expectedFirstHex);
        } else {
          expect(phoneStream.state.keys).toBe(expectedFirstHex);
        }
      } finally {
        phoneStream.close();
      }
    } finally {
      await context.close();
      await linked?.dispose();
      await core?.stop();
      fixture.cleanup();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("drags a file from the Files rail onto a terminal pane with Decision 0045 overlay and inserts path without Enter", async ({
    browser,
  }) => {
    const root = mkdtempSync("/tmp/sf-drag-");
    const fixture = createFilesRepoFixture();
    await seedSampleFiles(fixture.repoDir);

    const core = await startCore(join(root, "c"), "drag-base", undefined, {
      extraTerminals: [
        { name: "sigo-wrap-up", cwd: fixture.repoDir },
        { name: "zsh", cwd: fixture.repoDir },
      ],
    });
    const env = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const leftAddress = core.extraAddresses[0]!;
    const rightAddress = core.extraAddresses[1]!;
    await seedSplitLayout(core.socketPath, fixture.repoDir, leftAddress, rightAddress);

    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      colorScheme: "dark",
    });
    const page = await context.newPage();
    const screen = await captureScreen(page);
    try {
      await env.signIn(page);
      await page.goto(env.href);
      await expect(
        page.locator(`.terminal-viewport[data-scene-address="${rightAddress}"]`),
      ).toBeVisible({ timeout: 20_000 });
      await openFilesRailAndExpandToSample(page);

      const uiDir = page.locator(
        '[data-slot="files-rail"] [role="treeitem"][data-files-path="apps/web/src/ui"]',
      );
      await uiDir.click();
      const dragFilePath = "apps/web/src/ui/pane-frame.tsx";
      const fileRow = page.locator(
        `[data-slot="files-rail"] [role="treeitem"][data-files-path="${dragFilePath}"]`,
      );
      await expect(fileRow).toBeVisible({ timeout: 15_000 });
      const targetPane = page.locator('[data-layout-pane="pane-right"] [data-slot="pane-card"]');

      // Dispatch dragstart -> dragenter -> dragover so we can assert the visible Decision 0045 overlay before dropping.
      await page.evaluate(
        ({ filePath }) => {
          const source = document.querySelector<HTMLElement>(
            `[data-slot="files-rail"] [role="treeitem"][data-files-path="${filePath}"]`,
          );
          const target = document.querySelector<HTMLElement>(
            '[data-layout-pane="pane-right"] [data-slot="pane-card"]',
          );
          if (!source || !target) throw new Error("Missing drag source or target pane.");
          const dt = new DataTransfer();
          source.dispatchEvent(
            new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: dt }),
          );
          target.dispatchEvent(
            new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: dt }),
          );
          target.dispatchEvent(
            new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt }),
          );
        },
        { filePath: dragFilePath },
      );

      const dropOverlay = targetPane.getByRole("region", { name: "Release to send file" });
      await expect(dropOverlay).toBeVisible();
      await expect(dropOverlay).toContainText("Insert path into zsh");
      await expect(dropOverlay).toContainText(
        `${dragFilePath} · will not press Enter automatically`,
      );

      if (process.env.SIGO_CAPTURE_DESIGN_REVIEW === "1") {
        const outDir = join(process.cwd(), ".scratch/ticket/SIGO-431/design-review");
        mkdirSync(outDir, { recursive: true });
        await page.screenshot({ path: join(outDir, "DeskFiles__drag.dark.png") });
      }

      // Drop onto the right pane -> inserts exact relative path without Enter and clears overlay.
      await page.evaluate(
        ({ filePath }) => {
          const source = document.querySelector<HTMLElement>(
            `[data-slot="files-rail"] [role="treeitem"][data-files-path="${filePath}"]`,
          );
          const target = document.querySelector<HTMLElement>(
            '[data-layout-pane="pane-right"] [data-slot="pane-card"]',
          );
          if (!source || !target) throw new Error("Missing drag source or target pane.");
          const dt = new DataTransfer();
          target.dispatchEvent(
            new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }),
          );
          source.dispatchEvent(
            new DragEvent("dragend", { bubbles: true, cancelable: true, dataTransfer: dt }),
          );
        },
        { filePath: dragFilePath },
      );

      await expect(dropOverlay).toBeHidden();
      const expectedHex = hexUtf8(dragFilePath);
      const probeExtra = core.probeExtra;
      if (probeExtra) {
        await expect
          .poll(async () => (await probeExtra(1)).keys, { timeout: 15_000 })
          .toBe(expectedHex);
        assertNoEnterBytes((await probeExtra(1)).keys);
      } else {
        await expect
          .poll(() => readScreenKeysForPane(page, screen, rightAddress), { timeout: 15_000 })
          .toBe(expectedHex);
        assertNoEnterBytes((await readScreenKeysForPane(page, screen, rightAddress)) ?? "");
      }
    } finally {
      await context.close();
      await env.dispose();
      await core.stop();
      fixture.cleanup();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("enforces exact row context menu & Peek More menu order, Insert path without Enter, Binary Peek rules, and local-only Desktop gating", async ({
    browser,
  }) => {
    const root = mkdtempSync("/tmp/sf-menu-");
    const fixture = createFilesRepoFixture();
    await seedSampleFiles(fixture.repoDir);

    const core = await startCore(join(root, "c"), "menu-base", undefined, {
      extraTerminals: [
        { name: "sigo-wrap-up", cwd: fixture.repoDir },
        { name: "zsh", cwd: fixture.repoDir },
      ],
    });
    const env = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const leftAddress = core.extraAddresses[0]!;
    const rightAddress = core.extraAddresses[1]!;
    await seedSplitLayout(core.socketPath, fixture.repoDir, leftAddress, rightAddress);

    // 1. Web browser context (no Desktop bridge): local-only OS actions MUST be hidden.
    const webContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      colorScheme: "dark",
    });
    const webPage = await webContext.newPage();
    const webScreen = await captureScreen(webPage);
    try {
      await env.signIn(webPage);
      await webPage.goto(env.href);
      await expect(
        webPage.locator(`.terminal-viewport[data-scene-address="${leftAddress}"]`),
      ).toBeVisible({ timeout: 20_000 });
      await webPage.locator('[data-layout-pane="pane-left"]').click();
      await openFilesRailAndExpandToSample(webPage);

      const uiDir = webPage.locator(
        '[data-slot="files-rail"] [role="treeitem"][data-files-path="apps/web/src/ui"]',
      );
      await uiDir.click();
      const rowPath = "apps/web/src/ui/pane-frame.tsx";
      const fileRow = webPage.locator(
        `[data-slot="files-rail"] [role="treeitem"][data-files-path="${rowPath}"]`,
      );
      await expect(fileRow).toBeVisible({ timeout: 15_000 });

      await fileRow.click({ button: "right" });
      const rowMenu = webPage.getByRole("menu", { name: "pane-frame.tsx actions" });
      await expect(rowMenu).toBeVisible();
      const webLabels = await rowMenu
        .locator('[role="menuitem"] .files-action-menu-label')
        .allTextContents();
      expect(webLabels).toEqual([
        "Peek",
        "Open as pane",
        "Insert path",
        "Copy path",
        "Copy relative path",
      ]);
      await expect(rowMenu).toContainText("SIGO-13 wrap-up");
      await expect(rowMenu.getByRole("menuitem", { name: "Open in editor" })).toHaveCount(0);
      await expect(rowMenu.getByRole("menuitem", { name: "Reveal in Finder" })).toHaveCount(0);

      // Click Insert path -> sends exact path to focused terminal without Enter.
      const insertPath = rowMenu.getByRole("menuitem", { name: /Insert path/ });
      await expect(insertPath).toBeEnabled();
      await insertPath.click();
      await expect(rowMenu).toBeHidden();
      const expectedHex = hexUtf8(rowPath);
      const probeExtra = core.probeExtra;
      if (probeExtra) {
        await expect
          .poll(async () => (await probeExtra(0)).keys, { timeout: 15_000 })
          .toBe(expectedHex);
        assertNoEnterBytes((await probeExtra(0)).keys);
      } else {
        await expect
          .poll(() => readScreenKeysForPane(webPage, webScreen, leftAddress), { timeout: 15_000 })
          .toBe(expectedHex);
      }

      // Open binary file in Peek on Web: never Open as pane, no Reveal in Finder on Web, More menu has only Copy path.
      const assetsDir = webPage.locator(
        '[data-slot="files-rail"] [role="treeitem"][data-files-path="assets"]',
      );
      await assetsDir.click();
      await webPage
        .locator(
          `[data-slot="files-rail"] [role="treeitem"][data-files-path="${fixture.paths.binary}"]`,
        )
        .click();
      const peek = webPage.locator('[data-slot="file-peek"]');
      await expect(peek.getByText("Binary file, no preview")).toBeVisible({ timeout: 15_000 });
      await expect(peek.getByRole("button", { name: /Open as pane/ })).toHaveCount(0);
      await expect(peek.getByRole("button", { name: "Reveal in Finder" })).toHaveCount(0);
      await peek.getByRole("button", { name: "More actions" }).click();
      const binaryMenu = webPage.locator('[data-slot="file-peek-menu"]');
      await expect(binaryMenu).toBeVisible();
      const binaryLabels = await binaryMenu
        .locator('[role="menuitem"] .files-action-menu-label')
        .allTextContents();
      expect(binaryLabels).toEqual(["Copy path"]);
    } finally {
      await webContext.close();
    }

    // 2. Desktop local-host context (with `window.desktopWorkbench.files` bridge): local-only OS actions appear in exact order!
    const desktopContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      colorScheme: "dark",
    });
    const desktopPage = await desktopContext.newPage();
    await desktopPage.addInitScript(() => {
      const opened: string[] = [];
      const revealed: string[] = [];
      const copied: string[] = [];
      Reflect.set(window, "__desktopFileCalls", { opened, revealed, copied });
      Reflect.set(window, "desktopWorkbench", {
        service: null,
        deviceName: "MacBook Pro",
        titleBar: "native",
        secureChannel: {
          connect(request: string) {
            window.postMessage(
              {
                sigo: "secure-channel-link",
                request,
                link: { kind: "websocket", origin: location.origin },
              },
              location.origin,
            );
          },
        },
        shortcuts: {
          sync: async () => {},
          result: async () => {},
          onCommand: () => () => {},
        },
        clipboard: {
          read: async () => null,
          readText: async () => copied.at(-1) ?? "",
          writeText: async (text: string) => {
            copied.push(text);
          },
        },
        files: {
          openPath: async (filePath: string) => {
            opened.push(filePath);
            return { ok: true };
          },
          revealInFolder: async (filePath: string) => {
            revealed.push(filePath);
            return { ok: true };
          },
        },
        account: async () => ({ signedIn: false, service: null }),
        signIn: async () => {},
        openBrowserAgain: async () => {},
        cancelSignIn: async () => {},
        signOut: async () => {},
        environments: async () => undefined,
        relay: {
          credential: async () => null,
          grant: async () => ({ refused: "not_in_account" }),
        },
        addDeviceLogin: {
          issue: async () => undefined,
          cancel: async () => {},
        },
        onHostDaemonChange: () => () => {},
        loginItem: {
          state: async () => ({ openAtLogin: false }),
          set: async () => ({ openAtLogin: false }),
        },
        onLoginItemChange: () => () => {},
        onAccountChange: () => () => {},
      });
    });

    try {
      await env.signIn(desktopPage);
      await desktopPage.goto(env.href);
      await expect(
        desktopPage.locator(`.terminal-viewport[data-scene-address="${leftAddress}"]`),
      ).toBeVisible({ timeout: 20_000 });
      await desktopPage.locator('[data-layout-pane="pane-left"]').click();
      await openFilesRailAndExpandToSample(desktopPage);

      const uiDir = desktopPage.locator(
        '[data-slot="files-rail"] [role="treeitem"][data-files-path="apps/web/src/ui"]',
      );
      await uiDir.click();
      const rowPath = "apps/web/src/ui/pane-frame.tsx";
      const fileRow = desktopPage.locator(
        `[data-slot="files-rail"] [role="treeitem"][data-files-path="${rowPath}"]`,
      );
      await expect(fileRow).toBeVisible({ timeout: 15_000 });

      await fileRow.click({ button: "right" });
      const rowMenu = desktopPage.getByRole("menu", { name: "pane-frame.tsx actions" });
      await expect(rowMenu).toBeVisible();
      const desktopLabels = await rowMenu
        .locator('[role="menuitem"] .files-action-menu-label')
        .allTextContents();
      expect(desktopLabels).toEqual([
        "Peek",
        "Open as pane",
        "Insert path",
        "Copy path",
        "Copy relative path",
        "Open in editor",
        "Reveal in Finder",
      ]);

      if (process.env.SIGO_CAPTURE_DESIGN_REVIEW === "1") {
        const outDir = join(process.cwd(), ".scratch/ticket/SIGO-431/design-review");
        mkdirSync(outDir, { recursive: true });
        await desktopPage.screenshot({ path: join(outDir, "DeskFiles__menu.dark.png") });
      }

      // Click Open in editor and verify absolute path passed to Desktop bridge.
      await rowMenu.getByRole("menuitem", { name: "Open in editor" }).click();
      await expect
        .poll(() =>
          desktopPage.evaluate(
            () => (Reflect.get(window, "__desktopFileCalls") as { opened: string[] }).opened,
          ),
        )
        .toEqual([expect.stringMatching(/apps\/web\/src\/ui\/pane-frame\.tsx$/)]);

      // Copy path copies absolute path; Copy relative path copies relative path.
      await fileRow.click({ button: "right" });
      await desktopPage.getByRole("menuitem", { name: /^Copy path/ }).click();
      await fileRow.click({ button: "right" });
      await desktopPage.getByRole("menuitem", { name: "Copy relative path" }).click();
      const copied = await desktopPage.evaluate(
        () => (Reflect.get(window, "__desktopFileCalls") as { copied: string[] }).copied,
      );
      expect(copied[0]).toMatch(/^\/.*apps\/web\/src\/ui\/pane-frame\.tsx$/);
      expect(copied[1]).toBe(rowPath);

      // Peek More menu on binary file on local Desktop host keeps Reveal in Finder + Copy path (never Open as pane).
      const assetsDir = desktopPage.locator(
        '[data-slot="files-rail"] [role="treeitem"][data-files-path="assets"]',
      );
      await assetsDir.click();
      await desktopPage
        .locator(
          `[data-slot="files-rail"] [role="treeitem"][data-files-path="${fixture.paths.binary}"]`,
        )
        .click();
      const peek = desktopPage.locator('[data-slot="file-peek"]');
      await expect(peek.getByText("Binary file, no preview")).toBeVisible({ timeout: 15_000 });
      await expect(peek.getByRole("button", { name: "Reveal in Finder" })).toBeVisible();
      await peek.getByRole("button", { name: "More actions" }).click();
      const binaryMenu = desktopPage.locator('[data-slot="file-peek-menu"]');
      const binaryLabels = await binaryMenu
        .locator('[role="menuitem"] .files-action-menu-label')
        .allTextContents();
      expect(binaryLabels).toEqual(["Reveal in Finder", "Copy path"]);
    } finally {
      await desktopContext.close();
      await env.dispose();
      await core.stop();
      fixture.cleanup();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
