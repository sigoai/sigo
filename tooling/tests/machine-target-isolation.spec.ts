// SIGO-259 Machine target single-point fault isolation, automatic recovery, and permanent identity verification:
// 1. Host core shared session routes machine state (machine.list) and events using the host Environment's authorization;
// 2. In an isolated multi-target setup (local + machine A + machine B), disconnecting machine A isolates only machine A
//    and pauses its Pane, while local and machine B continue painting frames and accepting probe input;
// 3. When machine A recovers, it reconciles to the new snapshot and automatically reattaches to the original Terminal;
//    if the same address returns a different permanent ID, it is marked identity_mismatch and never binds the old target to a new core at that address.
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import {
  ENVIRONMENT_STREAM_PATH,
  readEnvironmentStreamEvents,
  type EnvironmentStreamEvent,
} from "../../contexts/environment/src/contract.ts";
import { captureScreen, cleanUp, layoutRpc, startCore } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { waitForScene } from "./scene-fixture.ts";

let root: string | undefined;
let local: LocalEnvironment | undefined;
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

type Loose = Record<string, any>;

function space(id: string, name: string, terminal: string, folder: string): Loose {
  return {
    id,
    name,
    folder,
    tabs: [
      {
        id: `tb-${id}`,
        name: `${name}标签`,
        root: {
          id: `g-${id}`,
          type: "row",
          children: [{ id: `p-${id}`, type: "block", content: { terminal } }],
        },
      },
    ],
  };
}

const rowNamed = (page: Page, name: string) =>
  page
    .locator('[data-slot="sidebar-spaces"]')
    .locator('[data-slot="space-row"]')
    .filter({ hasText: name });

async function openEnvironmentStreamCollector(
  owner: Awaited<ReturnType<LocalEnvironment["owner"]>>,
) {
  const controller = new AbortController();
  const response = await owner(ENVIRONMENT_STREAM_PATH, {}, controller.signal);
  expect(response.status).toBe(200);
  expect(response.body).toBeTruthy();

  const events: EnvironmentStreamEvent[] = [];
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  const reading = (async () => {
    try {
      async function* chunks() {
        while (true) {
          const { value, done } = await reader.read();
          if (done) return;
          yield value;
        }
      }
      for await (const event of readEnvironmentStreamEvents(chunks())) {
        events.push(event);
      }
    } catch {
      // Ignore stream close errors when aborting collection intentionally.
    }
  })();

  return {
    events,
    latestSnapshot() {
      for (let i = events.length - 1; i >= 0; i -= 1) {
        const item = events[i];
        if (item?.kind === "snapshot") return item;
      }
      return undefined;
    },
    async close() {
      controller.abort();
      await reader.cancel().catch(() => undefined);
      await reading;
    },
  };
}

/**
 * All cores stay mounted as stacked layers (ADR-0028, layered by core inside the computer layer):
 * only inspect elements not inside any background layer, so lost markers on other targets in hidden layers do not count as shown.
 */
function shown(page: Page, selector: string) {
  return page.locator(`${selector}:not([data-layer-hidden] *)`);
}

