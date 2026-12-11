import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import {
  cleanUp,
  coreRpc,
  evidenceDir,
  layoutRpc,
  seedSinglePaneSpace,
  startCore,
} from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { nativeKey, type Modifier } from "./desktop-keyboard.ts";
import { createFilesRepoFixture } from "./files-repo-fixture.ts";

test("Repeated Desktop New Space shortcut creates only one Space @desktop", async () => {
  test.skip(
    !process.env.SIGO_TEST_HC || process.env.SIGO_TEST_DESKTOP !== "1",
    "需要 Electron 图形会话和隔离 hc。",
  );
  const temp = mkdtempSync("/tmp/sk-space-");
  const root = join(temp, "core");
  const socket = join(root, "herdr-core", "default.sock");
  const mods: Modifier[] = process.platform === "darwin" ? ["meta"] : ["control", "shift"];
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    core = await startCore(root, "space-key-probe", socket);
    app = await launchDesktop(root, undefined, { env: { HC_SOCKET: socket } });
    const page = await app.firstWindow();
    await page.getByRole("link", { name: "space-key-probe", exact: true }).click();
    const output = page.getByRole("region", { name: "Terminal screen" });
    await expect(output).toBeVisible();
    await output.focus();
    await nativeKey(app, "Enter");
    await expect(output).toHaveAttribute("data-terminal-input-active", "true");
    await expect
      .poll(() =>
        app!.evaluate(
          ({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById("new-space")?.enabled,
        ),
      )
      .toBe(true);
    await app.evaluate(({ Menu }) =>
      Reflect.set(
        globalThis,
        "oldNewSpaceItem",
        Menu.getApplicationMenu()?.getMenuItemById("new-space"),
      ),
    );
    const before = await core.probe();
    const list = () =>
      z.object({ terminals: z.array(z.object({ address: z.string() })) }).parse(
        JSON.parse(
          execFileSync(process.env.SIGO_TEST_HC!, ["ls", "--json"], {
            cwd: root,
            encoding: "utf8",
            env: {
              PATH: process.env.PATH,
              HOME: root,
              HC_SOCKET: socket,
              XDG_RUNTIME_DIR: root,
              XDG_CONFIG_HOME: root,
              XDG_STATE_HOME: root,
              XDG_DATA_HOME: root,
              XDG_CACHE_HOME: root,
            },
          }),
        ),
      );
    const oldTerminals = list().terminals.map(({ address }) => address);
    await nativeKey(app, "N", mods, 2);
    const snapshotSchema = z.object({
      value: z
        .object({
          spaces: z.array(
            z.object({
              tabs: z.array(
                z.object({
                  root: z.object({
                    children: z.array(z.object({ content: z.object({ terminal: z.string() }) })),
                  }),
                }),
              ),
            }),
          ),
        })
        .nullable(),
    });
    const snapshot = async () => snapshotSchema.parse((await layoutRpc(socket, "doc.get")).result);
    await expect.poll(async () => (await snapshot()).value?.spaces.length).toBe(1);
    const spaces = (await snapshot()).value?.spaces ?? [];
    expect(spaces[0]?.tabs).toHaveLength(1);
    const address = spaces[0]?.tabs[0]?.root.children[0]?.content.terminal;
    expect(address).toBeTruthy();
    expect(oldTerminals).not.toContain(address);
    await expect.poll(() => list().terminals.length).toBe(oldTerminals.length + 1);
    expect(list().terminals.map((terminal) => terminal.address)).toContain(address);
    await expect(page.getByRole("dialog", { name: "New terminal" })).toHaveCount(0);
    expect((await core.probe()).pid).toBe(before.pid);
    await expect
      .poll(() =>
        app!.evaluate(
          ({ Menu }) =>
            Menu.getApplicationMenu()?.getMenuItemById("new-space") !==
            Reflect.get(globalThis, "oldNewSpaceItem"),
        ),
      )
      .toBe(true);
    await app.evaluate(() => {
      const item: unknown = Reflect.get(globalThis, "oldNewSpaceItem");
      if (item instanceof Object && "click" in item && typeof item.click === "function")
        item.click();
    });
    expect((await snapshot()).value?.spaces).toHaveLength(1);
    await expect
      .poll(() =>
        app!.evaluate(
          ({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById("new-space")?.enabled,
        ),
      )
      .toBe(true);
    await app.evaluate(({ Menu }) => {
      const item = Menu.getApplicationMenu()?.getMenuItemById("new-space");
      if (!item?.enabled) throw new Error("新建 Space 菜单不可用。");
      item.click();
    });
    await expect.poll(async () => (await snapshot()).value?.spaces.length).toBe(2);
  } finally {
    await cleanUp(
      () => app?.close(),
      () => core?.stop(),
      () => rmSync(temp, { recursive: true, force: true }),
    );
  }
});

test("Desktop new tab and split shortcuts use workbench creation flow @desktop", async () => {
  test.skip(
    !process.env.SIGO_TEST_HC || process.env.SIGO_TEST_DESKTOP !== "1",
    "需要 Electron 图形会话和隔离 hc。",
  );
  const temp = mkdtempSync("/tmp/sk-layout-");
  const root = join(temp, "core");
  const socket = join(root, "herdr-core", "default.sock");
  const apple = process.platform === "darwin";
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    const directory = join(temp, "project", "nested");
    mkdirSync(directory, { recursive: true });
    const cwd = realpathSync(directory);
    core = await startCore(root, "probe", socket);
    const sourceRun = await coreRpc(socket, "terminal.run", {
      argv: ["/bin/sh", "-l"],
      cwd: root,
      no_parent: true,
      no_notify: true,
    });
    const { address: source } = z.object({ address: z.string() }).parse(sourceRun.result);
    expect(
      (
        await layoutRpc(socket, "doc.set", {
          version: 0,
          value: {
            spaces: [
              {
                id: "sp-key",
                name: "Layout Key",
                folder: "",
                tabs: [
                  {
                    id: "tb-key",
                    name: "Main",
                    root: {
                      id: "tb-key",
                      type: "row",
                      children: [{ id: "p-key", type: "block", content: { terminal: source } }],
                    },
                  },
                ],
              },
            ],
          },
        })
      ).result,
    ).toEqual({ version: 1 });
    app = await launchDesktop(root, undefined, { env: { HC_SOCKET: socket } });
    const page = await app.firstWindow();
    const outputs = page.getByRole("region", { name: "Terminal screen" });
    await expect(outputs).toHaveCount(1);
    const create = page.getByRole("region", { name: "Tab bar" }).getByRole("button", {
      name: "Create",
      exact: true,
    });
    await create.press("Enter");
    const createMenu = page.getByRole("menu", { name: "Create" });
    await expect(createMenu.getByRole("menuitem", { name: "Terminal", exact: true })).toBeFocused();
    await expect(createMenu).toContainText(apple ? "⌘T" : "Ctrl+Shift+T");
    await page.keyboard.press("Escape");
    await expect(create).toBeFocused();
    await outputs.first().focus();
    const dialog = page.getByRole("dialog", { name: "New terminal" });
    const countTerminals = () =>
      z.object({ terminals: z.array(z.unknown()) }).parse(
        JSON.parse(
          execFileSync(process.env.SIGO_TEST_HC!, ["ls", "--json"], {
            cwd: root,
            encoding: "utf8",
            env: {
              PATH: process.env.PATH,
              HOME: root,
              HC_SOCKET: socket,
              XDG_RUNTIME_DIR: root,
              XDG_CONFIG_HOME: root,
              XDG_STATE_HOME: root,
              XDG_DATA_HOME: root,
              XDG_CACHE_HOME: root,
            },
          }),
        ),
      ).terminals.length;
    const moved = await coreRpc(socket, "terminal.send", {
      terminal: source,
      text: `cd ${cwd}`,
      force: true,
      wait: false,
    });
    expect(moved.error).toBeUndefined();
    await expect
      .poll(() => coreRpc(socket, "terminal.get", { terminal: source }))
      .toMatchObject({ result: { cwd: root, foreground: { cwd } } });
    const beforeTab = countTerminals();
    await nativeKey(app, "T", apple ? ["meta"] : ["control", "shift"]);
    await expect(createMenu).toHaveCount(0);
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("tablist").getByRole("tab")).toHaveCount(2);
    await expect.poll(countTerminals).toBe(beforeTab + 1);
    await expect(outputs.first()).toHaveAttribute("data-terminal-input-active", "true");
    const afterTabSnapshot = (await layoutRpc(socket, "doc.get")).result;
    const directTabTerminal: unknown =
      afterTabSnapshot.value.spaces[0].tabs[1].root.children[0].content.terminal;
    expect(typeof directTabTerminal).toBe("string");
    await expect
      .poll(() => coreRpc(socket, "terminal.get", { terminal: String(directTabTerminal) }))
      .toMatchObject({ result: { cwd } });
    await page.getByRole("tab", { name: "Main", exact: true }).click();
    for (const direction of ["右侧拆分", "下方拆分"] as const) {
      await nativeKey(
        app,
        apple ? "D" : direction === "右侧拆分" ? "O" : "E",
        apple ? (direction === "右侧拆分" ? ["meta"] : ["meta", "shift"]) : ["control", "shift"],
      );
      await expect(dialog).toHaveCount(0);
      await expect(outputs).toHaveCount(direction === "右侧拆分" ? 2 : 3);
      await expect(outputs.last()).toHaveAttribute("data-terminal-input-active", "true");
      if (direction === "右侧拆分") {
        await nativeKey(app, "Enter", apple ? ["meta", "shift"] : ["control", "shift"]);
        await expect(outputs).toHaveCount(1);
        await expect(outputs.first()).toHaveAttribute("data-terminal-input-active", "true");
      }
    }
    const snapshot = (await layoutRpc(socket, "doc.get")).result;
    expect(snapshot.value.spaces[0].tabs).toHaveLength(2);
    expect(snapshot.value.spaces[0].tabs[0]).toMatchObject({
      id: "tb-key",
      root: {
        children: [
          {
            type: "row",
            children: [
              { id: "p-key" },
              { type: "column", children: [{ type: "block" }, { type: "block" }] },
            ],
          },
        ],
      },
    });
    const splitPanes = snapshot.value.spaces[0].tabs[0].root.children[0].children[1].children;
    for (const pane of splitPanes) {
      expect(
        await coreRpc(socket, "terminal.get", { terminal: pane.content.terminal }),
      ).toMatchObject({
        result: { state: "live", cwd, argv: [expect.any(String), "-l"] },
      });
    }
    if (process.env.SIGO_EVIDENCE_DIR)
      await page.screenshot({ path: join(process.env.SIGO_EVIDENCE_DIR, "desktop-split.png") });
  } finally {
    await cleanUp(
      () => app?.close(),
      () => core?.stop(),
      () => rmSync(temp, { recursive: true, force: true }),
    );
  }
});

test("Native sidebar shortcut, menu item, and button share the active action @desktop", async () => {
  const hc = process.env.SIGO_TEST_HC;
  test.skip(!hc || process.env.SIGO_TEST_DESKTOP !== "1", "需要 Electron 图形会话和隔离 hc。");
  const temp = mkdtempSync("/tmp/sk-");
  const root = join(temp, "core");
  const socket = join(root, "herdr-core", "default.sock");
  const apple = process.platform === "darwin";
  const shortcut = apple ? "⌘B" : "Ctrl+Shift+B";
  const mods: Modifier[] = apple ? ["meta"] : ["control", "shift"];

  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    core = await startCore(root, "shortcut-probe", socket, { mode: "keyboard-events" });
    await seedSinglePaneSpace(socket);
    app = await launchDesktop(root, undefined, { env: { HC_SOCKET: socket } });
    const page = await app.firstWindow();
    const collapse = page.getByRole("button", { name: "Collapse sidebar" });
    const expand = page.getByRole("button", { name: "Expand sidebar" });
    await expect(collapse).toBeVisible();
    await expect(collapse).toHaveAttribute("title", `Collapse sidebar ${shortcut}`);

    const output = page.getByRole("region", { name: "Terminal screen" }).first();
    await expect(output.locator("canvas")).toBeVisible();
    await output.focus();
    await nativeKey(app, "Enter");
    await expect(output).toHaveAttribute("data-terminal-input-active", "true");
    await nativeKey(app, "X");
    await expect
      .poll(async () => (await core!.probe()).keys)
      .toBe("1b5b313230751b5b3132303b313a3375");
    await nativeKey(app, "C", ["control"], 1);
    const expected = Buffer.from("\x1b[120u\x1b[120;1:3u\x1b[99;5u\x1b[99;5:2u\x1b[99;5:3u");
    await expect.poll(async () => (await core!.probe()).keys).toBe(expected.toString("hex"));
    const before = await core.probe();
    expect(before.pid).toBeDefined();

    await app.evaluate(({ BrowserWindow, Menu }) => {
      const contents = BrowserWindow.getAllWindows()[0]?.webContents;
      const nativePhases: string[] = [];
      contents?.on("before-input-event", (_event, input) => {
        if (input.key.toLowerCase() === "b")
          nativePhases.push(input.isAutoRepeat ? "repeat" : input.type);
      });
      Reflect.set(globalThis, "sidebarNativePhases", nativePhases);
      Reflect.set(
        globalThis,
        "staleSidebarItem",
        Menu.getApplicationMenu()?.getMenuItemById("toggle-sidebar"),
      );
    });
    await nativeKey(app, "B", mods, 2);
    await expect(expand).toBeVisible();
    await expect(expand).toHaveAttribute("title", `Expand sidebar ${shortcut}`);
    await expect
      .poll(() => app!.evaluate(() => Reflect.get(globalThis, "sidebarNativePhases")))
      .toEqual(["keyDown", "repeat", "repeat", "keyUp"]);
    await expect.poll(() => core!.probe()).toMatchObject({ keys: before.keys, pid: before.pid });
    if (apple) {
      await nativeKey(app, "\\", mods);
      await expect(expand).toBeVisible();
    }

    await expect
      .poll(() =>
        app!.evaluate(
          ({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById("toggle-sidebar")?.label,
        ),
      )
      .toBe(`Expand sidebar  ${shortcut}`);
    await app.evaluate(() => {
      const old: unknown = Reflect.get(globalThis, "staleSidebarItem");
      if (old instanceof Object && "click" in old && typeof old.click === "function") old.click();
    });
    await expect(expand).toBeVisible();
    await app.evaluate(({ Menu }) => {
      const item = Menu.getApplicationMenu()?.getMenuItemById("toggle-sidebar");
      if (!item?.enabled) throw new Error("原生菜单项不可用。");
      item.click();
    });
    await expect(collapse).toBeVisible();
    await page.getByRole("button", { name: "Jump to terminal or Space" }).click();
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await expect(palette).toBeVisible();
    await expect
      .poll(() =>
        app!.evaluate(
          ({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById("toggle-sidebar")?.enabled,
        ),
      )
      .toBe(false);
    const field = palette.getByRole("combobox");
    await expect(field).toBeFocused();
    await field.evaluate((input) => {
      input.addEventListener("keydown", (event: Event) => {
        if (event instanceof KeyboardEvent && event.key.toLowerCase() === "b")
          input.dataset.delivered = "true";
      });
    });
    await nativeKey(app, "B", mods);
    await expect(field).toHaveAttribute("data-delivered", "true");
    await nativeKey(app, "Escape");
    await expect(palette).toBeHidden();
    await expect(collapse).toBeVisible();
    await collapse.click();
    await expect(expand).toBeVisible();
    const evidence = evidenceDir("SIGO-230");
    await page.screenshot({ path: join(evidence, "desktop-sidebar-collapsed.png") });
    await expand.click();
    await expect(collapse).toBeVisible();

    await page.screenshot({ path: join(evidence, "desktop-sidebar-expanded.png") });
    writeFileSync(
      join(evidence, "desktop-probe.json"),
      JSON.stringify({ before, after: await core.probe() }, null, 2),
    );
    // Simulate missing keyboard layout capability across the browser boundary and continue through real Electron key and menu paths.
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "keyboard", { value: undefined });
    });
    await page.reload();
    await expect(output.locator("canvas")).toBeVisible();
    await expect(collapse).toHaveAttribute("title", "Collapse sidebar Keyboard layout unconfirmed");
    await collapse.focus();
    await collapse.evaluate((button) => {
      button.addEventListener("keydown", (event: Event) => {
        if (event instanceof KeyboardEvent && event.key.toLowerCase() === "b")
          button.dataset.delivered = "true";
      });
    });
    await nativeKey(app, "B", mods);
    await expect(collapse).toHaveAttribute("data-delivered", "true");
    await expect(collapse).toBeVisible();
    if (apple) {
      // With layout unknown, this combo performs no app action and the enhanced PTY receives the full key lifecycle.
      await output.focus();
      await nativeKey(app, "Enter");
      await expect(output).toHaveAttribute("data-terminal-input-active", "true");
      const untouched = (await core.probe()).keys;
      await nativeKey(app, "B", mods, 1);
      await expect
        .poll(async () => (await core!.probe()).keys)
        .toBe(untouched + "1b5b39383b39751b5b39383b393a32751b5b39383b393a3375");
      await expect(collapse).toBeVisible();
      writeFileSync(
        join(evidence, "desktop-sidebar-fallback.json"),
        JSON.stringify(
          {
            before: untouched,
            after: (await core.probe()).keys,
          },
          null,
          2,
        ),
      );
    }

    await expect
      .poll(() =>
        app!.evaluate(({ Menu }) => {
          const item = Menu.getApplicationMenu()?.getMenuItemById("toggle-sidebar");
          return { label: item?.label, enabled: item?.enabled };
        }),
      )
      .toEqual({ label: "Collapse sidebar  Keyboard layout unconfirmed", enabled: true });
    await app.evaluate(({ Menu }) => {
      const item = Menu.getApplicationMenu()?.getMenuItemById("toggle-sidebar");
      if (!item?.enabled) throw new Error("布局未知时原生菜单项应可用。");
      item.click();
    });
    await expect(expand).toBeVisible();

    writeFileSync(
      join(evidence, "desktop-host.json"),
      JSON.stringify(await app.evaluate(() => process.versions), null, 2),
    );
  } finally {
    await cleanUp(
      () => app?.close(),
      () => core?.stop(),
      () => rmSync(temp, { recursive: true, force: true }),
    );
  }
});

test("Stale native New terminal menu item cannot open new target after the focused pane moves to another Space @desktop", async () => {
  test.skip(
    !process.env.SIGO_TEST_HC || process.env.SIGO_TEST_DESKTOP !== "1",
    "需要 Electron 和隔离 core。",
  );
  const temp = mkdtempSync("/tmp/sk-");
  const root = join(temp, "core");
  const socket = join(root, "herdr-core", "default.sock");
  const space = (id: string, name: string) => ({
    id,
    name,
    folder: "",
    tabs: [
      {
        id: "tb",
        name: "探针",
        root: {
          id: "row",
          type: "row",
          children: [{ id: "pane", type: "block", content: { terminal: "t7" } }],
        },
      },
    ],
  });
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    core = await startCore(root, "move-target-probe", socket);
    await layoutRpc(socket, "doc.set", {
      version: 0,
      value: { spaces: [space("sp-old", "原落点")] },
    });
    app = await launchDesktop(root, undefined, { env: { HC_SOCKET: socket } });
    const page = await app.firstWindow();
    const fallback = page.getByRole("link", { name: "move-target-probe", exact: true });
    await expect(fallback).toHaveAttribute("href", /\/terminals\//);
    await fallback.click({ modifiers: ["ControlOrMeta"] });
    const output = page.getByRole("region", { name: "move-target-probe terminal" });
    await expect(output.locator("textarea")).toBeFocused();
    await expect(page).toHaveURL((url) => !url.pathname.includes("/terminals/"));
    expect(app.windows()).toHaveLength(1);
    await fallback.focus();
    await fallback.click({ button: "middle" });
    await expect(output.locator("textarea")).toBeFocused();
    expect(app.windows()).toHaveLength(1);
    const menuId = () =>
      app!.evaluate(({ Menu }) => {
        const item = Menu.getApplicationMenu()?.getMenuItemById("new-terminal");
        return item?.enabled ? item.commandId : null;
      });
    await expect.poll(menuId).not.toBeNull();
    const oldId = await menuId();
    await app.evaluate(({ Menu }) => {
      Reflect.set(
        globalThis,
        "oldNewTerminal",
        Menu.getApplicationMenu()?.getMenuItemById("new-terminal"),
      );
    });
    const move = await layoutRpc(socket, "doc.set", {
      version: 1,
      value: { spaces: [space("sp-new", "新落点")] },
    });
    expect(move.result).toEqual({ version: 2 });
    await expect(page.getByText("新落点", { exact: true })).toBeVisible();
    await fallback.click();
    await expect(output.locator("textarea")).toBeFocused();
    await expect.poll(menuId).not.toBe(oldId);
    await app.evaluate(() => {
      const old: unknown = Reflect.get(globalThis, "oldNewTerminal");
      if (old instanceof Object && "click" in old && typeof old.click === "function") old.click();
    });
    const dialog = page.getByRole("dialog", { name: "New terminal" });
    await expect(dialog).toHaveCount(0);
    await app.evaluate(({ Menu }) => {
      Menu.getApplicationMenu()?.getMenuItemById("new-terminal")?.click();
    });
    await expect(dialog).toBeVisible();
  } finally {
    await cleanUp(
      () => app?.close(),
      () => core?.stop(),
      () => rmSync(temp, { recursive: true, force: true }),
    );
  }
});

test("Desktop Ctrl+` toggles Scratch in unauthenticated Local workbench without menu interception or pane PTY resize @desktop", async () => {
  test.skip(
    !process.env.SIGO_TEST_HC || process.env.SIGO_TEST_DESKTOP !== "1",
    "Requires an Electron GUI session and isolated hc.",
  );
  const temp = mkdtempSync("/tmp/sk-scratch-");
  const root = join(temp, "core");
  const socket = join(root, "herdr-core", "default.sock");
  const apple = process.platform === "darwin";
  const expectedHint = apple ? "⌃`" : "Ctrl+`";
  const evidence = evidenceDir("SIGO-610");
  const files = createFilesRepoFixture();
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    core = await startCore(root, "scratch-desktop-probe", socket, { probeCwd: files.nestedDir });
    expect(
      (
        await layoutRpc(socket, "doc.set", {
          version: 0,
          value: {
            spaces: [
              {
                id: "scratch-desktop-space",
                name: "Scratch Desktop",
                folder: files.nestedDir,
                tabs: [
                  {
                    id: "scratch-desktop-tab",
                    name: "Main",
                    root: { id: "main-pane", type: "block", content: { terminal: "t7" } },
                  },
                ],
              },
            ],
          },
        })
      ).result,
    ).toEqual({ version: 1 });

    // Launch offline with no Account service so Desktop runs as an unauthenticated Local workbench.
    app = await launchDesktop(root, undefined, { env: { HC_SOCKET: socket } });
    const page = await app.firstWindow();
    expect(page.url()).toMatch(/^sigo-local:\/\/workbench\//);

    const mainPane = page.locator('[data-layout-pane="main-pane"]');
    await expect(mainPane).toBeVisible();
    const mainInput = mainPane.getByRole("textbox", { name: "Terminal input" });
    await expect(mainInput).toBeAttached();
    await mainPane.click();
    await expect(mainInput).toBeFocused();
    await expect(mainPane.getByRole("region", { name: "Terminal screen" })).toHaveAttribute(
      "data-terminal-input-active",
      "true",
    );

    // Wait for initial attention sizing and record baseline PTY grid, SIGWINCH count, PID, and keys.
    await expect.poll(async () => (await core!.probe()).grid[0]).toBeGreaterThan(80);
    await page.keyboard.type("A");
    await expect.poll(async () => (await core!.probe()).keys).toContain("41");
    const before = await core.probe();
    const beforeWinches = before.winches ?? 0;

    // Verify Electron's View menu registers Toggle Scratch as display-only (no native accelerator).
    const readMenuItem = () =>
      app!.evaluate(({ Menu }) => {
        const item = Menu.getApplicationMenu()?.getMenuItemById("toggle-scratch");
        return item
          ? { label: item.label, enabled: item.enabled, accelerator: item.accelerator ?? "" }
          : null;
      });
    await expect.poll(readMenuItem).toEqual({
      label: `Toggle Scratch  ${expectedHint}`,
      enabled: true,
      accelerator: "",
    });
    const menuItem = await readMenuItem();

    await app.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0]?.webContents;
      const events: Array<{ type: string; key: string; code: string; control: boolean }> = [];
      contents?.on("before-input-event", (_event, input) => {
        if (input.code === "Backquote" || input.key === "`") {
          events.push({
            type: input.type,
            key: input.key,
            code: input.code,
            control: input.control,
          });
        }
      });
      Reflect.set(globalThis, "scratchNativeBackquoteEvents", events);
    });

    // Summon Scratch via the native Electron input path (Ctrl+`).
    const scratchSheet = page.locator("[data-scratch-sheet]");
    await nativeKey(app, "`", ["control"]);
    await expect(scratchSheet).toBeVisible();
    await expect(scratchSheet.getByRole("heading", { name: "Scratch · repo" })).toBeVisible();
    await expect(scratchSheet.getByText("Observing")).toHaveCount(0);

    const scratchInput = scratchSheet.getByRole("textbox", { name: "Terminal input" });
    await expect(scratchInput).toBeFocused();
    const scratchAddress = await scratchSheet.getAttribute("data-scratch-address");
    expect(scratchAddress).toBeTruthy();
    if (!scratchAddress) throw new Error("Missing scratch terminal address.");

    // Verify immediate input delivery into Scratch and Git root cwd.
    const readScreen = async (address: string) =>
      z
        .object({ text: z.string() })
        .parse((await coreRpc(socket, "terminal.read", { terminal: address, lines: 50 })).result)
        .text;
    await page.keyboard.type("pwd && echo SIGO_DESKTOP_SCRATCH_610");
    await page.keyboard.press("Enter");
    await expect
      .poll(() => readScreen(scratchAddress), { timeout: 10_000 })
      .toContain("SIGO_DESKTOP_SCRATCH_610");
    const scratchScreen = await readScreen(scratchAddress);
    expect(scratchScreen).toContain(files.repoDir);
    expect(scratchScreen).not.toContain(files.nestedDir);

    // Main layout pane PTY size, SIGWINCH count, PID, and keys must stay completely unchanged.
    const whileOpen = await core.probe();
    expect(whileOpen.grid).toEqual(before.grid);
    expect(whileOpen.winches ?? 0).toBe(beforeWinches);
    expect(whileOpen.pid).toBe(before.pid);
    expect(whileOpen.keys).toBe(before.keys);

    // Toggle Scratch menu item stays enabled while Scratch is focused.
    await expect.poll(readMenuItem).toMatchObject({ enabled: true });

    await page.screenshot({ path: join(evidence, "desktop-scratch-open.png") });

    // Hide Scratch via native Ctrl+` from inside Scratch's terminal input.
    await nativeKey(app, "`", ["control"]);
    await expect(scratchSheet).toBeHidden();
    await expect(mainInput).toBeFocused();

    await page.keyboard.type("B");
    await expect.poll(async () => (await core!.probe()).keys).toContain("4142");
    const afterHide = await core.probe();
    expect(afterHide.grid).toEqual(before.grid);
    expect(afterHide.winches ?? 0).toBe(beforeWinches);
    expect(afterHide.pid).toBe(before.pid);

    await page.screenshot({ path: join(evidence, "desktop-scratch-closed.png") });

    // Clicking the Electron menu item toggles the same Scratch terminal cleanly.
    await app.evaluate(({ Menu }) => {
      Reflect.set(
        globalThis,
        "beforeOpenScratchMenuItem",
        Menu.getApplicationMenu()?.getMenuItemById("toggle-scratch"),
      );
      const item = Menu.getApplicationMenu()?.getMenuItemById("toggle-scratch");
      if (!item?.enabled) throw new Error("Toggle Scratch menu item must be enabled.");
      item.click();
    });
    await expect(scratchSheet).toBeVisible();
    await expect(scratchSheet).toHaveAttribute("data-scratch-address", scratchAddress);
    await expect(scratchInput).toBeFocused();
    await expect
      .poll(() =>
        app!.evaluate(({ Menu }) => {
          const item = Menu.getApplicationMenu()?.getMenuItemById("toggle-scratch");
          return (
            Boolean(item?.enabled) && item !== Reflect.get(globalThis, "beforeOpenScratchMenuItem")
          );
        }),
      )
      .toBe(true);

    await app.evaluate(({ Menu }) => {
      const item = Menu.getApplicationMenu()?.getMenuItemById("toggle-scratch");
      if (!item?.enabled) throw new Error("Toggle Scratch menu item must stay enabled.");
      item.click();
    });
    await expect(scratchSheet).toBeHidden();

    const afterMenuToggle = await core.probe();
    expect(afterMenuToggle.grid).toEqual(before.grid);
    expect(afterMenuToggle.winches ?? 0).toBe(beforeWinches);
    expect(afterMenuToggle.pid).toBe(before.pid);

    const beforeInputEvents = await app.evaluate(() =>
      Reflect.get(globalThis, "scratchNativeBackquoteEvents"),
    );
    expect(beforeInputEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "keyDown", control: true }),
        expect.objectContaining({ type: "keyUp", control: true }),
      ]),
    );

    const versions = await app.evaluate(() => process.versions);
    writeFileSync(
      join(evidence, "desktop-scratch-probe.json"),
      JSON.stringify(
        {
          versions,
          menuItem,
          beforeInputEvents,
          scratchAddress,
          probe: { before, whileOpen, afterHide, afterMenuToggle },
        },
        null,
        2,
      ),
    );
  } finally {
    await cleanUp(
      () => app?.close(),
      () => core?.stop(),
      () => files.cleanup(),
      () => rmSync(temp, { recursive: true, force: true }),
    );
  }
});

