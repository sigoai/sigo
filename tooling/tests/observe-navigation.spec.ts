import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { basename, join } from "node:path";

import { expect, test as base, type Locator, type Page } from "@playwright/test";

import { LayoutService } from "../../packages/daemon-protocol/src/index.ts";
import { installApiProbe } from "./api-probe.ts";
import {
  captureScreen,
  cleanUp,
  coreRpc,
  layoutRpc,
  readProbe,
  startCore,
} from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// Observing, Take control, and layout in the browser workbench. Browser-centric scenarios hit the Local workbench (`sigo start` local page + isolated core,
// Local owner identity, ADR-0014); revocation, Relay access, and disconnect recovery use a real Host daemon linked to an account via `sigo login`,
// with the browser opening the computer through Relay's E2E-encrypted tunnel (same path as production).

/** Open this computer via Relay as the account owner. */

/** Open the Local workbench as the Local owner (one shared local session per BrowserContext). */

// Observing, Take control, and layout in the browser workbench. Browser-centric scenarios hit the Local workbench (`sigo start` local page + isolated core,
// Local owner identity, ADR-0014); revocation, Relay access, and disconnect recovery use a real Host daemon linked to an account via `sigo login`,
// with the browser opening the computer through Relay's E2E-encrypted tunnel (same path as production).

/** Open this computer via Relay as the account owner. */

/** Open the Local workbench as the Local owner (one shared local session per BrowserContext). */
async function openLocal(local: LocalEnvironment, page: Page, href = local.href) {
  await local.signIn(page);
  await page.goto(href);
}

/**
 * `defer` registers a cleanup step that runs in fixture teardown, newest first. Playwright still runs fixture teardown after a
 * test times out, while a `finally` in a hung test body never runs, so Host daemon and core processes registered here cannot leak.
 */
const test = base.extend<{ defer: (step: () => unknown) => void }>({
  // oxlint-disable-next-line no-empty-pattern -- Playwright reads fixture dependencies from the destructuring pattern.
  defer: async ({}, use) => {
    const steps: (() => unknown)[] = [];
    await use((step) => {
      steps.push(step);
    });
    await cleanUp(...steps.toReversed());
  },
});

test.setTimeout(120_000);

/** URL pathname and search params (compared as key/value pairs regardless of encoding). */

/** In-app target pointed to by `redirect` on the login URL. */

async function paneBoxes(regions: Locator) {
  return regions.evaluateAll((nodes) =>
    nodes.map((node) => {
      const rect = node.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    }),
  );
}

/** Re-read after two frames; unchanged pane positions mean layout has settled. */
async function layoutSettled(page: Page, regions: Locator) {
  const before = JSON.stringify(await paneBoxes(regions));
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  return JSON.stringify(await paneBoxes(regions)) === before;
}

/** Open the pane's `...` menu and click an item. */
async function paneMenu(pane: Locator, item: string) {
  await pane.getByRole("button", { name: "Pane menu" }).click();
  await pane.page().getByRole("menuitem", { name: item }).click();
}

/** Effective size checked in the pane's "Font size" menu. */
async function paneFont(pane: Locator) {
  const page = pane.page();
  await pane.getByRole("button", { name: "Pane menu" }).click();
  await page.getByRole("menuitem", { name: "Font size" }).hover();
  // Checked radio item in the Font size submenu; ignore the "Terminal | Conversation" view radio in the main menu.
  const checked = page
    .getByRole("menu", { name: "Font size" })
    .locator('[role="menuitemradio"][aria-checked="true"]');
  const text = (await checked.textContent())?.trim() ?? "";
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  return text;
}

async function setPaneFont(pane: Locator, size: string) {
  const page = pane.page();
  await pane.getByRole("button", { name: "Pane menu" }).click();
  await page.getByRole("menuitem", { name: "Font size" }).hover();
  await page.getByRole("menu", { name: "Font size" }).getByText(size, { exact: true }).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
}

const panes = (device: Page) => device.locator('[data-slot="pane-card"]:visible');

