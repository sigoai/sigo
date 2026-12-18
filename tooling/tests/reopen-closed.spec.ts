import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { searchPalette } from "./command-palette-fixture.ts";
import { cleanUp, coreRpc, evidenceDir, layoutRpc, startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { nativeKey } from "./desktop-keyboard.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// Undo for closes that keep programs running (Design Decision 0153), on an isolated real core: the same process comes back
// to the same place, several closes undo in order, and a close survives a page reload and a Desktop restart.

let local: LocalEnvironment | undefined;
let root: string | undefined;
const cores: Awaited<ReturnType<typeof startCore>>[] = [];

test.beforeEach(() => {
  test.skip(!process.env.SIGO_TEST_HC, "Needs an isolated hc (SIGO_TEST_HC).");
  test.setTimeout(120_000);
});

test.afterEach(async () => {
  await cleanUp(
    () => local?.dispose(),
    () => Promise.allSettled(cores.splice(0).map((core) => core.stop())),
    () => root && rmSync(root, { recursive: true, force: true }),
  );
  local = undefined;
  root = undefined;
});

const block = (id: string, terminal: string, weight: number) => ({
  id,
  type: "block",
  size: { weight },
  content: { terminal },
});

async function start(name: string) {
  root = mkdtempSync(`/tmp/sigo-${name}-`);
  mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
  const core = await startCore(
    join(root, "core"),
    "probe-a",
    join(root, "herdr-core", "core.sock"),
    { extraTerminals: ["probe-b", "probe-c"] },
  );
  cores.push(core);
  const get = core.get;
  if (!get) throw new Error("This spec runs against a real core only.");
  const document = async () => (await layoutRpc(core.socketPath, "doc.get")).result.value;
  return { core, get, document, root };
}

/** One Space: tab `Main` with probe-a beside probe-b, and tab `Second` with probe-c. */
function seed([a, b, c]: readonly [string, string, string]) {
  return {
    spaces: [
      {
        id: "sp-eng",
        name: "Engineering",
        folder: "",
        tabs: [
          {
            id: "tb-main",
            name: "Main",
            root: {
              type: "row",
              id: "tb-main",
              children: [block("p-a", a, 3), block("p-b", b, 1)],
            },
          },
          {
            id: "tb-second",
            name: "Second",
            root: { type: "row", id: "tb-second", children: [block("p-c", c, 1)] },
          },
        ],
      },
    ],
  };
}

const notice = (page: Page) => page.locator("[data-sonner-toast]").filter({ hasText: /^Closed / });
const cards = (page: Page) => page.locator('[data-slot="pane-card"]:visible');

async function addresses(page: Page) {
  const read = async (name: string) => {
    const link = page.getByRole("link", { name });
    await expect(link).toBeVisible({ timeout: 20_000 });
    const address = (await link.getAttribute("href"))?.split("/").at(-1)?.split("?")[0];
    if (!address) throw new Error(`No address for ${name}.`);
    return address;
  };
  return [await read("probe-a"), await read("probe-b"), await read("probe-c")] as const;
}

async function closePane(page: Page, index: number) {
  await cards(page).nth(index).getByRole("button", { name: "Pane menu" }).click();
  await page.getByRole("menuitem", { name: "Close pane" }).click();
}

async function evidence(page: Page, name: string) {
  if (!process.env.SIGO_EVIDENCE_DIR) return;
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(evidenceDir("reopen-closed"), `${name}.png`) });
}

