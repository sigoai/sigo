import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

import { samplePng } from "./clipboard-image-fixture.ts";
import { cleanUp, evidenceDir, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { openRecordsChannel, referenceFor } from "./records-channel.ts";

const terminalScreen = (pane: Locator) => pane.getByRole("region", { name: "Terminal screen" });
const dropOverlay = (pane: Locator) => pane.getByRole("region", { name: "Release to send file" });
const envFlag = process.env.SIGO_CAPTURE_DESIGN_REVIEW === "1";
test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: "dark" });

async function withDropProbe(
  page: Page,
  verify: (
    pane: Locator,
    probe: Awaited<ReturnType<typeof startCore>>["probe"],
    local: LocalEnvironment,
  ) => Promise<void>,
  mode?: "bracketed-paste",
  clipboardPaths?: readonly string[],
) {
  const root = mkdtempSync("/tmp/sigo-drop-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: Awaited<ReturnType<typeof startLocalEnvironment>> | undefined;
  try {
    core = await startCore(join(root, "core"), "drop-probe", undefined, mode ? { mode } : {});
    await seedSinglePaneSpace(core.socketPath);
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    await page.addInitScript((paths) => {
      Reflect.set(window, "desktopWorkbench", {
        service: null,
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
        shortcuts: { sync: async () => {}, onCommand: () => () => {} },
        account: async () => ({ kind: "signed_out" }),
        environments: async () => undefined,
        onHostDaemonChange: () => () => {},
        onAccountChange: () => () => {},
        getPathForFile: (file: File) => (file.name === "synthetic.log" ? "" : file.name),
        files: {
          stageScreenshot(file: File, _target: unknown, request: string) {
            if (file.name !== "/temporary/held-screenshot.png") return undefined;
            return new Promise<string>((resolve) => {
              Reflect.set(window, "releaseScreenshotDrop", () => resolve("/landed/Screenshot.png"));
              Reflect.set(window, "pendingScreenshotDrop", request);
            });
          },
          cancelScreenshot(request: string) {
            Reflect.set(window, "canceledScreenshotDrop", request);
          },
        },
        ...(paths && { clipboard: { read: async () => ({ kind: "files", paths }) } }),
      });
    }, clipboardPaths);
    await local.signIn(page);
    await page.goto(local.href);
    await page.getByRole("link", { name: "drop-probe", exact: true }).click();
    const pane = page.locator('[data-layout-pane="probe-pane"]');
    await expect(terminalScreen(pane)).toBeVisible();
    await expect(terminalScreen(pane).getByRole("listitem").first()).toContainText("KEYS[");
    await verify(pane, core.probe, local);
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
}

async function dispatchDrop(
  pane: Locator,
  phase: "hover" | "drop" | "leave",
  paths: readonly string[],
) {
  await pane.evaluate(
    (target, { phase, paths }) => {
      const dataTransfer = new DataTransfer();
      for (const path of paths) dataTransfer.items.add(new File([], path));
      for (const type of phase === "hover"
        ? ["dragenter", "dragover"]
        : [phase === "leave" ? "dragleave" : "drop"]) {
        target.dispatchEvent(
          new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }),
        );
      }
    },
    { phase, paths },
  );
}

test("drops a Desktop file into the local terminal as an absolute path without Enter", async ({
  page,
}) => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated real core and PTY probe");
  await withDropProbe(page, async (pane, probe) => {
    const paths = ["/Users/example/report.txt"];
    const tab = page.getByRole("tab", { name: "探针标签" });
    await tab.focus();
    await expect(pane.getByRole("textbox", { name: "Terminal input" })).not.toBeFocused();
    await dispatchDrop(tab, "drop", paths);
    await dispatchDrop(terminalScreen(pane), "hover", paths);
    const overlay = dropOverlay(pane);
    await expect(overlay).toContainText("Insert path into drop-probe");
    await expect(overlay).toContainText("Won't press Enter");
    if (envFlag)
      await page.screenshot({ path: join(evidenceDir("SIGO-600"), "local-drop.dark.png") });
    await dispatchDrop(terminalScreen(pane), "drop", paths);
    await expect(overlay).toBeHidden();
    await expect
      .poll(async () => (await probe()).keys)
      .toBe(Buffer.from("/Users/example/report.txt ").toString("hex"));
    await expect(pane.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
    if (envFlag)
      writeFileSync(
        join(evidenceDir("SIGO-600"), "single-file-pty.json"),
        JSON.stringify(await probe(), null, 2),
      );
  });
});

