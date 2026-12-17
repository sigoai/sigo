// Continue Spaces on `hc machine` from the same workbench (SIGO-200): a Machine target's shared layout,
// Tabs, and Terminals route via the local core's `machine/` prefix; duplicate discovery entries for the
// same target collapse to one; disconnect shows status and recovery catches up with the latest layout.
// Uses protocol fixture by default (runs without SIGO_TEST_HC). Real core has no pre-configured Machine targets, so this covers fixture scenarios.
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { LayoutService } from "../../packages/daemon-protocol/src/index.ts";
import { installApiProbe } from "./api-probe.ts";
import { startCoreFaultProxy, type CoreFaultProxy } from "./core-fault-fixture.ts";
import { captureScreen, cleanUp, coreRpc, layoutRpc, SHOWN, startCore } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { waitForScene } from "./scene-fixture.ts";

let root: string | undefined;
let local: LocalEnvironment | undefined;
const proxies: CoreFaultProxy[] = [];
const cores: Awaited<ReturnType<typeof startCore>>[] = [];

test.afterEach(async () => {
  await cleanUp(
    () => local?.dispose(),
    () => Promise.allSettled(proxies.splice(0).map((proxy) => proxy.stop())),
    () => Promise.allSettled(cores.splice(0).map((core) => core.stop())),
    () => root && rmSync(root, { recursive: true, force: true }),
  );
  local = undefined;
  root = undefined;
});

type Loose = Record<string, any>;

function pane(id: string, terminal: string): Loose {
  return { id, type: "block", content: { terminal } };
}

function space(id: string, name: string, terminal: string, folder: string): Loose {
  return {
    id,
    name,
    folder,
    tabs: [
      {
        id: `tb-${id}`,
        name: `${name}标签`,
        root: { id: `g-${id}`, type: "row", children: [pane(`p-${id}`, terminal)] },
      },
    ],
  };
}

const rowNamed = (page: Page, name: string) =>
  page
    .locator('[data-slot="sidebar-spaces"]')
    .locator('[data-slot="space-row"]')
    .filter({ hasText: name });

async function coreIds(page: Page) {
  return page.evaluate(async () => {
    const response = await fetch("/api/terminals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const directory = (await response.json()) as {
      cores: { coreId: string; machine?: { name: string; state: string } }[];
    };
    return directory.cores;
  });
}

async function readMachineDocument(socketPath: string, machine: string) {
  return (await layoutRpc(socketPath, "doc.get", { on: machine })).result as {
    version: number;
    value: Loose;
  };
}