test("Web 分屏键只在终端输入焦点生效并创建右侧窗格", async ({ page }) => {
  const root = mkdtempSync("/tmp/hb-split-key-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  try {
    const directory = join(root, "project", "nested");
    mkdirSync(directory, { recursive: true });
    const cwd = realpathSync(directory);
    core = await startCore(join(root, "core"), "probe", undefined, {
      extraTerminals: [{ name: "split-key-probe", cwd }],
    });
    const [terminal] = core.extraAddresses;
    if (!terminal) throw new Error("缺少源终端。");
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    await openLocal(local, page);
    const value = {
      spaces: [
        {
          id: "sp-key",
          name: "Split Key",
          folder: "",
          tabs: [
            {
              id: "tb-key",
              name: "Main",
              root: {
                type: "row",
                id: "tb-key",
                children: [{ id: "p-key", type: "block", content: { terminal } }],
              },
            },
          ],
        },
      ],
    };
    expect((await layoutRpc(core.socketPath, "doc.set", { version: 0, value })).result).toEqual({
      version: 1,
    });
    const output = page.getByRole("region", { name: "Terminal screen" });
    await expect(output).toBeVisible();
    const press = async () =>
      page.evaluate(() => {
        const apple = /Mac|iPhone|iPad/.test(navigator.userAgent);
        const event = new KeyboardEvent("keydown", {
          key: apple ? "d" : "O",
          code: apple ? "KeyD" : "KeyO",
          metaKey: apple,
          ctrlKey: !apple,
          shiftKey: !apple,
          bubbles: true,
          cancelable: true,
        });
        return document.activeElement?.dispatchEvent(event);
      });
    await page.getByRole("button", { name: "New terminal", exact: true }).focus();
    expect(await press()).toBe(true);
    await expect(page.getByRole("dialog", { name: "New terminal" })).toHaveCount(0);
    await output.press("Enter");
    await expect(page.locator("[data-terminal-input-active]")).toHaveCount(1);
    expect(await press()).toBe(false);
    await expect(page.getByRole("dialog", { name: "New terminal" })).toHaveCount(0);
    await expect(output).toHaveCount(2);
    await expect(output.last()).toHaveAttribute("data-terminal-input-active", "true");
    await expect(panes(page).last().getByRole("textbox", { name: "Terminal input" })).toBeFocused();
    const snapshot = await layoutRpc(core.socketPath, "doc.get");
    expect(snapshot.result).toMatchObject({
      value: {
        spaces: [
          {
            id: "sp-key",
            tabs: [
              {
                id: "tb-key",
                root: {
                  children: [
                    {
                      type: "row",
                      children: [
                        { id: "p-key", content: { terminal } },
                        { type: "block", content: { terminal: expect.any(String) } },
                      ],
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
    });
    const created =
      snapshot.result.value.spaces[0].tabs[0].root.children[0].children[1].content.terminal;
    expect(created).not.toBe(terminal);
    expect(await coreRpc(core.socketPath, "terminal.get", { terminal: created })).toMatchObject({
      result: { state: "live", cwd, argv: [expect.any(String), "-l"] },
    });
  } finally {
    await local?.dispose();
    try {
      await core?.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("两个浏览器共享空间：标签栏拆分、窗格菜单关闭，关掉后可从侧栏找回同一程序", async ({
  page,
  browser,
}) => {
  const root = mkdtempSync("/tmp/hb-layout-");
  const phone = await browser.newPage({
    viewport: { width: 360, height: 800 },
  });
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  try {
    core = await startCore(join(root, basename(root)), "layout-probe");
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    for (const client of [page, phone]) {
      await openLocal(local, client);
      await expect(client.getByRole("link", { name: "layout-probe" })).toBeVisible();
    }
    // Creating a Space lives on sidebar `+` (SIGO-101): here we write directly into core's layout.
    const href = await page.getByRole("link", { name: "layout-probe" }).getAttribute("href");
    // Terminal link `/computers/<environment id>/terminals/<core id>/<terminal address>`: last segment is the terminal address.
    const terminal = new URL(href ?? "", local.href).pathname.split("/").at(-1);
    if (!terminal) throw new Error("侧栏链接缺少终端地址。");
    const pane = { id: "p-eng", type: "block", content: { terminal } };
    const value = {
      spaces: [
        {
          id: "sp-eng",
          name: "Engineering",
          folder: "",
          tabs: [
            { id: "tb-eng", name: "Main", root: { type: "row", id: "tb-eng", children: [pane] } },
          ],
        },
      ],
    };
    expect((await layoutRpc(core.socketPath, "doc.set", { version: 0, value })).result).toEqual({
      version: 1,
    });
    for (const client of [page, phone])
      await expect(client.getByRole("region", { name: "Terminal screen" })).toHaveCount(1, {
        timeout: 10_000,
      });
    const before = core.monitor ? await readProbe(core.monitor) : undefined;

    // Split from pane menu targets the pane and places a new terminal in the new pane; the other browser sees the same layout.
    await paneMenu(panes(page).first(), "Split right");
    await expect(page.getByRole("dialog", { name: "New terminal" })).toHaveCount(0);
    await expect(phone.getByRole("region", { name: "Terminal screen" })).toHaveCount(2, {
      timeout: 10_000,
    });
    await paneMenu(panes(phone).first(), "Close pane");
    await expect(page.getByRole("region", { name: "Terminal screen" })).toHaveCount(1, {
      timeout: 10_000,
    });
    // Context menu shares the same items as `...`.
    await panes(phone).first().click({ button: "right" });
    await phone.getByRole("menuitem", { name: "Close pane" }).click();
    await expect(page.getByRole("button", { name: "Engineering", exact: true })).toHaveCount(0, {
      timeout: 10_000,
    });
    await page.getByRole("link", { name: "layout-probe" }).click();
    await expect(page.getByRole("region", { name: "Terminal screen" })).toBeVisible();
    // Same process, no lost keys; size follows the most recently observed pane (ADR-0016), and pane remount re-takes control so grid is not compared.
    if (core.monitor && before) {
      const { pid, keys } = await readProbe(core.monitor);
      expect({ pid, keys }).toEqual({ pid: before.pid, keys: before.keys });
    }
  } finally {
    await phone.close();
    await local?.dispose();
    try {
      await core?.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("布局冲突重放有效修改，手机经窗格菜单独立展开并记住字号，刷新默认原字号", async ({
  page,
  browser,
  defer,
}) => {
  const root = mkdtempSync("/tmp/hb-layout-");
  defer(() => rmSync(root, { recursive: true, force: true }));
  const phone = await browser.newPage({
    viewport: { width: 360, height: 800 },
  });
  defer(() => phone.close());
  const core = await startCore(join(root, basename(root)), "layout-probe");
  defer(() => core.stop());
  const existingPane = {
    id: "p-first",
    type: "block",
    content: { terminal: "t7", futureContent: ["keep"] },
    size: { weight: 2, futureSize: true },
    futurePane: 42,
  };
  const stalePane = {
    id: "p-stale",
    type: "block",
    content: { terminal: "t99999" },
  };
  const futurePane = {
    id: "p-future",
    type: "future-pane",
    content: ["keep"],
  };
  const existingTab = {
    id: "tb-first",
    name: "Review",
    futureTab: ["keep"],
    root: {
      type: "row",
      id: "tb-first",
      children: [existingPane, stalePane, futurePane],
      futureRoot: true,
    },
  };
  const existingSpace = {
    id: "sp-first",
    name: "Engineering",
    folder: "",
    tabs: [existingTab],
    futureSpace: true,
  };
  const value = {
    spaces: [existingSpace],
    futureLayout: { version: 2 },
    ["__proto__"]: { keep: true },
  };
  expect((await layoutRpc(core.socketPath, "doc.set", { version: 0, value })).result).toEqual({
    version: 1,
  });

  const local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
  defer(() => local.dispose());
  const desktopScreen = await captureScreen(page);
  const phoneScreen = await captureScreen(phone);
  const phoneProbe = await installApiProbe(phone);
  // This test verifies layout and pane memory only: treat both windows as background/unobserved so neither takes control at its own size (ADR-0016);
  // PTY keeps core's initial size and narrow panes scroll horizontally as expected.
  for (const client of [page, phone])
    await client.addInitScript(() => {
      Document.prototype.hasFocus = () => false;
    });
  await page.setViewportSize({ width: 1280, height: 900 });
  for (const client of [page, phone]) {
    await openLocal(local, client);
    await expect(client.getByText("Terminal unavailable (t99999)")).toBeVisible();
  }
  const before = core.monitor ? await readProbe(core.monitor) : undefined;

  // Pin the submission order of two devices on the same version rather than relying on overlapping requests: hold phone's edit on the page first.
  // Both sides split the focused pane (the first pane p-first when none has been clicked).
  const editPath = LayoutService.method.editLayout.path;
  const lastEdit = async () =>
    (await phoneProbe.requests(editPath)).at(-1)?.body as { version: number } | undefined;
  await phoneProbe.hold(editPath);
  await paneMenu(panes(phone).first(), "Split down");
  try {
    await expect.poll(phoneProbe.held).toBe(1);
    expect((await lastEdit())?.version).toBe(1);
    await paneMenu(panes(page).first(), "Split right");
    // Once desktop's edit is written to core (version 2), release phone: the held request must go out within the page's request timeout (10 s),
    // without waiting for the new pane to render (with real core, new terminals enter the directory on the next refresh; after release both sides see 3 panes).
    await expect
      .poll(async () => (await layoutRpc(core.socketPath, "doc.get")).result.version)
      .toBe(2);
  } finally {
    await phoneProbe.release();
  }
  // Version 1 edit collides with version 2: page replays on the fresh snapshot and submits at version 2.
  await expect.poll(async () => (await lastEdit())?.version, { timeout: 20_000 }).toBe(2);
  for (const client of [page, phone])
    await expect(client.getByRole("region", { name: "Terminal screen" })).toHaveCount(3, {
      timeout: 10_000,
    });
  const afterConflict = (await layoutRpc(core.socketPath, "doc.get")).result;
  // Two new panes each host a newly launched terminal (fixture numbers from t8 upward), not the existing t7.
  const newTerminal = expect.stringMatching(/^t(?!7$)\d+$/);
  // The held version-1 submission gets a direct conflict from the environment without launching a terminal, and launches only on replay: 2 total.
  if (core.runs) expect(core.runs.map(({ argv }) => argv?.slice(1))).toEqual([["-l"], ["-l"]]);
  expect(Object.hasOwn(afterConflict.value, "__proto__")).toBe(true);
  expect(afterConflict.value["__proto__"]).toEqual({ keep: true });
  expect(afterConflict).toMatchObject({
    version: 3,
    value: {
      futureLayout: value.futureLayout,
      spaces: [
        {
          ...existingSpace,
          tabs: [
            {
              ...existingTab,
              root: {
                ...existingTab.root,
                children: [
                  {
                    type: "row",
                    children: [
                      {
                        type: "column",
                        children: [existingPane, { content: { terminal: newTerminal } }],
                      },
                      { content: { terminal: newTerminal } },
                    ],
                  },
                  stalePane,
                  futurePane,
                ],
              },
            },
          ],
        },
      ],
    },
  });

  const desktopPanes = page.getByRole("region", { name: "Terminal screen" });
  // Seeing 3 panes does not mean desktop has finished laying out replayed version 3: wait until the vertically stacked column appears
  // (a pane below the first pane in the same column) and positions stop changing across two frames before recording the baseline.
  await expect
    .poll(async () => {
      const boxes = await paneBoxes(desktopPanes);
      return boxes.some((top) =>
        boxes.some((below) => Math.abs(below.x - top.x) < 1 && below.y > top.y + 1),
      );
    })
    .toBe(true);
  await expect.poll(() => layoutSettled(page, desktopPanes)).toBe(true);
  const left = await desktopPanes.first().boundingBox();
  const right = await desktopPanes.last().boundingBox();
  if (!left || !right) throw new Error("Both desktop panes should be visible.");
  expect(right.x).toBeGreaterThan(left.x);

  await expect(phone.getByRole("tab", { name: "Review" })).toHaveAttribute("aria-selected", "true");
  await paneMenu(panes(phone).first(), "Zoom pane");
  const phoneOutput = phone.getByRole("region", { name: "Terminal screen" });
  await expect(phoneOutput).toHaveCount(1);
  if (core.writeOutput) {
    const readPhone = () => phoneScreen(phoneOutput.locator("canvas"));
    const readDesktop = () => desktopScreen(desktopPanes.first().locator("canvas"));
    const lines = Array.from(
      { length: 60 },
      (_, index) => `HISTORY-${index.toString().padStart(2, "0")}`,
    );
    core.writeOutput("\x1b[2J\x1b[H" + lines.join("\r\n"));
    await expect.poll(readPhone).toContain("HISTORY-59");
    await phoneOutput.hover();
    await phone.mouse.wheel(0, -2000);
    await expect.poll(readPhone).toContain("HISTORY-00");
    core.writeOutput("\r\nNEW-OUTPUT");
    await expect.poll(readDesktop).toContain("NEW-OUTPUT");
    expect(await readPhone()).toContain("HISTORY-00");
  }
  // The phone stacks the sidebar above the panes, and its terminal rows follow the directory stream, which can trail the layout.
  // A row arriving while the pane menu is open pushes the menu down under the pointer, so wait for both new terminals first.
  // The protocol fixture (`core.runs` set) never lists launched terminals in its directory, so no row can arrive late there.
  const [column, split] = afterConflict.value.spaces[0].tabs[0].root.children[0].children;
  if (!core.runs)
    for (const address of [column.children[1].content.terminal, split.content.terminal])
      await expect(
        phone.locator(`[data-slot="sidebar-inbox"] a[href$="/${address}"]`),
      ).toBeVisible();
  await setPaneFont(panes(phone).first(), "18 px");
  // Narrow viewport preserves the configured font size and allows panning when content exceeds local viewport width.
  await expect
    .poll(() => phoneOutput.evaluate((output) => output.scrollWidth - output.clientWidth))
    .toBeGreaterThan(0);
  await paneMenu(panes(phone).first(), "Restore split");
  await expect(phone.getByRole("region", { name: "Terminal screen" })).toHaveCount(3);
  // Panes without a custom font size follow appearance.
  expect(await paneFont(panes(phone).nth(1))).toBe("14 px");
  expect(await paneFont(panes(phone).first())).toBe("18 px");
  expect(await paneFont(panes(page).first())).toBe("14 px");
  expect(await desktopPanes.first().boundingBox()).toEqual(left);
  expect(await desktopPanes.last().boundingBox()).toEqual(right);
  expect(await desktopPanes.first().evaluate((output) => output.scrollLeft)).toBe(0);

  await phone.reload();
  await expect(phone.getByRole("region", { name: "Terminal screen" })).toHaveCount(3, {
    timeout: 20_000,
  });
  expect(await paneFont(panes(phone).first())).toBe("18 px");
  await expect
    .poll(() =>
      phone
        .getByRole("region", { name: "Terminal screen" })
        .first()
        .evaluate((output) => output.scrollLeft),
    )
    .toBe(0);

  // Switching a customized pane back to "Follow appearance": changing appearance font size scales the pane canvas accordingly and persists across reload.
  await setPaneFont(panes(phone).first(), "Follow appearance (14 px)");
  expect(await paneFont(panes(phone).first())).toBe("14 px");
  const phoneCanvas = phone
    .getByRole("region", { name: "Terminal screen" })
    .first()
    .locator("canvas");
  const canvasWidth = () =>
    phoneCanvas.evaluate((element) => Number.parseFloat(element.style.width));
  await expect.poll(canvasWidth).toBeGreaterThan(0);
  const following = await canvasWidth();
  // phone is an isolated browser.newPage() context that cannot open a second same-origin tab: write storage and dispatch the storage event another window would get.
  await phone.evaluate(() => {
    const key = "sigo:appearance";
    const newValue = JSON.stringify({ terminalFontSize: 20 });
    localStorage.setItem(key, newValue);
    window.dispatchEvent(new StorageEvent("storage", { key, newValue, storageArea: localStorage }));
  });
  await expect.poll(canvasWidth).toBeGreaterThan(following * 1.2);
  await phone.reload();
  await expect(phone.getByRole("region", { name: "Terminal screen" })).toHaveCount(3, {
    timeout: 20_000,
  });
  expect(await paneFont(panes(phone).first())).toBe("20 px");
  expect((await layoutRpc(core.socketPath, "doc.get")).result.version).toBe(3);
  // Hold phone's split of the stale pane (click first to focus it) while desktop closes that pane via the pane menu: phone's edit becomes stale.
  const stale = (device: Page) =>
    panes(device).filter({ hasText: "Terminal unavailable (t99999)" });
  await stale(phone).click();
  await phoneProbe.hold(editPath);
  await paneMenu(stale(phone), "Split down");
  try {
    await expect.poll(phoneProbe.held).toBe(1);
    expect((await lastEdit())?.version).toBe(3);
    await paneMenu(stale(page), "Close pane");
    await expect(page.getByText("Terminal unavailable (t99999)")).toHaveCount(0);
  } finally {
    await phoneProbe.release();
  }
  // Environment detects the target pane is gone, reports failure, and opens no terminal.
  await expect(
    phone.getByText("The pane to split changed. Please try again.", { exact: true }),
  ).toBeVisible();
  await expect(phone.getByRole("region", { name: "Terminal screen" })).toHaveCount(3);
  if (core.runs) expect(core.runs).toHaveLength(2);
  expect((await layoutRpc(core.socketPath, "doc.get")).result.version).toBe(4);

  // G2 tab operations write back to layout and sync to the other device: desktop double-clicks to rename and drags to reorder; mobile closes via context menu.
  const current = (await layoutRpc(core.socketPath, "doc.get")).result;
  const notes = {
    id: "tb-notes",
    name: "Notes",
    root: { type: "row", id: "tb-notes", children: [{ ...stalePane, id: "p-notes" }] },
  };
  current.value.spaces[0].tabs.push(notes);
  expect(
    (await layoutRpc(core.socketPath, "doc.set", { version: 4, value: current.value })).result,
  ).toEqual({ version: 5 });
  const tabsOf = (device: Page) =>
    device.getByRole("tablist", { name: "Engineering tabs" }).getByRole("tab");
  for (const device of [page, phone])
    await expect(tabsOf(device)).toHaveText(["Review", "Notes"], { timeout: 10_000 });
  await expect(page.getByRole("tablist", { name: "Engineering tabs" })).toBeVisible();
  await expect(tabsOf(page).first()).toHaveAttribute("data-status", "idle");
  await tabsOf(page).filter({ hasText: "Review" }).dblclick();
  await page.getByLabel("Tab name").fill("评审");
  await page.getByLabel("Tab name").press("Enter");
  await expect(tabsOf(phone)).toHaveText(["评审", "Notes"], { timeout: 10_000 });
  await tabsOf(page)
    .filter({ hasText: "Notes" })
    .dragTo(tabsOf(page).filter({ hasText: "评审" }));
  await expect(tabsOf(phone)).toHaveText(["Notes", "评审"], { timeout: 10_000 });
  await tabsOf(phone).filter({ hasText: "评审" }).click({ button: "right" });
  await phone.getByRole("menuitem", { name: "Close tab" }).click();
  await expect(tabsOf(page)).toHaveText(["Notes"], { timeout: 10_000 });
  const afterTabs = (await layoutRpc(core.socketPath, "doc.get")).result;
  expect(afterTabs.version).toBe(8);
  expect(afterTabs.value.spaces[0].tabs.map(({ id }: { id: string }) => id)).toEqual(["tb-notes"]);
  expect(afterTabs.value.futureLayout).toEqual(value.futureLayout);
  // Cmd+W on Web is reserved for the browser to close the tab: omit that shortcut from the pane menu.
  await panes(page).first().getByRole("button", { name: "Pane menu" }).click();
  await expect(page.getByRole("menuitem", { name: "Close pane" })).toHaveText(
    "Close pane (keep running)",
  );
  await page.keyboard.press("Escape");
  if (core.monitor) expect(await readProbe(core.monitor)).toEqual(before);
});