test("隔离多目标场景：切断机器 A 只隔离自身，本机与机器 B 继续更新画面和探针输入；恢复后对齐快照并自动重附着原终端", async ({
  browser,
}) => {
  test.skip(Boolean(process.env.SIGO_TEST_HC), "机器目标只在协议夹具里预置。");
  // Three browser contexts each drive a live terminal. Linux CI has no GPU, so Chromium renders all three with
  // SwiftShader WebGL2: page loads and clicks take seconds each and the case needs ~25-30s there versus ~3s with a GPU.
  test.setTimeout(90_000);
  root = mkdtempSync("/tmp/hbds-machine-isolation-");

  const core = await startCore(join(root, "core-host"), "probe-host", join(root, "core.sock"), {
    machines: [
      {
        name: "alpha",
        id: "machine-a",
        document: {
          version: 1,
          value: { spaces: [space("sp-alpha", "机器A", "t1", "/srv/alpha")] },
        },
        terminals: [{ address: "t1", name: "alpha-shell", cwd: "/srv/alpha" }],
      },
      {
        name: "beta",
        id: "machine-b",
        document: {
          version: 1,
          value: { spaces: [space("sp-beta", "机器B", "t1", "/srv/beta")] },
        },
        terminals: [{ address: "t1", name: "beta-shell", cwd: "/srv/beta" }],
      },
    ],
  });
  cores.push(core);
  await layoutRpc(core.socketPath, "doc.set", {
    version: 0,
    value: { spaces: [space("sp-local", "本机工作区", "t7", "/local")] },
  });

  local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
  const owner = await local.owner();
  const stream = await openEnvironmentStreamCollector(owner);
  const ctxA = await browser.newContext();
  const ctxLocal = await browser.newContext();
  const ctxB = await browser.newContext();

  try {
    // Wait for shared Environment projection stream to deliver local + machine A + machine B.
    await expect
      .poll(() => stream.latestSnapshot()?.machines.length ?? 0, { timeout: 10_000 })
      .toBe(2);

    // Open machine A, local, and machine B concurrently in three separate contexts (separate connection pools avoid same-origin HTTP/1.1 connection limits).
    const pageA = await ctxA.newPage();
    const pageLocal = await ctxLocal.newPage();
    const pageB = await ctxB.newPage();
    await local.signIn(pageA);
    await local.signIn(pageLocal);
    await local.signIn(pageB);
    const screenA = await captureScreen(pageA);
    const screenLocal = await captureScreen(pageLocal);
    const screenB = await captureScreen(pageB);

    await pageA.goto(local.href);
    await rowNamed(pageA, "机器A").click();
    const paneA = pageA.getByRole("region", { name: "alpha-shell terminal" });
    await waitForScene(pageA, { until: "painted", target: paneA, read: screenA, text: "KEYS[" });

    await pageLocal.goto(local.href);
    await rowNamed(pageLocal, "本机工作区").click();
    const paneLocal = pageLocal.getByRole("region", { name: "probe-host terminal" });
    await waitForScene(pageLocal, {
      until: "painted",
      target: paneLocal,
      read: screenLocal,
      text: "KEYS[",
    });

    await pageB.goto(local.href);
    await rowNamed(pageB, "机器B").click();
    const paneB = pageB.getByRole("region", { name: "beta-shell terminal" });
    await waitForScene(pageB, { until: "painted", target: paneB, read: screenB, text: "KEYS[" });

    // Prove machine A's input path works before disconnect.
    const viewportA = pageA.getByRole("region", { name: "Terminal screen" });
    await viewportA.click();
    await viewportA.press("Enter");
    await pageA.keyboard.type("a");
    await expect
      .poll(() => core.targetProbe?.("alpha/t1").keys ?? "", { timeout: 10_000 })
      .toContain("61");
    const alphaKeysBeforeDrop = core.targetProbe?.("alpha/t1").keys ?? "";

    // 1. Disconnect machine A and verify shared projection state isolation.
    core.setMachineState?.("alpha", "unreachable", Date.now() - 120_000);

    await expect
      .poll(() => stream.latestSnapshot()?.machines.find((m) => m.id === "machine-a")?.state, {
        timeout: 10_000,
      })
      .toBe("unreachable");
    const dropSnap = stream.latestSnapshot()!;
    expect(dropSnap.localCore.state).toBe("connected");
    expect(dropSnap.localCore.freshness).toBe("fresh");
    expect(dropSnap.machines.find((m) => m.id === "machine-a")).toMatchObject({
      state: "unreachable",
      freshness: "stale",
    });
    expect(dropSnap.machines.find((m) => m.id === "machine-b")).toMatchObject({
      state: "connected",
      freshness: "fresh",
    });
    // Machine A preserves its pre-disconnect Terminal directory so the Pane does not unmount and lose its last frame.
    expect(
      dropSnap.directory.cores
        .find((c) => c.coreId === "machine-a")
        ?.terminals.map((t) => t.terminalId),
    ).toEqual(["t1"]);

    // 2. Machine A's page shows only its own lost state and pauses its Pane, keeping the last frame without showing a global lost banner.
    await expect(
      pageA.locator(
        '[data-slot="machine-disconnected"][data-target="alpha"][data-state="unreachable"]',
      ),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      pageA.locator(
        '[data-slot="pane-lost-bar"][data-scope="machine_target"][data-target="alpha"]',
      ),
    ).toBeVisible();
    await expect(pageA.locator('.terminal-viewport[data-lost="true"]')).toBeVisible();
    await expect(pageA.locator('[data-slot="desktop-core-lost"]')).toHaveCount(0);

    // Attempt input to machine A while disconnected: must never reach alpha's probe.
    await pageA.keyboard.type("z");
    await expect
      .poll(() => core.targetProbe?.("alpha/t1").keys ?? "", { timeout: 1_000, intervals: [100] })
      .toBe(alphaKeysBeforeDrop);

    // 3. Local page stays online throughout with no global lost banner or dimming, continuing frame updates and probe input.
    await expect(pageLocal.locator('[data-slot="desktop-core-lost"]')).toHaveCount(0);
    await expect(shown(pageLocal, '[data-slot="machine-disconnected"]')).toHaveCount(0);
    await expect(shown(pageLocal, '.terminal-viewport[data-lost="true"]')).toHaveCount(0);
    expect(core.writeTargetOutput?.("t7", "\r\nLOCAL_LIVE_TICK\r\n")).toBeGreaterThanOrEqual(1);
    await waitForScene(pageLocal, {
      until: "painted",
      target: paneLocal,
      read: screenLocal,
      text: "LOCAL_LIVE_TICK",
    });
    const viewportLocal = pageLocal.getByRole("region", { name: "Terminal screen" });
    await viewportLocal.click();
    await viewportLocal.press("Enter");
    await pageLocal.keyboard.type("L");
    await expect
      .poll(() => core.targetProbe?.("t7").keys ?? "", { timeout: 10_000 })
      .toContain("4c");

    // 4. Machine B page stays online throughout with no lost banner or dimming, continuing frame updates and probe input.
    await expect(pageB.locator('[data-slot="desktop-core-lost"]')).toHaveCount(0);
    await expect(shown(pageB, '[data-slot="machine-disconnected"]')).toHaveCount(0);
    await expect(shown(pageB, '.terminal-viewport[data-lost="true"]')).toHaveCount(0);
    expect(core.writeTargetOutput?.("beta/t1", "\r\nBETA_LIVE_TICK\r\n")).toBeGreaterThanOrEqual(1);
    await waitForScene(pageB, {
      until: "painted",
      target: paneB,
      read: screenB,
      text: "BETA_LIVE_TICK",
    });
    const viewportB = pageB.getByRole("region", { name: "Terminal screen" });
    await viewportB.click();
    await viewportB.press("Enter");
    await pageB.keyboard.type("B");
    await expect
      .poll(() => core.targetProbe?.("beta/t1").keys ?? "", { timeout: 10_000 })
      .toContain("42");

    // 5. While machine A is offline, Terminal t2 is added and layout updates; it then recovers with its original permanent identity.
    core.addMachineTerminal?.("alpha", { address: "t2", name: "alpha-extra", cwd: "/srv/alpha" });
    core.writeMachineDocument?.("alpha", {
      spaces: [space("sp-alpha", "机器A-恢复", "t1", "/srv/alpha")],
    });
    core.setMachineState?.("alpha", "connected", null);

    // Shared projection aligns to the new snapshot: only machine A's recovery generation increments to 2, while machine B stays at 1.
    await expect
      .poll(
        () => {
          const snap = stream.latestSnapshot();
          const alpha = snap?.machines.find((m) => m.id === "machine-a");
          const addrs = snap?.directory.cores
            .find((c) => c.coreId === "machine-a")
            ?.terminals.map((t) => t.terminalId);
          return (
            alpha?.state === "connected" && alpha.generation === 2 && Boolean(addrs?.includes("t2"))
          );
        },
        { timeout: 10_000 },
      )
      .toBe(true);
    expect(stream.latestSnapshot()!.machines.find((m) => m.id === "machine-b")?.generation).toBe(1);

    // Machine A's page automatically clears the lost notice, updates the Space name, reattaches to original Terminal t1, and resumes frame updates and probe input.
    await expect(pageA.locator('[data-slot="machine-disconnected"]')).toHaveCount(0, {
      timeout: 15_000,
    });
    await expect(pageA.locator('[data-slot="pane-lost-bar"]')).toHaveCount(0);
    await expect(rowNamed(pageA, "机器A-恢复")).toHaveCount(1, { timeout: 15_000 });
    await expect
      .poll(() => core.writeTargetOutput?.("alpha/t1", "\r\nALPHA_RECOVERED\r\n") ?? 0, {
        timeout: 15_000,
      })
      .toBeGreaterThanOrEqual(1);
    await waitForScene(pageA, {
      until: "painted",
      target: paneA,
      read: screenA,
      text: "ALPHA_RECOVERED",
    });
    const recoveredViewportA = pageA.getByRole("region", { name: "Terminal screen" });
    await recoveredViewportA.click();
    await recoveredViewportA.press("Enter");
    await pageA.keyboard.type("R");
    await expect
      .poll(() => core.targetProbe?.("alpha/t1").keys ?? "", { timeout: 10_000 })
      .toContain("52");
  } finally {
    await Promise.allSettled([ctxA.close(), ctxLocal.close(), ctxB.close(), stream.close()]);
  }
});

