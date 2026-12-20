import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

import { LayoutService } from "../../packages/daemon-protocol/src/index.ts";
import { installApiProbe } from "./api-probe.ts";
import { coreRpc, layoutRpc } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { decodePng } from "./png-pixels.ts";

// SIGO-97 unified review section B: workbench focus flow and Cmd+K actions. Runs against Local workbench (Local owner identity, ADR-0014) with a real isolated core.
// - B1 New terminal / New Space: cancelling returns focus to the element that opened it (not body); creating focuses the new pane's terminal in the DOM.
// - B2 Pressing Cmd+K while Cmd+K is open: closes the palette and returns focus to the terminal instead of recording the palette input as the return target.
// - B3 Single-terminal page: Cmd+K "New terminal" works; after creation, switches to that Space with the new Tab selected and the new Pane focused.
// - B9 Cmd+Enter on an existing terminal in Cmd+K: splits the focused Pane and opens the terminal in the new Pane on the right (verified in core's document).
// - B10 Cmd+K highlights matched query substrings with the accent color.
// - B11 When Pane menu closes and restores focus to `...`, it does not pull the focused Pane back to the menu's Pane.
// Expected values come from independent sources: Pane IDs and terminal addresses from core's herdr-app document, and focus from browser document.activeElement.

const hc = process.env.SIGO_TEST_HC;
const mod = process.platform === "darwin" ? "Meta" : "Control";

function isolatedCore(root: string, socket: string) {
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: root,
    HC_SOCKET: socket,
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
  };
  const core = (...args: string[]) =>
    execFileSync(hc!, args, { env, cwd: root, encoding: "utf8", timeout: 15_000 });
  const run = (name: string, cwd = root) =>
    (
      JSON.parse(
        core(
          "run",
          "--bg",
          "--no-parent",
          "--no-notify",
          "--name",
          name,
          "--cwd",
          cwd,
          "/bin/sleep",
          "600",
        ),
      ) as { address: string }
    ).address;
  return {
    start(rightCwd?: string) {
      core("server", "start");
      return {
        left: run("focus-left"),
        right: run("focus-right", rightCwd),
        extra: run("focus-extra"),
      };
    },
    stop() {
      core("server", "stop");
    },
  };
}

interface LayoutNode {
  id: string;
  type: string;
  content?: { terminal?: string };
  children?: LayoutNode[];
}
interface LayoutTab {
  id: string;
  name?: string;
  root: LayoutNode;
}
interface LayoutSpace {
  id: string;
  name?: string;
  tabs: LayoutTab[];
}

/** One Space, one Tab, two side-by-side Panes. */
async function writeLayout(socket: string, left: string, right: string) {
  const { version } = (await layoutRpc(socket, "doc.get")).result as { version: number };
  const value = {
    spaces: [
      {
        id: "sp-focus",
        name: "Focus Space",
        folder: "",
        tabs: [
          {
            id: "tb-focus",
            name: "Main",
            root: {
              type: "row",
              id: "tb-focus",
              children: [
                { id: "p-left", type: "block", content: { terminal: left } },
                { id: "p-right", type: "block", content: { terminal: right } },
              ],
            },
          },
        ],
      },
    ],
  };
  expect((await layoutRpc(socket, "doc.set", { version, value })).result).toEqual({
    version: version + 1,
  });
}

async function readSpaces(socket: string): Promise<LayoutSpace[]> {
  return ((await layoutRpc(socket, "doc.get")).result as { value: { spaces: LayoutSpace[] } }).value
    .spaces;
}

function blocks(node: LayoutNode): LayoutNode[] {
  return node.type === "block" ? [node] : (node.children ?? []).flatMap(blocks);
}

/** Check which Pane owns the focused element (layout Pane IDs are located via the terminal title shown on the page; checked directly via DOM containment). */
async function focusInside(target: Locator) {
  return target.evaluate((element) => element.contains(document.activeElement));
}

async function activeLabel(page: Page) {
  return page.evaluate(() => {
    const active = document.activeElement;
    if (!active || active === document.body) return "body";
    return active.getAttribute("aria-label") ?? active.textContent?.trim() ?? active.tagName;
  });
}

const paneByTitle = (page: Page, title: string) =>
  page.locator('[data-slot="pane-card"]:visible').filter({
    has: page.locator('[data-slot="pane-title"]', { hasText: title }),
  });

