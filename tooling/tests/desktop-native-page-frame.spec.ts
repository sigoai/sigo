import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { DEFAULT_GITHUB_USER, fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { desktopLaunchEnvironment } from "../dev/src/desktop-launch.ts";
import { startAccountSite, type AccountSite } from "./account-fixture.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { signInNativeDesktop } from "./desktop-native-sign-in.ts";

// A full Web page has the whole stage and draws its own card on it (decision 0203, rules M1 and M2).

/** The navigation, and the list beside it (decision 0227). */
const NAV_WIDTH = 72;
const SIDEBAR_WIDTH = NAV_WIDTH + 232;

const frameSchema = z.object({
  window: z.object({ width: z.number(), height: z.number() }),
  cards: z.array(
    z.object({ left: z.number(), top: z.number(), right: z.number(), bottom: z.number() }),
  ),
  nested: z.number(),
  titleRow: z.object({ top: z.number(), height: z.number() }).nullable(),
});

/** The card of the tab in front, and what inside it still looks like a card of the whole page. */
const READ_FRAME = `(() => {
  const tab = document.querySelector('[data-slot="desktop-web-tab"][data-active="true"]');
  const cards = [...tab.querySelectorAll('[data-slot="desktop-page-card"]')];
  const frame = (element) => {
    const { left, top, right, bottom } = element.getBoundingClientRect();
    return { left, top, right, bottom };
  };
  const nested = [...tab.querySelectorAll('[data-slot="desktop-page-card"] *')]
    .filter((element) => {
      const style = getComputedStyle(element);
      const { width, height } = element.getBoundingClientRect();
      return (
        width > innerWidth * 0.8 && height > innerHeight * 0.8 &&
        (style.boxShadow !== "none" || style.borderRadius !== "0px")
      );
    });
  const titleRow = tab.querySelector('[data-slot="explainer-list-bar"]');
  return {
    window: { width: innerWidth, height: innerHeight },
    cards: cards.map(frame),
    nested: nested.length,
    titleRow: titleRow && {
      top: titleRow.getBoundingClientRect().top,
      height: titleRow.getBoundingClientRect().height,
    },
  };
})()`;

test.describe("native Desktop page frame @desktop-native", () => {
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

  test("every page is one card, 8px from the edges, with and without the sidebar", async () => {
    test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated real core.");
    test.setTimeout(180_000);
    root = mkdtempSync("/tmp/sigo-page-frame-");
    core = await startCore(join(root, "core"), "page-frame");
    const github = fakeGitHub({ ...DEFAULT_GITHUB_USER });
    site = await startAccountSite({ github });
    session = await launchNativeDesktop(root, {
      coreSocket: core.socketPath,
      serviceOrigin: site.service.origin.origin,
      daemon: true,
      env: desktopLaunchEnvironment({ webOrigin: site.webOrigin, webData: "ephemeral" }),
    });
    const { client } = session;
    await signInNativeDesktop(session, site.service, github);
    await client.windowSetSize({ width: 1280, height: 860 });

    const oneCard = async (stageWidth: number, name: string) => {
      await expect
        .poll(
          async () => {
            const read = frameSchema.safeParse(
              await client.webviewEval(READ_FRAME).catch(() => undefined),
            );
            return read.success ? read.data : null;
          },
          { timeout: 25_000 },
        )
        .toEqual({
          window: { width: stageWidth, height: 860 },
          cards: [{ left: 8, top: 8, right: stageWidth - 8, bottom: 852 }],
          nested: 0,
          titleRow: name === "explainers" ? { top: 8, height: 44 } : null,
        });
    };
    const pages = [
      ["explainers", "/?explainers=list"],
      ["workspaces", "/?workspaces=list"],
      ["computers", "/"],
    ] as const;

    // Beside the open sidebar the page reaches 8px over its padding, so the card starts at 304px.
    for (const [name, route] of pages) {
      await client.webviewOpenTab({ tabId: name, route, title: name });
      await expect
        .poll(async () => (await client.webviewState()).host.kind, { timeout: 25_000 })
        .toBe("ready");
      await oneCard(1280 - SIDEBAR_WIDTH + 8, name);
      await client.windowScreenshot({ path: test.info().outputPath(`${name}.png`) });
      expect((await client.webviewState()).rightPanel.kind).toBe("none");
    }

    await client.toggleSidebar();
    for (const [name] of pages) {
      await client.webviewSelectTab(name);
      await oneCard(1280 - NAV_WIDTH + 8, name);
      await client.windowScreenshot({ path: test.info().outputPath(`${name}-no-sidebar.png`) });
    }

    // The page says when a press is on the empty part of its title row, and only there.
    await client.webviewSelectTab("explainers");
    const widthAfterDoubleClick = async (at: { x: number; y: number }) => {
      await client.webviewEval(`(() => {
        const at = { clientX: ${at.x}, clientY: ${at.y}, bubbles: true, detail: 2 };
        document.elementFromPoint(${at.x}, ${at.y}).dispatchEvent(new MouseEvent("dblclick", at));
      })()`);
      return (await client.windowPlacement()).bounds?.width;
    };
    expect(await widthAfterDoubleClick({ x: 640, y: 400 })).toBe(1280);
    await expect.poll(() => widthAfterDoubleClick({ x: 640, y: 30 })).not.toBe(1280);
  });
});
