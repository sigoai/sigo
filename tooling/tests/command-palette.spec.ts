import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { basename, join } from "node:path";

import { expect, test } from "@playwright/test";

import { LayoutService } from "../../packages/daemon-protocol/src/index.ts";
import { installApiProbe } from "./api-probe.ts";
import {
  isolatedCore,
  openPalette,
  paletteOf,
  searchPalette,
  space,
  writeSpaces,
} from "./command-palette-fixture.ts";
import { layoutRpc } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { nativeKey, type Modifier } from "./desktop-keyboard.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// F3 (SIGO-106): workbench toolbar and Desktop Shift+Cmd+P open the command palette; searches plain live terminals,
// agent-reported terminals, and Spaces; actions (new terminal, new Space, settings, add phone) work. On Web, Cmd+T stays with the browser so new terminals use the command palette.
// Expected values come from independent sources: terminal names/addresses are passed to hc at launch, and Spaces are written directly to core's herdr-app layout doc.
// Browser runs against Local workbench (Local owner identity, ADR-0014); Desktop tests only native shell capabilities: Shift+Cmd+P dispatched via Electron WebContents while terminal is focused,
// plus Desktop-only Cmd+T hint. Local page shares "Add phone" with Desktop (available whenever local environment is connected, SIGO-166).

const hc = process.env.SIGO_TEST_HC;

