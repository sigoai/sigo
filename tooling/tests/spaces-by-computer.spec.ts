import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { hostname } from "node:os";
import { basename, join } from "node:path";

import { expect, test, type Browser, type Page } from "@playwright/test";

import { normalizeComputerName } from "../../contexts/environment/src/contract.ts";
import { cleanUp, layoutRpc, startCore } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// F2 (SIGO-101): Sidebar Spaces grouped by computer. Local workbench connects two isolated cores, and
// Spaces from both cores are merged under the hostname group; coreId never appears in the UI,
// and core names are appended only when different cores have Spaces with the same name. A Space created
// via group header `+` is written to the selected core's layout. The Spaces section takes at most 45%
// of the sidebar, scrolls independently, and can be collapsed. A second local page (another Local owner
// session) sees the same layout and creates another Space using the same component. Desktop and local
// browser connect to the same Host daemon API (ADR-0014); only the local workbench is tested here.

let local: LocalEnvironment | undefined;
let root: string | undefined;
let second: Awaited<ReturnType<Browser["newContext"]>> | undefined;
const cores: Awaited<ReturnType<typeof startCore>>[] = [];

test.afterEach(async () => {
  // Clean up step by step: even if an earlier step throws, stop cores and remove directories without leaving processes behind.
  await cleanUp(
    () => second?.close(),
    () => local?.dispose(),
    () => Promise.allSettled(cores.splice(0).map((core) => core.stop())),
    () => root && rmSync(root, { recursive: true, force: true }),
  );
  second = undefined;
  local = undefined;
  root = undefined;
});

function space(id: string, name: string) {
  return {
    id,
    name,
    folder: "",
    tabs: [
      {
        id: `tb-${id}`,
        name: "Main",
        root: {
          type: "row",
          id: `tb-${id}`,
          children: [{ id: `p-${id}`, type: "block", content: { terminal: "t7" } }],
        },
      },
    ],
  };
}

type LayoutSnapshot = { spaces: { id: string; name: string; tabs: unknown[] }[] };

async function readLayout(socketPath: string) {
  const reply = await layoutRpc(socketPath, "doc.get");
  return reply.result as { version: number; value: LayoutSnapshot };
}

async function writeLayout(socketPath: string, version: number, spaces: object[]) {
  const reply = await layoutRpc(socketPath, "doc.set", { version, value: { spaces } });
  expect(reply.result).toEqual({ version: version + 1 });
}

/** Check whether any coreId appears in visible page text or accessible labels (aria-label, title). */
function exposedText(page: Page) {
  return page.evaluate(() =>
    [
      document.body.innerText,
      ...[...document.querySelectorAll("[aria-label],[title]")].flatMap((element) => [
        element.getAttribute("aria-label") ?? "",
        element.getAttribute("title") ?? "",
      ]),
    ].join("\n"),
  );
}

const spaceRows = (group: ReturnType<Page["locator"]>) => group.locator('[data-slot="space-row"]');