test("同一台 hc machine 经多条入口发现只留可用的那条；打开的是目标机上的 Space、标签和终端", async ({
  page,
}) => {
  test.skip(Boolean(process.env.SIGO_TEST_HC), "机器目标只在协议夹具里预置。");
  root = mkdtempSync("/tmp/hbds-machine-spaces-");
  const machineDoc = {
    version: 1,
    value: {
      spaces: [space("sp-remote", "远端", "t1", "/srv/app")],
    },
  };
  const core = await startCore(join(root, "core-a"), "probe-a", join(root, "core-a.sock"), {
    machines: [
      // Older unreachable entry with the same ID appears first: must not shadow the later connected entry.
      {
        name: "tx",
        id: "machine-tx",
        state: "unreachable",
        since: Date.now() - 60_000,
        terminals: [{ address: "t9", name: "stale shell", cwd: "/srv/app" }],
      },
      {
        name: "tx-ok",
        id: "machine-tx",
        document: machineDoc,
        terminals: [{ address: "t1", name: "远端 shell", cwd: "/srv/app" }],
      },
      // Same machine discovered again under another name: same permanent ID must merge into one entry.
      {
        name: "tx-alias",
        id: "machine-tx",
        terminals: [{ address: "t8", name: "alias shell", cwd: "/srv/app" }],
      },
    ],
  });
  cores.push(core);
  await layoutRpc(core.socketPath, "doc.set", {
    version: 0,
    value: { spaces: [space("sp-local", "本地", "t7", "/local")] },
  });
  local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
  await local.signIn(page);
  const screen = await captureScreen(page);
  // Keep this viewer observing so the remote grid follows polling instead of a local control lease.
  await page.addInitScript(() => {
    Document.prototype.hasFocus = () => false;
  });
  await page.goto(local.href);

  // Same target appears once: only tx's Space row appears among machine names, and directory lists one machine core.
  await expect(rowNamed(page, "远端")).toHaveCount(1);
  await expect(rowNamed(page, "本地")).toHaveCount(1);
  await expect(rowNamed(page, "远端").locator('[data-slot="space-machine"]')).toHaveText("tx-ok");
  const directory = await coreIds(page);
  expect(directory.filter(({ machine }) => machine)).toHaveLength(1);
  expect(directory.find(({ machine }) => machine)?.machine).toMatchObject({
    name: "tx-ok",
    state: "connected",
  });

  // Open Machine target's Space: Tab and Pane come from remote layout, Terminal connects via local core's `tx/t1` prefix.
  await rowNamed(page, "远端").click();
  const tabBar = page.getByRole("region", { name: "Tab bar" });
  await expect(tabBar.getByRole("tab", { name: "远端标签" })).toBeVisible();
  const pane = page.getByRole("region", { name: "远端 shell terminal" });
  // Verify target Terminal bytes actually reach the canvas, not just the title.
  await waitForScene(page, { until: "painted", target: pane, read: screen, text: "KEYS[" });
  // Machine observation stream has `resize_notifications:false`: after controller resizes, observer updates dimensions via polling.
  await expect(pane).toContainText("200×120");
  core.resizeTerminal?.("tx-ok/t1", 120, 40);
  await expect(pane).toContainText("120×40", { timeout: 10_000 });
});

test("两台机器上相同路径、同名 Space 和相同布局 ID 各自独立", async ({ page }) => {
  test.skip(Boolean(process.env.SIGO_TEST_HC), "机器目标只在协议夹具里预置。");
  root = mkdtempSync("/tmp/hbds-machine-same-");
  const shared = (terminal: string) => ({
    spaces: [space("sp-same", "同名", terminal, "/srv/app")],
  });
  const core = await startCore(join(root, "core-a"), "probe-a", join(root, "core-a.sock"), {
    machines: [
      {
        name: "alpha",
        id: "machine-alpha",
        document: { version: 1, value: shared("t1") },
        terminals: [{ address: "t1", name: "alpha shell", cwd: "/srv/app" }],
      },
      {
        name: "beta",
        id: "machine-beta",
        document: { version: 1, value: shared("t1") },
        terminals: [{ address: "t1", name: "beta shell", cwd: "/srv/app" }],
      },
    ],
  });
  cores.push(core);
  local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
  await local.signIn(page);
  await page.goto(local.href);

  // Same-named Spaces across two machines: both rows appear, each tagged with its machine name.
  const rows = rowNamed(page, "同名");
  await expect(rows).toHaveCount(2);
  const alpha = rows.filter({ hasText: "alpha" });
  const beta = rows.filter({ hasText: "beta" });
  await expect(alpha).toHaveCount(1);
  await expect(beta).toHaveCount(1);
  // Machine row shows only the machine name without repeating an identical core name (review L12).
  await expect(alpha.locator('[data-slot="space-machine"]')).toHaveText("alpha");
  await expect(alpha.locator('[data-slot="space-core"]')).toHaveCount(0);
  await expect(rows.getByText("alpha alpha")).toHaveCount(0);

  // Both machines stay mounted in separate layers (ADR-0028): inspect only the foreground layer.
  const panes = page.locator(`[data-slot="pane-card"]${SHOWN}`);
  await rows.filter({ hasText: "alpha" }).click();
  await expect(panes).toContainText("alpha shell");
  await rows.filter({ hasText: "beta" }).click();
  await expect(panes).toContainText("beta shell");
});

