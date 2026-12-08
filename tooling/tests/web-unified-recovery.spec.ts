// SIGO-262 Web access unified connection status and recovery E2E acceptance:
// 1. Local browser subscribes to /api/environment/stream (versioned snapshot + incremental deltas + zero steady-state /api/terminals polling);
//    when directory lags, panes keep exchanging I/O with no global disconnect banner; dropping one pane's stream in a dual-pane layout pauses only that pane while keeping its last frame,
//    the other pane keeps working, and recovery gates input on the interrupted pane until a new first frame arrives and input control is acquired (verified via exact probe bytes).
// 2. Trusted Web client via Relay subscribes to /api/environment/stream (preserving E2EE with zero plaintext leakage in Relay frames),
//    distinguishing environment transport interruption (Companion stop/restart) from remote computer host core loss (Relay intact while core freezes/recovers).
// 3. Machine target drop isolation and recovery on relayed Web: only that Machine target pauses while local and other targets keep exchanging I/O.
// 4. Revoking the Access session immediately terminates the /api/environment/stream subscription, old sessions can no longer read protected directories,
//    and the client immediately detects authorization invalidation, clears the protected directory, and stops silent retries.
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import {
  ENVIRONMENT_STREAM_PATH,
  environmentStreamEventSchema,
} from "../../contexts/environment/src/contract.ts";
import { installApiProbe, pageAccessSession } from "./api-probe.ts";
import { runDevices } from "./companion-fixture.ts";
import { startCoreFaultProxy, type CoreFaultProxy } from "./core-fault-fixture.ts";
import {
  captureScreen,
  cleanUp,
  coreRpc,
  layoutRpc,
  readProbe,
  startCore,
} from "./core-fixture.ts";
import {
  createDevice,
  environmentRequest,
  environmentStream,
  proveDevice,
} from "./environment-client.ts";
import {
  retryUntilRecovered,
  startLinkedEnvironment,
  type LinkedEnvironment,
} from "./linked-environment.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { waitForScene } from "./scene-fixture.ts";

const hex = (text: string) => Buffer.from(text).toString("hex");

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  return haystack.split(needle).length - 1;
}

async function seedTwoPaneSpace(socketPath: string, primary = "t7", secondary = "t1") {
  const { version } = (await layoutRpc(socketPath, "doc.get")).result as { version: number };
  const value = {
    spaces: [
      {
        id: "sp-web-recovery",
        name: "Web统一恢复",
        folder: "",
        tabs: [
          {
            id: "tb-web-recovery",
            name: "双窗格",
            root: {
              id: "row-web-recovery",
              type: "row",
              children: [
                { id: "p-primary", type: "block", content: { terminal: primary } },
                { id: "p-secondary", type: "block", content: { terminal: secondary } },
              ],
            },
          },
        ],
      },
    ],
  };
  const reply = await layoutRpc(socketPath, "doc.set", { version, value });
  expect(reply.result).toEqual({ version: version + 1 });
}

async function seedSinglePaneSpace(socketPath: string, address = "t7") {
  const { version } = (await layoutRpc(socketPath, "doc.get")).result as { version: number };
  const value = {
    spaces: [
      {
        id: "sp-relay-recovery",
        name: "中继恢复",
        folder: "",
        tabs: [
          {
            id: "tb-relay-recovery",
            name: "主窗格",
            root: {
              id: "p-relay-main",
              type: "block",
              content: { terminal: address },
            },
          },
        ],
      },
    ],
  };
  const reply = await layoutRpc(socketPath, "doc.set", { version, value });
  expect(reply.result).toEqual({ version: version + 1 });
}

function rowNamed(page: Page, name: string) {
  return page
    .locator('[data-slot="sidebar-spaces"]')
    .locator('[data-slot="space-row"]')
    .filter({ hasText: name });
}

async function readProbeKeys(core: Awaited<ReturnType<typeof startCore>>) {
  if (core.monitor) return (await readProbe(core.monitor)).keys;
  return (await core.probe()).keys;
}