test("drops multiple Desktop paths with shell quoting and bracketed paste", async ({ page }) => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated real core and PTY probe");
  await withDropProbe(
    page,
    async (pane, probe) => {
      const paths = [
        "/Users/example/a+_=-:@%~,.txt",
        "/Users/example/终 端's.txt",
        "/Users/example/A folder",
      ];
      await dispatchDrop(terminalScreen(pane), "hover", paths);
      await expect(dropOverlay(pane)).toBeVisible();
      await dispatchDrop(terminalScreen(pane), "drop", paths);
      const expected =
        "\x1b[200~/Users/example/a+_=-:@%~,.txt '/Users/example/终 端'\\''s.txt' '/Users/example/A folder' \x1b[201~";
      await expect
        .poll(async () => (await probe()).keys)
        .toBe(Buffer.from(expected).toString("hex"));
      if (envFlag)
        writeFileSync(
          join(evidenceDir("SIGO-600"), "multiple-files-pty.json"),
          JSON.stringify(await probe(), null, 2),
        );
    },
    "bracketed-paste",
  );
});

test("pastes Finder files as the same guarded paths as Desktop drops", async ({ page }) => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated real core and PTY probe");
  const paths = ["/Users/example/report.txt", "/Users/example/终 端's.txt"];
  await withDropProbe(
    page,
    async (pane, probe) => {
      await dispatchDrop(terminalScreen(pane), "drop", paths);
      const expected = Buffer.from(
        "\x1b[200~/Users/example/report.txt '/Users/example/终 端'\\''s.txt' \x1b[201~",
      ).toString("hex");
      await expect.poll(async () => (await probe()).keys).toBe(expected);
      const input = pane.getByRole("textbox", { name: "Terminal input" });
      await expect(input).toBeFocused();
      await input.press("Meta+v");
      await expect.poll(async () => (await probe()).keys).toBe(expected.repeat(2));
    },
    "bracketed-paste",
    paths,
  );
});

test("rejects the whole Desktop drop when any path contains a control character", async ({
  page,
}) => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated real core and PTY probe");
  await withDropProbe(page, async (pane, probe) => {
    const paths = ["/Users/example/valid.txt", "/Users/example/bad\nname"];
    await dispatchDrop(terminalScreen(pane), "hover", paths);
    await expect(dropOverlay(pane)).toBeVisible();
    await dispatchDrop(terminalScreen(pane), "drop", paths);
    await expect(page.getByText("File drop unavailable", { exact: true })).toBeVisible();
    await expect(dropOverlay(pane)).toBeHidden();
    await terminalScreen(pane).click();
    await pane.getByRole("textbox", { name: "Terminal input" }).press("x");
    await expect.poll(async () => (await probe()).keys).toBe("78");
  });
});

test("rejects a Desktop path batch whose UTF-8 exceeds one record with brackets", async ({
  page,
}) => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated real core and PTY probe");
  await withDropProbe(
    page,
    async (pane, probe) => {
      // The quoted payload fits in 64 KiB alone, but the terminal's DEC 2004 envelope pushes it over.
      const path = `/example/${"终".repeat(21_840)}`;
      const bytes = Buffer.byteLength(`'${path}' `);
      expect(bytes).toBeLessThan(64 * 1024);
      expect(bytes + Buffer.byteLength("\x1b[200~\x1b[201~")).toBeGreaterThan(64 * 1024);
      await dispatchDrop(terminalScreen(pane), "drop", [path]);
      await expect(page.getByText("File drop unavailable", { exact: true })).toBeVisible();
      await pane.getByRole("textbox", { name: "Terminal input" }).press("x");
      await expect.poll(probe).toMatchObject({ keys: "78" });
    },
    "bracketed-paste",
  );
});