test("在线但没有 Space 的机器有可见入口，新建落在目标机", async ({ page }) => {
  test.skip(Boolean(process.env.SIGO_TEST_HC), "机器目标只在协议夹具里预置。");
  root = mkdtempSync("/tmp/hbds-machine-empty-");
  const core = await startCore(join(root, "core-a"), "probe-a", join(root, "core-a.sock"), {
    extraTerminals: [{ name: "local-focus", cwd: "/local-cwd" }],
    machines: [
      { name: "empty", id: "machine-empty", document: { version: 0, value: null } },
      {
        name: "selected",
        id: "machine-selected",
        document: {
          version: 1,
          value: { spaces: [space("sp-selected", "机器焦点", "t1", "/remote")] },
        },
        terminals: [{ address: "t1", name: "selected-shell" }],
      },
    ],
  });
  cores.push(core);
  // Local host already has a Space with a focused Terminal: empty machine entry must not leak that core's cwd to the Machine target (review M1).
  await layoutRpc(core.socketPath, "doc.set", {
    version: 0,
    value: { spaces: [space("sp-local-focus", "本地焦点", "t8", "/local-cwd")] },
  });
  const proxy = await startCoreFaultProxy(core.socketPath, join(root, "proxy.sock"));
  proxies.push(proxy);
  local = await startLocalEnvironment({ root, coreSocket: proxy.socketPath });
  await local.signIn(page);
  await page.goto(local.href);
  await rowNamed(page, "本地焦点").click();
  await expect(page.locator(`[data-slot="pane-card"]${SHOWN}`)).toBeVisible();

  // An empty machine has no space-row, yet still provides a visible entry inside its group.
  const entry = page.locator('[data-slot="space-machine-empty"][data-target="empty"]');
  await expect(entry).toBeVisible();
  const create = entry.getByRole("button", { name: "New Space on empty" });
  await expect(create).toBeEnabled();
  const selected = rowNamed(page, "机器焦点");
  await selected.click();
  await expect(selected).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.getByRole("region", { name: "selected-shell terminal", exact: true }),
  ).toBeVisible();
  core.setMachineState?.("selected", "unreachable", Date.now());
  await expect(
    page.locator('[data-slot="space-machine-status"][data-target="selected"]'),
  ).toBeVisible();
  await expect(create).toBeEnabled();
  // While host core is disconnected, empty machine entry disables with Environment state and re-enables on recovery (directory syncs via /api/environment/stream).
  proxy.setFreezeControl(true);
  proxy.closeAllConnections();
  await expect(create).toBeDisabled({ timeout: 20_000 });
  proxy.setFreezeControl(false);
  await expect(create).toBeEnabled({ timeout: 30_000 });
  await create.click();
  await expect
    .poll(async () => (await readMachineDocument(core.socketPath, "empty")).value?.spaces.length, {
      timeout: 10_000,
    })
    .toBe(1);
  const created = (await readMachineDocument(core.socketPath, "empty")).value.spaces[0];
  expect(created.folder).toBeUndefined();
  expect(created.folder).not.toBe("/local-cwd");
  expect(created.tabs[0].root.children[0].content.terminal).toMatch(/^t\d+$/);
  const localDocument = (await layoutRpc(core.socketPath, "doc.get")).result as { value: Loose };
  expect(localDocument.value?.spaces.map(({ id }: { id: string }) => id)).toEqual([
    "sp-local-focus",
  ]);
});

test("机器已连接但布局首读失败时，不显示会重复建的空入口", async ({ page }) => {
  test.skip(Boolean(process.env.SIGO_TEST_HC), "机器目标只在协议夹具里预置。");
  root = mkdtempSync("/tmp/hbds-machine-layout-error-");
  const core = await startCore(join(root, "core-a"), "probe-a", join(root, "core-a.sock"), {
    machines: [
      {
        name: "tx",
        id: "machine-tx",
        document: { version: 1, value: { spaces: [space("sp-remote", "已有", "t1", "/srv/app")] } },
        terminals: [{ address: "t1", name: "远端 shell", cwd: "/srv/app" }],
      },
    ],
  });
  cores.push(core);
  // Neither the read nor the subscription may deliver the machine's layout.
  await installApiProbe(page, {
    initialTopicHold: LayoutService.method.watchLayout.path,
    rejectResponses: [
      {
        path: LayoutService.method.readLayout.path,
        match: '"machine-tx"',
        status: 503,
        value: { error: "layout_unavailable" },
        repeat: true,
      },
    ],
  });
  local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
  await local.signIn(page);
  await page.goto(local.href);

  await expect(page.locator('[data-slot="space-machine-empty"][data-target="tx"]')).toHaveCount(0);
  await expect(rowNamed(page, "已有")).toHaveCount(0);
});

