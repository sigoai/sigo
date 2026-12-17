import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { versionedLayoutSchema } from "../../contexts/layout/src/contract.ts";
import { LayoutService } from "../../packages/daemon-protocol/src/index.ts";
import { installApiProbe } from "./api-probe.ts";
import { cleanUp, evidenceDir, layoutRpc, startCore } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { startLocalEnvironment } from "./local-environment.ts";

const paneTitle = (page: Page) =>
  page.locator('[data-layout-pane="p-left"] [data-slot="pane-title"]');
const pane = (page: Page) => page.locator('[data-layout-pane="p-left"]');
const editor = (page: Page) => page.getByRole("textbox", { name: /^Rename pane / });

async function openRename(page: Page) {
  await pane(page).getByRole("button", { name: "Pane menu" }).click();
  await page.getByRole("menuitem", { name: "Rename pane" }).click();
  await expect(editor(page)).toBeFocused();
}

async function runPaletteRename(page: Page) {
  await page.getByRole("button", { name: "Jump to terminal or Space" }).click();
  const palette = page.getByRole("dialog", { name: "Command palette" });
  const search = palette.getByRole("combobox");
  await search.fill("Search Commands");
  await palette.getByRole("option", { name: /^Search Commands/ }).click();
  await search.fill("pane");
  await expect(palette.getByRole("option", { name: /^Copy terminal ID/ })).toBeVisible();
  await recordDesignShot(page, {
    board: "DeskPalette",
    state: { view: "pane-commands" },
    theme: "dark",
  });
  await palette.getByRole("option", { name: /^Rename pane/ }).click();
  await expect(editor(page)).toBeFocused();
}