test("Web: several closes share one notice and undo in order, across a reload and an emptied Space", async ({
  page,
}) => {
  const { core, get, document, root } = await start("undo-web");
  local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
  await local.signIn(page);
  await page.goto(local.href);
  const [a, b, c] = await addresses(page);
  const original = seed([a, b, c]);
  await layoutRpc(core.socketPath, "doc.set", { version: 0, value: original });
  await expect(cards(page)).toHaveCount(2, { timeout: 20_000 });
  const pids = [a, b, c].map((address) => get(address).pid);

  await closePane(page, 1);
  await expect(notice(page)).toContainText("still running");
  await expect(cards(page)).toHaveCount(1);
  await evidence(page, "web-one-close");
  const afterFirst = await document();
  await closePane(page, 0);
  await expect(notice(page)).toContainText("Closed 2 panes, still running");
  await expect(notice(page)).toHaveCount(1);
  await evidence(page, "web-two-closes");
  const afterSecond = await document();
  await closePane(page, 0);
  await expect(notice(page)).toContainText("Closed 3 panes, still running");
  await expect.poll(document).toEqual({ spaces: [] });

  // The Space is gone with its last tab; undo brings back all three, newest first.
  await notice(page).getByRole("button", { name: /Undo/ }).click();
  await expect.poll(document).toEqual(afterSecond);
  await expect(notice(page)).toContainText("Closed 2 panes, still running");
  await page.reload();
  for (const expected of [afterFirst, original]) {
    const palette = await searchPalette(page, "Reopen closed");
    await palette.getByRole("option", { name: /^Reopen closed/ }).click();
    await expect.poll(document, { timeout: 20_000 }).toEqual(expected);
  }
  await expect(cards(page)).toHaveCount(2);
  expect([a, b, c].map((address) => get(address).pid)).toEqual(pids);
  expect(get(b).labels).toMatchObject({ "herdr.space": "sp-eng", "herdr.tab": "tb-main" });
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem("sigo:tab-closed-history")))
    .toBe('{"version":1,"data":[]}');
});

test("Web: the notice is centered beside the sidebar and fits a narrow window in both themes", async ({
  page,
}) => {
  const { core, root } = await start("undo-narrow");
  local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
  await local.signIn(page);
  await page.goto(local.href);
  const [a, b, c] = await addresses(page);
  await layoutRpc(core.socketPath, "doc.set", { version: 0, value: seed([a, b, c]) });
  await expect(cards(page)).toHaveCount(2, { timeout: 20_000 });
  const center = async () => {
    const box = await notice(page).boundingBox();
    if (!box) throw new Error("No notice.");
    return box.x + box.width / 2;
  };
  await closePane(page, 1);
  await expect(notice(page)).toBeVisible();
  const sidebar = await page.getByRole("complementary", { name: "Sidebar" }).boundingBox();
  const edge = (sidebar?.x ?? 0) + (sidebar?.width ?? 0);
  await expect.poll(async () => Math.abs((await center()) - (edge + 1280) / 2)).toBeLessThan(8);
  await evidence(page, "web-centered-light");
  await page.emulateMedia({ colorScheme: "dark" });
  await evidence(page, "web-centered-dark");
  await notice(page).getByRole("button", { name: /Undo/ }).click();
  await expect(cards(page)).toHaveCount(2);

  await page.setViewportSize({ width: 390, height: 844 });
  await cards(page).first().getByRole("button", { name: "Pane menu" }).click();
  await page.getByRole("menuitem", { name: /Close pane/ }).click();
  await expect(notice(page)).toBeVisible();
  await evidence(page, "web-narrow-dark");
  const box = await notice(page).boundingBox();
  expect(box?.width).toBeLessThanOrEqual(390);
  expect(Math.abs((await center()) - 195)).toBeLessThan(4);
});

