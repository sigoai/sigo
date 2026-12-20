import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { LayoutService } from "../../packages/daemon-protocol/src/index.ts";
import { installApiProbe } from "./api-probe.ts";
import { cleanUp, coreRpc, evidenceDir, layoutRpc, startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { nativeKey } from "./desktop-keyboard.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

/** Check whether an external client (rodeo) is installed locally; skip with a clear reason if missing. */
function hasCommand(name: string): boolean {
  try {
    execFileSync("sh", ["-c", `command -v ${name}`], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

// One-step Space creation and terminal lifecycle (SIGO-197): clicking group header `+` on an isolated real core creates a Space,
// initial Tab, and shell at the focused terminal's cwd, auto-named after the directory; closing a Pane keeps the process running and clears shared labels while ending the terminal terminates the process;
// closing the client page leaves layout and running terminals intact so a new page can resume the same terminal.

let local: LocalEnvironment | undefined;
let root: string | undefined;
const cores: Awaited<ReturnType<typeof startCore>>[] = [];

test.afterEach(async () => {
  await cleanUp(
    () => local?.dispose(),
    () => Promise.allSettled(cores.splice(0).map((core) => core.stop())),
    () => root && rmSync(root, { recursive: true, force: true }),
  );
  local = undefined;
  root = undefined;
});

function seed(terminal?: string) {
  return {
    spaces: [
      {
        id: "sp-eng",
        name: "Engineering",
        folder: "",
        tabs: [
          {
            id: "tb-eng",
            name: "Main",
            root: {
              type: "row",
              id: "tb-eng",
              children: [{ id: "p-eng", type: "block", content: terminal ? { terminal } : {} }],
            },
          },
        ],
      },
    ],
  };
}

async function coreTerminalAddresses(socket: string) {
  const reply = await coreRpc(socket, "terminal.list", { all: true });
  expect(reply.error).toBeUndefined();
  return z
    .object({ terminals: z.array(z.object({ address: z.string() })) })
    .parse(reply.result)
    .terminals.map(({ address }) => address);
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return false;
    throw error;
  }
}

async function captureCloseState(page: import("@playwright/test").Page, name: string) {
  if (!process.env.SIGO_EVIDENCE_DIR) return;
  await page.screenshot({ path: join(evidenceDir("SIGO-236"), `${name}.png`) });
}

test("空窗格菜单禁用结束终端", async ({ page }) => {
  root = mkdtempSync("/tmp/sigo-empty-end-");
  const core = await startCore(join(root, "core"), "empty-pane-probe");
  cores.push(core);
  expect(
    (await layoutRpc(core.socketPath, "doc.set", { version: 0, value: seed() })).result,
  ).toEqual({ version: 1 });
  local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
  await local.signIn(page);
  await page.goto(local.href);
  const pane = page.locator('[data-slot="pane-card"]:visible');
  await pane.getByRole("button", { name: "Pane menu" }).click();
  await expect(page.getByRole("menuitem", { name: "End terminal", exact: true })).toBeDisabled();
  await expect(page.getByRole("menuitem", { name: /Close pane/ })).toBeEnabled();
  await captureCloseState(page, "empty-pane-menu");
});

test("关闭窗格后另一 Chromium 查看者接续同一 PTY", async ({ page, browser }) => {
  test.skip(!process.env.SIGO_TEST_HC, "需要隔离测试用的 hc（SIGO_TEST_HC）。");
  root = mkdtempSync("/tmp/sigo-keep-viewer-");
  const core = await startCore(join(root, "core"), "keep-probe");
  cores.push(core);
  expect(
    (await layoutRpc(core.socketPath, "doc.set", { version: 0, value: seed("t7") })).result,
  ).toEqual({ version: 1 });
  local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
  await local.signIn(page);
  await page.goto(local.href);
  const pane = page.locator('[data-slot="pane-card"]:visible');
  await expect(pane).toContainText("keep-probe");
  const before = await core.probe();
  await pane.getByRole("button", { name: "Pane menu" }).click();
  await page.getByRole("menuitem", { name: /Close pane.*keep running/ }).click();
  await expect(pane).toHaveCount(0);
  expect((await layoutRpc(core.socketPath, "doc.get")).result).toMatchObject({
    version: 2,
    value: { spaces: [] },
  });
  expect(await core.probe()).toMatchObject({ pid: before.pid, keys: before.keys });

  const other = await browser.newPage();
  try {
    await local.signIn(other);
    await other.goto(local.href);
    const link = other.getByRole("link", { name: "keep-probe", exact: true });
    await expect(link).toHaveAttribute("href", /\/t7(?:\?|$)/);
    await link.click();
    const screen = other.getByRole("region", { name: "Terminal screen" });
    await expect(screen.locator("canvas")).toBeVisible();
    await expect(other.getByRole("status", { name: "Connecting to the terminal" })).toHaveCount(0);
    await screen.press("Enter");
    await expect(other.locator("[data-terminal-input-active]")).toBeVisible();
    await other.keyboard.press("x");
    await expect.poll(core.probe).toMatchObject({ pid: before.pid, keys: `${before.keys}78` });
    console.log("另一查看者接续", { address: "t7", before, after: await core.probe() });
  } finally {
    await other.close();
  }
});

test("桌面关闭窗格连发只写一次布局 @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1" || !process.env.SIGO_TEST_HC,
    "需要 Electron 图形会话和真实隔离 core",
  );
  root = mkdtempSync("/tmp/sigo-close-repeat-");
  const core = await startCore(join(root, "core"), "close-probe", undefined, {
    extraTerminals: ["remaining-probe"],
  });
  cores.push(core);
  const [remaining] = core.extraAddresses;
  if (!remaining) throw new Error("缺少第二个真实 core 探针。");
  const layout = seed("t7");
  const children = layout.spaces[0]?.tabs[0]?.root.children;
  if (!children) throw new Error("缺少预置布局。");
  children.push({ id: "p-remaining", type: "block", content: { terminal: remaining } });
  expect(
    (await layoutRpc(core.socketPath, "doc.set", { version: 0, value: layout })).result,
  ).toEqual({ version: 1 });
  const app = await launchDesktop(root, undefined, { env: { HC_SOCKET: core.socketPath } });
  try {
    const page = await app.firstWindow();
    const panes = page.locator('[data-slot="pane-card"]:visible');
    await expect(panes).toHaveCount(2);
    const target = panes.filter({ hasText: "close-probe" });
    const output = target.getByRole("region", { name: "Terminal screen" });
    await output.focus();
    await expect(target).toHaveAttribute("data-focused", "true");
    await expect
      .poll(() =>
        app.evaluate(
          ({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById("close-pane")?.enabled,
        ),
      )
      .toBe(true);
    const before = await core.probe();
    await nativeKey(app, "W", process.platform === "darwin" ? ["meta"] : ["control", "shift"], 5);
    await expect(panes).toHaveText([/remaining-probe/]);
    expect((await layoutRpc(core.socketPath, "doc.get")).result).toMatchObject({ version: 2 });
    expect(await core.probe()).toMatchObject({ pid: before.pid, keys: before.keys });
    console.log("桌面关闭窗格连发", {
      address: "t7",
      survivingPane: remaining,
      before,
      after: await core.probe(),
    });
  } finally {
    try {
      // Disconnect viewer streams first before normal app exit.
      console.log("桌面收尾：关闭测试窗口前");
      await Promise.all(app.windows().map((window) => window.close()));
      console.log("桌面收尾：app.close 前");
      await app.close();
      console.log("桌面收尾：app.close 后");
    } finally {
      console.log("桌面收尾：隔离 core stop 前");
      await core.stop();
      cores.splice(cores.indexOf(core), 1);
      console.log("桌面收尾：隔离 core stop 后");
    }
  }
});

test("结束终端先确认，取消后继续运行", async ({ page }) => {
  test.skip(!process.env.SIGO_TEST_HC, "需要隔离测试用的 hc（SIGO_TEST_HC）。");
  root = mkdtempSync("/tmp/sigo-confirm-end-");
  mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
  const core = await startCore(
    join(root, "core"),
    "confirm-probe",
    join(root, "herdr-core", "confirm.sock"),
  );
  cores.push(core);
  const probe = await installApiProbe(page);
  local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
  await local.signIn(page);
  await page.goto(local.href);
  const link = page.getByRole("link", { name: "confirm-probe" });
  await expect(link).toBeVisible({ timeout: 20_000 });
  const address = (await link.getAttribute("href"))?.split("/").at(-1);
  if (!address || !core.get) throw new Error("缺少真实 core 探针。");
  const before = await core.probe();
  const pid = before.pid;
  if (pid === undefined) throw new Error("隔离探针未报告 PID。");
  expect(processAlive(pid)).toBe(true);
  expect(await coreTerminalAddresses(core.socketPath)).toContain(address);
  expect(
    (await layoutRpc(core.socketPath, "doc.set", { version: 0, value: seed(address) })).result,
  ).toEqual({ version: 1 });
  const pane = page.locator('[data-slot="pane-card"]:visible');
  await expect(pane).toContainText("confirm-probe", { timeout: 20_000 });
  await page.getByRole("button", { name: "Jump to terminal or Space" }).click();
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await palette.getByPlaceholder("Search or run a command").fill("End terminal");
  await palette.getByRole("option", { name: /^End terminal/ }).click();
  const dialog = page.getByRole("dialog", { name: "End terminal?" });
  await expect(dialog).toBeVisible();
  await captureCloseState(page, "confirm-end");
  expect(core.get(address).state).toBe("live");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(core.get(address).state).toBe("live");
  expect(await core.probe()).toMatchObject({ pid: before.pid });
  expect((await layoutRpc(core.socketPath, "doc.get")).result.version).toBe(1);
  await pane.getByRole("button", { name: "Pane menu" }).click();
  await page.getByRole("menuitem", { name: "End terminal" }).click();
  await probe.lose(LayoutService.method.editLayout.path, '"disposition":"end"');
  await page
    .getByRole("dialog", { name: "End terminal?" })
    .getByRole("button", { name: "End terminal" })
    .click();
  await expect.poll(() => coreTerminalAddresses(core.socketPath)).not.toContain(address);
  await expect.poll(() => processAlive(pid)).toBe(false);
  expect((await layoutRpc(core.socketPath, "doc.get")).result.version).toBe(2);
  await expect(
    page.getByText("Layout change was not confirmed. Check the layout and terminal status."),
  ).toBeVisible();
  await captureCloseState(page, "end-unconfirmed");
  console.log("确认后真实退出", { address, pid: before.pid, listed: false, processAlive: false });
  expect(
    (await probe.requests(LayoutService.method.editLayout.path)).filter(({ body }) =>
      JSON.stringify(body).includes('"disposition":"end"'),
    ),
  ).toHaveLength(1);
});

test("确认 A 后同窗格换成 B，冲突后不结束 B 且要求重新确认", async ({ page }) => {
  test.skip(!process.env.SIGO_TEST_HC, "需要隔离测试用的 hc（SIGO_TEST_HC）。");
  root = mkdtempSync("/tmp/sigo-end-conflict-");
  mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
  const core = await startCore(
    join(root, "core"),
    "conflict-probe-a",
    join(root, "herdr-core", "core.sock"),
    {
      extraTerminals: ["conflict-probe-b"],
    },
  );
  cores.push(core);
  const probe = await installApiProbe(page);
  local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
  await local.signIn(page);
  await page.goto(local.href);
  const linkA = page.getByRole("link", { name: "conflict-probe-a" });
  const linkB = page.getByRole("link", { name: "conflict-probe-b" });
  await expect(linkA).toBeVisible({ timeout: 20_000 });
  await expect(linkB).toBeVisible();
  const addressA = (await linkA.getAttribute("href"))?.split("/").at(-1);
  const addressB = (await linkB.getAttribute("href"))?.split("/").at(-1);
  if (!addressA || !addressB || !core.get) throw new Error("缺少真实 core 探针。");
  expect(
    (await layoutRpc(core.socketPath, "doc.set", { version: 0, value: seed(addressA) })).result,
  ).toEqual({ version: 1 });
  const pane = page.locator('[data-slot="pane-card"]:visible');
  await expect(pane).toContainText("conflict-probe-a", { timeout: 20_000 });
  await pane.getByRole("button", { name: "Pane menu" }).click();
  await page.getByRole("menuitem", { name: "End terminal" }).click();
  const dialog = page.getByRole("dialog", { name: "End terminal?" });
  await expect(dialog).toBeVisible();
  await probe.hold(LayoutService.method.editLayout.path, '"disposition":"end"');
  await dialog.getByRole("button", { name: "End terminal" }).click();
  await expect.poll(() => probe.held()).toBe(1);
  expect(
    (await layoutRpc(core.socketPath, "doc.set", { version: 1, value: seed(addressB) })).result,
  ).toEqual({ version: 2 });
  await probe.release();
  await expect(
    page.getByText("Layout changed. Select the terminal again and confirm ending it."),
  ).toBeVisible();
  await expect(pane).toContainText("conflict-probe-b", { timeout: 20_000 });
  expect(core.get(addressA).state).toBe("live");
  expect(core.get(addressB).state).toBe("live");
  expect(
    (await probe.requests(LayoutService.method.editLayout.path)).filter(({ body }) =>
      JSON.stringify(body).includes('"disposition":"end"'),
    ),
  ).toHaveLength(1);
  expect((await layoutRpc(core.socketPath, "doc.get")).result.version).toBe(2);
});

test("「＋」按焦点 cwd 建 Space；关闭窗格保留运行并清共享标签，结束终端才结束；关页面后终端仍可接续", async ({
  page,
}) => {
  test.skip(!process.env.SIGO_TEST_HC, "需要隔离测试用的 hc（SIGO_TEST_HC）。");
  test.setTimeout(120_000);
  root = mkdtempSync("/tmp/sigo-space-life-");
  mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
  // Probe is the focused terminal in main stage, with cwd at coreRoot: creating a new Space should use this directory instead of an empty home dir.
  // Unique directory prefix ensures auto-naming cannot collide with other core/a fixture directories (SIGO-195 review B8).
  const coreRoot = join(root, `space-auto-${randomUUID().slice(0, 8)}`);
  const core = await startCore(coreRoot, "life-probe", join(root, "herdr-core", "life.sock"));
  cores.push(core);
  const focusCwd = realpathSync(coreRoot);
  const autoName = basename(focusCwd);
  expect(autoName).toMatch(/^space-auto-/);
  const facts = (address: string) => {
    if (!core.get) throw new Error("这条用例只跑真实 core。");
    return core.get(address);
  };

  // Existing Space's Pane holds the probe; it is the focused terminal before clicking `+`.
  const probeHref = await (async () => {
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    await local.signIn(page);
    await page.goto(local.href);
    const link = page.getByRole("link", { name: "life-probe" });
    await expect(link).toBeVisible({ timeout: 20_000 });
    return (await link.getAttribute("href")) ?? "";
  })();
  const probeAddress = probeHref.split("/").at(-1);
  if (!probeAddress) throw new Error("链接缺少终端地址。");
  expect(
    (await layoutRpc(core.socketPath, "doc.set", { version: 0, value: seed(probeAddress) })).result,
  ).toEqual({ version: 1 });

  const sidebar = page.getByRole("complementary", { name: "Sidebar" });
  // The local unit is called a Space in the sidebar (ADR-0056).
  await expect(sidebar.getByRole("button", { name: "Spaces", exact: true })).toBeVisible();
  await expect(sidebar.getByText(/\bProjects\b/)).toHaveCount(0);
  const group = page.locator('[data-slot="sidebar-spaces"]').getByRole("region", { name: /./ });
  await expect(group.locator('[data-slot="space-row"]')).toHaveCount(1, { timeout: 20_000 });
  await expect(page.locator('[data-slot="pane-card"]').first()).toContainText("life-probe", {
    timeout: 20_000,
  });
  await group.getByRole("button", { name: "New Space on this computer" }).click();

  // New Space: auto-named, folder is the focused terminal's actual cwd, and first Pane has a new focused terminal.
  await expect(sidebar.getByRole("button", { name: autoName, exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
    { timeout: 20_000 },
  );
  await expect(page.getByRole("tablist", { name: `${autoName} tabs` })).toBeVisible();
  const afterCreate = (await layoutRpc(core.socketPath, "doc.get")).result as {
    version: number;
    value: {
      spaces: {
        id: string;
        name?: string;
        folder?: string;
        tabs: { id: string; root: { children: { content?: { terminal?: string } }[] } }[];
      }[];
    };
  };
  const created = afterCreate.value.spaces.at(-1)!;
  expect(created.id).not.toBe("sp-eng");
  expect(created.name).toBeUndefined();
  expect(created.folder).toBe(focusCwd);
  const address = created.tabs[0]?.root.children[0]?.content?.terminal;
  expect(address).toMatch(/^t\d+$/);
  expect(facts(address!)).toMatchObject({
    state: "live",
    labels: { "herdr.space": created.id, "herdr.tab": created.tabs[0]?.id },
  });
  await expect(
    page
      .locator('[data-slot="pane-card"]:visible')
      .getByRole("region", { name: "Terminal screen" }),
  ).toBeVisible({ timeout: 20_000 });
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            document.activeElement?.closest('[data-slot="pane-card"]') !== null &&
            document.activeElement !== document.body,
        ),
      { timeout: 20_000 },
    )
    .toBe(true);

  // Rename later via sidebar Space context menu; clearing the explicit name restores directory-based auto-naming.
  await sidebar.getByRole("button", { name: autoName, exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
  await page.getByLabel("Space name").fill("临时名");
  await page.getByLabel("Space name").press("Enter");
  await expect(sidebar.getByRole("button", { name: "临时名", exact: true })).toBeVisible();
  await sidebar.getByRole("button", { name: "临时名", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
  await page.getByLabel("Space name").fill("");
  await page.getByLabel("Space name").press("Enter");
  await expect(sidebar.getByRole("button", { name: autoName, exact: true })).toBeVisible();
  const renamed = (await layoutRpc(core.socketPath, "doc.get")).result.value as {
    spaces: { id: string; name?: string }[];
  };
  expect(renamed.spaces.find(({ id }) => id === created.id)).toMatchObject({ name: "" });

  // Close pane (keep running): removed from layout, terminal keeps running, shared labels are cleared so another client won't reattach via stale labels.
  await page
    .locator('[data-slot="pane-card"]:visible')
    .getByRole("button", { name: "Pane menu" })
    .click();
  await page.getByRole("menuitem", { name: "Close pane" }).click();
  await expect(page.locator('[data-slot="pane-card"]')).toHaveCount(1, { timeout: 20_000 });
  expect(facts(address!)).toMatchObject({ state: "live" });
  expect(facts(address!).labels ?? {}).not.toHaveProperty("herdr.space");
  expect(facts(address!).labels ?? {}).not.toHaveProperty("herdr.tab");

  // Create another Space and end its terminal: removed from layout, process exits, and it disappears from the directory.
  await page
    .locator('[data-slot="sidebar-spaces"]')
    .getByRole("button", { name: "New Space on this computer" })
    .click();
  await expect(page.getByRole("tablist", { name: `${autoName} tabs` })).toBeVisible({
    timeout: 20_000,
  });
  const endedLayout = (await layoutRpc(core.socketPath, "doc.get")).result.value as {
    spaces: {
      id: string;
      tabs: { root: { children: { content?: { terminal?: string } }[] } }[];
    }[];
  };
  const newest = endedLayout.spaces.at(-1)!;
  expect(newest.id).not.toBe("sp-eng");
  const endedAddress = newest.tabs[0]?.root.children[0]?.content?.terminal;
  expect(endedAddress).toMatch(/^t\d+$/);
  await page
    .locator('[data-slot="pane-card"]:visible')
    .getByRole("button", { name: "Pane menu" })
    .click();
  // Its shell sits at the prompt, so ending it needs no confirmation (Design Decision 0153).
  await page.getByRole("menuitem", { name: "End terminal" }).click();
  await expect(page.getByRole("dialog", { name: "End terminal?" })).toHaveCount(0);
  await expect
    .poll(() => coreTerminalAddresses(core.socketPath), { timeout: 20_000 })
    .not.toContain(endedAddress);
  await expect(page.locator('[data-slot="pane-card"]')).toHaveCount(1, { timeout: 20_000 });

  // Close client page: layout stays intact, the terminal closed with "keep running" is still running in core, and another client can resume it.
  await page.close();
  const keptLayout = (await layoutRpc(core.socketPath, "doc.get")).result.value as {
    spaces: { id: string }[];
  };
  expect(keptLayout.spaces.map(({ id }) => id)).toEqual(["sp-eng"]);
  expect(facts(address!)).toMatchObject({ state: "live" });
  expect(facts(address!).labels ?? {}).not.toHaveProperty("herdr.space");
});

test("两个标签的 Space：关标签 A（保留运行）只清 A 的终端标签，B 的终端和标签不变", async ({
  page,
}) => {
  test.skip(!process.env.SIGO_TEST_HC, "需要隔离测试用的 hc（SIGO_TEST_HC）。");
  test.setTimeout(120_000);
  root = mkdtempSync("/tmp/sigo-space-tabs-");
  mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
  const core = await startCore(
    join(root, "core"),
    "tabs-probe",
    join(root, "herdr-core", "tabs.sock"),
  );
  cores.push(core);
  const facts = (address: string) => {
    if (!core.get) throw new Error("这条用例只跑真实 core。");
    return core.get(address);
  };
  local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
  await local.signIn(page);
  await page.goto(local.href);
  const sidebar = page.locator('[data-slot="sidebar-spaces"]');
  await expect(sidebar.getByRole("button", { name: "New Space on this computer" })).toBeVisible({
    timeout: 20_000,
  });
  await sidebar.getByRole("button", { name: "New Space on this computer" }).click();
  const tabBar = page.getByRole("region", { name: "Tab bar" });
  await expect(tabBar.getByRole("tab")).toHaveCount(1, { timeout: 20_000 });

  // Create a new terminal in a second Tab.
  await page.getByRole("button", { name: "New terminal" }).click();
  const dialog = page.getByRole("dialog", { name: "New terminal" });
  await dialog.getByRole("radio", { name: /shell/ }).click();
  await dialog.getByLabel("Task name").fill("B");
  await dialog.getByRole("button", { name: /Create/ }).click();
  await expect(tabBar.getByRole("tab")).toHaveCount(2, { timeout: 20_000 });

  const before = (await layoutRpc(core.socketPath, "doc.get")).result as {
    version: number;
    value: {
      spaces: {
        id: string;
        tabs: {
          id: string;
          name?: string;
          root: { children: { content?: { terminal?: string } }[] };
        }[];
      }[];
    };
  };
  const space = before.value.spaces[0]!;
  expect(space.tabs).toHaveLength(2);
  const [firstTab, secondTab] = space.tabs;
  const firstAddress = firstTab?.root.children[0]?.content?.terminal;
  const secondAddress = secondTab?.root.children[0]?.content?.terminal;
  expect(firstAddress).toMatch(/^t\d+$/);
  expect(secondAddress).toMatch(/^t\d+$/);
  expect(facts(secondAddress!)).toMatchObject({
    state: "live",
    labels: { "herdr.space": space.id, "herdr.tab": secondTab?.id },
  });

  // Right-click the first Tab to close (keep running): clears only its terminal labels while the second Tab's terminal remains in the doc with labels intact.
  await tabBar.getByRole("tab").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Close tab" }).click();
  await expect(tabBar.getByRole("tab")).toHaveCount(1, { timeout: 20_000 });
  await expect(tabBar.getByRole("tab")).toHaveText(/B/);
  expect(facts(firstAddress!)).toMatchObject({ state: "live" });
  expect(facts(firstAddress!).labels ?? {}).not.toHaveProperty("herdr.space");
  expect(facts(secondAddress!)).toMatchObject({
    state: "live",
    labels: { "herdr.space": space.id, "herdr.tab": secondTab?.id },
  });
  const after = (await layoutRpc(core.socketPath, "doc.get")).result as {
    value: { spaces: { tabs: { id: string }[] }[] };
  };
  expect(after.value.spaces[0]?.tabs.map(({ id }) => id)).toEqual([secondTab?.id]);
});

test("真实 core：Sigo 新建 Space 时 rodeo 终端共用同一份 herdr-app（SIGO_TEST_THREE_CLIENTS=1）", async ({
  page,
}) => {
  test.skip(
    process.env.SIGO_TEST_THREE_CLIENTS !== "1" || !process.env.SIGO_TEST_HC,
    "设 SIGO_TEST_THREE_CLIENTS=1 且安装 rodeo 时跑真实多端。",
  );
  test.skip(!hasCommand("rodeo"), "本机没有 rodeo。");
  test.setTimeout(180_000);
  // This test has no pre-seeded Space; when there is no focused terminal, creating a new Space falls back to Host daemon's HOME (which is root);
  // give root a unique prefix so auto-naming and doc folder are distinguishable (SIGO-195 review B8).
  root = mkdtempSync("/tmp/space-auto-");
  mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
  const coreRoot = join(root, "core");
  const socketPath = join(root, "herdr-core", "three.sock");
  const core = await startCore(coreRoot, "three-probe", socketPath);
  cores.push(core);
  // Without a pre-seeded Space, a new Space falls back to Host daemon's HOME (root), so auto-name is root's unique directory name.
  const focusCwd = root;
  const autoName = basename(realpathSync(root));
  expect(autoName).toMatch(/^space-auto-/);
  const facts = (address: string) => {
    if (!core.get) throw new Error("这条用例只跑真实 core。");
    return core.get(address);
  };
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: coreRoot,
    HC_SESSION: basename(coreRoot),
    HC_SOCKET: socketPath,
    XDG_RUNTIME_DIR: coreRoot,
    XDG_CONFIG_HOME: coreRoot,
    XDG_STATE_HOME: coreRoot,
    XDG_DATA_HOME: coreRoot,
    XDG_CACHE_HOME: coreRoot,
  };
  const hc = (...args: string[]) =>
    execFileSync(process.env.SIGO_TEST_HC!, args, {
      env,
      cwd: coreRoot,
      encoding: "utf8",
      timeout: 30_000,
    });
  local = await startLocalEnvironment({ root, coreSocket: socketPath });
  await local.signIn(page);
  await page.goto(local.href);
  await expect(page.getByRole("link", { name: "three-probe" })).toBeVisible({ timeout: 20_000 });

  // rodeo: runs inside a terminal on the same core with nested allowed, reading the same herdr-app document as Sigo.
  mkdirSync(join(coreRoot, "rodeo"), { recursive: true });
  writeFileSync(join(coreRoot, "rodeo", "config.toml"), "[experimental]\nallow_nested = true\n");
  const rodeo = JSON.parse(
    hc("run", "--json", "--bg", "--no-parent", "--no-notify", "--name", "rodeo", "rodeo"),
  ) as { address: string };
  try {
    // Record Space IDs before clicking; external clients also write the doc, so identify only the newly created one.
    const before = (
      (await layoutRpc(socketPath, "doc.get")).result as { value?: { spaces?: { id: string }[] } }
    ).value;
    const beforeIds = new Set((before?.spaces ?? []).map(({ id }) => id));

    await page
      .locator('[data-slot="sidebar-spaces"]')
      .getByRole("button", { name: "New Space on this computer" })
      .click();
    await expect(
      page
        .locator('[data-slot="sidebar-spaces"]')
        .getByRole("button", { name: autoName, exact: true }),
    ).toHaveAttribute("aria-pressed", "true", { timeout: 30_000 });

    let createdId = "";
    await expect
      .poll(
        async () => {
          const value = (
            (await layoutRpc(socketPath, "doc.get")).result as {
              value?: { spaces?: { id: string; folder?: string }[] };
            }
          ).value;
          const created = (value?.spaces ?? []).find(
            ({ id, folder }) => !beforeIds.has(id) && folder === focusCwd,
          );
          createdId = created?.id ?? "";
          return createdId;
        },
        { timeout: 30_000 },
      )
      .not.toBe("");
    const layout = (await layoutRpc(socketPath, "doc.get")).result as {
      version: number;
      value: {
        spaces: {
          id: string;
          name?: string;
          folder?: string;
          tabs: { id: string; root: { children: { content?: { terminal?: string } }[] } }[];
        }[];
      };
    };
    const created = layout.value.spaces.find(({ id }) => id === createdId)!;
    // Blank name auto-names after directory; doc folder is the actual launch directory.
    expect(created).toMatchObject({ folder: focusCwd });
    expect(created.folder).toBe(focusCwd);
    expect(created.name).toBeUndefined();
    const address = created.tabs[0]?.root.children[0]?.content?.terminal;
    expect(address).toMatch(/^t\d+$/);
    // Sigo's Space and Tab IDs are preserved verbatim, terminal keeps shared labels, and rodeo's terminal is actually live.
    expect(facts(address!)).toMatchObject({
      state: "live",
      labels: { "herdr.space": created.id, "herdr.tab": created.tabs[0]?.id },
    });
    await expect
      .poll(
        () => {
          try {
            return facts(rodeo.address).state;
          } catch {
            return "missing";
          }
        },
        { timeout: 15_000, intervals: [250, 500, 1000] },
      )
      .toBe("live");
    expect(layout.version).toBeGreaterThan(0);
    const rodeoVersion = execFileSync("rodeo", ["--version"], { env, encoding: "utf8" }).trim();
    const hcVersion = execFileSync(process.env.SIGO_TEST_HC!, ["--version"], {
      env,
      encoding: "utf8",
    }).trim();
    console.log("Sigo 与 rodeo 共用布局", {
      hc: hcVersion,
      rodeo: rodeoVersion,
      rodeoTerminal: rodeo.address,
      space: created.id,
      terminal: address,
      folder: created.folder,
      version: layout.version,
    });
    await page.screenshot({ path: join(evidenceDir("SIGO-197"), "three-clients-rodeo.png") });
  } finally {
    hc("kill", rodeo.address);
  }
});