test("does not insert a staged Desktop screenshot after focus leaves the drop pane and returns", async ({
  page,
}) => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated real core and PTY probe");
  await withDropProbe(page, async (pane, probe) => {
    const input = pane.getByRole("textbox", { name: "Terminal input" });
    const tab = page.getByRole("tab", { name: "探针标签" });
    await tab.focus();
    await dispatchDrop(terminalScreen(pane), "drop", ["/temporary/held-screenshot.png"]);
    await expect
      .poll(() => page.evaluate(() => typeof Reflect.get(window, "releaseScreenshotDrop")))
      .toBe("function");
    await expect(input).toBeFocused();
    await tab.focus();
    await expect(tab).toBeFocused();
    await input.focus();
    await page.evaluate(async () => {
      Reflect.get(window, "releaseScreenshotDrop")();
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    await input.press("x");
    await expect.poll(probe).toMatchObject({ keys: "78" });
  });
});

test("cancels a staged Desktop screenshot and names the device that took control", async ({
  page,
}) => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated real core and PTY probe");
  await withDropProbe(page, async (pane, probe, local) => {
    await dispatchDrop(terminalScreen(pane), "drop", ["/temporary/held-screenshot.png"]);
    await expect
      .poll(() => page.evaluate(() => typeof Reflect.get(window, "releaseScreenshotDrop")))
      .toBe("function");
    // Use a separate Local owner session without changing the browser's focus.
    const owner = await local.owner();
    const other = await openRecordsChannel(local.origin, owner.cookie);
    try {
      const reference = await referenceFor(page, "t7");
      other.send(
        { kind: "mount", mountId: 1, reference, visible: true },
        { kind: "take", mountId: 1, takeId: 1, cols: 80, rows: 24 },
      );
      const control = await other.control(1, 1);
      expect(control.take).toBe("taken");
      await expect(
        page.getByText("This computer just took control of drop-probe. Nothing was sent."),
      ).toBeVisible();
      await expect
        .poll(() =>
          page.evaluate(() => {
            const request = Reflect.get(window, "pendingScreenshotDrop");
            return (
              typeof request === "string" &&
              request === Reflect.get(window, "canceledScreenshotDrop")
            );
          }),
        )
        .toBe(true);
      await page.evaluate(async () => {
        Reflect.get(window, "releaseScreenshotDrop")();
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      });
      other.send({
        kind: "input",
        mountId: 1,
        epoch: control.epoch,
        seq: 1,
        data: Buffer.from("x"),
      });
      await expect.poll(probe).toMatchObject({ keys: "78" });
    } finally {
      other.close();
    }
  });
});

test("uploads a readable Desktop file that has no native path", async ({ page }) => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated real core and PTY probe");
  await withDropProbe(page, async (pane, probe) => {
    await dispatchDrop(terminalScreen(pane), "drop", ["synthetic.log"]);
    await expect(pane.getByText("Path inserted", { exact: true })).toBeVisible();
    const { keys } = await probe();
    expect(Buffer.from(keys, "hex").toString()).toMatch(/\/files\/t7\/synthetic\.log'? $/u);
  });
});

