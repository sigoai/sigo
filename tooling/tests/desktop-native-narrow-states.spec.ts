import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { DEFAULT_GITHUB_USER, fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { createBot } from "../../contexts/bots/src/client.ts";
import { desktopLaunchEnvironment } from "../dev/src/desktop-launch.ts";
import { startAccountSite, type AccountSite } from "./account-fixture.ts";
import { cleanUp, layoutRpc, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { withLocalDaemon } from "./desktop-daemon-client.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { signInNativeDesktop, waitForDesktopSignInBrowserUrl } from "./desktop-native-sign-in.ts";
import {
  chooseMenuItem,
  clickView,
  expectViewVisible,
  openMenuFrom,
  openPlace,
} from "./desktop-native-ui.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

// The navigation in a narrow window, without an account, without a Space or a Workspace, and while
// its computer is away (decision 0227, rule M15, SIGO-1431), with a real isolated core.

/** The pane that `seedSinglePaneSpace` lays out for the probe terminal. */
const PANE = "probe-pane";
const ESCAPE = { text: "\u001b", keyCode: 53 } as const;
const LETTER = { text: "z", keyCode: 6 } as const;
const TOGGLE_LIST = { text: "b", keyCode: 11, command: true } as const;

test.describe("native Desktop navigation in its other states @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Requires Apple Silicon macOS.",
  );

  let root: string | undefined;
  let site: AccountSite | undefined;
  let session: NativeDesktopSession | undefined;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;

  test.afterEach(async () => {
    await cleanUp(
      () => session?.close(),
      () => site?.dispose(),
      () => core?.stop(),
      () => (root ? rmSync(root, { recursive: true, force: true }) : undefined),
    );
    session = site = core = root = undefined;
  });

  /** `space`: whether the core has the Space of the probe terminal. */
  async function start(space: boolean) {
    test.skip(
      !process.env.SIGO_TEST_HC || !existsSync(compiledSigo()),
      "Requires the compiled sigo daemon and SIGO_TEST_HC.",
    );
    root = mkdtempSync("/tmp/sigo-n1431-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "narrow-states", coreSocket);
    if (space) await seedSinglePaneSpace(coreSocket);
    else await layoutRpc(coreSocket, "doc.set", { version: 0, value: { spaces: [] } });
    const github = fakeGitHub({ ...DEFAULT_GITHUB_USER });
    site = await startAccountSite({ github });
    session = await launchNativeDesktop(root, {
      coreSocket,
      serviceOrigin: site.service.origin.origin,
      daemon: true,
      env: desktopLaunchEnvironment({ webOrigin: site.webOrigin, webData: "instance" }),
    });
    const { client } = session;
    const visible = async () => {
      const found = (await client.call("test.ui.visibleIds", {})) as Record<string, unknown>;
      return z.array(z.string()).parse(Object.values(found)[0]);
    };
    return {
      client,
      visible,
      signIn: () => signInNativeDesktop(session!, site!.service, github),
      rows: async () => (await visible()).filter((id) => id.startsWith("sidebar-row-")),
      /** What the Web page in front says. */
      page: async () =>
        String(
          await client
            .webviewEval(
              `document.querySelector('[data-slot="desktop-web-tab"][data-active="true"]')?.innerText ?? ""`,
            )
            .catch(() => ""),
        ),
      picture: async (name: string) => {
        for (const theme of ["dark", "light"] as const) {
          await client.webviewSetAppearance({ theme });
          // The window draws the new colors in its next frames.
          await new Promise((resolve) => setTimeout(resolve, 600));
          await client.windowScreenshot({ path: test.info().outputPath(`${name}.${theme}.png`) });
        }
      },
    };
  }

  test("a narrow window lays the list over the page, Escape only closes it, and a wide one brings it back", async () => {
    test.setTimeout(180_000);
    const { client, visible, rows, picture } = await start(true);
    const probe = core!.probe;
    const shown = async () =>
      z
        .object({ label: z.string() })
        .parse(
          await client.call("test.window.elementLabel", { testId: "workbench-sidebar-toggle" }),
        ).label === "Hide sidebar";
    const veiled = async () => (await visible()).includes("desk-sidebar-overlay-veil");
    /** A key of the window, wherever its keyboard is. */
    const press = (key: { readonly text: string; readonly keyCode: number; command?: boolean }) =>
      client.call("test.window.keyDown", { windowPaneId: PANE, expectedPaneId: PANE, ...key });
    const pressInTerminal = (key: Parameters<typeof press>[0]) =>
      expect.poll(() => press(key)).toEqual({ firstResponderPaneId: PANE });

    await client.windowSetSize({ width: 1280, height: 800 });
    await expect.poll(shown).toBe(true);
    // The first read can come before the terminal is there.
    await expect(async () =>
      expect((await client.paneGridText(PANE)).text).toContain("KEYS[]"),
    ).toPass({ timeout: 15_000 });
    const space = (await rows()).find((id) => id.includes("probe-space"));
    expect(space).toBeDefined();
    await client.call("test.window.clickTerminal", { paneId: PANE });
    await expect.poll(async () => (await client.paneMetrics(PANE)).controlState).toBe("Controlled");

    await test.step("the list folds and the navigation stays", async () => {
      await client.windowSetSize({ width: 760, height: 800 });
      await expect.poll(shown).toBe(false);
      for (const place of ["bots", "terminals", "workspaces"])
        await expectViewVisible(client, `navigation-${place}`);
      await picture("narrow");
    });

    await test.step("Escape closes the list and does not reach the terminal", async () => {
      await clickView(client, "workbench-sidebar-toggle");
      await expect.poll(veiled).toBe(true);
      expect(await shown()).toBe(true);
      await picture("narrowList");
      // A press beside the list only closes it, and the terminal has the keyboard again.
      await clickView(client, "desk-sidebar-overlay-veil");
      await expect.poll(veiled).toBe(false);
      await pressInTerminal(LETTER);
      await expect.poll(async () => (await probe()).keys).toBe("7a");

      // Opened with the mouse, so nothing in the window has the keyboard.
      await clickView(client, "workbench-sidebar-toggle");
      await expect.poll(veiled).toBe(true);
      await client.call("test.window.pressKey", { testId: "workbench-sidebar", ...ESCAPE });
      await expect.poll(veiled).toBe(false);
      await pressInTerminal(LETTER);
      await expect.poll(async () => (await probe()).keys).toBe("7a7a");

      // Opened with the keyboard, the terminal under it still has the keyboard.
      await pressInTerminal(TOGGLE_LIST);
      await expect.poll(veiled).toBe(true);
      await pressInTerminal(ESCAPE);
      await expect.poll(veiled).toBe(false);
      expect((await probe()).keys).toBe("7a7a");
      // The next one is for the program again.
      await pressInTerminal(ESCAPE);
      await expect.poll(async () => (await probe()).keys).toBe("7a7a1b");
    });

    await test.step("Escape in a name that is edited ends the edit, and the list stays", async () => {
      await clickView(client, "workbench-sidebar-toggle");
      await expect.poll(veiled).toBe(true);
      const menu = await openMenuFrom(client, space!, "right");
      await chooseMenuItem(
        client,
        menu.find((item) => item.startsWith("Rename"))!,
      );
      await expectViewVisible(client, "sidebar-rename-input");
      await client.call("test.window.pressKey", { testId: "sidebar-rename-input", ...ESCAPE });
      await expect.poll(visible).not.toContain("sidebar-rename-input");
      expect(await veiled()).toBe(true);
    });

    await test.step("a wide window shows the list again, unless the person folded it", async () => {
      await client.windowSetSize({ width: 1280, height: 800 });
      await expect.poll(veiled).toBe(false);
      expect(await shown()).toBe(true);
      await client.toggleSidebar();
      await expect.poll(shown).toBe(false);
      await picture("folded");
      await client.windowSetSize({ width: 760, height: 800 });
      // The list is folded at both widths, so nothing in view says when the shell knows the new one
      // (measured: less than 100 ms). A click before that is one in the wide window.
      await new Promise((resolve) => setTimeout(resolve, 500));
      await clickView(client, "workbench-sidebar-toggle");
      await expect.poll(veiled).toBe(true);
      await client.windowSetSize({ width: 1280, height: 800 });
      await expect.poll(veiled).toBe(false);
      expect(await shown()).toBe(false);
    });
  });

  test("without an account, a Space or a Workspace each page says what it is for and what to do", async () => {
    test.setTimeout(180_000);
    const { client, visible, signIn, page, picture } = await start(false);
    await client.windowSetSize({ width: 1280, height: 800 });
    await expectViewVisible(client, "empty-work-new-space");
    await expectViewVisible(client, "sidebar-group-spaces");
    await picture("terminals-empty");

    await openPlace(client, "workspaces");
    await expect.poll(page, { timeout: 25_000 }).toContain("Sign in to see your Workspaces.");
    await picture("workspaces-signedOut");
    await client.clearExternalUrls();
    await client.webviewEval(
      `[...document.querySelectorAll('[data-slot="desktop-web-tab"][data-active="true"] button')]
        .find((each) => each.textContent.trim() === "Sign in")?.click()`,
    );
    await waitForDesktopSignInBrowserUrl(client);
    await signIn();
    // The same page goes on, without a new start.
    await openPlace(client, "workspaces");
    await expect.poll(page, { timeout: 25_000 }).toContain("One place for your team’s work");
    await expect.poll(page, { timeout: 25_000 }).toContain("New Workspace");
    expect(await visible()).toContain("sidebar-group-add-workspaces");
    await picture("workspaces-empty");
  });

  test("the rows stay while the Host daemon is away, and it is followed again by itself", async () => {
    test.setTimeout(240_000);
    const { client, rows, page, signIn, picture } = await start(true);
    await client.windowSetSize({ width: 1280, height: 800 });
    await signIn();
    const state = join(root!, "state");
    const killDaemon = async () => {
      const pid = (await client.daemonStatus()).daemon?.pid ?? 0;
      expect(pid).toBeGreaterThan(0);
      process.kill(pid, "SIGKILL");
    };
    await withLocalDaemon(state, async ({ rpc }) => {
      for (const [name, seed] of [
        ["Iris", 5],
        ["Nova", 7],
      ] as const)
        await createBot(rpc, { name, preset: "blank", avatar: { seed, tone: 5 } });
    });
    await openPlace(client, "bots");
    await expect
      .poll(async () => (await rows()).filter((id) => id.includes("bot:")).length, {
        timeout: 25_000,
      })
      .toBe(2);
    const bots = await rows();
    await openPlace(client, "terminals");
    const terminals = await rows();
    await openPlace(client, "bots");

    await killDaemon();
    // Every reading while it is away, not only the last one.
    for (let reading = 0; reading < 20; reading++) {
      expect(await rows()).toEqual(bots);
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    await picture("away");
    await openPlace(client, "terminals");
    expect(await rows()).toEqual(terminals);
    await openPlace(client, "bots");
    await session!.startDaemon();
    for (let reading = 0; reading < 20; reading++) {
      expect(await rows()).toEqual(bots);
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    // It is followed again: a Bot made now appears without a new start.
    await withLocalDaemon(state, ({ rpc }) =>
      createBot(rpc, { name: "Vera", preset: "blank", avatar: { seed: 9, tone: 5 } }),
    );
    await expect.poll(async () => (await rows()).length, { timeout: 40_000 }).toBe(bots.length + 1);

    await openPlace(client, "terminals");
    const type = async (text: string, keys: string) => {
      await expect
        .poll(async () => (await client.paneMetrics(PANE)).controlState, { timeout: 25_000 })
        .toBe("Controlled");
      await client.dispatchIntent({ type: "sendPaneInput", paneId: PANE, text });
      await expect.poll(async () => (await core!.probe()).keys, { timeout: 10_000 }).toBe(keys);
    };
    await client.call("test.window.clickTerminal", { paneId: PANE });
    await type("ok", "6f6b");
    await openPlace(client, "bots");

    // Bots that do not open say so and lead to where they are fixed. The terminal goes on.
    await clickView(client, bots[0]!);
    await expect.poll(page, { timeout: 25_000 }).toContain("Message ");
    const database = (sql: string) => {
      using bots = new DatabaseSync(join(state, "bots.sqlite"));
      bots.exec("PRAGMA busy_timeout = 5000");
      bots.exec(sql);
    };
    const drift = `UPDATE schema_migrations SET name = name || '_other' WHERE namespace = 'bots' AND version = (SELECT MIN(version) FROM schema_migrations WHERE namespace = 'bots')`;
    await killDaemon();
    database(drift);
    await session!.startDaemon();
    await expect.poll(page, { timeout: 40_000 }).toContain("Open Settings");
    expect(await page()).toContain("Bots unavailable");
    await picture("bots-unavailable");
    await openPlace(client, "terminals");
    await client.call("test.window.clickTerminal", { paneId: PANE });
    await type("ay", "6f6b6179");
    await openPlace(client, "bots");
    await killDaemon();
    database(drift.replace("name || '_other'", "replace(name, '_other', '')"));
    await session!.startDaemon();
    // The page and its list come back by themselves.
    await expect.poll(page, { timeout: 40_000 }).toContain("Message ");
    await expect.poll(async () => (await rows()).length, { timeout: 40_000 }).toBe(bots.length + 1);
  });
});
