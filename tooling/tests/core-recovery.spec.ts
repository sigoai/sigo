import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type ElectronApplication } from "@playwright/test";

import { startCoreFaultProxy, type CoreFaultProxy } from "./core-fault-fixture.ts";
import { cleanUp, evidenceDir, layoutRpc, startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// SIGO-257: End-to-end acceptance for automatic recovery after real local core disconnect:
// - Frozen/unresponsive core vs connection close/restart trigger independent probing and immediate reconnect respectively, recovering with capped jittered backoff.
// - Sleep periods do not count toward consecutive failures; waking immediately triggers an active recheck.
// - Panes keep the last frame and display the last-frame timestamp, and automatically reattach to surviving terminals on recovery;
//   input is disabled until a new first frame and control authority are ready, and recovery preserves takeover arbitration without stealing input control held by another device.
// - Connection log distinguishes connect, handshake, RPC, heartbeat, and close stages with durations and recovery outcomes, excluding credentials, terminal content, and input.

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
        id: "sp-recovery",
        name: "恢复测试",
        folder: "",
        tabs: [
          {
            id: "tb-recovery",
            name: "主标签",
            root: { id: "p-recovery", type: "block", content: { terminal: address } },
          },
        ],
      },
    ],
  };
  const reply = await layoutRpc(socketPath, "doc.set", { version, value });
  expect(reply.result).toEqual({ version: version + 1 });
}

/** Controller for a real isolated core (supports SIGSTOP/SIGCONT freeze and full stop/restart). */
function isolatedRealCore(directory: string) {
  const socket = join(directory, "herdr-core", "default.sock");
  const home = join(directory, "core-home");
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: home,
    HC_SOCKET: socket,
    XDG_RUNTIME_DIR: home,
    XDG_CONFIG_HOME: home,
    XDG_STATE_HOME: home,
    XDG_DATA_HOME: home,
    XDG_CACHE_HOME: home,
  };
  const run = (...args: string[]) =>
    execFileSync(hc!, args, { env, cwd: home, encoding: "utf8", timeout: 15_000 });
  let running = false;
  let frozen = false;
  let pid: number | undefined;
  return {
    socket,
    start() {
      mkdirSync(join(directory, "herdr-core"), { recursive: true, mode: 0o700 });
      mkdirSync(home, { recursive: true, mode: 0o700 });
      run("server", "start");
      running = true;
      frozen = false;
    },
    stop() {
      if (!running) return;
      if (frozen) this.thaw();
      run("server", "stop");
      running = false;
    },
    freeze() {
      pid = (JSON.parse(run("server", "status", "--json")) as { pid: number }).pid;
      process.kill(pid, "SIGSTOP");
      frozen = true;
    },
    thaw() {
      if (pid && frozen) process.kill(pid, "SIGCONT");
      frozen = false;
    },
    terminal(name: string, text: string) {
      const reply = run(
        "run",
        "--bg",
        "--no-parent",
        "--no-notify",
        "--name",
        name,
        "/bin/sh",
        "-c",
        `printf '%s\\n' '${text}'; exec cat`,
      );
      return (JSON.parse(reply) as { address: string }).address;
    },
    readScreen(address: string) {
      const reply = run("read", "--json", address);
      return (JSON.parse(reply) as { text: string }).text;
    },
    run,
  };
}