test("renames a terminal pane without changing PTY size, input, or the automatic title fallback", async ({
  page,
  browser,
}, testInfo) => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires isolated herdr-core");
  test.setTimeout(60_000);
  const root = mkdtempSync("/tmp/sigo-pane-name-");
  await page.emulateMedia({ colorScheme: "dark" });
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: Awaited<ReturnType<typeof startLocalEnvironment>> | undefined;
  let second: Awaited<ReturnType<typeof browser.newContext>> | undefined;
  try {
    core = await startCore(join(root, "core"), "live-pane-title", undefined, {
      extraTerminals: ["second-terminal"],
      probeReportsAgent: true,
    });
    const { socketPath, probe, extraAddresses } = core;
    const originalPane = {
      id: "p-left",
      type: "block",
      content: { terminal: "t7", futureContent: true },
      futurePane: { keep: true },
      size: { weight: 1, futureSize: 5 },
    };
    const right = {
      id: "p-right",
      type: "block",
      content: { terminal: extraAddresses[0] },
    };
    const split = { id: "split", type: "row", children: [originalPane, right], futureSplit: 7 };
    const tab = { id: "tab", name: "Original tab", root: split, futureTab: "preserved" };
    const space = { id: "space", name: "Original Space", tabs: [tab], futureSpace: "keep" };
    const seed = { spaces: [space], futureLayout: "keep" };
    const read = async () =>
      versionedLayoutSchema.parse((await layoutRpc(socketPath, "doc.get")).result);
    const write = async (version: number, value: object) => {
      expect((await layoutRpc(socketPath, "doc.set", { version, value })).result).toEqual({
        version: version + 1,
      });
    };
    const withTitle = (title: string) => ({
      ...seed,
      spaces: [
        {
          ...space,
          tabs: [{ ...tab, root: { ...split, children: [{ ...originalPane, title }, right] } }],
        },
      ],
    });
    await write(0, seed);
    local = await startLocalEnvironment({ root, coreSocket: socketPath });
    second = await browser.newContext();
    const viewer = await second.newPage();
    await local.signIn(viewer);
    await viewer.goto(local.href);
    await expect(paneTitle(viewer)).toHaveText("live-pane-title");
    await page.setViewportSize({ width: 1440, height: 900 });
    const api = await installApiProbe(page, {
      rejectResponses: [
        {
          path: LayoutService.method.editLayout.path,
          match: "Unsupported",
          status: 400,
          value: { error: "unsupported_intent" },
        },
        {
          path: LayoutService.method.editLayout.path,
          match: "Rejected title",
          status: 503,
          value: { error: "unavailable" },
          hold: true,
        },
        {
          path: LayoutService.method.editLayout.path,
          match: "Unconfirmed title",
          status: 504,
          value: { error: "outcome_unknown" },
          hold: true,
        },
      ],
    });
    await local.signIn(page);
    await page.goto(local.href);
    await expect(paneTitle(page)).toHaveText("live-pane-title");
    await pane(page).getByRole("region", { name: "Terminal screen" }).press("Enter");
    const terminalInput = pane(page).getByRole("textbox", { name: "Terminal input" });
    await expect(terminalInput).toBeFocused();
    await expect.poll(probe).toMatchObject({ keys: "" });
    const before = { document: await read(), pty: await probe() };
    const head = pane(page).locator('[data-slot="pane-card-head"]');
    const headBox = await head.boundingBox();
    if (!headBox) throw new Error("Pane header is unavailable.");
    await head.dblclick({ position: { x: headBox.width - 140, y: headBox.height / 2 } });
    await expect(editor(page)).toHaveCount(0);
    const menu = pane(page).getByRole("button", { name: "Pane menu" });
    await menu.dblclick();
    await expect(editor(page)).toHaveCount(0);
    await page.keyboard.press("Escape");
    await paneTitle(page).dblclick();
    await expect(editor(page)).toBeFocused();
    await expect(page.locator('[data-slot="pane-drag-ghost"]')).toHaveCount(0);
    await expect(page.locator('[data-layout-pane="p-right"]')).toBeVisible();
    const status = pane(page).locator('[data-slot="status-dot"]');
    await expect(status).toBeVisible();
    await editor(page).press("Escape");
    const menuBounds = await menu.boundingBox();
    const statusBounds = await status.boundingBox();
    const titleAnchor = await paneTitle(page).boundingBox();
    await paneTitle(page).dblclick();
    await expect(editor(page)).toBeFocused();
    expect(await menu.boundingBox()).toEqual(menuBounds);
    expect(await status.boundingBox()).toEqual(statusBounds);
    const editorBounds = await editor(page).boundingBox();
    expect(editorBounds).toMatchObject({ width: 160, height: 24 });
    expect(editorBounds && titleAnchor && editorBounds.x + 5 - titleAnchor.x).toBeCloseTo(0, 0);
    await expect(editor(page)).toHaveValue("live-pane-title");
    expect(
      await editor(page).evaluate((input: HTMLInputElement) => [
        input.selectionStart,
        input.selectionEnd,
      ]),
    ).toEqual([0, 15]);
    await page.screenshot({ path: join(evidenceDir("SIGO-882"), "web-renaming.png") });
    await recordDesignShot(page, {
      board: "DeskPaneName",
      state: { state: "renaming" },
      theme: "dark",
    });
    await page.keyboard.press("Enter");
    await expect(terminalInput).toBeFocused();
    expect(await read()).toEqual(before.document);

    await openRename(page);
    await editor(page).fill("Canceled");
    await page.keyboard.press("Escape");
    await expect(terminalInput).toBeFocused();
    expect(await read()).toEqual(before.document);

    const name = "发布 🛠 checklist";
    await runPaletteRename(page);
    await editor(page).fill(`  ${name}  `);
    await editor(page).dispatchEvent("compositionstart");
    await page.keyboard.press("Enter");
    await expect(editor(page)).toBeFocused();
    expect(await read()).toEqual(before.document);
    expect(await probe()).toEqual(before.pty);
    await editor(page).dispatchEvent("compositionend");
    await page.screenshot({ path: join(evidenceDir("SIGO-881"), "web-typing.png") });
    await recordDesignShot(page, {
      board: "DeskPaneName",
      state: { state: "typing" },
      theme: "dark",
    });
    await page.keyboard.press("Enter");
    await expect(terminalInput).toBeFocused();
    await expect(paneTitle(page)).toHaveText(name);
    await expect(paneTitle(viewer)).toHaveText(name);
    expect(await read()).toEqual({ version: before.document.version + 1, value: withTitle(name) });
    await page.screenshot({ path: join(evidenceDir("SIGO-881"), "web-named.png") });
    await recordDesignShot(page, {
      board: "DeskPaneName",
      state: { state: "named" },
      theme: "dark",
    });

    const external = "Another client's title";
    await write(before.document.version + 1, withTitle(external));
    await expect(paneTitle(page)).toHaveText(external);
    await expect(paneTitle(viewer)).toHaveText(external);

    await openRename(page);
    await editor(page).fill("");
    const searchButton = page.getByRole("button", { name: "Jump to terminal or Space" });
    await searchButton.focus();
    await expect(searchButton).toBeFocused();
    await expect(paneTitle(page)).toHaveText("live-pane-title");
    await expect(paneTitle(viewer)).toHaveText("live-pane-title");
    const after = { document: await read(), pty: await probe() };
    expect(after.document).toEqual({ version: before.document.version + 3, value: seed });
    expect(after.pty).toEqual(before.pty);
    await testInfo.attach("Core document and PTY before and after rename", {
      body: JSON.stringify({ before, after }),
      contentType: "application/json",
    });

    await openRename(page);
    await editor(page).fill("Unsupported");
    await page.keyboard.press("Enter");
    await expect(
      page.getByText("The Sigo version on this computer does not support renaming panes."),
    ).toBeVisible();
    await expect(page.getByRole("tab", { name: "Original tab" })).toBeVisible();
    await expect(paneTitle(page)).toHaveText("live-pane-title");
    expect(await read()).toEqual(after.document);

    const editPath = LayoutService.method.editLayout.path;
    const rightTitle = (target: Page) =>
      target.locator('[data-layout-pane="p-right"] [data-slot="pane-title"]');
    async function submitName(name: string, target = paneTitle(page)) {
      await target.dblclick();
      await editor(page).fill(name);
      await editor(page).press("Enter");
    }

    await api.hold(editPath, "Instant title");
    await submitName("Instant title");
    await expect.poll(api.held).toBe(1);
    await expect(paneTitle(page)).toHaveText("Instant title", { timeout: 2_000 });
    await expect(paneTitle(viewer)).toHaveText("live-pane-title");
    expect(await read()).toEqual(after.document);
    await api.release();
    await expect(paneTitle(viewer)).toHaveText("Instant title");
    await expect(paneTitle(page)).toHaveText("Instant title");

    await submitName("Rejected title");
    await expect.poll(api.held).toBe(1);
    await expect(paneTitle(page)).toHaveText("Rejected title");
    await expect(paneTitle(viewer)).toHaveText("Instant title");
    await api.release();
    await expect(page.getByText("Could not save the pane name. Please try again.")).toBeVisible();
    await expect(paneTitle(page)).toHaveText("Instant title");

    await api.hold(editPath, "Conflicting title");
    await submitName("Conflicting title");
    await expect.poll(api.held).toBe(1);
    await expect(paneTitle(page)).toHaveText("Conflicting title");
    const concurrentName = "External authoritative title";
    await write((await read()).version, withTitle(concurrentName));
    await expect(paneTitle(page)).toHaveText(concurrentName);
    await expect(paneTitle(viewer)).toHaveText(concurrentName);
    await api.release();
    await expect(paneTitle(viewer)).toHaveText("Conflicting title");
    await expect(paneTitle(page)).toHaveText("Conflicting title");

    await api.hold(editPath, "Earlier title");
    await api.hold(editPath, "Latest title");
    await submitName("Earlier title");
    await expect.poll(api.held).toBe(1);
    await submitName("Latest title");
    await expect(paneTitle(page)).toHaveText("Latest title");
    const renderedTitles = await paneTitle(page).evaluateHandle((title) => {
      const seen = new Set<string | null>();
      const observer = new MutationObserver(() => seen.add(title.textContent));
      observer.observe(title, { childList: true, characterData: true, subtree: true });
      return { seen, observer };
    });
    await api.release();
    await expect.poll(api.held).toBe(1);
    await expect(paneTitle(viewer)).toHaveText("Earlier title");
    await expect(paneTitle(page)).toHaveText("Latest title");
    await api.release();
    await expect(paneTitle(viewer)).toHaveText("Latest title");
    expect(
      await renderedTitles.evaluate(({ seen, observer }) => {
        observer.disconnect();
        return [...seen];
      }),
    ).toEqual([]);
    await renderedTitles.dispose();

    await api.holdRequestAndReply(editPath, "First pane title");
    await api.hold(editPath, "Other pane title");
    await submitName("First pane title");
    await expect.poll(api.held).toBe(1);
    await submitName("Other pane title", rightTitle(page));
    await expect(paneTitle(page)).toHaveText("First pane title");
    await expect(rightTitle(page)).toHaveText("Other pane title");
    await api.release();
    await expect.poll(api.held).toBe(1);
    await expect(paneTitle(viewer)).toHaveText("First pane title");
    await expect(rightTitle(viewer)).toHaveText("second-terminal");
    await expect(rightTitle(page)).toHaveText("Other pane title");
    await api.release();
    await expect.poll(api.held).toBe(1);
    await expect(rightTitle(page)).toHaveText("Other pane title");
    await api.release();
    await expect(rightTitle(viewer)).toHaveText("Other pane title");

    await submitName("Unconfirmed title");
    await expect.poll(api.held).toBe(1);
    await api.hold(editPath, "Independent pane title");
    await submitName("Independent pane title", rightTitle(page));
    await api.release();
    await expect.poll(api.held).toBe(1);
    await expect(
      page.getByText("Could not confirm whether the pane name was saved. Check the current title."),
    ).toBeVisible();
    await expect(paneTitle(page)).toHaveText("First pane title");
    await expect(rightTitle(page)).toHaveText("Independent pane title");
    await api.release();
    await expect(rightTitle(viewer)).toHaveText("Independent pane title");

    expect(await probe()).toEqual(before.pty);
    const settled = await read();
    expect(settled.value).toMatchObject({
      spaces: [
        {
          tabs: [
            {
              root: {
                children: [
                  { id: "p-left", title: "First pane title" },
                  { id: "p-right", title: "Independent pane title" },
                ],
              },
            },
          ],
        },
      ],
    });

    await api.hold(LayoutService.method.editLayout.path, "Disappearing pane");
    await openRename(page);
    await editor(page).fill("Disappearing pane");
    await page.keyboard.press("Enter");
    await expect.poll(api.held).toBe(1);
    const removed = { ...seed, spaces: [{ ...space, tabs: [{ ...tab, root: right }] }] };
    await write(settled.version, removed);
    await expect(pane(page)).toHaveCount(0);
    await api.release();
    await expect(page.getByText("That pane is no longer available.")).toBeVisible();
    expect(await read()).toEqual({ version: settled.version + 1, value: removed });

    // While a regular layout edit is pending, the existing title stays visible but cannot be edited.
    await api.hold(editPath, '"rename"');
    await page.getByRole("tab", { name: "Original tab" }).dblclick();
    const tabEditor = page.getByRole("textbox", { name: "Tab name" });
    await tabEditor.fill("New tab name");
    await tabEditor.press("Enter");
    await expect.poll(api.held).toBe(1);
    await page.locator('[data-layout-pane="p-right"] [data-slot="pane-title"]').dblclick();
    await expect(editor(page)).toHaveCount(0);
    await api.release();
    await expect(page.getByRole("tab", { name: "New tab name" })).toBeVisible();
  } finally {
    await cleanUp(
      () => second?.close(),
      () => local?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("renames from the title and palette without changing the native Electron window @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1" || !process.env.SIGO_TEST_HC,
    "Requires native Desktop and isolated herdr-core",
  );
  const root = mkdtempSync("/tmp/sigo-desktop-name-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let desktop: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    core = await startCore(join(root, "core"), "desktop-title");
    const result = await layoutRpc(core.socketPath, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "space",
            name: "Rename Space",
            tabs: [
              {
                id: "tab",
                name: "Original tab",
                root: { type: "block", id: "p-left", content: { terminal: "t7" } },
              },
            ],
          },
        ],
      },
    });
    expect(result.result).toEqual({ version: 1 });
    desktop = await launchDesktop(root, undefined, { env: { HC_SOCKET: core.socketPath } });
    const page = await desktop.firstWindow();
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(paneTitle(page)).toHaveText("desktop-title");
    const windowState = () =>
      desktop?.evaluate(({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows()[0];
        return (
          window && {
            bounds: window.getBounds(),
            maximized: window.isMaximized(),
            minimized: window.isMinimized(),
            fullscreen: window.isFullScreen(),
          }
        );
      });
    const before = await windowState();
    expect(before).toBeDefined();
    expect(
      await paneTitle(page).evaluate((title) =>
        getComputedStyle(title).getPropertyValue("-webkit-app-region"),
      ),
    ).not.toBe("drag");
    await paneTitle(page).dblclick();
    await expect(editor(page)).toBeFocused();
    expect(await windowState()).toEqual(before);
    await page.screenshot({ path: join(evidenceDir("SIGO-882"), "desktop-renaming.png") });
    await recordDesignShot(page, {
      board: "DeskPaneName",
      state: { state: "renaming" },
      theme: "dark",
    });
    await editor(page).fill("Named in Sigo Desktop");
    await recordDesignShot(page, {
      board: "DeskPaneName",
      state: { state: "typing" },
      theme: "dark",
    });
    await editor(page).press("Enter");
    await expect(paneTitle(page)).toHaveText("Named in Sigo Desktop");
    await recordDesignShot(page, {
      board: "DeskPaneName",
      state: { state: "named" },
      theme: "dark",
    });
    await expect(pane(page).getByRole("textbox", { name: "Terminal input" })).toBeFocused();
    await runPaletteRename(page);
    await editor(page).fill("");
    await editor(page).press("Enter");
    await expect(paneTitle(page)).toHaveText("desktop-title");
    const socket = core.socketPath;
    const read = async () =>
      versionedLayoutSchema.parse((await layoutRpc(socket, "doc.get")).result);
    await expect.poll(async () => (await read()).version).toBe(3);
    const layout = await read();
    expect(layout.value?.spaces[0]?.tabs[0]?.root).not.toHaveProperty("title");
    expect((await core.probe()).keys).toBe("");
  } finally {
    await cleanUp(
      () => desktop?.close(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