test("Create menu opens a Space in the focused terminal directory and keeps later navigation", async ({
  page,
}) => {
  test.skip(!hc, "Requires an isolated real hc");
  const root = mkdtempSync("/tmp/sigo-create-space-");
  const socket = join(root, "hc.sock");
  const { start, stop } = isolatedCore(root, socket);
  let local: LocalEnvironment | undefined;
  let started = false;
  try {
    const directory = join(root, "nested");
    mkdirSync(directory);
    const cwd = realpathSync(directory);
    const { left, right } = start(cwd);
    started = true;
    await writeLayout(socket, left, right);
    local = await startLocalEnvironment({ root, coreSocket: socket });
    await local.signIn(page);
    const api = await installApiProbe(page);
    await page.goto(local.href);

    const create = page.getByRole("region", { name: "Tab bar" }).getByRole("button", {
      name: "Create",
      exact: true,
    });
    const menu = page.getByRole("menu", { name: "Create" });
    const newSpace = menu.getByRole("menuitem", { name: "New Space", exact: true });
    const rightPane = paneByTitle(page, "focus-right");
    await rightPane.getByRole("region", { name: "Terminal screen" }).click();
    await expect(rightPane).toHaveAttribute("data-focused", "true");

    const editPath = LayoutService.method.editLayout.path;
    await api.holdReply(editPath, '"kind":"space"');
    await expect(create).toBeVisible();
    await create.focus();
    await create.press("Enter");
    await expect(newSpace).toBeVisible();
    if (process.env.SIGO_EVIDENCE_DIR) {
      await page.screenshot({ path: join(process.env.SIGO_EVIDENCE_DIR, "create-menu.png") });
      await menu.screenshot({
        path: join(process.env.SIGO_EVIDENCE_DIR, "create-menu-detail.png"),
      });
    }
    await page.keyboard.type("new sp");
    await expect(newSpace).toBeFocused();
    await page.keyboard.press("Enter");
    await expect.poll(api.held).toBe(1);
    await expect(create).toBeDisabled();
    await page.keyboard.press("Enter");
    await api.release();

    const newTabs = page.getByRole("tablist", { name: "nested tabs" });
    await expect(newTabs.getByRole("tab")).toHaveCount(1);
    const focusedPane = page.locator('[data-slot="pane-card"][data-focused="true"]:visible');
    await expect.poll(() => focusInside(focusedPane)).toBe(true);
    const spaces = await readSpaces(socket);
    expect(spaces).toHaveLength(2);
    expect(spaces[0]?.tabs).toHaveLength(1);
    const tab = spaces.find(({ id }) => id !== "sp-focus")?.tabs[0];
    const address = tab && blocks(tab.root)[0]?.content?.terminal;
    if (!address) throw new Error("Space is missing its shell");
    await expect
      .poll(() => coreRpc(socket, "terminal.get", { terminal: address }))
      .toMatchObject({ result: { state: "live", cwd, argv: [expect.any(String), "-l"] } });

    await api.holdReply(editPath, '"kind":"space"');
    await create.click();
    await newSpace.click();
    await expect.poll(api.held).toBe(1);
    await page.getByRole("button", { name: "Focus Space", exact: true }).click();
    await expect(page.getByRole("tab", { name: "Main", exact: true })).toBeVisible();
    await rightPane.getByRole("region", { name: "Terminal screen" }).click();
    await expect.poll(() => focusInside(rightPane)).toBe(true);
    await api.release();
    await expect(create).toBeEnabled();
    expect(await readSpaces(socket)).toHaveLength(3);
    await expect.poll(() => focusInside(rightPane)).toBe(true);
  } finally {
    try {
      await local?.dispose();
    } finally {
      try {
        if (started) stop();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

/** Read the background pixel at the bottom-right corner of the terminal canvas (only one cursor at top-left; bottom-right is empty). */
async function paneCanvasBackground(pane: Locator) {
  const image = decodePng(await pane.locator("canvas").first().screenshot());
  return image.at(image.width - 8, image.height - 8);
}

/** Convert a token's hex CSS value into the RGB triplet read from canvas. */
async function tokenRgb(page: Page, name: string) {
  return page.evaluate((name) => {
    const hex = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    // Build output minifies #FFFFFF to #fff.
    const full = /^#[0-9a-f]{3}$/i.test(hex)
      ? `#${hex.slice(1).replace(/./g, (digit) => digit + digit)}`
      : hex;
    const value = Number.parseInt(full.slice(1), 16);
    return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
  }, name);
}

test("Workbench focus survives dialogs, terminal creation, and palette split beside", async ({
  page,
}) => {
  test.skip(!hc, "需要隔离的真实 hc");
  test.setTimeout(240_000);
  const root = mkdtempSync("/tmp/sigo-focus-web-");
  const socket = join(root, "hc.sock");
  const { start, stop } = isolatedCore(root, socket);
  let local: LocalEnvironment | undefined;
  let started = false;
  try {
    const { left, right, extra } = start();
    started = true;
    await writeLayout(socket, left, right);
    local = await startLocalEnvironment({ root, coreSocket: socket });
    await local.signIn(page);
    await page.setViewportSize({ width: 1400, height: 900 });
    // This case verifies dialog and Pane focus, independent of Space scene cache handoff.
    await page.goto(local.href);
    const leftPane = paneByTitle(page, "focus-left");
    const rightPane = paneByTitle(page, "focus-right");
    await expect(leftPane.getByRole("region", { name: "Terminal screen" })).toBeVisible({
      timeout: 30_000,
    });
    await expect(rightPane.getByRole("region", { name: "Terminal screen" })).toBeVisible({
      timeout: 30_000,
    });
    const tabBar = page.getByRole("region", { name: "Tab bar" });
    const newTerminal = page.getByRole("dialog", { name: "New terminal" });
    const palette = page.getByRole("dialog", { name: "Command palette" });

    // B11: when the right Pane is focused, moving keyboard focus to the left Pane's `...` (how Radix restores focus when a menu closes) keeps the focused Pane unchanged.
    await rightPane.getByRole("region", { name: "Terminal screen" }).click();
    await expect(rightPane).toHaveAttribute("data-focused", "true");
    // Focus follows pane background surface (decisions 0023 / 0138): default terminal background tracks --pane-card-surface so the whole pane shifts together.
    const paneSurface = await tokenRgb(page, "--surface-pane");
    const dimSurface = await tokenRgb(page, "--surface-pane-dim");
    await expect.poll(() => paneCanvasBackground(rightPane)).toEqual(paneSurface);
    await expect.poll(() => paneCanvasBackground(leftPane)).toEqual(dimSurface);
    await leftPane.getByRole("button", { name: "Pane menu" }).focus();
    await expect(leftPane.getByRole("button", { name: "Pane menu" })).toBeFocused();
    await expect(rightPane).toHaveAttribute("data-focused", "true");
    await expect(leftPane).not.toHaveAttribute("data-focused", "true");
    // Full flow: pick font size in the left Pane menu, then immediately click the right Pane after the menu closes; focused Pane stays on the right.
    await leftPane.getByRole("button", { name: "Pane menu" }).click();
    await expect(leftPane).toHaveAttribute("data-focused", "true");
    // After focus moves left, both backgrounds swap without recreating the terminals (content stays intact, see canvas assertions above).
    await expect.poll(() => paneCanvasBackground(leftPane)).toEqual(paneSurface);
    await expect.poll(() => paneCanvasBackground(rightPane)).toEqual(dimSurface);
    await page.getByRole("menuitem", { name: "Font size" }).hover();
    await page.getByRole("menuitemradio", { name: "16 px" }).press("Enter", { timeout: 10_000 });
    await rightPane.getByRole("region", { name: "Terminal screen" }).click();
    // Wait past menu close animation and focus restoration, then verify the focused Pane.
    await page.waitForTimeout(600);
    await expect(rightPane).toHaveAttribute("data-focused", "true");
    await expect(leftPane).not.toHaveAttribute("data-focused", "true");

    // B1: opening New terminal from sidebar `+` and cancelling returns focus to `+`, not body.
    const newTerminalButton = page.getByRole("button", { name: "New terminal" });
    await newTerminalButton.focus();
    await newTerminalButton.press("Enter");
    await expect(newTerminal).toBeVisible();
    await newTerminal.getByRole("button", { name: "Cancel" }).click();
    await expect(newTerminal).toHaveCount(0);
    await expect(newTerminalButton).toBeFocused();

    // The Tab bar Create menu returns focus on Escape and hands it to the new terminal on selection.
    const tabList = page.getByRole("tablist", { name: "Focus Space tabs" });
    const tabsBeforeDirect = await tabList.getByRole("tab").count();
    const create = tabBar.getByRole("button", { name: "Create", exact: true });
    await expect(create).toBeVisible();
    await create.focus();
    await create.press("Enter");
    const createMenu = page.getByRole("menu", { name: "Create" });
    const terminalItem = createMenu.getByRole("menuitem", { name: "Terminal", exact: true });
    await expect(terminalItem).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(createMenu).toBeHidden();
    await expect(create).toBeFocused();
    await create.press("ArrowDown");
    await expect(terminalItem).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(terminalItem).not.toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(terminalItem).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(newTerminal).toHaveCount(0);
    await expect(tabList.getByRole("tab")).toHaveCount(tabsBeforeDirect + 1, { timeout: 20_000 });
    await expect(tabList.getByRole("tab").last()).toHaveAttribute("aria-selected", "true", {
      timeout: 20_000,
    });
    const directTabPane = page.locator('[data-slot="pane-card"][data-focused="true"]:visible');
    await expect.poll(() => focusInside(directTabPane), { timeout: 20_000 }).toBe(true);
    // Switch back to the original split tab for the remaining focus assertions.
    await tabList.getByRole("tab").first().click();
    await expect(rightPane).toBeVisible();

    const paletteTrigger = page.getByRole("button", { name: "Jump to terminal or Space" });
    // B1: when opened from the command palette (the opener element is the palette input, which unmounts with the palette), Esc returns focus to the focused Pane's (right) terminal.
    await rightPane.getByRole("region", { name: "Terminal screen" }).focus();
    await paletteTrigger.press("Enter");
    await expect(palette).toBeVisible();
    await palette.getByPlaceholder("Search or run a command").fill("New terminal");
    await palette.getByRole("option", { name: /^New terminal/ }).click();
    await expect(newTerminal).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(newTerminal).toHaveCount(0);
    await expect.poll(() => focusInside(rightPane)).toBe(true);
    expect(await activeLabel(page)).toBe("Terminal screen");

    // B2: opening the palette from the sidebar via keyboard and closing with Escape returns focus to the trigger.
    await paletteTrigger.focus();
    await paletteTrigger.press("Enter");
    await expect(palette.getByPlaceholder("Search or run a command")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(palette).toHaveCount(0);
    await expect(paletteTrigger).toBeFocused();

    // B10: matched substring is highlighted with accent color while preserving original casing.
    await paletteTrigger.press("Enter");
    await palette.getByPlaceholder("Search or run a command").fill("EXTRA");
    const extraRow = palette.getByRole("option", { name: /^focus-extra/ });
    await expect(extraRow.locator('[data-slot="palette-hit"]')).toHaveText("extra");
    await expect(extraRow.locator('[data-slot="palette-hit"]')).toHaveCSS(
      "color",
      await page.evaluate(() => {
        const probe = document.createElement("span");
        probe.className = "text-accent";
        document.body.append(probe);
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
      }),
    );
    // B9: footer shows Cmd+Enter to open in right pane; pressing Cmd+Enter on focus-extra adds a Pane to the right of the focused Pane (right).
    await expect(palette).toContainText("Open in right pane");
    await expect(extraRow).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press(`${mod}+Enter`);
    await expect(palette).toHaveCount(0);
    await expect
      .poll(async () => {
        const [space] = await readSpaces(socket);
        return blocks(space!.tabs[0]!.root).map(({ content }) => content?.terminal);
      })
      .toEqual([left, right, extra]);
    const extraPane = paneByTitle(page, "focus-extra");
    await expect(extraPane.getByRole("region", { name: "Terminal screen" })).toBeVisible({
      timeout: 20_000,
    });
    await expect(extraPane).toHaveAttribute("data-focused", "true");
    await expect.poll(() => focusInside(extraPane)).toBe(true);

    // B1: after creation, the new Pane's terminal receives DOM focus (not body, and not the opener element).
    await newTerminalButton.click();
    await expect(newTerminal).toBeVisible();
    await newTerminal.getByRole("radio", { name: /shell/ }).click();
    await newTerminal.getByLabel("Task name").fill("焦点任务");
    await newTerminal.getByRole("button", { name: /Create/ }).click();
    await expect(newTerminal).toHaveCount(0);
    await expect(
      page
        .getByRole("tablist", { name: "Focus Space tabs" })
        .getByRole("tab", { name: "焦点任务" }),
    ).toHaveAttribute("aria-selected", "true", { timeout: 20_000 });
    const madePane = paneByTitle(page, "焦点任务");
    await expect(madePane.getByRole("region", { name: "Terminal screen" })).toBeVisible({
      timeout: 20_000,
    });
    await expect.poll(() => focusInside(madePane), { timeout: 20_000 }).toBe(true);

    // B1 (SIGO-197): sidebar group header `+` creates a Space in one step without asking for a name; once created, the new Space's first terminal receives DOM focus.
    // Focus does not stay on `+` (creation is async and hands off to the terminal), then rename it to Focus Made via the sidebar Space context menu.
    const sidebar = page.getByRole("complementary", { name: "Sidebar" });
    const spacePlus = sidebar.getByRole("button", { name: "New Space on this computer" });
    await spacePlus.click();
    await expect(page).toHaveURL(/space=sp[a-f0-9]{32}/, { timeout: 20_000 });
    const newSpacePane = page.locator(
      '[data-scene-role="active"] .workbench-tree:not([hidden]) [data-slot="pane-card"]',
    );
    await expect(newSpacePane).toHaveCount(1, { timeout: 20_000 });
    await expect(newSpacePane.getByRole("region", { name: "Terminal screen" })).toBeVisible({
      timeout: 20_000,
    });
    await expect.poll(() => focusInside(newSpacePane), { timeout: 20_000 }).toBe(true);
    await expect(newSpacePane.getByRole("button", { name: "Pane menu" })).not.toBeFocused();
    await sidebar
      .locator('[data-slot="space-row"][aria-pressed="true"]')
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
    await page.getByLabel("Space name").fill("Focus Made");
    await page.getByLabel("Space name").press("Enter");
    await expect(page.getByRole("tablist", { name: "Focus Made tabs" })).toBeVisible({
      timeout: 20_000,
    });
    const madeSpace = (await readSpaces(socket)).find(({ name }) => name === "Focus Made");
    const [spacePane] = blocks(madeSpace!.tabs[0]!.root);
    expect(spacePane?.content?.terminal).toMatch(/^t\d+$/);

    // B3: the linked pane is focused in its owning Space before creating a terminal.
    const workbenchUrl = new URL(page.url());
    const core = workbenchUrl.searchParams.get("core");
    expect(core).toBeTruthy();
    const focusHref = new URL(`${workbenchUrl.pathname}/terminals/${core}/${left}`, workbenchUrl);
    await page.goto(focusHref.href);
    await expect(page).toHaveURL(/space=/, { timeout: 20_000 });
    await expect.poll(() => focusInside(paneByTitle(page, "focus-left"))).toBe(true);
    await expect(page.locator(".terminal-peek")).toHaveCount(0);
    await paletteTrigger.press("Enter");
    await palette.getByPlaceholder("Search or run a command").fill("New terminal");
    await palette.getByRole("option", { name: /^New terminal/ }).click();
    await expect(newTerminal).toBeVisible();
    await expect(newTerminal.getByRole("button", { name: "Where" })).toContainText("Focus Space");
    await newTerminal.getByRole("radio", { name: /shell/ }).click();
    await newTerminal.getByLabel("Task name").fill("终端页任务");
    await newTerminal.getByRole("button", { name: /Create/ }).click();
    await expect(newTerminal).toHaveCount(0);
    await expect(page.getByRole("tablist", { name: "Focus Space tabs" })).toBeVisible({
      timeout: 20_000,
    });
    await expect(
      page
        .getByRole("tablist", { name: "Focus Space tabs" })
        .getByRole("tab", { name: "终端页任务" }),
    ).toHaveAttribute("aria-selected", "true", { timeout: 20_000 });
    const createdPane = paneByTitle(page, "终端页任务");
    await expect.poll(() => focusInside(createdPane), { timeout: 20_000 }).toBe(true);

    // Direct new tab uses the linked pane's Space without opening a dialog.
    const tabsBeforeLinkedDirect = await page
      .getByRole("tablist", { name: "Focus Space tabs" })
      .getByRole("tab")
      .count();
    await page.goto(focusHref.href);
    await expect(page).toHaveURL(/space=/, { timeout: 20_000 });
    await expect.poll(() => focusInside(paneByTitle(page, "focus-left"))).toBe(true);
    await paletteTrigger.press("Enter");
    await palette.getByPlaceholder("Search or run a command").fill("New tab");
    await palette.getByRole("option", { name: /^New tab/ }).click();
    await expect(newTerminal).toHaveCount(0);
    await expect(
      page.getByRole("tablist", { name: "Focus Space tabs" }).getByRole("tab"),
    ).toHaveCount(tabsBeforeLinkedDirect + 1, { timeout: 20_000 });
    await expect(
      page.getByRole("tablist", { name: "Focus Space tabs" }).getByRole("tab").last(),
    ).toHaveAttribute("aria-selected", "true", { timeout: 20_000 });
    const createdDirectPane = page.locator('[data-slot="pane-card"][data-focused="true"]:visible');
    await expect.poll(() => focusInside(createdDirectPane), { timeout: 20_000 }).toBe(true);
    await page.screenshot({
      path: join(process.env.SIGO_EVIDENCE_DIR ?? root, "local-workbench-focus.png"),
    });
  } finally {
    try {
      await local?.dispose();
    } finally {
      try {
        if (started) stop();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});