test("Create menu creates a Space and shell on the active machine target", async ({ page }) => {
  test.skip(Boolean(process.env.SIGO_TEST_HC), "Uses the preconfigured machine protocol fixture");
  root = mkdtempSync("/tmp/hbds-machine-create-");
  const core = await startCore(join(root, "core-a"), "probe-a", join(root, "core-a.sock"), {
    machines: [
      {
        name: "tx",
        id: "machine-tx",
        document: { version: 1, value: { spaces: [space("sp-remote", "远端", "t1", "/srv/app")] } },
        terminals: [{ address: "t1", name: "远端 shell", cwd: "/srv/app" }],
        exec: ({ argv }) =>
          argv[0] === "test" && argv[1] === "-d" && argv[2] === "/srv/app"
            ? { code: 0 }
            : { code: 1 },
      },
    ],
  });
  cores.push(core);
  await layoutRpc(core.socketPath, "doc.set", {
    version: 0,
    value: { spaces: [space("sp-local", "本地", "t7", "/local")] },
  });
  local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
  await local.signIn(page);
  await page.goto(local.href);
  await rowNamed(page, "远端").click();
  await expect(rowNamed(page, "远端")).toHaveAttribute("aria-pressed", "true");

  await page
    .getByRole("region", { name: "Tab bar" })
    .getByRole("button", { name: "Create", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "New Space", exact: true }).click();

  // Target document gains a Space with folder resolved remotely and Terminal address using target's own t2.
  await expect
    .poll(async () => (await readMachineDocument(core.socketPath, "tx")).value.spaces.length, {
      timeout: 10_000,
    })
    .toBe(2);
  const document = await readMachineDocument(core.socketPath, "tx");
  const created = document.value.spaces.find(({ id }: { id: string }) => id !== "sp-remote");
  expect(created.folder).toBe("/srv/app");
  expect(created.tabs[0].root.children[0].content.terminal).toBe("t2");
  expect(core.machineAddresses?.("tx")).toEqual(["t1", "t2"]);
  expect(
    (await coreRpc(core.socketPath, "terminal.get", { terminal: "tx/t2" })).result,
  ).toMatchObject({
    argv: [],
    cwd: "/srv/app",
  });
  await expect(page.getByRole("tablist", { name: "app tabs" }).getByRole("tab")).toHaveCount(1);

  // Local core's shared layout gains no Space: creation occurred only on the Machine target.
  const localDocument = (await layoutRpc(core.socketPath, "doc.get")).result as {
    value: Loose;
  };
  expect(localDocument.value.spaces.map(({ id }: { id: string }) => id)).toEqual(["sp-local"]);
  await expect(rowNamed(page, "远端")).toHaveCount(1);
  expect((await coreIds(page)).find(({ machine }) => machine)?.machine?.name).toBe("tx");
});

