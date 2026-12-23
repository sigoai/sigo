import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { DEFAULT_GITHUB_USER, fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { desktopLaunchEnvironment } from "../dev/src/desktop-launch.ts";
import { startAccountSite, type AccountSite } from "./account-fixture.ts";
import { layoutRpc, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { signInNativeDesktop } from "./desktop-native-sign-in.ts";
import { NativeTerminalInteractions } from "./desktop-native-terminal-client.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

// Presses real NSEvents and chooses real NSMenu items, then reads `WKWebView.pageZoom` and the page's
// own width. `shortcuts.dispatchKey` skips AppKit's first responder and the NSH key monitor (DP-117).

const PANE = "p-zoom";

const KEY = {
  zoomIn: { text: "=", keyCode: 24, command: true },
  zoomOut: { text: "-", keyCode: 27, command: true },
  reset: { text: "0", keyCode: 29, command: true },
} as const;

/** What has the keyboard: the page, the terminal, or the native shell around them. */
type Focus = "webview" | "shell" | typeof PANE;

test.describe("native Desktop page zoom @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Requires Apple Silicon macOS.",
  );

  let root: string | undefined;
  let site: AccountSite | undefined;
  let session: NativeDesktopSession | undefined;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;

  test.afterEach(async () => {
    await session?.close();
    session = undefined;
    await site?.dispose();
    site = undefined;
    await core?.stop();
    core = undefined;
    if (root) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  test("DP-117: zoom keys and View items zoom Web content, never a covered terminal", async () => {
    test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated real core.");
    const sigoBin = compiledSigo();
    test.setTimeout(180_000);

    root = mkdtempSync("/tmp/sigo-page-zoom-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "page-zoom", coreSocket);
    await layoutRpc(coreSocket, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "sp-zoom",
            folder: root,
            tabs: [
              { id: "tb-zoom", root: { id: PANE, type: "block", content: { terminal: "t7" } } },
            ],
          },
        ],
      },
    });
    const github = fakeGitHub({ ...DEFAULT_GITHUB_USER });
    site = await startAccountSite({ github });
    const launch = () =>
      launchNativeDesktop(root!, {
        coreSocket,
        serviceOrigin: site!.service.origin.origin,
        env: {
          SIGO_HOST_DAEMON_BIN: sigoBin,
          SIGO_MANAGE_HOST_DAEMON: "1",
          ...desktopLaunchEnvironment({ webOrigin: site!.webOrigin, webData: "ephemeral" }),
        },
      });
    session = await launch();

    const client = () => session!.client;
    const press = (key: (typeof KEY)[keyof typeof KEY], focus: Focus, repeat = false) =>
      expect
        .poll(() =>
          client().call("test.window.keyDown", {
            windowPaneId: PANE,
            expectedPaneId: focus,
            repeat,
            ...key,
          }),
        )
        .toEqual({ firstResponderPaneId: focus });
    const pageZoom = () => client().webviewPageZoom();
    const innerWidth = async () =>
      z.number().parse(await client().webviewEval("window.innerWidth"));
    const fontSize = async () => (await new NativeTerminalInteractions(client()).font()).sizePx;
    const ready = () =>
      expect
        .poll(async () => (await client().webviewState()).host.kind, { timeout: 25_000 })
        .toBe("ready");
    const focusPage = () =>
      expect
        .poll(async () => (await client().webviewFocus({ target: "webview" })).focused)
        .toBe(true);
    const viewItem = (label: string, choose = false) =>
      client().applicationMenuItem(["View", label], choose);

    await signInNativeDesktop(session, site.service, github);
    await expect.poll(async () => (await client().layoutSnapshot()).focusedPaneId).toBe(PANE);

    // Without visible Web content there is nothing for the View items to zoom.
    const items = ["Actual Size  ⌘0", "Zoom In  ⌘+", "Zoom Out  ⌘-"] as const;
    for (const item of items) expect(await viewItem(item)).toBe(false);

    await client().webviewOpenTab({ tabId: "zoom", route: "/?explainers=list", title: "Zoom" });
    await ready();
    await focusPage();
    expect(await pageZoom()).toBe(1);
    const fullWidth = await innerWidth();
    const initialFont = await fontSize();

    // The page has the keyboard.
    await press(KEY.zoomIn, "webview");
    await press(KEY.zoomIn, "webview");
    await expect.poll(pageZoom).toBeCloseTo(1.2);
    await expect.poll(innerWidth).toBeGreaterThan(fullWidth / 1.2 - 2);
    expect(await innerWidth()).toBeLessThan(fullWidth / 1.2 + 2);
    await press(KEY.reset, "webview");
    await expect.poll(pageZoom).toBe(1);
    await expect.poll(innerWidth).toBe(fullWidth);

    // The View items do the same and follow the visible content.
    for (const item of items) await expect.poll(() => viewItem(item)).toBe(true);
    await viewItem("Zoom In  ⌘+", true);
    await expect.poll(pageZoom).toBeCloseTo(1.1);
    await viewItem("Zoom Out  ⌘-", true);
    await expect.poll(pageZoom).toBe(1);
    await viewItem("Zoom Out  ⌘-", true);
    await expect.poll(pageZoom).toBeCloseTo(0.9);
    await viewItem("Actual Size  ⌘0", true);
    await expect.poll(pageZoom).toBe(1);

    // Shortcut Diagnostic records the key; the first press after it zooms one step.
    const capture = (focused: boolean) =>
      client().call("shortcuts.syncDiagnosticState", {
        open: focused,
        focused,
        context: "workbench",
      });
    await capture(true);
    await press(KEY.zoomIn, "webview");
    await press(KEY.zoomIn, "webview");
    expect(await pageZoom()).toBe(1);
    await capture(false);
    await press(KEY.zoomIn, "webview");
    await expect.poll(pageZoom).toBeCloseTo(1.1);

    // The sidebar has the keyboard while the page covers the terminal. The row of the computer only
    // folds; a Space or an agent under it would leave the page.
    const environmentId = (await client().daemonHello()).daemon?.environmentId ?? "";
    await client().call("test.window.clickElement", {
      testId: `sidebar-row-computer:${environmentId}`,
    });
    await press(KEY.zoomIn, "shell");
    await expect.poll(pageZoom).toBeCloseTo(1.2);
    expect(await fontSize()).toBe(initialFont);

    // A held key keeps zooming and stops at both ends. Native window controls keep their space.
    await client().call("layout.dispatchIntent", { intent: { type: "toggleSidebar" } });
    const reservedWidth = async () => {
      const inset = z
        .string()
        .parse(
          await client().webviewEval(
            `getComputedStyle(document.documentElement).getPropertyValue("--sigo-native-header-inset")`,
          ),
        );
      return Number.parseFloat(inset) * ((await pageZoom()) ?? 0);
    };
    await focusPage();
    await press(KEY.reset, "webview");
    await expect.poll(pageZoom).toBe(1);
    await expect.poll(reservedWidth).toBeGreaterThan(60);
    // The page is a card that fills the window once the sidebar has finished sliding away.
    const windowWidth = (await client().windowPlacement()).bounds?.width ?? 0;
    await expect.poll(innerWidth).toBeGreaterThan(windowWidth - 24);
    const controlsWidth = await reservedWidth();
    for (const [key, limit] of [
      [KEY.zoomIn, 2],
      [KEY.zoomOut, 0.5],
    ] as const) {
      await press(key, "webview");
      for (let held = 0; held < 17; held += 1) await press(key, "webview", true);
      await expect.poll(pageZoom).toBe(limit);
      await expect.poll(reservedWidth).toBeCloseTo(controlsWidth, 1);
      const path = test.info().outputPath(`page-zoom-${limit}.png`);
      await client().windowScreenshot({ path });
      await test.info().attach(`page-zoom-${limit}`, { path, contentType: "image/png" });
    }
    await press(KEY.zoomIn, "webview");
    await expect.poll(pageZoom).toBeCloseTo(0.6);

    // A rebuilt view and a relaunched app keep the zoom.
    const pid = await client().webviewProcessId();
    if (pid === null) throw new Error("The Web surface host has no WebKit content process.");
    process.kill(pid, "SIGKILL");
    await expect
      .poll(
        async () => {
          const next = await client().webviewProcessId();
          return next !== null && next !== pid;
        },
        { timeout: 25_000 },
      )
      .toBe(true);
    await ready();
    expect(await pageZoom()).toBeCloseTo(0.6);

    await session.close();
    session = await launch();
    await expect.poll(async () => (await client().layoutSnapshot()).focusedPaneId).toBe(PANE);
    await client().webviewOpenExplainerPeek({ route: "/?explainers=list", title: "Peek" });
    await ready();
    expect(await pageZoom()).toBeCloseTo(0.6);

    // With a Peek open, a focused terminal owns the same keys and changes its font once.
    // The Peek covers the pane, so no click reaches the terminal.
    await expect
      .poll(async () => (await client().webviewFocus({ target: "pane", paneId: PANE })).focused)
      .toBe(true);
    await press(KEY.zoomIn, PANE);
    // The font steps through 14, 16, 18: a second run of the command would reach 18.
    await expect.poll(fontSize).toBe(16);
    expect(await pageZoom()).toBeCloseTo(0.6);
    await focusPage();
    await press(KEY.zoomIn, "webview");
    await expect.poll(pageZoom).toBeCloseTo(0.7);
    expect(await fontSize()).toBe(16);
  });
});
