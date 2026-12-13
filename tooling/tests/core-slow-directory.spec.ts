import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type ElectronApplication, type Page } from "@playwright/test";

import { startCoreFaultProxy, type CoreFaultProxy } from "./core-fault-fixture.ts";
import { cleanUp, evidenceDir, layoutRpc, startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// SIGO-256: A controlled fault delays one directory read (terminal.list) past the original 3s limit:
// - Workbench keeps existing Spaces, Tabs, and Panes, marks directory as syncing, and shows no global core-unreachable banner or dimmed panes.
// - During the timeout, open Panes keep receiving new screen updates and sending input, and the probe receives exactly one copy of the input.
// - Other RPCs on the same persistent framed session complete normally, the late reply is safely discarded, and a subsequent directory read clears syncing.

const hc = process.env.SIGO_TEST_HC;
const noService = new URL("http://127.0.0.1:9");
const hex = (text: string) => Buffer.from(text).toString("hex");

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  return haystack.split(needle).length - 1;
}

async function seedSpace(socketPath: string, address = "t7") {
  const { version } = (await layoutRpc(socketPath, "doc.get")).result as { version: number };
  const value = {
    spaces: [
      {
        id: "sp-slow",
        name: "慢目录测试",
        folder: "",
        tabs: [
          {
            id: "tb-slow",
            name: "主标签",
            root: { id: "p-slow", type: "block", content: { terminal: address } },
          },
        ],
      },
    ],
  };
  const reply = await layoutRpc(socketPath, "doc.set", { version, value });
  expect(reply.result).toEqual({ version: version + 1 });
}

async function opacity(page: Page, selector: string) {
  return page
    .locator(selector)
    .first()
    .evaluate((element) => getComputedStyle(element).opacity);
}