test("a Machine target's Peek retains its frame, pauses input and reattaches after recovery", async ({
  page,
}) => {
  test.skip(Boolean(process.env.SIGO_TEST_HC), "Requires the Machine target protocol fixture");
  root = mkdtempSync("/tmp/sigo-machine-peek-");
  const core = await startCore(join(root, "core"), "local-probe", undefined, {
    machines: [
      {
        name: "tx",
        id: "machine-tx",
        terminals: [
          { address: "t1", name: "machine-pane", cwd: "/srv/app" },
          { address: "t2", name: "machine-peek", cwd: "/srv/app" },
        ],
        document: {
          version: 1,
          value: { spaces: [space("sp-remote", "Remote Space", "t1", "/srv/app")] },
        },
      },
    ],
  });
  cores.push(core);
  local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
  await local.signIn(page);
  await page.goto(local.href);
  await rowNamed(page, "Remote Space").click();
  await page.getByRole("link", { name: "machine-peek", exact: true }).click();
  const peek = page.getByRole("dialog", { name: "machine-peek peek" });
  const input = peek.getByRole("textbox", { name: "Terminal input" });
  await expect(input).toBeFocused();
  const screen = peek.getByRole("region", { name: "Terminal screen" });
  await expect(screen.locator("canvas")).toBeVisible();
  const before = await core.probe();

  core.setMachineState?.("tx", "unreachable", Date.now());
  const lost = peek.locator('[data-slot="pane-lost-bar"][data-target="tx"]');
  await expect(lost).toBeVisible();
  await expect(screen.locator("canvas")).toBeVisible();
  await page.keyboard.press("x");
  expect(await core.probe()).toEqual(before);

  core.setMachineState?.("tx", "connected", null);
  await expect(lost).toHaveCount(0);
  await screen.click();
  await page.keyboard.press("y");
  await expect.poll(async () => (await core.probe()).keys).toBe("79");
});

test("目标断开时显示连接状态；恢复后补读断线期间在目标机上写入的布局", async ({ page }) => {
  test.skip(Boolean(process.env.SIGO_TEST_HC), "机器目标只在协议夹具里预置。");
  root = mkdtempSync("/tmp/hbds-machine-reconnect-");
  const core = await startCore(join(root, "core-a"), "probe-a", join(root, "core-a.sock"), {
    machines: [
      {
        name: "tx",
        id: "machine-tx",
        document: { version: 1, value: { spaces: [space("sp-remote", "远端", "t1", "/srv/app")] } },
        terminals: [{ address: "t1", name: "远端 shell", cwd: "/srv/app" }],
      },
    ],
  });
  cores.push(core);
  local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
  await local.signIn(page);
  await page.goto(local.href);
  await rowNamed(page, "远端").click();
  await expect(rowNamed(page, "远端")).toHaveAttribute("aria-pressed", "true");
  // Before disconnect, prove input path works: typed bytes reach the fixture Terminal.
  const terminal = page.getByRole("region", { name: "Terminal screen" });
  await expect(terminal.locator("canvas")).toBeVisible();
  await terminal.press("Enter");
  await page.keyboard.type("x");
  await expect.poll(async () => (await core.probe()).keys, { timeout: 10_000 }).toContain("78");
  const keysBeforeDrop = (await core.probe()).keys;

  core.setMachineState?.("tx", "unreachable", Date.now() - 120_000);
  await expect
    .poll(
      () =>
        page
          .locator('[data-slot="space-machine-status"][data-target="tx"]')
          .getAttribute("data-state"),
      { timeout: 30_000, intervals: [250, 500, 1000] },
    )
    .toBe("unreachable");
  await expect(page.locator('[data-slot="machine-disconnected"]')).toBeVisible();
  // SIGO-259: When a single Machine target drops, the Pane keeps the last frame, pauses input, and shows that machine's lost bar at the bottom.
  await expect(page.locator('[data-slot="pane-lost-bar"][data-target="tx"]')).toBeVisible();
  await expect(page.locator('.terminal-viewport[data-lost="true"]')).toBeVisible();
  await page.keyboard.type("y");
  await expect
    .poll(async () => (await core.probe()).keys, { timeout: 1_000, intervals: [100] })
    .toBe(keysBeforeDrop);

  // Renamed remotely by another client while disconnected: after recovery, layout polling catches up with the latest document without reload.
  core.writeMachineDocument?.("tx", {
    spaces: [space("sp-remote", "恢复后", "t1", "/srv/app")],
  });
  core.setMachineState?.("tx", "connected", null);

  await expect
    .poll(() => page.locator('[data-slot="space-machine-status"][data-target="tx"]').count(), {
      timeout: 30_000,
      intervals: [250, 500, 1000],
    })
    .toBe(0);
  await expect.poll(() => rowNamed(page, "恢复后").count(), { timeout: 30_000 }).toBe(1);
});