test("blocks Desktop file drops while Observing and after a takeover during the drag", async ({
  page,
  browser,
}) => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated real core and PTY probe");
  await withDropProbe(page, async (pane, probe, local) => {
    const paths = ["/Users/example/report.txt"];
    await dispatchDrop(terminalScreen(pane), "hover", paths);
    await expect(dropOverlay(pane)).toContainText("Insert path into drop-probe");
    const other = await browser.newPage({ viewport: { width: 640, height: 720 } });
    try {
      await local.signIn(other);
      await other.goto(local.href);
      await other.getByRole("link", { name: "drop-probe", exact: true }).click();
      await expect(pane.locator('[data-slot="pane-other-input"]')).toContainText("just typed");
      await dispatchDrop(terminalScreen(pane), "drop", paths);
      await expect(page.getByText(/just took control.*Nothing was sent\./)).toBeVisible();
      await dispatchDrop(terminalScreen(pane), "hover", paths);
      await expect(dropOverlay(pane)).toContainText("Take control to insert");
      if (envFlag)
        await page.screenshot({ path: join(evidenceDir("SIGO-600"), "observing-drop.dark.png") });
      await dispatchDrop(terminalScreen(pane), "drop", paths);
      await expect(dropOverlay(pane)).toBeHidden();
      await other.getByRole("textbox", { name: "Terminal input" }).press("x");
      await expect.poll(async () => (await probe()).keys).toBe("78");
    } finally {
      await other.close();
    }
  });
});

test("stages a dropped macOS temporary screenshot in the terminal's core files @desktop", async () => {
  test.skip(
    process.platform !== "darwin" ||
      process.env.SIGO_TEST_DESKTOP !== "1" ||
      !process.env.SIGO_TEST_HC,
    "Requires an Electron window on macOS and an isolated real core",
  );
  test.setTimeout(45_000);
  const root = realpathSync(mkdtempSync("/tmp/sigo-shot-"));
  const source = join(root, "TemporaryItems", "NSIRD_sigo_test", "Screenshot.png");
  const invalid = join(dirname(source), "Invalid.png");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    mkdirSync(dirname(source), { recursive: true });
    writeFileSync(source, samplePng);
    writeFileSync(invalid, "This is not a PNG.");
    core = await startCore(join(root, "core"), "screenshot-drop-probe", undefined, {
      mode: "bracketed-paste",
    });
    await seedSinglePaneSpace(core.socketPath);
    app = await launchDesktop(root, undefined, {
      env: { HC_SOCKET: core.socketPath, TMPDIR: root },
    });
    const page = await app.firstWindow();
    const terminal = terminalScreen(page.locator('[data-layout-pane="probe-pane"]'));
    await page.getByRole("link", { name: "screenshot-drop-probe", exact: true }).click();
    await expect(terminal.getByRole("listitem").first()).toContainText("KEYS[");
    const box = await terminal.boundingBox();
    if (!box) throw new Error("Terminal has no viewport.");
    const desktop = app;
    const dropNative = (path: string) =>
      desktop.evaluate(
        async ({ BrowserWindow }, params) => {
          const window = BrowserWindow.getAllWindows()[0];
          if (!window) throw new Error("No Desktop window.");
          const protocol = window.webContents.debugger;
          if (!protocol.isAttached()) protocol.attach();
          try {
            for (const type of ["dragEnter", "dragOver", "drop"]) {
              await protocol.sendCommand("Input.dispatchDragEvent", { type, ...params });
            }
          } finally {
            protocol.detach();
          }
        },
        {
          x: box.x + box.width / 2,
          y: box.y + box.height / 2,
          data: { files: [path], items: [], dragOperationsMask: 1 },
        },
      );
    const paste = async () => Buffer.from((await core?.probe())?.keys ?? "", "hex").toString();
    await dropNative(invalid);
    await expect(page.getByText("File drop unavailable", { exact: true })).toBeVisible();
    expect(await paste()).toBe("");
    await dropNative(source);
    const opening = "\x1b[200~";
    const closing = " \x1b[201~";
    await expect.poll(async () => (await paste()).endsWith(closing)).toBe(true);
    const text = await paste();
    expect(text.startsWith(opening)).toBe(true);
    const path = text.slice(opening.length, -closing.length);
    expect(path).toMatch(/\/files\/[^ ]*Screenshot\.png$/u);
    expect(path).toContain(join(root, "core"));
    expect(readFileSync(path)).toEqual(samplePng);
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
});