test("本机工作台：目录响应超过 3 秒时保留窗格并标待同步，超时期间终端持续收发且探针只收一份输入，恢复后清除待同步", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-slow-dir-web-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let proxy: CoreFaultProxy | undefined;
  let env: LocalEnvironment | undefined;

  try {
    core = await startCore(join(root, "core"), "slow-probe", join(root, "upstream.sock"));
    await seedSpace(core.socketPath);
    proxy = await startCoreFaultProxy(core.socketPath, join(root, "proxy.sock"));
    env = await startLocalEnvironment({ root, coreSocket: proxy.socketPath });
    const owner = await env.owner();

    await env.signIn(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(env.href);

    const pane = page.locator('[data-slot="pane-card"]');
    const output = pane.getByRole("list", { name: "Terminal output" });
    await expect(pane).toHaveCount(1, { timeout: 20_000 });
    await expect(page.getByRole("button", { name: "慢目录测试" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "主标签" })).toBeVisible();
    await expect(output).toContainText("KEYS[", { timeout: 20_000 });
    expect(await opacity(page, ".workbench-tree")).toBe("1");

    const beforeProbe = await core.probe();
    const initialDirectory = await owner("/api/terminals");
    expect(initialDirectory.status).toBe(200);
    const { cores } = (await initialDirectory.json()) as { cores: { coreId: string }[] };
    const coreId = cores[0]?.coreId;
    expect(coreId).toBeTruthy();

    // Confirm Host daemon is communicating with core over a persistent framed session.
    expect(proxy.stats().framedConnections).toBeGreaterThanOrEqual(1);

    // Fault injection: hold the next directory resync (terminal.list) reply and trigger a real resync via event stream closure to exceed the 3s limit.
    const held = proxy.holdMethod("terminal.list");
    expect(proxy.closeEventStreams()).toBeGreaterThanOrEqual(1);
    await held.firstHeld;

    // Other RPCs (doc.get) on the same persistent session must remain immediately available while terminal.list is stalled:
    // it returns before the 3s directory refresh timeout, before the UI enters "Syncing". Comparing order instead of wall clock holds under load.
    const layoutReply = await owner("/api/layout", { coreId });
    expect(layoutReply.status).toBe(200);
    expect(
      await page.locator('[data-slot="directory-freshness"]', { hasText: "待同步" }).count(),
    ).toBe(0);

    // After waiting past the 3s single directory RPC timeout, the UI shows "Syncing" in the sidebar and "Directory syncing" in the tab bar with no global core-unreachable banner and undimmed panes.
    const freshness = page.locator('[data-slot="directory-freshness"]');
    const tabFreshness = page
      .getByRole("region", { name: "Tab bar" })
      .locator('[data-slot="status-directory-freshness"]');
    await expect(freshness).toContainText("Syncing", { timeout: 15_000 });
    await expect(tabFreshness).toContainText("Directory syncing");
    await expect(page.getByRole("region", { name: "Can't reach local core" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "慢目录测试" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "主标签" })).toBeVisible();
    await expect(pane).toHaveCount(1);
    expect(await opacity(page, ".workbench-tree")).toBe("1");

    // During the timeout, the pane continues showing new screen output (`hc keys` takes a single key name).
    core.update("z");
    await expect(output).toContainText(hex("z"), { timeout: 10_000 });

    // During the timeout, typing in the pane delivers exactly one copy of bytes to the probe with unchanged process pid.
    const token = "SLOWOK";
    await pane.locator("canvas").click();
    await page.keyboard.type(token);
    await expect
      .poll(async () => countOccurrences((await core!.probe()).keys, hex(token)), {
        timeout: 10_000,
      })
      .toBe(1);
    const afterInput = await core.probe();
    expect(afterInput.pid).toBe(beforeProbe.pid);
    expect(countOccurrences(afterInput.keys, hex(token))).toBe(1);
    await expect(output).toContainText(hex(token), { timeout: 10_000 });
    await expect(page.getByRole("region", { name: "Can't reach local core" })).toHaveCount(0);

    // Release the late terminal.list reply (must be safely discarded at the protocol layer), then an explicit resync succeeds and clears syncing.
    held.release();
    expect((await owner("/api/terminals", { refresh: true })).status).toBe(200);
    await expect(freshness).toHaveCount(0, { timeout: 15_000 });
    await expect(tabFreshness).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Can't reach local core" })).toHaveCount(0);
  } finally {
    await cleanUp(
      () => env?.dispose(),
      () => proxy?.stop(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("桌面工作台：目录读取超时期间保住真实隔离 core 终端收发，不弹全局失联横幅，恢复后清除待同步 @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1" || !hc,
    "需要可运行 Electron 的图形会话及隔离测试用的 hc。",
  );
  test.setTimeout(120_000);

  const root = mkdtempSync("/tmp/sigo-slow-dir-desktop-");
  const shots = evidenceDir("SIGO-256");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let proxy: CoreFaultProxy | undefined;
  let app: ElectronApplication | undefined;

  try {
    core = await startCore(join(root, "core"), "slow-desktop", join(root, "upstream.sock"));
    await seedSpace(core.socketPath);
    // Place the fault proxy at the desktop local scan path `$XDG_RUNTIME_DIR/herdr-core/default.sock` so desktop auto-discovers it.
    proxy = await startCoreFaultProxy(core.socketPath, join(root, "herdr-core", "default.sock"));

    app = await launchDesktop(root, noService);
    const page = await app.firstWindow({ timeout: 10_000 });
    await page.setViewportSize({ width: 1440, height: 900 });

    const pane = page.locator('[data-slot="pane-card"]');
    const output = pane.getByRole("list", { name: "Terminal output" });
    await expect(pane).toHaveCount(1, { timeout: 20_000 });
    await expect(page.getByRole("button", { name: "慢目录测试" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "主标签" })).toBeVisible();
    await expect(output).toContainText("KEYS[", { timeout: 20_000 });
    expect(await opacity(page, ".workbench-tree")).toBe("1");

    const beforeProbe = await core.probe();
    expect(beforeProbe.pid).toBeDefined();

    // Hold the directory resync (terminal.list) reply and trigger the >3s single-resync timeout path via event stream closure.
    const held = proxy.holdMethod("terminal.list");
    expect(proxy.closeEventStreams()).toBeGreaterThanOrEqual(1);
    await held.firstHeld;

    const freshness = page.locator('[data-slot="directory-freshness"]');
    await expect(freshness).toContainText("Syncing", { timeout: 15_000 });
    await expect(page.getByRole("region", { name: "Can't reach local core" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "慢目录测试" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "主标签" })).toBeVisible();
    expect(await opacity(page, ".workbench-tree")).toBe("1");

    // During the timeout: new screen output arrives in real time, and typed input reaches the real probe once (`hc keys` takes a single key name).
    core.update("z");
    await expect(output).toContainText(hex("z"), { timeout: 10_000 });

    const token = "DESKOK";
    await pane.locator("canvas").click();
    await page.keyboard.type(token);
    await expect
      .poll(async () => countOccurrences((await core!.probe()).keys, hex(token)), {
        timeout: 10_000,
      })
      .toBe(1);
    const afterInput = await core.probe();
    expect(afterInput.pid).toBe(beforeProbe.pid);
    expect(countOccurrences(afterInput.keys, hex(token))).toBe(1);
    await page.screenshot({ path: join(shots, "desktop-slow-directory-stale.png") });

    // After releasing the late reply, trigger a normal resync to clear the syncing state.
    held.release();
    expect(proxy.closeEventStreams()).toBeGreaterThanOrEqual(1);
    await expect(freshness).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByRole("region", { name: "Can't reach local core" })).toHaveCount(0);
    await page.screenshot({ path: join(shots, "desktop-slow-directory-recovered.png") });
  } finally {
    await cleanUp(
      () => app?.close(),
      () => proxy?.stop(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