async function readProbePid(core: Awaited<ReturnType<typeof startCore>>) {
  if (core.monitor) return (await readProbe(core.monitor)).pid;
  return (await core.probe()).pid;
}

/**
 * All cores are kept mounted as stacked layers (ADR-0028, layered per core inside computer layers): check only elements
 * outside any background layer so loss indicators for other targets in hidden layers do not count as shown on this page.
 */
function shown(page: Page, selector: string) {
  return page.locator(`${selector}:not([data-layer-hidden] *)`);
}

test("本机浏览器：统一环境投影流无周期轮询、目录落后窗格仍可用、单窗格断流隔离与恢复输入门控", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const root = mkdtempSync("/tmp/sigo-web-local-recovery-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let proxy: CoreFaultProxy | undefined;
  let env: LocalEnvironment | undefined;

  try {
    core = await startCore(join(root, "core"), "web-local-probe", join(root, "upstream.sock"));
    const secondRun = await coreRpc(core.socketPath, "terminal.run", {
      argv: ["/bin/sh"],
      cwd: "/",
      name: "second-shell",
      labels: {},
      keep: false,
      no_parent: true,
      no_notify: true,
    });
    const secondaryAddr = (secondRun.result as { address: string }).address;
    expect(secondaryAddr).toBeTruthy();
    await seedTwoPaneSpace(core.socketPath, "t7", secondaryAddr);
    proxy = await startCoreFaultProxy(core.socketPath, join(root, "proxy.sock"));
    env = await startLocalEnvironment({ root, coreSocket: proxy.socketPath });

    await env.signIn(page);
    const probe = await installApiProbe(page);
    const screen = await captureScreen(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(env.href);

    const panes = page.locator('[data-slot="pane-card"]');
    await expect(panes).toHaveCount(2, { timeout: 20_000 });
    const primaryPane = panes.nth(0);
    const secondaryPane = panes.nth(1);
    await waitForScene(page, {
      until: "painted",
      target: primaryPane,
      read: screen,
      text: "KEYS[",
    });

    const beforePid = await readProbePid(core);

    // 1. Verify local browser subscribes to /api/environment/stream with zero /api/terminals polling beyond the old 5s interval.
    await expect
      .poll(async () => (await probe.requests(ENVIRONMENT_STREAM_PATH)).length, { timeout: 10_000 })
      .toBeGreaterThanOrEqual(1);
    const terminalListBefore = (await probe.requests("/api/terminals")).length;
    const coreListBefore = proxy.stats().methodCounts["terminal.list"] ?? 0;
    await page.waitForTimeout(5_500);
    expect((await probe.requests("/api/terminals")).length).toBe(terminalListBefore);
    expect(proxy.stats().methodCounts["terminal.list"] ?? 0).toBe(coreListBefore);

    // 2. Verify incremental push: creating/closing a terminal in core reflects in the projection without polling; first confirm pane 1 I/O works normally.
    const primaryViewport = primaryPane.getByRole("region", { name: "Terminal screen" });
    await primaryViewport.click();
    await primaryViewport.press("Enter");
    await page.keyboard.type("L1");
    await expect
      .poll(async () => countOccurrences(await readProbeKeys(core!), hex("L1")), {
        timeout: 10_000,
      })
      .toBe(1);

    // 3. Induce directory lag (close only the core event stream channel): panes continue updating screen and exchanging exact input with no global disconnect banner.
    const closedEvents = proxy.closeEventStreams();
    expect(closedEvents).toBe(1);
    await expect(page.locator('[data-slot="desktop-core-lost"]')).toHaveCount(0);
    await expect(page.locator('[data-slot="transport-lost-banner"]')).toHaveCount(0);

    core.update("s");
    await expect
      .poll(async () => countOccurrences(await readProbeKeys(core!), hex("s")), { timeout: 10_000 })
      .toBe(1);
    await page.keyboard.type("L2");
    await expect
      .poll(async () => countOccurrences(await readProbeKeys(core!), hex("L2")), {
        timeout: 10_000,
      })
      .toBe(1);

    // 4. Induce single-pane terminal stream interruption (cut only pane 1 t7's terminal.attach channel without touching pane 2 or shared control/environment streams):
    const envStreamBeforePaneDrop = (await probe.requests(ENVIRONMENT_STREAM_PATH)).length;
    const droppedStreams = proxy.closeTerminalStreams("t7");
    expect(droppedStreams).toBeGreaterThanOrEqual(1);

    // Only pane 1 shows the single-pane stream-lost notice while keeping its canvas (last frame); pane 2 and the environment stream remain completely unaffected.
    await expect(
      primaryPane.locator('[data-slot="pane-stream-lost"][data-scope="pane_stream"]'),
    ).toBeVisible({ timeout: 10_000 });
    await expect(primaryPane.locator("canvas")).toHaveCount(1);
    await expect(secondaryPane.locator('[data-slot="pane-stream-lost"]')).toHaveCount(0);
    await expect(secondaryPane.locator('.terminal-viewport[data-pane-scope="live"]')).toHaveCount(
      1,
    );
    await expect(page.locator('[data-slot="desktop-core-lost"]')).toHaveCount(0);
    await expect(page.locator('[data-slot="transport-lost-banner"]')).toHaveCount(0);
    // Environment stream was not interrupted by the single-pane stream drop.
    expect((await probe.requests(ENVIRONMENT_STREAM_PATH)).length).toBe(envStreamBeforePaneDrop);

    // 5. Verify single-pane recovery input gating (data channel, ADR-0028): typing during stream drop never reaches the probe; after clicking "Reconnect terminal",
    // wait for a new first frame, input control readiness, and gate release before typing so the probe receives exactly one copy. Gating during take-control ack is covered by local-vt-attention unit tests
    // (the data channel is a WebSocket record stream, so no HTTP take-control request is intercepted here).
    // During stream drop the screen is covered by the drop overlay (cannot click through) and focus remains on the original pane: type directly.
    const keysBeforeGate = await readProbeKeys(core);
    await page.keyboard.type("GATEBLOCK");
    await page.waitForTimeout(300);
    expect(await readProbeKeys(core)).toBe(keysBeforeGate);
    await primaryPane.getByRole("button", { name: "Reconnect terminal" }).click();

    // Wait until both the new first frame and input control are ready and gating clears before typing: probe receives exactly one copy.
    await expect(primaryPane.locator('[data-slot="pane-stream-lost"]')).toHaveCount(0, {
      timeout: 10_000,
    });
    await expect(primaryPane.locator('.terminal-viewport[data-pane-scope="live"]')).toHaveCount(1, {
      timeout: 10_000,
    });
    await expect(primaryViewport).not.toHaveAttribute("data-recovery-gated", "true", {
      timeout: 10_000,
    });
    await primaryViewport.click();
    await primaryViewport.press("Enter");
    await page.keyboard.type("AFTERGATE");
    await expect
      .poll(async () => countOccurrences(await readProbeKeys(core!), hex("AFTERGATE")), {
        timeout: 10_000,
      })
      .toBe(1);
    // Keystrokes typed during the stream drop are not replayed after reconnection.
    expect(countOccurrences(await readProbeKeys(core), hex("GATEBLOCK"))).toBe(0);
    expect(await readProbePid(core)).toBe(beforePid);
  } finally {
    await cleanUp(
      () => env?.dispose(),
      () => proxy?.stop(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("经中继受信 Web：端到端加密环境流无明文泄漏，区分传输中断与远端宿主 core 失联并自动恢复", async ({
  page,
  browser,
}) => {
  test.setTimeout(150_000);
  const root = mkdtempSync("/tmp/sigo-web-relay-recovery-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let proxy: CoreFaultProxy | undefined;
  let linked: LinkedEnvironment | undefined;

  try {
    core = await startCore(join(root, "core"), "web-relay-probe", join(root, "upstream.sock"));
    await seedSinglePaneSpace(core.socketPath, "t7");
    proxy = await startCoreFaultProxy(core.socketPath, join(root, "proxy.sock"));
    linked = await startLinkedEnvironment({ browser, root, coreSocket: proxy.socketPath });

    await linked.signIn(page);
    const probe = await installApiProbe(page);
    const screen = await captureScreen(page);

    // Passively inspect all WebSocket frames between browser and Relay to verify E2EE with zero plaintext leakage (without interfering with connection lifecycle).
    const relayFrames: Buffer[] = [];
    page.on("websocket", (ws) => {
      ws.on("framesent", ({ payload }) => {
        relayFrames.push(Buffer.isBuffer(payload) ? Buffer.from(payload) : Buffer.from(payload));
      });
      ws.on("framereceived", ({ payload }) => {
        relayFrames.push(Buffer.isBuffer(payload) ? Buffer.from(payload) : Buffer.from(payload));
      });
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(linked.remoteHref);
    await linked.confirmDevices(page);

    const pane = page.locator('[data-slot="pane-card"]');
    await expect(pane).toHaveCount(1, { timeout: 25_000 });
    await waitForScene(page, { until: "painted", target: pane, read: screen, text: "KEYS[" });

    const beforePid = await readProbePid(core);

    // 1. Verify /api/environment/stream is subscribed via Relay with zero periodic /api/terminals polling and zero plaintext leakage in Relay frames.
    await expect
      .poll(async () => (await probe.requests(ENVIRONMENT_STREAM_PATH)).length, { timeout: 10_000 })
      .toBeGreaterThanOrEqual(1);
    const terminalsCallsBefore = (await probe.requests("/api/terminals")).length;
    await page.waitForTimeout(5_500);
    expect((await probe.requests("/api/terminals")).length).toBe(terminalsCallsBefore);

    const session = (await pageAccessSession(page)) ?? "";
    expect(session).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(relayFrames.length).toBeGreaterThan(0);
    const captured = Buffer.concat(relayFrames);
    for (const plaintext of ["KEYS[", "S0VZU1s", "web-relay-probe", session]) {
      expect(captured.indexOf(plaintext)).toBe(-1);
    }

    // Verify input path works normally via Relay.
    const viewport = pane.getByRole("region", { name: "Terminal screen" });
    await viewport.click();
    await viewport.press("Enter");
    await page.keyboard.type("R1");
    await expect
      .poll(async () => countOccurrences(await readProbeKeys(core!), hex("R1")), {
        timeout: 10_000,
      })
      .toBe(1);

    // 2. Remote computer host core loss (Relay and Companion stay connected while freezing and dropping Companion->core):
    //    Relayed Web should indicate local_core loss (not client_transport Relay disconnect) and automatically reattach after recovery.
    proxy.setFreezeControl(true);
    proxy.closeAllConnections();

    await expect(
      page.locator('[data-slot="remote-core-lost-banner"][data-scope="local_core"]'),
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('[data-slot="transport-lost-banner"]')).toHaveCount(0);

    proxy.setFreezeControl(false);
    await expect(page.locator('[data-slot="remote-core-lost-banner"]')).toHaveCount(0, {
      timeout: 25_000,
    });
    await expect(pane.locator("canvas")).toHaveCount(1, { timeout: 15_000 });
    core.update("k");
    await waitForScene(page, { until: "painted", target: pane, read: screen, text: hex("k") });
    await expect(pane.locator(".terminal-viewport")).not.toHaveAttribute(
      "data-recovery-gated",
      "true",
      { timeout: 15_000 },
    );

    const recoveredViewport = pane.getByRole("region", { name: "Terminal screen" });
    await recoveredViewport.click();
    await recoveredViewport.press("Enter");
    await page.keyboard.type("R2");
    await expect
      .poll(async () => countOccurrences(await readProbeKeys(core!), hex("R2")), {
        timeout: 15_000,
      })
      .toBe(1);

    // 3. Environment transport interruption (stop remote Companion): should indicate client_transport (relay_disconnected) and recover after restart.
    await linked.companion.stop();
    await expect(
      page.locator(
        '[data-slot="transport-lost-banner"][data-scope="client_transport"][data-state="relay_disconnected"]',
      ),
    ).toBeVisible({ timeout: 25_000 });
    await expect(
      page.locator('[data-slot="pane-lost-bar"][data-scope="client_transport"]'),
    ).toBeVisible({ timeout: 25_000 });
    await expect(page.locator('[data-slot="remote-core-lost-banner"]')).toHaveCount(0);

    await linked.restartCompanion();
    const banner = page.locator('[data-slot="transport-lost-banner"]');
    await retryUntilRecovered(banner, banner.getByRole("button", { name: "Retry now" }));

    await expect(pane.locator("canvas")).toHaveCount(1, { timeout: 15_000 });
    core.update("m");
    await waitForScene(page, { until: "painted", target: pane, read: screen, text: hex("m") });
    await expect(pane.locator(".terminal-viewport")).not.toHaveAttribute(
      "data-recovery-gated",
      "true",
      { timeout: 15_000 },
    );
    const afterTransportViewport = pane.getByRole("region", { name: "Terminal screen" });
    await afterTransportViewport.click();
    await afterTransportViewport.press("Enter");
    await page.keyboard.type("R3");
    await expect
      .poll(async () => countOccurrences(await readProbeKeys(core!), hex("R3")), {
        timeout: 15_000,
      })
      .toBe(1);
    expect(await readProbePid(core)).toBe(beforePid);
  } finally {
    await cleanUp(
      () => linked?.dispose(),
      () => proxy?.stop(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("经中继受信 Web：机器目标掉线仅隔离该目标，本机与另一机器目标继续工作，恢复后自动重附着", async ({
  browser,
}) => {
  test.skip(Boolean(process.env.SIGO_TEST_HC), "机器目标只在协议夹具里预置。");
  test.setTimeout(120_000);
  const root = mkdtempSync("/tmp/sigo-web-relay-machine-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let linked: LinkedEnvironment | undefined;

  const makeSpace = (id: string, name: string, terminal: string, folder: string) => ({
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
  });

  try {
    core = await startCore(join(root, "core"), "relay-host-probe", join(root, "core.sock"), {
      machines: [
        {
          name: "alpha",
          id: "machine-a",
          document: {
            version: 1,
            value: { spaces: [makeSpace("sp-alpha", "中继机器A", "t1", "/srv/alpha")] },
          },
          terminals: [{ address: "t1", name: "alpha-shell", cwd: "/srv/alpha" }],
        },
        {
          name: "beta",
          id: "machine-b",
          document: {
            version: 1,
            value: { spaces: [makeSpace("sp-beta", "中继机器B", "t1", "/srv/beta")] },
          },
          terminals: [{ address: "t1", name: "beta-shell", cwd: "/srv/beta" }],
        },
      ],
    });
    await layoutRpc(core.socketPath, "doc.set", {
      version: 0,
      value: { spaces: [makeSpace("sp-local", "中继宿主", "t7", "/local")] },
    });

    linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    try {
      const pageA = await ctxA.newPage();
      const pageB = await ctxB.newPage();
      await linked.signIn(pageA);
      await linked.signIn(pageB);
      const screenA = await captureScreen(pageA);
      const screenB = await captureScreen(pageB);

      await pageA.goto(linked.remoteHref);
      await pageB.goto(linked.remoteHref);
      await linked.confirmDevices(pageA, pageB);

      await rowNamed(pageA, "中继机器A").click();
      await expect(rowNamed(pageA, "中继机器A")).toHaveAttribute("aria-pressed", "true", {
        timeout: 15_000,
      });
      const paneA = pageA.getByRole("region", { name: "alpha-shell terminal" });
      await expect(paneA).toBeVisible({ timeout: 15_000 });
      await waitForScene(pageA, { until: "painted", target: paneA, read: screenA, text: "KEYS[" });

      await rowNamed(pageB, "中继机器B").click();
      await expect(rowNamed(pageB, "中继机器B")).toHaveAttribute("aria-pressed", "true", {
        timeout: 15_000,
      });
      const paneB = pageB.getByRole("region", { name: "beta-shell terminal" });
      await expect(paneB).toBeVisible({ timeout: 15_000 });
      await waitForScene(pageB, { until: "painted", target: paneB, read: screenB, text: "KEYS[" });

      // Cut machine A: only machine A shows machine_target loss, while machine B keeps exchanging I/O normally.
      core.setMachineState?.("alpha", "unreachable", Date.now() - 60_000);
      await expect(
        pageA.locator(
          '[data-slot="pane-lost-bar"][data-scope="machine_target"][data-target="alpha"]',
        ),
      ).toBeVisible({ timeout: 15_000 });
      await expect(pageA.locator('[data-slot="transport-lost-banner"]')).toHaveCount(0);
      await expect(pageA.locator('[data-slot="remote-core-lost-banner"]')).toHaveCount(0);

      await expect(shown(pageB, '[data-slot="pane-lost-bar"]')).toHaveCount(0);
      expect(core.writeTargetOutput?.("beta/t1", "\r\nRELAY_BETA_OK\r\n")).toBeGreaterThanOrEqual(
        1,
      );
      await waitForScene(pageB, {
        until: "painted",
        target: paneB,
        read: screenB,
        text: "RELAY_BETA_OK",
      });
      const viewportB = pageB.getByRole("region", { name: "Terminal screen" });
      await viewportB.click();
      await viewportB.press("Enter");
      await pageB.keyboard.type("M");
      await expect
        .poll(() => core!.targetProbe?.("beta/t1").keys ?? "", { timeout: 10_000 })
        .toContain(hex("M"));

      // Recover machine A: wait for relayed Web to automatically reattach and render a new first frame before verifying input recovery.
      core.setMachineState?.("alpha", "connected", null);
      await expect(pageA.locator('[data-slot="pane-lost-bar"]')).toHaveCount(0, {
        timeout: 15_000,
      });
      // Panes remount by recovery generation (ADR-0028 data channel): output written to the old mount does not appear on the new screen, so write while waiting for the new screen to paint.
      await pageA.bringToFront();
      const canvasA = paneA.getByRole("region", { name: "Terminal screen" }).locator("canvas");
      await expect
        .poll(
          async () => {
            core!.writeTargetOutput?.("alpha/t1", "\r\nRELAY_ALPHA_BACK\r\n");
            return screenA(canvasA);
          },
          { timeout: 15_000 },
        )
        .toContain("RELAY_ALPHA_BACK");
      const viewportA = pageA.getByRole("region", { name: "Terminal screen" });
      await viewportA.click();
      // Wait for relayed takeScreen to complete, input control to become ready, and recovery gating to clear before verifying exactly one input arrives.
      await expect(viewportA).not.toHaveAttribute("data-recovery-gated", "true", {
        timeout: 10_000,
      });
      await viewportA.press("Enter");
      await pageA.keyboard.type("A");
      await expect
        .poll(() => countOccurrences(core!.targetProbe?.("alpha/t1").keys ?? "", hex("A")), {
          timeout: 10_000,
        })
        .toBe(1);
    } finally {
      await Promise.allSettled([ctxA.close(), ctxB.close()]);
    }
  } finally {
    await cleanUp(
      () => linked?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("撤销 Access 会话后立即结束 /api/environment/stream 订阅，客户端停止静默重试且无法再读受保护目录", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const root = mkdtempSync("/tmp/sigo-web-revoke-stream-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let linked: LinkedEnvironment | undefined;

  try {
    core = await startCore(join(root, "core"), "revoke-stream-probe");
    await seedSinglePaneSpace(core.socketPath, "t7");
    linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });

    // 1. Protocol layer: Node-side trusted device opens encrypted /api/environment/stream via Relay and receives the initial snapshot;
    //    revoking that device's session immediately terminates the stream, and subsequent requests to /api/environment/stream or /api/terminals with the old session fail with 401.
    const nodeDevice = await createDevice();
    const nodeSession = await linked.trust(nodeDevice, { name: "Node Probe", kind: "browser" });
    const dirProof = await proveDevice(linked.target, nodeDevice, "directory", nodeSession);
    const nodeStream = await environmentStream(
      linked.target,
      ENVIRONMENT_STREAM_PATH,
      dirProof,
      nodeSession,
    );
    expect(nodeStream.status).toBe(200);
    const firstNodeEvent = environmentStreamEventSchema.parse(
      (await nodeStream.lines.next()).value,
    );
    expect(firstNodeEvent.kind).toBe("snapshot");

    // 2. Browser layer: trusted Web client stays on the workbench directory page subscribed to /api/environment/stream.
    const ctx = await browser.newContext();
    try {
      const page = await ctx.newPage();
      await linked.signIn(page);
      const probe = await installApiProbe(page);
      await page.goto(linked.remoteHref);
      await linked.confirmDevices(page);

      const pane = page.locator('[data-slot="pane-card"]');
      await expect(pane).toHaveCount(1, { timeout: 25_000 });
      await expect
        .poll(async () => (await probe.requests(ENVIRONMENT_STREAM_PATH)).length, {
          timeout: 10_000,
        })
        .toBeGreaterThanOrEqual(1);

      const browserSession = (await pageAccessSession(page)) ?? null;
      expect(browserSession).toBeTruthy();

      // Revoke all trusted devices (including Node Probe and the browser device).
      const listed = runDevices(linked.env);
      expect(listed.code, listed.output).toBe(0);
      const deviceIds = [...listed.output.matchAll(/^\s*([0-9a-f]{12})\s/gm)]
        .map((match) => match[1])
        .filter((id): id is string => Boolean(id));
      expect(deviceIds.length).toBeGreaterThanOrEqual(2);
      for (const id of deviceIds) {
        const revoked = runDevices(linked.env, "revoke", id);
        expect(revoked.code, revoked.output).toBe(0);
      }

      // The active /api/environment/stream consumed on the Node side must terminate immediately (without hanging until the next heartbeat).
      const endOfStream = await Promise.race([
        (async () => {
          while (true) {
            const next = await nodeStream.lines.next();
            if (next.done) return "ended";
          }
        })(),
        new Promise<string>((resolve) => setTimeout(() => resolve("timeout"), 5_000)),
      ]);
      expect(endOfStream).toBe("ended");

      // Revoked AccessSession can no longer read /api/environment/stream or /api/terminals.
      expect(
        (await environmentRequest(linked.target, ENVIRONMENT_STREAM_PATH, {}, nodeSession)).status,
      ).toBe(401);
      expect(
        (await environmentRequest(linked.target, "/api/terminals", {}, nodeSession)).status,
      ).toBe(401);
      expect(
        (await environmentRequest(linked.target, ENVIRONMENT_STREAM_PATH, {}, browserSession))
          .status,
      ).toBe(401);

      // Trusted Web browser immediately detects authorization invalidation, clears the protected directory, and stops silent retries.
      await expect(page.getByRole("heading", { name: "Could not open this computer" })).toBeVisible(
        {
          timeout: 15_000,
        },
      );
      await expect(page.getByText("revoked on this computer")).toBeVisible();
      await expect(page.locator("canvas")).toHaveCount(0);

      const streamCountAfterRevoke = (await probe.requests(ENVIRONMENT_STREAM_PATH)).length;
      await page.waitForTimeout(2_000);
      expect((await probe.requests(ENVIRONMENT_STREAM_PATH)).length).toBe(streamCountAfterRevoke);
    } finally {
      nodeStream.close();
      await ctx.close();
    }
  } finally {
    await cleanUp(
      () => linked?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
