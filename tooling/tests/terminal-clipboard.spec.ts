import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import { expect, test, type Page } from "@playwright/test";

import { multiChunkPng, pastedPath, pasteImage, samplePng } from "./clipboard-image-fixture.ts";
import { pauseCoreChunk } from "./clipboard-machine-fixture.ts";
import {
  captureScreen,
  cleanUp,
  coreRpc,
  evidenceDir,
  readProbe,
  seedSinglePaneSpace,
  startCore,
} from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { nativeKey, type Modifier } from "./desktop-keyboard.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { calibratedExitKey } from "./terminal-keyboard-fixture.ts";

const hc = process.env.SIGO_TEST_HC;

async function withClipboardProbe(
  page: Page,
  verify: (
    local: LocalEnvironment,
    probe: Awaited<ReturnType<typeof startCore>>["probe"],
    core: Awaited<ReturnType<typeof startCore>>,
  ) => Promise<void>,
  {
    extraTerminals = [],
    pauseFirstChunk,
    keepRecoveryProbe = false,
  }: { extraTerminals?: string[]; pauseFirstChunk?: () => void; keepRecoveryProbe?: boolean } = {},
) {
  const root = mkdtempSync("/tmp/sigo-clipboard-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  let proxy: Awaited<ReturnType<typeof pauseCoreChunk>> | undefined;
  try {
    core = await startCore(join(root, "core 终端"), "clipboard-probe", undefined, {
      mode: "bracketed-paste",
      extraTerminals,
      keepRecoveryProbe,
    });
    await seedSinglePaneSpace(core.socketPath);
    if (pauseFirstChunk)
      proxy = await pauseCoreChunk(join(root, "forward.sock"), core.socketPath, pauseFirstChunk);
    local = await startLocalEnvironment({ root, coreSocket: proxy?.socket ?? core.socketPath });
    await local.signIn(page);
    await verify(local, core.probe, core);
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => proxy?.stop(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
}

/**
 * Open the probe terminal and take it over. Given the probe, also wait for the PTY's first resize to this page's size: the probe redraws
 * its screen on SIGWINCH, which clears a selection made before it, and its grid is the one cells are measured against (SIGO-305 shape).
 */
async function enterClipboardProbe(
  page: Page,
  local: LocalEnvironment,
  probe?: Awaited<ReturnType<typeof startCore>>["probe"],
) {
  let initial: [number, number] | undefined;
  if (probe) {
    await expect
      .poll(() =>
        probe().then(
          () => true,
          () => false,
        ),
      )
      .toBe(true);
    initial = (await probe()).grid;
  }
  await page.goto(local.href);
  await page.getByRole("link", { name: "clipboard-probe", exact: true }).click();
  const output = page.getByRole("region", { name: "Terminal screen" }).first();
  await expect(output).toBeVisible();
  // Focus terminal input by clicking the viewport instead of pressing Enter on the region: if
  // focus is already inside the nested input, Enter leaks 0x0d straight into the PTY.
  await output.click();
  const input = page.getByRole("textbox", { name: "Terminal input" });
  await expect(input).toBeFocused();
  if (probe) {
    await expect.poll(async () => (await probe()).grid).not.toEqual(initial);
    const { grid } = await probe();
    await expect(page.getByLabel(`${grid[0]} columns, ${grid[1]} rows`)).toBeVisible();
    const lines = output.getByRole("list", { name: "Terminal output" }).getByRole("listitem");
    // Wait until TerminalView.resize(cols, rows) has already fired (which calls pointer.reset()
    // and resizes the accessible row list to grid[1]) before drag-selecting row 0.
    await expect(lines).toHaveCount(grid[1]);
    await expect(lines.first()).toContainText("KEYS[");
  }
  return { output, input };
}

test("合成粘贴经真实 PTY 只发一份纯文本，剔除伪造的结束标记", async ({ page }) => {
  test.skip(!hc, "需要隔离的真实 hc");
  await withClipboardProbe(page, async (local, probe) => {
    const { input, output } = await enterClipboardProbe(page, local);
    const before = await probe();
    await input.evaluate((element) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", "一\x1b[20\x1b[201~1~次");
      clipboardData.setData("text/html", "<b>另一份内容</b>");
      element.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    });
    // Send one more key across the same Host channel to prove the preceding paste did not send an extra V or duplicate submission.
    await input.press("x");
    const expected = Buffer.from("\x1b[200~一次\x1b[201~x").toString("hex");
    await expect.poll(probe).toMatchObject({ pid: before.pid, keys: before.keys + expected });
    await input.press(calibratedExitKey);
    await expect(output).toBeFocused();
  });
});

async function readSelection(input: ReturnType<Page["getByRole"]>) {
  return input.evaluate((element) => {
    const clipboardData = new DataTransfer();
    element.dispatchEvent(new ClipboardEvent("copy", { clipboardData, cancelable: true }));
    return clipboardData.getData("text/plain");
  });
}

async function selectProbeColumns(
  page: Page,
  elements: Awaited<ReturnType<typeof enterClipboardProbe>>,
  probe: Awaited<ReturnType<typeof startCore>>["probe"],
  startCol: number,
) {
  const { grid } = await probe();
  // The shared renderer canvas can span multiple panes. Mouse coordinates use this terminal's surface.
  const surface = elements.output.locator("[data-terminal-view] > div:first-child");
  const box = await surface.boundingBox();
  if (!box) throw new Error("Terminal surface has not finished layout.");
  const col = box.width / grid[0];
  const y = box.y + (0.5 * box.height) / grid[1];
  await page.mouse.click(box.x + 11.5 * col, y);
  await expect.poll(() => readSelection(elements.input)).toBe("");
  await page.mouse.move(box.x + (startCol + 0.2) * col, y);
  await page.mouse.down();
  await page.mouse.move(box.x + 3.8 * col, y, { steps: 4 });
  await page.mouse.up();
}

async function denyClipboardPermissions(page: Page, origin: string) {
  await page.route(
    (url) => url.origin === origin,
    async (route) => {
      if (route.request().resourceType() !== "document") return route.continue();
      const response = await route.fetch();
      await route.fulfill({
        response,
        headers: {
          ...response.headers(),
          "permissions-policy": "clipboard-read=(), clipboard-write=()",
        },
      });
    },
  );
}

async function toggleAutoCopy(page: Page, expected: boolean) {
  await page.getByRole("button", { name: "Jump to terminal or Space" }).click();
  await page
    .getByRole("dialog", { name: "Command palette" })
    .getByRole("button", { name: "Keyboard shortcuts" })
    .click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  const toggle = settings.getByRole("switch", { name: "Copy on select" });
  await toggle.click();
  await expect(toggle).toBeChecked({ checked: expected });
  await settings.getByRole("button", { name: "Close settings" }).click();
  await expect(settings).toBeHidden();
}

test("真实工作台拖选只在打开自动复制时写一次正确的选区", async ({ page }) => {
  test.skip(!hc, "需要隔离的真实 hc");
  await page.addInitScript(() => {
    const writes: string[] = [];
    Reflect.set(window, "sigo233TestClipboardWrites", writes);
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: (value: string) => {
          writes.push(value);
          return Promise.resolve();
        },
      },
    });
  });
  await withClipboardProbe(page, async (local, probe) => {
    const elements = await enterClipboardProbe(page, local, probe);
    const writes = () => page.evaluate(() => Reflect.get(window, "sigo233TestClipboardWrites"));

    await selectProbeColumns(page, elements, probe, 0);
    await expect.poll(() => readSelection(elements.input)).toBe("KEYS");
    expect(await writes()).toEqual([]);

    await toggleAutoCopy(page, true);
    await selectProbeColumns(page, elements, probe, 1);
    await expect.poll(() => readSelection(elements.input)).toBe("EYS");
    await expect.poll(writes).toEqual(["EYS"]);

    await toggleAutoCopy(page, false);
    await selectProbeColumns(page, elements, probe, 2);
    await expect.poll(() => readSelection(elements.input)).toBe("YS");
    expect(await writes()).toEqual(["EYS"]);
    expect((await probe()).keys).toBe("");
  });
});

test("silently ignores denied clipboard writes on copy-on-select while explicit copy reports failure", async ({
  page,
}) => {
  test.skip(!hc, "Requires an isolated real hc");
  test.skip(
    test.info().project.use.browserName !== "chromium",
    "Uses Chromium Permissions Policy to deny clipboard writes.",
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await withClipboardProbe(page, async (local, probe) => {
    await denyClipboardPermissions(page, local.origin);
    const elements = await enterClipboardProbe(page, local, probe);
    await toggleAutoCopy(page, true);

    await selectProbeColumns(page, elements, probe, 0);
    await expect.poll(() => readSelection(elements.input)).toBe("KEYS");
    // Confirm the browser actually denies clipboard writes and let pending clipboard rejections settle before asserting silence.
    expect(
      await page.evaluate(async () => {
        try {
          await navigator.clipboard.writeText("probe");
          return "allowed";
        } catch {
          return "denied";
        }
      }),
    ).toBe("denied");
    const copyAlert = page.getByRole("alert").filter({ hasText: "Could not copy" });
    await expect(copyAlert).toHaveCount(0);

    await page.getByRole("button", { name: "Jump to terminal or Space" }).click();
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await palette.getByRole("option", { name: /^Copy/ }).click();
    await expect(copyAlert).toContainText("Try the terminal context menu to copy");
  });
});

test("浏览器拒绝主动读取剪贴板时提示系统粘贴入口", async ({ page }) => {
  test.skip(!hc, "需要隔离的真实 hc");
  test.skip(
    test.info().project.use.browserName !== "chromium",
    "此用例在 Chromium 用 Permissions Policy 拒绝读写。",
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await withClipboardProbe(page, async (local, probe) => {
    await denyClipboardPermissions(page, local.origin);
    await enterClipboardProbe(page, local);
    const before = await probe();
    await page.getByRole("button", { name: "Jump to terminal or Space" }).click();
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await palette.getByRole("option", { name: /^Paste/ }).click();
    const message = page.getByRole("alert").filter({ hasText: "Could not paste" });
    await expect(message).toContainText("Try the terminal context menu to paste");
    await expect(message).toContainText("use the system paste shortcut");
    expect((await probe()).keys).toBe(before.keys);

    await page.screenshot({ path: join(evidenceDir("SIGO-267"), "clipboard-read-denied.png") });
  });
});

test("选中即复制设置可访问且刷新保留", async ({ page }) => {
  test.skip(!hc, "需要隔离的真实 hc");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
  await withClipboardProbe(page, async (local) => {
    const { input } = await enterClipboardProbe(page, local);
    const root = evidenceDir("SIGO-233");
    const url = new URL(page.url());
    url.searchParams.set("settings", "keyboard");
    await page.goto(url.href);
    const dialog = page.getByRole("dialog", { name: "Settings" });
    const toggle = dialog.getByRole("switch", { name: "Copy on select" });
    await expect(toggle).not.toBeChecked();
    await toggle.press("Space");
    await expect(toggle).toBeChecked();
    await page.reload();
    await expect(toggle).toBeChecked();
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await expect
        .poll(() => page.locator("html").evaluate((element) => element.classList.contains("dark")))
        .toBe(colorScheme === "dark");
      // Buttons use `transition-all`: the theme switch and the palette button leaving its disabled 50% opacity both fade colors,
      // and axe reading a half-faded color reports false contrast failures. Audit the settled dialog.
      await expect(dialog.getByRole("button", { name: "Open command palette" })).toBeEnabled();
      await dialog.evaluate((element) =>
        Promise.all(
          element
            .getAnimations({ subtree: true })
            .filter((animation) => animation instanceof CSSTransition)
            // A transition cancelled by a newer one rejects `finished`; the newer one is in this list too.
            .map((animation) => animation.finished.catch(() => undefined)),
        ),
      );
      await dialog.evaluate(async (element) => {
        const { axe } = window as typeof window & {
          axe: { run(context: Element, options: unknown): Promise<{ violations: unknown[] }> };
        };
        const { violations } = await axe.run(element, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
        });
        if (violations.length) throw new Error(JSON.stringify(violations));
      });
      await page.screenshot({ path: join(root, `clipboard-settings-${colorScheme}.png`) });
    }
    await toggle.press("Escape");
    await expect(input).toBeAttached();
  });
});

async function withNativeClipboardProbe(
  verify: (
    app: Awaited<ReturnType<typeof launchDesktop>>,
    page: Page,
    probe: Awaited<ReturnType<typeof startCore>>["probe"],
    core: Awaited<ReturnType<typeof startCore>>,
    root: string,
  ) => Promise<void>,
  mode: "bracketed-paste" | "keyboard-events" = "bracketed-paste",
) {
  const root = mkdtempSync("/tmp/sigo-native-clipboard-");
  const coreRoot = join(root, "core 终端");
  const socket = join(coreRoot, "herdr-core", "default.sock");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    core = await startCore(coreRoot, "native-clipboard-probe", socket, { mode });
    app = await launchDesktop(coreRoot, undefined, { env: { HC_SOCKET: socket } });
    const page = await app.firstWindow();
    await page.getByRole("link", { name: "native-clipboard-probe", exact: true }).click();
    const output = page.getByRole("region", { name: "Terminal screen" }).first();
    await output.focus();
    await nativeKey(app, "Enter");
    await expect(output).toHaveAttribute("data-terminal-input-active", "true");
    await expect
      .poll(() =>
        app?.evaluate(({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById("paste")?.enabled),
      )
      .toBe(true);
    await verify(app, page, core.probe, core, root);
  } finally {
    await cleanUp(
      async () => {
        const desktop = app;
        if (!desktop) return;
        await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
        await expect.poll(() => desktop.windows().length).toBe(0);
        await desktop.close();
      },
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
}

async function focusNativeClipboardWindow(app: Awaited<ReturnType<typeof launchDesktop>>) {
  await expect
    .poll(() =>
      app.evaluate(({ app: electron, BrowserWindow }) => {
        const view = BrowserWindow.getAllWindows()[0];
        if (!view) throw new Error("缺少剪贴板测试窗口。");
        if (!view.isFocused()) {
          view.show();
          if (process.platform === "darwin") electron.focus({ steal: true });
          view.focus();
          view.webContents.focus();
        }
        return view.isFocused();
      }),
    )
    .toBe(true);
}

async function chooseNativePaste(app: Awaited<ReturnType<typeof launchDesktop>>) {
  await focusNativeClipboardWindow(app);
  // The menu dispatches based on native focus in the main process; both DOM focus and menu enabled snapshots may become ready before it.
  await app.evaluate(({ BrowserWindow, Menu }) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById("paste");
    if (!BrowserWindow.getAllWindows()[0]?.isFocused() || !item?.enabled)
      throw new Error("工作台原生窗口未聚焦或终端粘贴菜单不可用。");
    item.click();
  });
}

for (const mode of ["keyboard-events", "bracketed-paste"] as const) {
  test(`macOS Command+C prioritizes local selection and respects ${mode} input @desktop`, async () => {
    test.skip(
      !hc || process.env.SIGO_TEST_DESKTOP !== "1" || process.platform !== "darwin",
      "Requires macOS Electron and an isolated real core.",
    );
    await withNativeClipboardProbe(async (app, page, probe) => {
      await app.evaluate(({ clipboard }) => {
        const writes: string[] = [];
        Reflect.set(globalThis, "terminalCopyWrites", writes);
        Object.defineProperty(clipboard, "writeText", {
          value: (text: string) => writes.push(text),
        });
      });
      const output = page.getByRole("region", { name: "Terminal screen" }).first();
      const elements = { output, input: output.getByRole("textbox", { name: "Terminal input" }) };
      const enhanced = mode === "keyboard-events";
      const witness = Buffer.from(enhanced ? "\x1b[120u\x1b[120;1:3u" : "x").toString("hex");
      const forwarded = Buffer.from(enhanced ? "\x1b[99;9u\x1b[99;9:3u" : "").toString("hex");
      const before = await probe();
      await nativeKey(app, "X");
      const ready = before.keys + witness;
      await expect.poll(probe).toMatchObject({ pid: before.pid, keys: ready });

      await nativeKey(app, "C", ["meta"], 2);
      await nativeKey(app, "X");
      const afterUnselectedCopy = ready + forwarded + witness;
      await expect.poll(probe).toMatchObject({ pid: before.pid, keys: afterUnselectedCopy });

      await selectProbeColumns(page, elements, probe, 0);
      await expect.poll(() => readSelection(elements.input)).toBe("KEYS");
      await expect(elements.input).toBeFocused();
      await nativeKey(app, "C", ["meta"], 2);
      const writes = () => app.evaluate(() => Reflect.get(globalThis, "terminalCopyWrites"));
      await expect.poll(writes).toEqual(["KEYS"]);
      await nativeKey(app, "X");
      await expect
        .poll(probe)
        .toMatchObject({ pid: before.pid, keys: afterUnselectedCopy + witness });
      expect(await writes()).toEqual(["KEYS"]);
    }, mode);
  });
}

test("Desktop Terminal menu pastes from system clipboard once @desktop", async () => {
  test.skip(!hc || process.env.SIGO_TEST_DESKTOP !== "1", "需要 Electron 图形会话和隔离 hc");
  test.skip(
    process.env.SIGO_TEST_SYSTEM_CLIPBOARD !== "1",
    "仅在隔离的系统剪贴板或能全程控制测试设备时显式开启。",
  );
  await withNativeClipboardProbe(async (app, _page, probe) => {
    const text = `sigo-clipboard-${crypto.randomUUID()}`;
    const wroteSample = await app.evaluate(async ({ clipboard }, sample) => {
      if ((await clipboard.read()).some((item) => item.types.length)) return false;
      await clipboard.writeText(sample);
      const formats = (await clipboard.read()).flatMap((item) => item.types).sort();
      Reflect.set(globalThis, "sigo233TestClipboardFormats", JSON.stringify(formats));
      return true;
    }, text);
    test.skip(!wroteSample, "系统剪贴板已有内容，此用例只使用空剪贴板。");

    try {
      const before = await probe();
      await chooseNativePaste(app);
      const expected = Buffer.from(`\x1b[200~${text}\x1b[201~`).toString("hex");
      await expect.poll(probe).toMatchObject({ pid: before.pid, keys: before.keys + expected });
      await nativeKey(app, "X");
      await expect
        .poll(probe)
        .toMatchObject({ pid: before.pid, keys: before.keys + expected + "78" });
      const modifiers: Modifier[] =
        process.platform === "darwin"
          ? ["meta"]
          : process.platform === "win32"
            ? ["control"]
            : ["control", "shift"];
      await nativeKey(app, "V", modifiers);
      await expect.poll(probe).toMatchObject({
        pid: before.pid,
        keys: before.keys + expected + "78" + expected,
      });
      await nativeKey(app, "X");
      await expect.poll(probe).toMatchObject({
        pid: before.pid,
        keys: before.keys + expected + "78" + expected + "78",
      });
    } finally {
      await app.evaluate(async ({ clipboard }, sample) => {
        const writtenFormats: unknown = Reflect.get(globalThis, "sigo233TestClipboardFormats");
        const currentFormats = (await clipboard.read()).flatMap((item) => item.types).sort();
        if (
          JSON.stringify(currentFormats) === writtenFormats &&
          (await clipboard.readText()) === sample
        )
          clipboard.clear();
      }, text);
    }
  });
});

test("Desktop clipboard stub delivers once via native menu and returns rejections over IPC @desktop", async () => {
  test.skip(!hc || process.env.SIGO_TEST_DESKTOP !== "1", "需要 Electron 图形会话和隔离 hc");
  await withNativeClipboardProbe(async (app, page, probe) => {
    // Stub only this Electron main process's native clipboard boundary; the system clipboard is not involved.
    await app.evaluate(({ clipboard }) => {
      Object.defineProperty(clipboard, "read", { value: async () => [] });
      let reads = 0;
      Object.defineProperty(clipboard, "readText", {
        value: async () => {
          reads += 1;
          if (reads === 1) return "";
          if (reads === 2) return "桌面测试";
          throw new Error("剪贴板读取拒绝测试");
        },
      });
      Object.defineProperty(clipboard, "writeText", {
        value: () => Promise.reject(new Error("剪贴板写入拒绝测试")),
      });
    });

    const before = await probe();
    await chooseNativePaste(app);
    await nativeKey(app, "X");
    const typed = before.keys + "78";
    await expect.poll(probe).toMatchObject({ pid: before.pid, keys: typed });
    await expect(page.getByText("Clipboard has no plain text to paste.")).toHaveCount(0);

    await chooseNativePaste(app);
    const pasted = typed + Buffer.from("\x1b[200~桌面测试\x1b[201~").toString("hex");
    await expect.poll(probe).toMatchObject({ pid: before.pid, keys: pasted });
    await nativeKey(app, "X");
    const expected = pasted + "78";
    await expect.poll(probe).toMatchObject({ pid: before.pid, keys: expected });

    await chooseNativePaste(app);
    await expect(page.getByRole("alert").filter({ hasText: "Could not paste" })).toContainText(
      "Try the system Edit menu to paste",
    );
    expect((await probe()).keys).toBe(expected);

    const rejected = await page.evaluate(async () => {
      const workbench: unknown = Reflect.get(window, "desktopWorkbench");
      if (!workbench || typeof workbench !== "object" || !("clipboard" in workbench)) return false;
      const bridge = workbench.clipboard;
      if (!bridge || typeof bridge !== "object" || !("writeText" in bridge)) return false;
      if (typeof bridge.writeText !== "function") return false;
      try {
        await bridge.writeText("写入拒绝测试");
        return false;
      } catch {
        return true;
      }
    });
    expect(rejected).toBe(true);
  });
});

test("本机浏览器原生事件形态使 core 落盘，PTY 仅收到一次图片路径 @image-paste-web", async ({
  page,
}) => {
  test.skip(!hc, "需要隔离的真实 hc");
  await withClipboardProbe(page, async (local, probe, core) => {
    const { input } = await enterClipboardProbe(page, local);
    const before = await probe();
    const image = multiChunkPng();
    await pasteImage(input, image, "");
    await expect.poll(async () => (await probe()).keys.length).toBeGreaterThan(before.keys.length);
    const after = await probe();
    const path = pastedPath(before.keys, after.keys);
    expect(readFileSync(path)).toEqual(image);
    await input.press("x");
    await expect
      .poll(probe)
      .toMatchObject({ pid: before.pid, grid: before.grid, keys: after.keys + "78" });

    expect(
      (await coreRpc(core.socketPath, "terminal.kill", { terminal: "t7" })).error,
    ).toBeUndefined();
    expect(
      (await coreRpc(core.socketPath, "terminal.rm", { terminal: "t7" })).error,
    ).toBeUndefined();
    await expect.poll(() => existsSync(path)).toBe(false);
    writeFileSync(
      join(evidenceDir("SIGO-267"), "web-image-pty.json"),
      JSON.stringify(
        {
          before,
          after,
          landedBytes: image.length,
          removedWithTerminal: true,
        },
        null,
        2,
      ),
    );
  });
});

test("无效图片与过大图片走终端反馈区，纯文本和路径均未投递", async ({ page }) => {
  test.skip(!hc, "需要隔离的真实 hc");
  await page.addInitScript({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
  await withClipboardProbe(page, async (local, probe) => {
    const { input } = await enterClipboardProbe(page, local);
    const before = await probe();
    const alert = page.getByRole("alert").filter({ hasText: "Could not upload image" });
    // Legacy header/footer signature checks would misidentify this 45-byte zero-dimension PNG with no IDAT chunk.
    await pasteImage(
      input,
      Buffer.from(
        `89504e470d0a1a0a0000000d49484452${"00".repeat(17)}0000000049454e44ae426082`,
        "hex",
      ),
    );
    await expect(alert).toContainText("image format is invalid");
    await alert.evaluate(async (element) => {
      const { axe } = window as typeof window & {
        axe: { run(context: Element, options: unknown): Promise<{ violations: unknown[] }> };
      };
      const { violations } = await axe.run(element, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      });
      if (violations.length) throw new Error(JSON.stringify(violations));
    });
    await page.screenshot({ path: join(evidenceDir("SIGO-267"), "web-image-format-error.png") });
    await input.evaluate((element) => {
      const data = new DataTransfer();
      data.items.add(
        new File([new Uint8Array(8 * 1024 * 1024 + 1)], "大图.png", { type: "image/png" }),
      );
      element.dispatchEvent(
        new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }),
      );
    });
    await expect(alert).toContainText("8 MiB or smaller");
    expect((await probe()).keys).toBe(before.keys);
  });
});

function gate<T>() {
  let resolve!: (result: T) => void;
  const promise = new Promise<T>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}

// Local render path (SIGO-288): image is sent over the data channel to Host daemon, which stages it in chunks.
// A forwarder before the isolated core holds the first `terminal.put_chunk` (staging in progress); subsequent input,
// pane switching, or terminal instance replacement must cancel the paste: staged file is cleaned up, path is not
// written to any PTY, and subsequent keys still arrive normally.
for (const action of ["后续输入", "切换窗格", "终端实例替换"]) {
  test(`数据通道图片落盘期间${action}后回收暂存，迟到路径不写入`, async ({ page }) => {
    test.skip(!hc, "需要隔离的真实 hc");
    const screen = await captureScreen(page);
    const held = gate<void>();
    await withClipboardProbe(
      page,
      async (local, probe, core) => {
        const { input, output } = await enterClipboardProbe(page, local);
        // Wait for one keystroke to arrive first: pane publication and take-control are settled (before publication completes, image paste is rejected by rule), then start pasting.
        await input.press("z");
        await expect.poll(async () => (await probe()).keys).toMatch(/7a$/);
        const before = await probe();
        const parts = join(dirname(core.socketPath), "herdr-core", "core 终端", "files", "t7");
        const files = () => (existsSync(parts) ? readdirSync(parts) : []);
        // Pane publication occasionally trails the first keystroke: if so, paste rejects with "terminal state changed" per rule rather than exercising the cancel path, so retry once.
        const changed = page.getByText(
          "Could not paste image. The terminal state changed; please try again.",
        );
        for (let attempt = 0; ; attempt++) {
          await pasteImage(input, multiChunkPng());
          const outcome = await Promise.race([
            held.promise.then(() => "held" as const),
            changed.waitFor().then(() => "changed" as const),
          ]);
          if (outcome === "held") break;
          expect(attempt).toBeLessThan(3);
          // Starting a new paste clears this alert (use-terminal-clipboard), so the next iteration waits for a fresh one.
          await page.waitForTimeout(500);
        }
        await expect.poll(files).toEqual([expect.stringMatching(/^\.hc-put-/)]);
        let replacement;
        if (action === "后续输入") {
          await input.press("x");
          await expect.poll(probe).toMatchObject({ pid: before.pid, keys: before.keys + "78" });
          await expect.poll(() => screen(output.locator("canvas").first())).toContain("78");
        } else if (action === "切换窗格") {
          await page.getByRole("link", { name: "switch-target", exact: true }).click();
          await page.getByRole("link", { name: "clipboard-probe", exact: true }).click();
        } else {
          const keep = await coreRpc(core.socketPath, "terminal.keep", {
            terminal: "t7",
            keep: true,
          });
          expect(keep.error).toBeUndefined();
          if (!before.pid) throw new Error("缺少隔离探针 PID");
          process.kill(before.pid, "SIGKILL");
          await expect
            .poll(async () => {
              const { result } = await coreRpc(core.socketPath, "terminal.get", { terminal: "t7" });
              return result &&
                typeof result === "object" &&
                "pid" in result &&
                result.pid !== before.pid
                ? result.pid
                : null;
            })
            .toEqual(expect.any(Number));
        }
        // After cancellation, Host daemon sends put_abort and core cleans up staging; path is not written, and neither "result unknown"
        // nor "could not finish uploading" (this is a cancel, not an upload failure) is shown.
        await expect.poll(files).toEqual([]);
        await expect(
          page.getByText(
            "Could not confirm whether the image path was delivered. Check the terminal first.",
          ),
        ).toHaveCount(0);
        await expect(
          page.getByText(
            "Could not finish uploading the image. Its path was not written to the terminal.",
          ),
        ).toHaveCount(0);
        if (action !== "终端实例替换") {
          await output.press("Enter");
          await input.press("y");
          const expected = before.keys + (action === "后续输入" ? "7879" : "79");
          await expect.poll(probe).toMatchObject({ pid: before.pid, keys: expected });
        } else {
          const { recoveryMonitor } = core;
          if (!recoveryMonitor) throw new Error("缺少替代实例的专用探针");
          const replacementProbe = () => readProbe(recoveryMonitor);
          // Replacement instance's probe takes a few seconds to start (Python cold start, slower under load). Core reports the new pid
          // before the probe binds its socket, and `expect.poll` does not retry a thrown connect error, so read "not listening yet" as no pid.
          await expect
            .poll(async () => (await replacementProbe().catch(() => undefined))?.pid, {
              timeout: 15_000,
            })
            .toEqual(expect.any(Number));
          expect((await replacementProbe()).pid).not.toBe(before.pid);
          expect((await replacementProbe()).keys).toBe("");
          const newInstance = await replacementProbe();
          const reopened = await enterClipboardProbe(page, local);
          await reopened.input.press("y");
          await expect.poll(replacementProbe).toMatchObject({ pid: newInstance.pid, keys: "79" });
          replacement = { before: newInstance, after: await replacementProbe() };
        }
        writeFileSync(
          join(evidenceDir("SIGO-288"), `local-image-cancel-${action}.json`),
          JSON.stringify(
            {
              before,
              // Original probe has exited after instance replacement; record the replacement instance instead.
              after: replacement ? undefined : await probe(),
              replacement,
              stageFilesAfter: files(),
            },
            null,
            2,
          ),
        );
      },
      {
        extraTerminals: action === "切换窗格" ? ["switch-target"] : [],
        keepRecoveryProbe: action === "终端实例替换",
        pauseFirstChunk: () => held.resolve(),
      },
    );
  });
}

test("Desktop native paste uploads bitmap content and inserts the original path of a copied image file @desktop @image-paste-desktop", async () => {
  test.skip(!hc || process.env.SIGO_TEST_DESKTOP !== "1", "需要 Electron 图形会话和隔离 hc");
  await withNativeClipboardProbe(async (app, page, probe, core, root) => {
    const src = join(root, "复制的 图片.png");
    writeFileSync(src, samplePng);
    await app.evaluate(
      ({ clipboard, ClipboardItem }, { file, bytes }) => {
        const calls = { reads: 0, unexpected: 0 };
        Reflect.set(globalThis, "sigo265ImageClipboardCalls", calls);
        const rejectSystemClipboard = () => {
          calls.unexpected++;
          throw new Error("图片粘贴用例禁止读写系统剪贴板。");
        };
        for (const method of ["readText", "writeText", "clear"])
          Object.defineProperty(clipboard, method, { value: rejectSystemClipboard });
        Object.defineProperty(clipboard, "read", {
          value: async () => {
            calls.reads++;
            const image = { "image/png": new Blob([new Uint8Array(bytes)], { type: "image/png" }) };
            const reference = { "text/uri-list": new Blob([file], { type: "text/uri-list" }) };
            return [
              new ClipboardItem({
                "text/plain": "图片优先",
                ...(calls.reads === 1 ? image : reference),
              }),
            ];
          },
        });
      },
      { file: pathToFileURL(src).href, bytes: [...samplePng] },
    );
    const input = page.getByRole("textbox", { name: "Terminal input" });
    async function waitForPaste(previous: Awaited<ReturnType<typeof probe>>) {
      let reading = previous;
      // PTY may deliver in chunks; wait until new bytes end with the full closing marker before parsing the same reading.
      await expect
        .poll(async () => {
          reading = await probe();
          return reading.keys.slice(previous.keys.length);
        })
        .toMatch(/1b5b3230317e$/u);
      return reading;
    }

    await focusNativeClipboardWindow(app);
    const initial = await probe();
    // Establish the writer grid before checking dimensions across the native paste actions.
    await nativeKey(app, "X");
    await expect.poll(async () => (await probe()).keys).toBe(initial.keys + "78");
    const before = await probe();
    await chooseNativePaste(app);
    const bitmap = await waitForPaste(before);
    const first = pastedPath(before.keys, bitmap.keys);
    expect(readFileSync(first)).toEqual(samplePng);
    await expect(input).toBeFocused();

    // Native keystrokes reach the workbench via Electron; the main process only reads the stub, leaving the system clipboard untouched.
    if (process.platform === "darwin") {
      await focusNativeClipboardWindow(app);
      await nativeKey(app, "V", ["meta"]);
    } else await chooseNativePaste(app);
    const file = await waitForPaste(bitmap);
    const second = Buffer.from(file.keys.slice(bitmap.keys.length), "hex").toString();
    expect(second).toBe(`\x1b[200~'${src}' \x1b[201~`);
    await focusNativeClipboardWindow(app);
    await nativeKey(app, "X");
    await expect
      .poll(probe)
      .toMatchObject({ pid: before.pid, grid: before.grid, keys: file.keys + "78" });
    const calls: unknown = await app.evaluate(() =>
      Reflect.get(globalThis, "sigo265ImageClipboardCalls"),
    );
    expect(calls).toEqual({ reads: 2, unexpected: 0 });
    writeFileSync(
      join(evidenceDir("SIGO-267"), "desktop-image-pty.json"),
      JSON.stringify(
        {
          platform: process.platform,
          coreSocket: core.socketPath,
          electronPid: app.process().pid,
          before,
          bitmap,
          file,
          calls,
          landedBytes: samplePng.length,
          originalFilePath: src,
        },
        null,
        2,
      ),
    );
  });
});