test("Web: a program that ended is not brought back, and the next undo reopens the close before it", async ({
  page,
}) => {
  const { core, document, root } = await start("undo-ended");
  local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
  await local.signIn(page);
  await page.goto(local.href);
  const [a, b, c] = await addresses(page);
  const original = seed([a, b, c]);
  await layoutRpc(core.socketPath, "doc.set", { version: 0, value: original });
  await expect(cards(page)).toHaveCount(2, { timeout: 20_000 });
  await closePane(page, 0);
  await expect(cards(page)).toHaveCount(1);
  await closePane(page, 0);
  await expect(notice(page)).toContainText("Closed 2 panes");
  expect((await coreRpc(core.socketPath, "terminal.kill", { terminal: b })).error).toBeUndefined();

  await notice(page).getByRole("button", { name: /Undo/ }).click();
  await expect(page.getByText("Its program has ended.")).toBeVisible();
  await evidence(page, "web-ended");
  await notice(page).getByRole("button", { name: /Undo/ }).click();
  await expect
    .poll(async () => JSON.stringify(await document()), { timeout: 20_000 })
    .toContain('"p-a"');
  expect(JSON.stringify(await document())).not.toContain('"p-b"');
});

test("Web: says what is missing from a reopened tab, and where a pane without its old place went", async ({
  page,
}) => {
  const { core, document, root } = await start("undo-partial");
  local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
  await local.signIn(page);
  await page.goto(local.href);
  const [a, b, c] = await addresses(page);
  await layoutRpc(core.socketPath, "doc.set", { version: 0, value: seed([a, b, c]) });
  await expect(cards(page)).toHaveCount(2, { timeout: 20_000 });

  const tabs = page.getByRole("region", { name: "Tab bar" }).getByRole("tab");
  await tabs.first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Close tab" }).click();
  await expect(notice(page)).toContainText('Closed tab "Main", still running');
  expect((await coreRpc(core.socketPath, "terminal.kill", { terminal: b })).error).toBeUndefined();
  await notice(page).getByRole("button", { name: /Undo/ }).click();
  await expect(page.getByText("1 ended terminal was left out.")).toBeVisible();
  await expect(tabs).toHaveCount(2);
  await evidence(page, "web-partial");

  // Another client replaces the tab's layout, so the closed pane's split no longer exists.
  await expect(cards(page)).toContainText("probe-a");
  await tabs.filter({ hasText: "Second" }).click();
  await expect(cards(page)).toContainText("probe-c");
  await closePane(page, 0);
  await expect(notice(page)).toContainText('Closed "probe-c", still running');
  const current = (await layoutRpc(core.socketPath, "doc.get")).result;
  const other = { id: "tb-second", name: "Second", root: block("p-new", a, 1) };
  await layoutRpc(core.socketPath, "doc.set", {
    version: current.version,
    value: { spaces: [{ id: "sp-eng", name: "Engineering", tabs: [other] }] },
  });
  await expect(tabs).toHaveCount(1);
  await notice(page).getByRole("button", { name: /Undo/ }).click();
  await expect(page.getByText('Reopened "probe-c" in a new tab')).toBeVisible();
  await evidence(page, "web-moved");
  await expect(tabs).toHaveCount(2);
  expect(JSON.stringify(await document())).toContain('"p-new"');
});

test("Web: End terminal asks first when a shell at its prompt still has a background job", async ({
  page,
}) => {
  const { core, root } = await start("end-job");
  local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
  await local.signIn(page);
  await page.goto(local.href);
  await page
    .locator('[data-slot="sidebar-spaces"]')
    .getByRole("button", { name: "New Space on this computer" })
    .click();
  const screen = cards(page).getByRole("region", { name: "Terminal screen" });
  await expect(screen).toBeVisible({ timeout: 20_000 });
  await screen.click();
  const marker = join(root, "job-started");
  await page.keyboard.type(`sleep 300 & touch ${marker}`);
  await page.keyboard.press("Enter");
  await expect.poll(() => existsSync(marker), { timeout: 20_000 }).toBe(true);
  await cards(page).getByRole("button", { name: "Pane menu" }).click();
  await page.getByRole("menuitem", { name: "End terminal" }).click();
  const dialog = page.getByRole("dialog", { name: "End terminal?" });
  await expect(dialog).toBeVisible({ timeout: 20_000 });
  await dialog.getByRole("button", { name: "End terminal" }).click();
  await expect(cards(page)).toHaveCount(0);
});