test("browser: opens command palette from toolbar, searches terminals and Spaces, and runs actions", async ({
  page,
}) => {
  test.skip(!hc, "需要隔离的真实 hc");
  test.setTimeout(180_000);
  const root = mkdtempSync("/tmp/sigo-palette-web-");
  const socket = join(root, "hc.sock");
  const { core, start, report, stop } = isolatedCore(root, socket);
  let local: LocalEnvironment | undefined;
  let started = false;
  try {
    const { agent, shell } = start();
    started = true;
    report(agent, "b");
    await writeSpaces(socket, [
      space("sp-palette", "Palette Space", shell),
      space("sp-probe", "Probe Space", agent),
    ]);
    local = await startLocalEnvironment({ root, coreSocket: socket });
    await local.signIn(page);
    const layoutProbe = await installApiProbe(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(local.href);
    const sidebar = page.getByRole("complementary", { name: "Sidebar" });
    await expect(sidebar.getByRole("button", { name: "Jump to terminal or Space" })).toBeVisible({
      timeout: 20_000,
    });
    // Both Inbox reported terminals and layout plain terminals are visible in the sidebar.
    await expect(sidebar.locator(`[data-inbox-entry*='"${agent}"']`)).toBeVisible({
      timeout: 20_000,
    });

    // Click search box to open; New terminal appears without Cmd+T (reserved by browser on Web); local page has local environment connection so "Add phone" is listed.
    let palette = await openPalette(page);
    await palette.getByPlaceholder("Search or run a command").fill("New terminal");
    await expect(palette.getByRole("option", { name: /^New terminal/ })).toContainText("Unbound");
    await palette.getByPlaceholder("Search or run a command").fill("Add phone");
    await expect(palette.getByRole("option", { name: /^Add phone/ })).toBeVisible();
    await palette.getByPlaceholder("Search or run a command").fill("Settings");
    await expect(palette.getByRole("option", { name: /^Settings/ })).toBeVisible();

    // Plain live terminal: search by name and select to open. Present in layout -> focus in-place (SIGO-298) inside workbench,
    // without navigating to a single-terminal page. Already in the visible Space so URL stays unchanged.
    const focusedCard = page.locator('[data-slot="pane-card"][data-focused="true"]:visible');
    await palette.getByPlaceholder("Search or run a command").fill("palette-shell");
    await palette.getByRole("option", { name: /^palette-shell/ }).click();
    await expect(paletteOf(page)).toBeHidden();
    await expect(focusedCard).toContainText("palette-shell", { timeout: 20_000 });
    await page.screenshot({
      path: join(process.env.SIGO_EVIDENCE_DIR ?? root, "web-palette-terminal.png"),
    });
    expect(page.url()).not.toContain("/terminals/");

    // Root search is Cmd+K / Ctrl+Shift+K on Web too, even from a focused terminal (SIGO-738); the toolbar still opens it.
    await page.getByRole("region", { name: "Terminal screen" }).first().focus();
    await page.keyboard.press(process.platform === "darwin" ? "Meta+k" : "Control+Shift+K");
    await expect(paletteOf(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(paletteOf(page)).toBeHidden();
    await sidebar.getByRole("button", { name: "Jump to terminal or Space" }).press("Enter");
    palette = paletteOf(page);
    await expect(palette).toBeVisible();
    // Agent-reported terminal (Inbox entry) is also searchable; in another Space -> switches in-place.
    await palette.getByPlaceholder("Search or run a command").fill("palette-agent");
    await palette.getByRole("option", { name: /^palette-agent/ }).click();
    await expect(page).toHaveURL(/space=sp-probe/, { timeout: 20_000 });
    await expect(focusedCard).toContainText("palette-agent");
    expect(page.url()).not.toContain("/terminals/");
    await page.goBack();
    await expect(page.getByRole("tablist", { name: "Palette Space tabs" })).toBeVisible();

    // Space: selecting it switches the main area to that Space.
    palette = await searchPalette(page, "Palette Space");
    await palette.getByRole("option", { name: /^Palette Space / }).click();
    await expect(page.getByRole("tablist", { name: "Palette Space tabs" })).toBeVisible({
      timeout: 20_000,
    });

    // On Web, Cmd+T is kept by the browser: page does not preventDefault and does not open the New terminal dialog.
    const browserKept = await page.evaluate((apple) => {
      const event = new KeyboardEvent("keydown", {
        key: "t",
        code: "KeyT",
        metaKey: apple,
        ctrlKey: !apple,
        bubbles: true,
        cancelable: true,
      });
      document.body.dispatchEvent(event);
      return !event.defaultPrevented;
    }, process.platform === "darwin");
    expect(browserKept).toBe(true);
    const newTerminal = page.getByRole("dialog", { name: "New terminal" });
    await expect(newTerminal).toHaveCount(0);
    // The Web menu also leaves the browser's new-tab shortcut unassigned.
    const create = page.getByRole("region", { name: "Tab bar" }).getByRole("button", {
      name: "Create",
      exact: true,
    });
    await create.click();
    const createMenu = page.getByRole("menu", { name: "Create" });
    await expect(createMenu.getByRole("menuitem", { name: "Terminal", exact: true })).toHaveText(
      "Terminal",
    );
    await page.keyboard.press("Escape");
    await expect(create).toBeFocused();

    // Action: New terminal opens dialog, starts a login shell in a new tab, and labels/process are verified in core.
    palette = await searchPalette(page, "New terminal");
    await palette.getByRole("option", { name: /^New terminal/ }).click();
    await expect(newTerminal).toBeVisible();
    await expect(newTerminal.getByRole("button", { name: "Where" })).toContainText("Palette Space");
    await newTerminal.getByRole("radio", { name: /shell/ }).click();
    const title = newTerminal.getByLabel("Task name");
    await title.fill("网页任务");
    await title.dispatchEvent("keydown", { key: "Escape", code: "Escape", isComposing: true });
    await expect(newTerminal).toBeVisible();
    await newTerminal.getByRole("button", { name: /Create/ }).click();
    await expect(newTerminal).toHaveCount(0);
    await expect(
      page
        .getByRole("tablist", { name: "Palette Space tabs" })
        .getByRole("tab", { name: "网页任务" }),
    ).toHaveAttribute("aria-selected", "true", { timeout: 20_000 });
    // Read the new terminal's address from the layout (first pane of the new tab), then verify in core.
    const layout = (await layoutRpc(socket, "doc.get")).result.value;
    const madeTab = layout.spaces[0].tabs.find(({ name }: { name: string }) => name === "网页任务");
    const made = { address: madeTab?.root.children[0].content.terminal as string };
    expect(made.address).toMatch(/^t\d+$/);
    const facts = JSON.parse(core("get", made.address, "--json"));
    expect(facts).toMatchObject({
      state: "live",
      labels: {
        "herdr.space": "sp-palette",
        "herdr.tab": madeTab?.id as string,
        "sigo.name": "网页任务",
      },
    });
    expect(facts.argv.slice(1)).toEqual(["-l"]);
    expect(facts.pid).toBeGreaterThan(0);
    await page.screenshot({
      path: join(process.env.SIGO_EVIDENCE_DIR ?? root, "web-new-terminal.png"),
    });

    palette = await searchPalette(page, "Rename tab");
    await palette.getByRole("option", { name: /^Rename tab/ }).click();
    const tabName = page.getByLabel("Tab name");
    await expect(tabName).toBeFocused();
    await tabName.fill("未提交的名称");
    await tabName.press("Escape");
    const createdTab = page.getByRole("tab", { name: "网页任务" });
    await expect(createdTab).toBeVisible();

    await layoutProbe.holdReply(LayoutService.method.editLayout.path, '"close-tab"');
    try {
      palette = await searchPalette(page, "Close tab");
      await palette.getByRole("option", { name: /^Close tab/ }).click();
      await expect.poll(layoutProbe.held).toBe(1);
      await expect(create).toBeDisabled();
      palette = await searchPalette(page, "New terminal");
      const pending = palette.getByRole("option", { name: /^New terminal/ });
      await expect(pending).toHaveAttribute("aria-disabled", "true");
      await expect(pending).toContainText("Saving layout changes");
      // Esc clears the query first, then closes (ADR-0065).
      await palette.getByRole("combobox").press("Escape");
      await palette.getByRole("combobox").press("Escape");
    } finally {
      await layoutProbe.release();
    }
    await expect(createdTab).toHaveCount(0);
    const retained = JSON.parse(core("get", made.address, "--json"));
    expect(retained).toMatchObject({ state: "live", pid: facts.pid });

    // Action (SIGO-197): New Space opens no dialog; immediately creates a Space, initial tab, and shell and enters it, auto-naming from directory.
    palette = await searchPalette(page, "New Space");
    await palette.getByRole("option", { name: /^New Space/ }).click();
    const createdSpace = sidebar.getByRole("button", { name: basename(root) });
    await expect(createdSpace).toHaveAttribute("aria-pressed", "true", {
      timeout: 20_000,
    });
    await createdSpace.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
    const name = page.getByLabel("Space name");
    await name.fill("Palette Made");
    await name.dispatchEvent("keydown", { key: "Enter", code: "Enter", isComposing: true });
    await expect(name).toBeVisible();
    await name.press("Enter");
    await expect(sidebar.getByRole("button", { name: "Palette Made" })).toBeVisible({
      timeout: 20_000,
    });
    await page.screenshot({
      path: join(process.env.SIGO_EVIDENCE_DIR ?? root, "web-palette-space.png"),
    });

    // Action: Settings opens the Web settings shell.
    palette = await searchPalette(page, "Settings");
    await palette.getByRole("option", { name: /^Settings/ }).click();
    await expect(page.getByRole("navigation", { name: "Settings" })).toBeVisible({
      timeout: 20_000,
    });
    console.log("浏览器命令面板", { agent, shell, url: page.url() });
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

test("退场期间共享布局切换标签会取消重命名并归还焦点", async ({ page }) => {
  test.skip(!hc, "需要隔离的真实 hc");
  const root = mkdtempSync("/tmp/sigo-palette-target-");
  const socket = join(root, "hc.sock");
  const { start, stop } = isolatedCore(root, socket);
  let local: LocalEnvironment | undefined;
  let started = false;
  try {
    const { agent, shell } = start();
    started = true;
    const initial = space("sp-target", "Target Space", shell, "原标签");
    const next = space("sp-replacement", "Replacement", agent, "替补标签");
    await writeSpaces(socket, [{ ...initial, tabs: [...initial.tabs, ...next.tabs] }]);
    local = await startLocalEnvironment({ root, coreSocket: socket });
    await local.signIn(page);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(local.href);
    await expect(page.getByRole("tab", { name: "原标签" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const trigger = page.getByRole("button", { name: "Jump to terminal or Space" });
    await trigger.press("Enter");

    const dialog = paletteOf(page);
    await dialog.getByRole("combobox").fill("Rename tab");
    const departing = page.locator("[data-command-palette]");
    // Extend exit window only to give the peer request a deterministic window while keeping the app's own exit animation.
    await departing.evaluate((element) => {
      element.style.animationDuration = "1200ms";
    });
    await dialog.getByRole("option", { name: /^Rename tab/ }).click();
    await expect(departing).toHaveAttribute("data-state", "closed");

    // Simulate another client on the same isolated core updating the shared layout directly.
    await writeSpaces(socket, [{ ...initial, tabs: next.tabs }]);
    await expect(page.getByRole("tab", { name: "替补标签", includeHidden: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(departing).toHaveAttribute("data-state", "closed");
    await expect(departing).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(page.getByLabel("Tab name")).toHaveCount(0);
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

test("desktop: opens command palette with platform shortcut and restores focus to terminal @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1" || !hc,
    "需要可运行 Electron 的图形会话及隔离测试用的 hc。",
  );
  test.setTimeout(120_000);
  const apple = process.platform === "darwin";
  const primary: Modifier = apple ? "meta" : "control";
  // Root search is Cmd+K / Ctrl+Shift+K (SIGO-738); Cmd+Shift+P / Ctrl+Shift+P opens the Commands Scope (SIGO-740).
  const paletteKey = "K";
  const paletteModifiers: Modifier[] = apple ? ["meta"] : ["control", "shift"];
  const root = mkdtempSync("/tmp/sigo-palette-desk-");
  mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
  const socket = join(root, "herdr-core", "default.sock");
  const { start, report, stop } = isolatedCore(root, socket);
  let started = false;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    const { agent, shell } = start();
    started = true;
    report(agent, "b");
    await writeSpaces(socket, [
      space("sp-palette", "Palette Space", shell),
      space("sp-probe", "Probe Space", agent),
    ]);
    app = await launchDesktop(root);
    const page = await app.firstWindow({ timeout: 10_000 });
    const sidebar = page.getByRole("complementary", { name: "Sidebar" });
    await expect(sidebar.getByRole("button", { name: "Jump to terminal or Space" })).toBeVisible({
      timeout: 20_000,
    });
    await expect(sidebar.locator(`[data-inbox-entry*='"${agent}"']`)).toBeVisible({
      timeout: 20_000,
    });

    const searchButton = sidebar.getByRole("button", { name: "Jump to terminal or Space" });
    await searchButton.focus();
    await nativeKey(app, "F8");
    await expect(searchButton).toBeFocused();
    await expect
      .poll(() =>
        app!.evaluate(({ BrowserWindow, Menu }) => ({
          focused: BrowserWindow.getFocusedWindow() !== null,
          enabled: Menu.getApplicationMenu()?.getMenuItemById("keyboard-settings")?.enabled,
        })),
      )
      .toEqual({ focused: true, enabled: true });
    await page.evaluate(() => {
      const host: unknown = Reflect.get(window, "desktopWorkbench");
      if (!host || typeof host !== "object" || !("shortcuts" in host))
        throw new Error("缺少桌面快捷键桥");
      const { shortcuts } = host;
      if (
        !shortcuts ||
        typeof shortcuts !== "object" ||
        !("onCommand" in shortcuts) ||
        typeof shortcuts.onCommand !== "function"
      )
        throw new Error("缺少原生菜单命令订阅");
      shortcuts.onCommand((command: unknown) => {
        if (typeof command !== "object" || command === null || !("action" in command)) return;
        if (command.action !== "keyboard-settings") return;
        const data = document.documentElement.dataset;
        data.keyboardMenuDispatches = String(Number(data.keyboardMenuDispatches ?? 0) + 1);
      });
    });
    await app.evaluate(({ Menu }) =>
      Menu.getApplicationMenu()?.getMenuItemById("keyboard-settings")?.click(),
    );
    await expect(page.locator("html")).toHaveAttribute("data-keyboard-menu-dispatches", "1");
    const keyboardSettings = page.getByRole("dialog", { name: "Settings" });
    await expect(
      keyboardSettings.getByRole("heading", { name: "Shortcuts", exact: true }).first(),
    ).toBeVisible();
    await expect(keyboardSettings).toContainText("stay with the desktop app");
    await keyboardSettings.getByRole("button", { name: "Close settings" }).click();
    await expect(keyboardSettings).toBeHidden();

    // View > Search Commands opens the palette in the Commands Scope (SIGO-740); Esc goes back to the root, then closes.
    await app.evaluate(({ Menu }) =>
      Menu.getApplicationMenu()?.getMenuItemById("search-commands")?.click(),
    );
    const commandsPalette = paletteOf(page);
    const commandsChip = commandsPalette.getByRole("button", { name: "Remove Commands scope" });
    await expect(commandsChip).toBeVisible();
    await expect(commandsPalette.getByRole("combobox")).toBeFocused();
    await expect(commandsPalette.getByRole("combobox")).toHaveAttribute(
      "placeholder",
      "Search Commands",
    );
    await expect(commandsPalette.locator("[data-kind]:not([data-kind=command])")).toHaveCount(0);
    await expect(commandsPalette.getByRole("option", { name: /^New tab/ })).toBeVisible();
    await page.screenshot({
      path: join(process.env.SIGO_EVIDENCE_DIR ?? root, "desktop-palette-commands-scope.png"),
    });
    await nativeKey(app, "Escape");
    await expect(commandsChip).toHaveCount(0);
    await expect(commandsPalette).toBeVisible();
    await nativeKey(app, "Escape");
    await expect(commandsPalette).toBeHidden();

    // Cmd+Shift+P / Ctrl+Shift+P opens the Commands Scope from the terminal.
    const terminalOutput = page.getByRole("region", { name: "Terminal screen" }).first();
    await terminalOutput.focus();
    await nativeKey(app, "P", [primary, "shift"]);
    await expect(
      paletteOf(page).getByRole("button", { name: "Remove Commands scope" }),
    ).toBeVisible();
    await nativeKey(app, "Escape");
    await nativeKey(app, "Escape");
    await expect(paletteOf(page)).toBeHidden();
    await terminalOutput.focus();

    // The root shortcut opens the palette (never terminal clear); closing returns focus to the terminal.
    await nativeKey(app, paletteKey, paletteModifiers);
    let palette = paletteOf(page);
    await expect(palette).toBeVisible();
    await nativeKey(app, paletteKey, paletteModifiers, 1);
    if (process.platform === "darwin") {
      // Inside the palette Cmd+K belongs to the selected row's action panel and never closes it (SIGO-741).
      await expect(palette).toBeVisible();
      const panel = palette.getByRole("region", { name: /^Actions for/ });
      if (await panel.count()) await nativeKey(app, "Escape");
      await expect(panel).toHaveCount(0);
      await nativeKey(app, "Escape");
    }
    await expect(palette).toBeHidden();
    await expect(terminalOutput).toBeFocused();

    // Reopen during real exit animation: a late close callback must not clear the newly opened palette's focus-restore target.
    await page.emulateMedia({ reducedMotion: "no-preference" });
    // Esc closes: inside the palette Cmd+K opens the action panel instead (SIGO-741).
    await nativeKey(app, paletteKey, paletteModifiers);
    await expect(palette.getByRole("combobox")).toBeFocused();
    await nativeKey(app, "Escape");
    await expect(page.locator("[data-command-palette]")).toHaveAttribute("data-state", "closed");
    await nativeKey(app, paletteKey, paletteModifiers);
    await expect(palette.getByRole("combobox")).toBeFocused();
    await nativeKey(app, "Escape");
    await expect(terminalOutput).toBeFocused();
    await page.emulateMedia({ reducedMotion: "reduce" });

    await nativeKey(app, paletteKey, paletteModifiers);
    await expect(palette).toBeVisible();
    await palette.getByPlaceholder("Search or run a command").fill("New t");
    await expect(palette.getByRole("option", { name: /^New tab/ })).toContainText(
      apple ? "⌘T" : "Ctrl+Shift+T",
    );
    await expect(palette.getByRole("option", { name: /^New terminal/ })).toContainText("Unbound");
    await palette.getByPlaceholder("Search or run a command").fill("Add phone");
    await expect(palette.getByRole("option", { name: /^Add phone/ })).toBeVisible();
    await palette.getByPlaceholder("Search or run a command").fill("palette-agent");
    await palette.getByRole("option", { name: /^palette-agent/ }).click();
    // Present in layout: switches in-place to its Space and pane (SIGO-298) without entering the single-terminal page.
    const focusedCard = page.locator('[data-slot="pane-card"][data-focused="true"]:visible');
    await expect(page).toHaveURL(/space=sp-probe/, { timeout: 20_000 });
    await expect(focusedCard).toContainText("palette-agent");
    await page.screenshot({
      path: join(process.env.SIGO_EVIDENCE_DIR ?? root, "desktop-palette-terminal.png"),
    });
    expect(page.url()).not.toContain("/terminals/");
    // Stay past the visit settle time so Probe Space counts as a visit (SIGO-738).
    await page.waitForTimeout(600);
    await page.goBack();
    await expect(page.getByRole("tablist", { name: "Palette Space tabs" })).toBeVisible();

    // Click search box to open; both plain terminals and Spaces are searchable. palette-shell is in the current Space so focus moves to its pane.
    palette = await searchPalette(page, "palette-shell");
    await palette.getByRole("option", { name: /^palette-shell/ }).click();
    await expect(focusedCard).toContainText("palette-shell", { timeout: 20_000 });
    expect(page.url()).not.toContain("/terminals/");
    await expect(page.getByRole("tablist", { name: "Palette Space tabs" })).toBeVisible();

    palette = await searchPalette(page, "Palette Space");
    await palette.getByRole("option", { name: /^Palette Space / }).click();
    await expect(page.getByRole("tablist", { name: "Palette Space tabs" })).toBeVisible({
      timeout: 20_000,
    });
    await page.screenshot({
      path: join(process.env.SIGO_EVIDENCE_DIR ?? root, "desktop-palette-space.png"),
    });

    // Cmd+K Enter returns to the previous place: the empty palette preselects Probe Space under Recent (SIGO-738).
    await page.getByRole("region", { name: "Terminal screen" }).first().focus();
    await nativeKey(app, paletteKey, paletteModifiers);
    palette = paletteOf(page);
    await expect(palette.getByRole("option", { selected: true })).toContainText("Probe Space");
    await expect(palette.locator("[cmdk-group-heading]").first()).toHaveText("Recent");
    await nativeKey(app, "Enter");
    await expect(page).toHaveURL(/space=sp-probe/, { timeout: 20_000 });
    await expect(palette).toBeHidden();

    // Actions: Add phone (prompts to sign in when signed out) and Settings.
    palette = await searchPalette(page, "Add phone");
    await palette.getByRole("option", { name: /^Add phone/ }).click();
    const addPhone = page.getByRole("dialog", { name: "Add phone" });
    await expect(addPhone).toContainText("Sign in to your account");
    await addPhone.getByRole("button", { name: "Close" }).click();
    await expect(addPhone).toHaveCount(0);

    palette = await searchPalette(page, "Settings");
    await palette.getByRole("option", { name: /^Settings/ }).click();
    await expect(page.getByRole("region", { name: "Local core" })).toContainText("Connected", {
      timeout: 20_000,
    });
    console.log("桌面命令面板", { agent, shell, url: page.url() });
  } finally {
    try {
      await app?.close();
    } finally {
      try {
        if (started) stop();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});