test("同址/同名机器目标永久身份变化时标为 identity_mismatch，拒绝绑定到同址新 core，其他正常目标不受影响", async ({
  page,
}) => {
  test.skip(Boolean(process.env.SIGO_TEST_HC), "机器目标只在协议夹具里预置。");
  root = mkdtempSync("/tmp/hbds-machine-identity-");

  const core = await startCore(join(root, "core-host"), "probe-host", join(root, "core.sock"), {
    machines: [
      {
        name: "alpha",
        id: "machine-a",
        document: {
          version: 1,
          value: { spaces: [space("sp-alpha", "机器A", "t1", "/srv/alpha")] },
        },
        terminals: [{ address: "t1", name: "alpha-shell", cwd: "/srv/alpha" }],
      },
      {
        name: "beta",
        id: "machine-b",
        document: {
          version: 1,
          value: { spaces: [space("sp-beta", "机器B", "t1", "/srv/beta")] },
        },
        terminals: [{ address: "t1", name: "beta-shell", cwd: "/srv/beta" }],
      },
    ],
  });
  cores.push(core);

  local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
  const owner = await local.owner();
  const stream = await openEnvironmentStreamCollector(owner);

  try {
    await local.signIn(page);
    const screen = await captureScreen(page);
    await page.goto(local.href);

    await rowNamed(page, "机器A").click();
    const paneA = page.getByRole("region", { name: "alpha-shell terminal" });
    await waitForScene(page, { until: "painted", target: paneA, read: screen, text: "KEYS[" });

    const viewportA = page.getByRole("region", { name: "Terminal screen" });
    await viewportA.click();
    await viewportA.press("Enter");
    await page.keyboard.type("a");
    await expect
      .poll(() => core.targetProbe?.("alpha/t1").keys ?? "", { timeout: 10_000 })
      .toContain("61");
    const alphaKeysBeforeMismatch = core.targetProbe?.("alpha/t1").keys ?? "";

    // Same address alpha switches to a different permanent ID (machine-a-new) with an identically named t1 and a new Terminal t9.
    core.setMachineIdentity?.("alpha", "machine-a-new", {
      state: "connected",
      terminals: [
        { address: "t1", name: "hijacked-shell", cwd: "/srv/hijacked" },
        { address: "t9", name: "new-core-only", cwd: "/srv/hijacked" },
      ],
    });

    // Shared projection marks identity_mismatch and never mixes in the new core's Terminals or binds the new ID.
    await expect
      .poll(() => stream.latestSnapshot()?.machines.find((m) => m.id === "machine-a")?.state, {
        timeout: 10_000,
      })
      .toBe("identity_mismatch");
    const mismatchSnap = stream.latestSnapshot()!;
    expect(mismatchSnap.machines.find((m) => m.id === "machine-a")).toMatchObject({
      state: "identity_mismatch",
      freshness: "stale",
      expectedId: "machine-a",
      actualId: "machine-a-new",
    });
    expect(mismatchSnap.machines.some((m) => m.id === "machine-a-new")).toBe(false);
    expect(
      mismatchSnap.directory.cores
        .find((c) => c.coreId === "machine-a")
        ?.terminals.map((t) => ({ address: t.terminalId, name: t.name })),
    ).toEqual([{ address: "t1", name: "alpha-shell" }]);

    // Sidebar, main area, and Pane explicitly indicate the identity change without offering a misleading Retry button.
    await expect(
      page.locator(
        '[data-slot="space-machine-status"][data-target="alpha"][data-state="identity_mismatch"]',
      ),
    ).toContainText("Identity changed", { timeout: 15_000 });
    await expect(
      page.locator(
        '[data-slot="machine-disconnected"][data-target="alpha"][data-state="identity_mismatch"]',
      ),
    ).toContainText("permanent identity changed");
    const lostBar = page.locator(
      '[data-slot="pane-lost-bar"][data-scope="machine_target"][data-target="alpha"][data-state="identity_mismatch"]',
    );
    await expect(lostBar).toContainText("will not bind to a new core at the same address");
    await expect(lostBar.getByRole("button", { name: "Retry" })).toHaveCount(0);

    // Attempt keystrokes: must never reach the new core's alpha/t1 probe at the same address.
    await page.keyboard.type("Q");
    await expect
      .poll(() => core.targetProbe?.("alpha/t1").keys ?? "", { timeout: 1_000, intervals: [100] })
      .toBe(alphaKeysBeforeMismatch);

    // Switch to healthy machine B: completely unaffected, continuing frame updates and probe input.
    await rowNamed(page, "机器B").click();
    const paneB = page.getByRole("region", { name: "beta-shell terminal" });
    await waitForScene(page, { until: "painted", target: paneB, read: screen, text: "KEYS[" });
    expect(core.writeTargetOutput?.("beta/t1", "\r\nBETA_STILL_OK\r\n")).toBeGreaterThanOrEqual(1);
    await waitForScene(page, {
      until: "painted",
      target: paneB,
      read: screen,
      text: "BETA_STILL_OK",
    });
    const viewportB = page.getByRole("region", { name: "Terminal screen" });
    await viewportB.click();
    await viewportB.press("Enter");
    await page.keyboard.type("K");
    await expect
      .poll(() => core.targetProbe?.("beta/t1").keys ?? "", { timeout: 10_000 })
      .toContain("4b");
  } finally {
    await stream.close();
  }
});