test("Spaces 按本机电脑分组：多 core 合并、同名附 core 名、+ 一步新建写进组内 core", async ({
  page: window,
  browser,
}) => {
  test.skip(!process.env.SIGO_TEST_HC, "需要隔离测试用的 hc（SIGO_TEST_HC）。");
  test.setTimeout(150_000);
  root = mkdtempSync("/tmp/hbds-");
  mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
  const coreA = await startCore(
    join(root, "a"),
    "probe-a",
    join(root, "herdr-core", "core-a.sock"),
  );
  cores.push(coreA);
  const coreB = await startCore(
    join(root, "b"),
    "probe-b",
    join(root, "herdr-core", "core-b.sock"),
  );
  cores.push(coreB);

  // core-a holds sigo, docs, and 20 filler Spaces (to trigger scrolling); core-b holds berth: all names are distinct.
  const filler = Array.from({ length: 20 }, (_, index) =>
    space(`sp-fill-${index}`, `fill-${String(index).padStart(2, "0")}`),
  );
  await writeLayout(coreA.socketPath, 0, [
    space("sp-sigo", "sigo"),
    space("sp-docs", "docs"),
    ...filler,
  ]);
  await writeLayout(coreB.socketPath, 0, [space("sp-berth", "berth")]);

  local = await startLocalEnvironment({
    root,
    coreSocket: coreA.socketPath,
    coreSockets: [coreB.socketPath],
  });
  await local.signIn(window);
  await window.goto(local.href);

  // Local owner reads the terminal directory via same-origin `/api` (browser carries cookie) to get both core IDs.
  const coreIds = await window.evaluate(async () => {
    const response = await fetch("/api/terminals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const directory = (await response.json()) as { cores: { coreId: string }[] };
    return directory.cores.map(({ coreId }) => coreId);
  });
  expect(coreIds).toHaveLength(2);

  // Spaces from both cores appear under the same computer group; the header shows the hostname (matching the linked computer name) and no offline note.
  const spaces = window.locator('[data-slot="sidebar-spaces"]');
  await expect(spaces.locator('[data-slot="computer-spaces"]')).toHaveCount(1);
  const group = spaces.getByRole("region", { name: normalizeComputerName(hostname()) });
  await expect(group.getByText(normalizeComputerName(hostname()), { exact: true })).toBeVisible();
  await expect(group).toHaveAttribute("data-status", "online");
  await expect(group.locator('[data-slot="computer-offline"]')).toHaveCount(0);
  await expect(spaceRows(group)).toHaveCount(23);
  for (const name of ["sigo", "docs", "berth"])
    await expect(spaceRows(group).filter({ hasText: name })).toHaveCount(1);
  // Distinct names: no core name suffix, and no coreId in the UI.
  await expect(group.locator('[data-slot="space-core"]')).toHaveCount(0);
  for (const coreId of coreIds) expect(await exposedText(window)).not.toContain(coreId);

  // The Spaces section takes at most 45% of the sidebar; when there are many Spaces, content scrolls independently while the section header stays fixed.
  const nav = await window.getByRole("navigation", { name: "Inbox and Spaces" }).boundingBox();
  const section = await spaces.boundingBox();
  expect(nav && section).toBeTruthy();
  expect(section!.height).toBeLessThanOrEqual(nav!.height * 0.45 + 1);
  const scroller = spaces.locator('[data-slot="split-sidebar-scroll"]');
  expect(await scroller.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(
    true,
  );
  const contentWidth = await scroller.evaluate((element) => element.clientWidth);
  await scroller.hover();
  const thumb = spaces.locator('[data-slot="rail-scrollbar-thumb"]');
  await expect(thumb).toBeVisible();
  const thumbBox = (await thumb.boundingBox())!;
  expect(thumbBox.width).toBe(6);
  expect(thumbBox.x + thumbBox.width).toBeCloseTo(nav!.x + nav!.width);
  expect(await scroller.evaluate((element) => element.clientWidth)).toBe(contentWidth);
  const scrollerBox = (await scroller.boundingBox())!;
  const thumbCenter = thumbBox.x + thumbBox.width / 2;
  await window.mouse.move(thumbCenter, thumbBox.y + thumbBox.height / 2);
  await window.mouse.down();
  await window.mouse.move(thumbCenter, scrollerBox.y + scrollerBox.height - 1);
  await window.mouse.up();
  await expect(spaceRows(group).last()).toBeInViewport();
  const berth = spaceRows(group).filter({ hasText: "berth" });
  await berth.scrollIntoViewIfNeeded();
  await expect(berth).toBeInViewport();
  await expect(spaces.getByRole("button", { name: "Spaces" })).toBeInViewport();
  // Can collapse and expand.
  await spaces.getByRole("button", { name: "Spaces" }).click();
  await expect(spaceRows(spaces)).toHaveCount(0);
  await spaces.getByRole("button", { name: "Spaces" }).click();
  await expect(spaceRows(group)).toHaveCount(23);

  // Rename core-b's Space to sigo: both same-named rows show muted core names, and coreId still does not appear.
  await writeLayout(coreB.socketPath, 1, [space("sp-berth", "sigo")]);
  const sigoRows = spaceRows(group).filter({ hasText: "sigo" });
  await expect(sigoRows).toHaveCount(2);
  await expect(sigoRows.locator('[data-slot="space-core"]')).toHaveText(["core-a", "core-b"]);
  await expect(group.locator('[data-slot="space-core"]')).toHaveCount(2);
  for (const coreId of coreIds) expect(await exposedText(window)).not.toContain(coreId);

  // Group header `+` (SIGO-197 one-step create): skips name prompt, lands in the first core in the group (core-a), appears in sidebar, and is selected.
  // Named automatically from the home directory, with the start directory written to folder, and the first terminal tagged with shared herdr.space / herdr.tab labels.
  // The main area's focused terminal is core-a's probe (cwd is core-a's root): created from its actual cwd and auto-named from the directory name.
  const focusCwd = realpathSync(join(root, "a"));
  const autoName = basename(focusCwd);
  await group.getByRole("button", { name: "New Space on this computer" }).click();
  await expect(spaceRows(group)).toHaveCount(24);
  const created = group.getByRole("button", { name: autoName, exact: true });
  await expect(created).toHaveAttribute("aria-pressed", "true");
  await expect(created.locator('[data-slot="space-core"]')).toHaveCount(0);
  const layoutA = await readLayout(coreA.socketPath);
  const desktopSpace = layoutA.value.spaces.at(-1) as
    | { id: string; name?: string; folder?: string; tabs: { id: string }[] }
    | undefined;
  expect(desktopSpace).toBeDefined();
  expect(desktopSpace?.name).toBeUndefined();
  expect(desktopSpace?.folder).toBe(focusCwd);
  // The first pane of the new Space holds a simultaneously opened terminal (ADR-0008): login shell in the directory, with shared Space / Tab IDs in labels.
  const firstPane = JSON.stringify(desktopSpace).match(/"terminal":"(t\d+)"/)?.[1];
  expect(firstPane).toMatch(/^t(?!7$)\d+$/);
  // This test runs only against a real core: query core directly to verify the terminal is running and labels have the shared IDs.
  if (!coreA.get || !firstPane) throw new Error("需要真实 core 和新终端地址。");
  expect(coreA.get(firstPane)).toMatchObject({
    state: "live",
    labels: { "herdr.space": desktopSpace?.id, "herdr.tab": desktopSpace?.tabs[0]?.id },
  });
  expect((await readLayout(coreB.socketPath)).value.spaces).toHaveLength(1);
  // Main area switches to the new Space: only one unnamed tab (no tab name on new Space, displays main pane's program), no longer sigo's "Main".
  const tabBar = window.getByRole("region", { name: "Tab bar" });
  await expect(tabBar.getByRole("tab")).toHaveCount(1);
  await expect(tabBar.getByRole("tab", { selected: true })).toBeVisible();
  await expect(tabBar.getByRole("tab", { name: "Main" })).toHaveCount(0);
  // Rename later via sidebar Space context menu, and sidebar updates accordingly.
  await group.getByRole("button", { name: autoName, exact: true }).click({ button: "right" });
  await window.getByRole("menuitem", { name: "Rename Space" }).click();
  await window.getByLabel("Space name").fill("本机新建");
  await window.getByLabel("Space name").press("Enter");
  await expect(spaceRows(group).filter({ hasText: "本机新建" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(
    (await readLayout(coreA.socketPath)).value.spaces.find(({ id }) => id === desktopSpace?.id),
  ).toMatchObject({ name: "本机新建", folder: focusCwd });
  console.log("本机新建写入 core-a", { version: layoutA.version, space: desktopSpace?.id });

  // Second local page (another BrowserContext, another Local owner session): verify grouping, same-name core suffix, and `+` with the same component.
  second = await browser.newContext();
  const page = await second.newPage();
  await local.signIn(page);
  await page.goto(local.href);
  const webGroup = page
    .locator('[data-slot="sidebar-spaces"]')
    .getByRole("region", { name: normalizeComputerName(hostname()) });
  await expect(page.locator('[data-slot="computer-spaces"]')).toHaveCount(1, { timeout: 20_000 });
  await expect(spaceRows(webGroup)).toHaveCount(24, { timeout: 20_000 });
  await expect(
    spaceRows(webGroup).filter({ hasText: "sigo" }).locator('[data-slot="space-core"]'),
  ).toHaveText(["core-a", "core-b"]);
  for (const coreId of coreIds) expect(await exposedText(page)).not.toContain(coreId);

  await webGroup.getByRole("button", { name: "New Space on this computer" }).click();
  await expect(spaceRows(webGroup)).toHaveCount(25, { timeout: 20_000 });
  await expect(webGroup.getByRole("button", { name: autoName, exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await webGroup.getByRole("button", { name: autoName, exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename Space" }).click();
  await page.getByLabel("Space name").fill("网页新建");
  await page.getByLabel("Space name").press("Enter");
  await expect(spaceRows(webGroup).filter({ hasText: "网页新建" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const layoutA2 = await readLayout(coreA.socketPath);
  expect(layoutA2.value.spaces.map(({ name }) => name)).toContain("网页新建");
  expect((await readLayout(coreB.socketPath)).value.spaces.map(({ name }) => name)).not.toContain(
    "网页新建",
  );
  console.log("第二个页面新建写入 core-a", { version: layoutA2.version });
  // The first page's sidebar also sees the Space created by the second page (same layout).
  await expect(spaceRows(group).filter({ hasText: "网页新建" })).toHaveCount(1);
});