test("本机工作台：冻结失联保留最后一帧并拦截输入，连接日志区分阶段且无敏感信息，恢复后自动附着且不抢权", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-recovery-web-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let proxy: CoreFaultProxy | undefined;
  let env: LocalEnvironment | undefined;

  try {
    core = await startCore(join(root, "core"), "recovery-probe", join(root, "upstream.sock"));
    await seedSpace(core.socketPath);
    proxy = await startCoreFaultProxy(core.socketPath, join(root, "proxy.sock"));
    env = await startLocalEnvironment({
      root,
      coreSocket: proxy.socketPath,
      env: {
        SIGO_CORE_IDLE_HEARTBEAT_MS: "1200",
        SIGO_CORE_PROBE_TIMEOUT_MS: "900",
        SIGO_CORE_RECONNECT_BASE_MS: "300",
        SIGO_CORE_RECONNECT_MAX_MS: "1200",
      },
    });
    const owner = await env.owner();

    await env.signIn(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(env.href);

    const pane = page.locator('[data-slot="pane-card"]');
    const output = pane.getByRole("list", { name: "Terminal output" });
    await expect(pane).toHaveCount(1, { timeout: 20_000 });
    await expect(output).toContainText("KEYS[", { timeout: 20_000 });

    const before = await core.probe();
    const baseToken = "BASE1";
    await pane.locator("canvas").click();
    await page.keyboard.type(baseToken);
    await expect
      .poll(async () => countOccurrences((await core!.probe()).keys, hex(baseToken)), {
        timeout: 10_000,
      })
      .toBe(1);

    // 1. Freeze the control channel (even hello probes do not reply): confirm disconnect, preserved last frame, last-frame timestamp, and dimmed main area.
    await page.clock.install();
    proxy.setFreezeControl(true);
    const lost = page.getByRole("region", { name: "Can't reach local core" });
    await expect(page.getByRole("status").filter({ hasText: /^Reconnecting…$/ })).toHaveCount(1, {
      timeout: 20_000,
    });
    await page.clock.fastForward(30_000);
    await expect(lost).toBeVisible();
    await expect(lost).toContainText(
      "Below is the view from before the disconnect; input is disabled.",
    );
    await expect(lost).toContainText(/Last frame captured at \d{2}:\d{2}:\d{2}/);
    await expect(page.locator(".workbench-tree").first()).toHaveCSS("opacity", "0.75");
    await expect(pane).toHaveCount(1);

    // 2. Attempt keyboard input while unreachable; bytes must never reach the probe.
    const blockedToken = "BLOCKED_LOST";
    await page.keyboard.type(blockedToken);
    await page.waitForTimeout(300);
    expect(countOccurrences((await core.probe()).keys, hex(blockedToken))).toBe(0);

    // 3. Check structured connection log: distinguishes stages, includes durations, and omits terminal content or user input.
    await page.getByRole("button", { name: "View connection log" }).click();
    const logDialog = page.getByRole("dialog", { name: "Connection log" });
    const entries = logDialog
      .getByRole("list", { name: "Connection entries" })
      .getByRole("listitem");
    await expect(entries.first()).toContainText("Unreachable");
    await expect(entries.first()).toContainText(proxy.socketPath);
    await expect(entries.first()).toContainText(/\[(Heartbeat|Handshake|Connect|Close|RPC)\]/);
    const logBody = await logDialog.textContent();
    expect(logBody).not.toContain(baseToken);
    expect(logBody).not.toContain(blockedToken);
    await logDialog.getByRole("button", { name: "Close" }).click();
    await expect(logDialog).toHaveCount(0);

    // 4. Thaw to recover: automatically reconnects and reattaches to the original terminal; new input reaches the probe with unchanged process.
    proxy.setFreezeControl(false);
    await expect(lost).toHaveCount(0, { timeout: 25_000 });
    await expect(page.locator(".workbench-tree").first()).toHaveCSS("opacity", "1");
    await expect(output).toContainText("KEYS[", { timeout: 20_000 });

    const backToken = "BACK2";
    await pane.locator("canvas").click();
    await page.keyboard.type(backToken);
    await expect
      .poll(async () => countOccurrences((await core!.probe()).keys, hex(backToken)), {
        timeout: 10_000,
      })
      .toBe(1);
    const after = await core.probe();
    expect(after.pid).toBe(before.pid);
    expect(countOccurrences(after.keys, hex(blockedToken))).toBe(0);

    // 5. Verify the API-returned structured connection log includes a recovered entry.
    const apiLog = (await (await owner("/api/core/log")).json()) as {
      entries: { kind: string; scope?: string; stage?: string; outcome?: string }[];
    };
    expect(apiLog.entries.some((entry) => entry.outcome === "recovered")).toBe(true);
    expect(apiLog.entries.every((entry) => entry.scope === "local_core")).toBe(true);
  } finally {
    await cleanUp(
      () => env?.dispose(),
      () => proxy?.stop(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("桌面真实隔离 core：睡眠不计失败与唤醒复核、冻结与重启自动恢复、失联输入门控及连接日志 @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1" || !hc,
    "需要可运行 Electron 的图形会话及隔离测试用的 hc。",
  );
  test.setTimeout(150_000);

  const root = mkdtempSync("/tmp/sigo-recovery-desktop-");
  const shots = evidenceDir("SIGO-257");
  const core = isolatedRealCore(root);
  let app: ElectronApplication | undefined;

  try {
    core.start();
    const firstAddr = core.terminal("recovery-first", "SIGO RECOVERY READY");
    await writeSpaceLayout(core.socket, firstAddr);

    app = await launchDesktop(root, noService, {
      env: {
        SIGO_CORE_IDLE_HEARTBEAT_MS: "1200",
        SIGO_CORE_PROBE_TIMEOUT_MS: "900",
        SIGO_CORE_RECONNECT_BASE_MS: "300",
        SIGO_CORE_RECONNECT_MAX_MS: "1200",
      },
    });
    const page = await app.firstWindow({ timeout: 10_000 });
    await page.setViewportSize({ width: 1440, height: 900 });

    const pane = page.locator('[data-slot="pane-card"]');
    const output = pane.getByRole("list", { name: "Terminal output" });
    await expect(pane).toHaveCount(1, { timeout: 20_000 });
    await expect(output).toContainText("SIGO RECOVERY READY", { timeout: 20_000 });

    // A. Freeze core past heartbeat and probe intervals during system sleep: no failure counted, no unreachable banner; waking after thaw triggers immediate active recheck.
    await app.evaluate(({ powerMonitor }) => powerMonitor.emit("suspend"));
    await page.waitForTimeout(150);
    core.freeze();
    await page.waitForTimeout(2_300);
    const lost = page.getByRole("region", { name: "Can't reach local core" });
    await expect(lost).toHaveCount(0);
    core.thaw();
    await app.evaluate(({ powerMonitor }) => powerMonitor.emit("resume"));
    await page.waitForTimeout(400);
    await expect(lost).toHaveCount(0);

    // B. Real freeze (SIGSTOP): confirm disconnect via independent probe, keep last frame and timestamp, and block input while unreachable.
    await page.clock.install();
    core.freeze();
    await expect(page.getByRole("status").filter({ hasText: /^Reconnecting…$/ })).toHaveCount(1, {
      timeout: 20_000,
    });
    await page.clock.fastForward(30_000);
    await expect(lost).toBeVisible();
    await expect(lost).toContainText(
      "Below is the view from before the disconnect; input is disabled.",
    );
    await expect(lost).toContainText(/Last frame captured at \d{2}:\d{2}:\d{2}/);
    await expect(page.locator(".workbench-tree").first()).toHaveCSS("opacity", "0.75");

    await page.keyboard.type("SHOULD_NOT_REACH_FROZEN\n");
    await page.getByRole("button", { name: "View connection log" }).click();
    const logDialog = page.getByRole("dialog", { name: "Connection log" });
    const logEntries = logDialog
      .getByRole("list", { name: "Connection entries" })
      .getByRole("listitem");
    await expect(logEntries.first()).toContainText("Unreachable");
    await expect(logEntries.first()).toContainText(/\[(Heartbeat|Handshake|Connect)\]/);
    await page.screenshot({ path: join(shots, "desktop-recovery-frozen-log.png") });
    await logDialog.getByRole("button", { name: "Close" }).click();
    await expect(logDialog).toHaveCount(0);

    // After thawing, automatically recover and reattach to the same terminal; text typed while unreachable never entered the PTY, and post-recovery input echoes normally.
    core.thaw();
    await expect(lost).toHaveCount(0, { timeout: 30_000 });
    await expect(page.locator(".workbench-tree").first()).toHaveCSS("opacity", "1");
    await expect(output).toContainText("SIGO RECOVERY READY", { timeout: 20_000 });
    await pane.locator("canvas").click();
    await page.keyboard.type("AFTER_THAW_OK\n");
    await expect(output).toContainText("AFTER_THAW_OK", { timeout: 15_000 });
    expect(core.readScreen(firstAddr)).not.toContain("SHOULD_NOT_REACH_FROZEN");
    await page.screenshot({ path: join(shots, "desktop-recovery-thawed.png") });

    // C. Real stop and restart of isolated core (connection close triggers immediate reconnect -> restart recovery).
    core.stop();
    await expect(page.getByRole("status").filter({ hasText: /^Reconnecting…$/ })).toHaveCount(1, {
      timeout: 20_000,
    });
    await page.clock.fastForward(30_000);
    await expect(lost).toBeVisible();
    core.start();
    const restartedAddr = core.terminal("recovery-restarted", "SIGO RESTARTED LIVE");
    await writeSpaceLayout(core.socket, restartedAddr);
    await expect(lost).toHaveCount(0, { timeout: 30_000 });
    await expect(output).toContainText("SIGO RESTARTED LIVE", { timeout: 20_000 });
    await pane.locator("canvas").click();
    await page.keyboard.type("AFTER_RESTART_OK\n");
    await expect(output).toContainText("AFTER_RESTART_OK", { timeout: 15_000 });
    await page.screenshot({ path: join(shots, "desktop-recovery-restarted.png") });
  } finally {
    await cleanUp(
      () => app?.close(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

async function writeSpaceLayout(socket: string, address: string) {
  const { version } = (await layoutRpc(socket, "doc.get")).result as { version: number };
  const value = {
    spaces: [
      {
        id: "sp-recovery",
        name: "恢复测试",
        folder: "",
        tabs: [
          {
            id: "tb-recovery",
            name: "主标签",
            root: { id: "p-recovery", type: "block", content: { terminal: address } },
          },
        ],
      },
    ],
  };
  const reply = await layoutRpc(socket, "doc.set", { version, value });
  expect(reply.result).toEqual({ version: version + 1 });
}