test("Desktop Keyboard Settings can rebind Toggle Scratch with immediate effect @desktop", async () => {
  test.skip(
    !process.env.SIGO_TEST_HC || process.env.SIGO_TEST_DESKTOP !== "1",
    "Requires an Electron GUI session and isolated hc.",
  );
  const temp = mkdtempSync("/tmp/sk-scratch-rebind-");
  const root = join(temp, "core");
  const socket = join(root, "herdr-core", "default.sock");
  const apple = process.platform === "darwin";
  const defaultHint = apple ? "⌃`" : "Ctrl+`";
  const reboundHint = apple ? "⌃⇧Y" : "Ctrl+Shift+Y";
  const evidence = evidenceDir("SIGO-610");
  const files = createFilesRepoFixture();
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    core = await startCore(root, "scratch-rebind-probe", socket, { probeCwd: files.nestedDir });
    expect(
      (
        await layoutRpc(socket, "doc.set", {
          version: 0,
          value: {
            spaces: [
              {
                id: "scratch-rebind-space",
                name: "Scratch Rebind",
                folder: files.nestedDir,
                tabs: [
                  {
                    id: "scratch-rebind-tab",
                    name: "Main",
                    root: { id: "main-pane", type: "block", content: { terminal: "t7" } },
                  },
                ],
              },
            ],
          },
        })
      ).result,
    ).toEqual({ version: 1 });

    app = await launchDesktop(root, undefined, { env: { HC_SOCKET: socket } });
    const page = await app.firstWindow();
    const mainPane = page.locator('[data-layout-pane="main-pane"]');
    const mainInput = mainPane.getByRole("textbox", { name: "Terminal input" });
    await expect(mainPane).toBeVisible();
    await expect.poll(async () => (await core!.probe()).grid[0]).toBeGreaterThan(80);

    // Open Keyboard shortcuts settings via Command palette.
    await page.getByRole("button", { name: "Jump to terminal or Space" }).click();
    await page
      .getByRole("dialog", { name: "Command palette" })
      .getByRole("button", { name: "Keyboard shortcuts" })
      .click();

    const settings = page.getByRole("dialog", { name: "Settings" });
    await expect(settings).toBeVisible();
    const search = settings.getByRole("searchbox", { name: "Search actions, keys or scope" });
    await search.fill("Toggle Scratch");

    const row = settings.getByRole("listitem").filter({ hasText: "Toggle Scratch" });
    await expect(row).toBeVisible();
    await expect(row).toContainText(defaultHint);

    await row.getByRole("button", { name: "Edit the Toggle Scratch shortcut" }).click();
    const editor = row.getByRole("region", { name: "Edit the Toggle Scratch shortcut" });
    await expect(editor).toBeVisible();
    await editor.getByLabel("Scope").selectOption("terminal");

    const capture = editor.getByRole("button", { name: "Record combination" });
    await capture.press("Enter");
    await expect(capture).toHaveAttribute("aria-pressed", "true");
    await nativeKey(app, "Y", ["control", "shift"]);
    await expect(editor.getByRole("status")).toContainText(reboundHint);
    await page.screenshot({ path: join(evidence, "desktop-scratch-rebind.png") });

    await editor.getByRole("button", { name: "Save binding" }).press("Enter");
    await expect(editor).toBeHidden();
    await expect(row).toContainText(reboundHint);

    // Close settings and focus the main terminal pane.
    await settings.getByRole("button", { name: "Close settings" }).click();
    await expect(settings).toBeHidden();
    await mainPane.click();
    await expect(mainInput).toBeFocused();

    // Electron menu label updates immediately to the new binding.
    await expect
      .poll(() =>
        app!.evaluate(
          ({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById("toggle-scratch")?.label,
        ),
      )
      .toBe(`Toggle Scratch  ${reboundHint}`);

    const before = await core.probe();
    const beforeWinches = before.winches ?? 0;
    const scratchSheet = page.locator("[data-scratch-sheet]");

    // Old default (Ctrl+`) no longer toggles Scratch.
    await nativeKey(app, "`", ["control"]);
    await expect(scratchSheet).toHaveCount(0);

    // Rebound shortcut (Ctrl+Shift+Y) immediately opens Scratch without resizing the main pane.
    await nativeKey(app, "Y", ["control", "shift"]);
    await expect(scratchSheet).toBeVisible();
    const scratchInput = scratchSheet.getByRole("textbox", { name: "Terminal input" });
    await expect(scratchInput).toBeFocused();

    const whileOpen = await core.probe();
    expect(whileOpen.grid).toEqual(before.grid);
    expect(whileOpen.winches ?? 0).toBe(beforeWinches);

    // Rebound shortcut immediately hides Scratch from inside Scratch's terminal input.
    await nativeKey(app, "Y", ["control", "shift"]);
    await expect(scratchSheet).toBeHidden();
    await expect(mainInput).toBeFocused();

    const afterHide = await core.probe();
    expect(afterHide.grid).toEqual(before.grid);
    expect(afterHide.winches ?? 0).toBe(beforeWinches);
  } finally {
    await cleanUp(
      () => app?.close(),
      () => core?.stop(),
      () => files.cleanup(),
      () => rmSync(temp, { recursive: true, force: true }),
    );
  }
});
