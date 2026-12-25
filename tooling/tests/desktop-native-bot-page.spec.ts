import { chmodSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { DEFAULT_GITHUB_USER, fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { createBot } from "../../contexts/bots/src/client.ts";
import { desktopLaunchEnvironment } from "../dev/src/desktop-launch.ts";
import { startAccountSite, type AccountSite } from "./account-fixture.ts";
import { cleanUp, layoutRpc, startCore } from "./core-fixture.ts";
import { withLocalDaemon } from "./desktop-daemon-client.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { signInNativeDesktop } from "./desktop-native-sign-in.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

// The Bot page in the Desktop window (decision 0203): it draws its own two cards, and the window's
// key, View menu and state follow the page in front.

const PANE = "p-bot-page";
const TOGGLE = { text: "b", keyCode: 11, command: true, option: true };
const SHOW = ["View", "Show Bot home  ⌥⌘B"];
const HIDE = ["View", "Hide Bot home  ⌥⌘B"];
/** The conversation is never narrower than this beside Bot home. */
const MIN_CONVERSATION = 480;

const boxSchema = z.object({ left: z.number(), top: z.number(), right: z.number() });
const pageSchema = z.object({
  window: z.object({ width: z.number(), height: z.number() }),
  placement: z.string(),
  conversation: boxSchema,
  home: boxSchema.nullable(),
  focusIsOnToggle: z.boolean(),
  documentOverflow: z.number(),
});

/** What is drawn: Bot home has no box while it is closed. */
const READ_PAGE = `(() => {
  const box = (element) => {
    const { left, top, right } = element.getBoundingClientRect();
    return { left, top, right };
  };
  const page = document.querySelector('[data-active="true"] [data-slot="bot-page"]');
  const home = page.querySelector('[data-slot="bot-home"]');
  return {
    window: { width: innerWidth, height: innerHeight },
    placement: page.dataset.placement,
    conversation: box(page.querySelector('[data-slot="bot-session-card"]')),
    home: home && !home.inert ? box(home) : null,
    focusIsOnToggle: document.activeElement?.dataset.slot === "bot-home-toggle",
    documentOverflow: document.scrollingElement.scrollHeight - innerHeight,
  };
})()`;

test.describe("native Desktop Bot page @desktop-native", () => {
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
    session = undefined;
    site = undefined;
    core = undefined;
    root = undefined;
  });

  test("Bot home opens beside or over the conversation from the key and the View menu", async () => {
    test.setTimeout(180_000);
    test.skip(
      !process.env.SIGO_TEST_HC || !existsSync(compiledSigo()),
      "Requires the compiled sigo daemon and SIGO_TEST_HC.",
    );

    root = mkdtempSync("/tmp/sigo-bot-page-");
    chmodSync(root, 0o700);
    core = await startCore(join(root, "core"), "bot-page");
    await layoutRpc(core.socketPath, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "sp-bot-page",
            folder: root,
            tabs: [
              { id: "tb-bot-page", root: { id: PANE, type: "block", content: { terminal: "t7" } } },
            ],
          },
        ],
      },
    });
    const github = fakeGitHub({ ...DEFAULT_GITHUB_USER });
    site = await startAccountSite({ github });
    session = await launchNativeDesktop(root, {
      coreSocket: core.socketPath,
      serviceOrigin: site.service.origin.origin,
      daemon: true,
      env: desktopLaunchEnvironment({ webOrigin: site.webOrigin, webData: "instance" }),
    });
    const { client } = session;
    await signInNativeDesktop(session, site.service, github);
    const { bot } = await withLocalDaemon(join(root, "state"), ({ rpc }) =>
      createBot(rpc, { name: "Iris", preset: "blank", avatar: { seed: 5, tone: 5 } }),
    );

    const page = async () => pageSchema.parse(await client.webviewEval(READ_PAGE));
    const panel = async () => (await client.webviewState()).rightPanel.kind;
    const press = () =>
      expect
        .poll(() =>
          client.call("test.window.keyDown", {
            windowPaneId: PANE,
            expectedPaneId: "webview",
            repeat: false,
            ...TOGGLE,
          }),
        )
        .toEqual({ firstResponderPaneId: "webview" });
    const width = async (value: number) => {
      await client.windowSetSize({ width: value, height: 900 });
      await expect.poll(async () => (await client.windowPlacement()).bounds?.width).toBe(value);
    };

    await width(1440);
    await expect
      .poll(
        () => client.call("test.window.clickElement", { testId: `sidebar-row-bot:${bot.id}` }),
        {
          timeout: 25_000,
        },
      )
      .toEqual({ clicked: true });
    await expect.poll(panel, { timeout: 25_000 }).toBe("botHomeClosed");
    await expect
      .poll(async () => (await client.webviewFocus({ target: "webview" })).focused)
      .toBe(true);

    // Closed: one card, 8px from every edge of the stage.
    const closed = await page();
    expect(closed.home).toBeNull();
    expect(closed.conversation).toMatchObject({ left: 8, top: 8, right: closed.window.width - 8 });
    expect(await client.applicationMenuItem(SHOW)).toBe(true);
    // Only the conversation and Bot home scroll, never the page with both cards.
    expect(closed.documentOverflow).toBeLessThanOrEqual(0);

    // One press toggles once, although the page has the keyboard and hears the key too.
    await press();
    await expect.poll(panel).toBe("botHomeOpen");
    await expect.poll(async () => (await page()).home).not.toBeNull();
    const beside = await page();
    expect(beside.placement).toBe("beside");
    expect(beside.documentOverflow).toBeLessThanOrEqual(0);
    expect(beside.home?.right).toBe(beside.window.width - 8);
    expect(beside.home?.left).toBe(beside.conversation.right + 8);
    expect(beside.conversation.right - beside.conversation.left).toBeGreaterThanOrEqual(
      MIN_CONVERSATION,
    );
    expect(await client.applicationMenuItem(SHOW)).toBeNull();

    // A small window: over the conversation, which keeps the whole page.
    await width(900);
    await expect.poll(async () => (await page()).placement).toBe("over");
    const over = await page();
    expect(over.documentOverflow).toBeLessThanOrEqual(0);
    expect(over.conversation).toMatchObject({ left: 8, right: over.window.width - 8 });
    expect(over.home?.left).toBeLessThan(over.conversation.right);

    // The menu closes it, and the keyboard goes back to the button of the page.
    expect(await client.applicationMenuItem(HIDE, true)).toBe(true);
    await expect.poll(panel).toBe("botHomeClosed");
    await expect.poll(async () => (await page()).focusIsOnToggle).toBe(true);

    // The window comes back as it was left.
    await width(1440);
    await press();
    await expect.poll(panel).toBe("botHomeOpen");
    await client.windowClose();
    await client.windowActivate();
    await expect.poll(panel, { timeout: 25_000 }).toBe("botHomeOpen");
    expect(await client.applicationMenuItem(HIDE)).toBe(true);

    // Behind the workbench there is no Bot home to show or hide.
    await client.webviewHide();
    await expect.poll(panel).toBe("none");
    expect(await client.applicationMenuItem(HIDE)).toBeNull();
  });
});