test("Desktop: the close keys, one undo key, and a history that survives a restart @desktop", async () => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Needs a graphical session for Electron.");
  const { core, get, document, root } = await start("undo-desktop");
  const launch = async () => {
    const app = await launchDesktop(root, undefined, { env: { HC_SOCKET: core.socketPath } });
    return { app, page: await app.firstWindow() };
  };
  let desktop = await launch();
  try {
    const [a, b, c] = await addresses(desktop.page);
    const original = seed([a, b, c]);
    await layoutRpc(core.socketPath, "doc.set", { version: 0, value: original });
    await expect(cards(desktop.page)).toHaveCount(2, { timeout: 20_000 });
    const pid = get(b).pid;

    await cards(desktop.page).nth(1).click();
    await nativeKey(desktop.app, "w", ["meta"]);
    await expect(cards(desktop.page)).toHaveCount(1);
    await expect(notice(desktop.page)).toContainText(/Undo.*⌘/);
    await evidence(desktop.page, "desktop-close-pane");
    const afterPane = await document();
    await nativeKey(desktop.app, "w", ["meta", "alt"]);
    await expect(notice(desktop.page)).toContainText("Closed 1 pane and 1 tab");
    await evidence(desktop.page, "desktop-pane-and-tab");
    await nativeKey(desktop.app, "t", ["meta", "shift"]);
    await expect.poll(document).toEqual(afterPane);

    await desktop.app.close();
    desktop = await launch();
    await expect(cards(desktop.page)).toHaveCount(1, { timeout: 30_000 });
    await nativeKey(desktop.app, "t", ["meta", "shift"]);
    await expect.poll(document, { timeout: 20_000 }).toEqual(original);
    expect(get(b).pid).toBe(pid);
    await expect(notice(desktop.page)).toHaveCount(0);
  } finally {
    await desktop.app.close().catch(() => undefined);
  }
});

test("Desktop: splits left and up from the palette, and the close window key keeps terminals running @desktop", async () => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Needs a graphical session for Electron.");
  const { core, get, document, root } = await start("close-window");
  const app = await launchDesktop(root, undefined, { env: { HC_SOCKET: core.socketPath } });
  try {
    const page = await app.firstWindow();
    const [a, b, c] = await addresses(page);
    await layoutRpc(core.socketPath, "doc.set", { version: 0, value: seed([a, b, c]) });
    await expect(cards(page)).toHaveCount(2, { timeout: 20_000 });
    const firstTab = async () => (await document()).spaces[0].tabs[0].root;

    await cards(page).nth(1).click();
    const run = async (title: string) => {
      const palette = await searchPalette(page, title);
      await palette
        .getByRole("option", { name: new RegExp(title) })
        .first()
        .click();
    };
    await run("Split left");
    await expect(cards(page)).toHaveCount(3, { timeout: 20_000 });
    const left = (await firstTab()).children[1];
    expect(left.type).toBe("row");
    expect(left.children[1].content.terminal).toBe(b);
    const added = page.locator(`[data-slot="pane-card"][data-focused="true"]`);
    await expect(added).not.toHaveAttribute("aria-label", "probe-b terminal");
    await run("Split up");
    await expect(cards(page)).toHaveCount(4, { timeout: 20_000 });
    const up = (await firstTab()).children[1].children[0];
    expect(up.type).toBe("column");
    expect(up.children[1].content.terminal).toBe(left.children[0].content.terminal);

    const pid = get(b).pid;
    const open = () =>
      app.evaluate(
        ({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.isVisible()).length,
      );
    expect(await open()).toBe(1);
    const before = await document();
    await nativeKey(app, "w", ["meta", "shift"]);
    await expect.poll(open).toBe(0);
    expect(get(b)).toMatchObject({ state: "live", pid });
    expect(await document()).toEqual(before);
  } finally {
    await app.close().catch(() => undefined);
  }
});
