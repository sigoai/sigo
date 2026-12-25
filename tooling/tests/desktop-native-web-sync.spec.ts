import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { cleanUp, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { enterSpace, front, openComputerPage, panes, tabs } from "./web-space-page.ts";
import { splitSpace, storedSpaces, writeSpaces, type StoredNode } from "./web-spaces.ts";

// The Desktop app and the browser on one Space of one real core (SIGO-1280): each shows what the
// other changes, and changes at the same moment leave one layout that both show.

let root: string | undefined;
let core: Awaited<ReturnType<typeof startCore>> | undefined;
let linked: LinkedEnvironment | undefined;
let desktop: NativeDesktopSession | undefined;

test.afterEach(async () => {
  await cleanUp(
    () => desktop?.close(),
    () => linked?.dispose(),
    () => core?.stop(),
  );
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

const leaves = (node: StoredNode): string[] =>
  node.children ? node.children.flatMap(leaves) : [node.id];

async function stored() {
  const space = (await storedSpaces(core!.socketPath))[0];
  return (space?.tabs ?? []).map(({ id, root: tree }) => ({ id, panes: leaves(tree).toSorted() }));
}

const webTabs = (page: Page) =>
  page
    .locator("[data-tab-id]")
    .evaluateAll((items) => items.map((item) => item.getAttribute("data-tab-id")));
const webPanes = async (page: Page) =>
  (
    await panes(page).evaluateAll((items) =>
      items.map((item) => item.getAttribute("data-pane-id") ?? ""),
    )
  ).toSorted();

/** Both clients show the tabs that the core has, and the panes of the tab each has in front. */
async function expectSame(page: Page) {
  await expect(async () => {
    const layout = await stored();
    const ids = layout.map(({ id }) => id);
    const panesOf = (tabId: string | null) => layout.find(({ id }) => id === tabId)?.panes;
    const snapshot = await desktop!.client.layoutSnapshot();
    expect(
      snapshot.tabs.map(({ id }) => id),
      "tabs in Desktop",
    ).toEqual(ids);
    expect(snapshot.panes.map(({ paneId }) => paneId).toSorted()).toEqual(
      panesOf(snapshot.activeTabId),
    );
    expect(await webTabs(page), "tabs in the browser").toEqual(ids);
    const tabId = await page
      .locator("[data-tab-id]", { has: front(page) })
      .getAttribute("data-tab-id");
    expect(await webPanes(page)).toEqual(panesOf(tabId));
  }).toPass({ timeout: 20_000 });
}

test("Desktop and the browser follow each other's changes @desktop-native", async ({ browser }) => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+.",
  );
  test.skip(!process.env.SIGO_TEST_HC, "Needs a real isolated herdr-core: set SIGO_TEST_HC.");
  test.setTimeout(180_000);

  root = mkdtempSync("/tmp/sigo-web-sync-");
  chmodSync(root, 0o700);
  core = await startCore(join(root, "core"), "sync-left", undefined, {
    extraTerminals: ["sync-right"],
  });
  await writeSpaces(core.socketPath, [splitSpace("work", "t7", core.extraAddresses[0]!)]);
  linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
  const home = join(root, "desktop");
  mkdirSync(home, { mode: 0o700 });
  desktop = await launchNativeDesktop(home, {
    coreSocket: core.socketPath,
    env: { SIGO_HOST_DAEMON_BIN: compiledSigo(), SIGO_MANAGE_HOST_DAEMON: "1" },
  });
  const { client } = desktop;
  await expect
    .poll(async () => (await client.layoutSnapshot()).activeTabId, { timeout: 30_000 })
    .toBe("work-tab");
  const page = await openComputerPage(browser, linked);
  // Room for every tab: the strip moves the ones that do not fit into a menu.
  await page.setViewportSize({ width: 1920, height: 900 });
  await enterSpace(page, "work");
  await expect(panes(page)).toHaveCount(2);

  // The browser splits, and Desktop shows the pane.
  await page
    .locator('[data-pane-id="work-pane-0"]')
    .getByRole("button", { name: "Pane menu" })
    .click();
  await page.getByRole("menuitem", { name: "Split down" }).click();
  await expect
    .poll(async () => (await client.layoutSnapshot()).panes.length, { timeout: 20_000 })
    .toBe(3);
  await expectSame(page);

  // Desktop renames a tab, moves a pane and opens a tab, and the browser shows it.
  await client.layoutDispatchIntent({ type: "renameTab", tabId: "work-tab", name: "Renamed" });
  await expect(tabs(page).first()).toHaveText(/Renamed/);
  await client.layoutDispatchIntent({ type: "closePane", paneId: "work-pane-1" });
  await expect(page.locator('[data-pane-id="work-pane-1"]:visible')).toHaveCount(0);
  await client.layoutDispatchIntent({ type: "createTab", name: "From Desktop" });
  await expect(tabs(page)).toHaveCount(2);
  await expect(front(page)).toHaveText(/Renamed/);
  await expectSame(page);

  // Both change the layout at once, several times: nothing is lost, and both end on the same layout.
  for (let round = 0; round < 3; round += 1) {
    const before = (await stored()).length;
    await Promise.all([
      client.layoutDispatchIntent({ type: "createTab", name: `Desktop ${round}` }),
      page.getByRole("button", { name: "New terminal in work" }).click(),
    ]);
    await expect.poll(async () => (await stored()).length, { timeout: 20_000 }).toBe(before + 2);
    await expectSame(page);
  }
  await page.context().close();
});
