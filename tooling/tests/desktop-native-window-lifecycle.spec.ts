import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { computerClient } from "./desktop-native-computer-client.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

// Native NSH Desktop window lifecycle, hidden/minimized frame release, sleep/wake and reopen
// against real isolated `herdr-core`, managed Host daemon, and the packaged automation app.
// Covers ADR-0093 demand/process lifetime and SIGO-1146.

const hc = process.env.SIGO_TEST_HC;
const hex = (text: string) => Buffer.from(text, "utf8").toString("hex");

function resolveSigoBin(): string | undefined {
  try {
    const bin = compiledSigo();
    return existsSync(bin) ? bin : undefined;
  } catch {
    return undefined;
  }
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function readPaneGrid(session: NativeDesktopSession, paneId = "pane-0"): Promise<string> {
  try {
    return (await session.client.paneGridText(paneId)).text;
  } catch {
    return "";
  }
}

async function readPaneRenderCount(session: NativeDesktopSession, paneId = "pane-0") {
  try {
    return (await session.client.paneMetrics(paneId)).renderCount;
  } catch {
    return 0;
  }
}

test.describe("native NSH desktop window lifecycle @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );

  let root: string | undefined;
  let session: NativeDesktopSession | undefined;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;

  test.afterEach(async () => {
    if (session) {
      await session.close();
      session = undefined;
    }
    if (core) {
      await core.stop();
      core = undefined;
    }
    if (root) {
      rmSync(root, { recursive: true, force: true });
      root = undefined;
    }
  });

  test("closing the last window releases window-only work while tray and Host daemon stay alive, then reopens restored state", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc || !sigoBin, "Requires SIGO_TEST_HC and compiled Rust sigo binary.");
    test.setTimeout(120_000);

    root = mkdtempSync("/tmp/sigo-1146-close-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "win-lifecycle", coreSocket);
    await seedSinglePaneSpace(coreSocket);

    session = await launchNativeDesktop(root, {
      coreSocket,
      env: {
        SIGO_HOST_DAEMON_BIN: sigoBin,
        SIGO_MANAGE_HOST_DAEMON: "1",
      },
    });

    await expect
      .poll(async () => (await session!.client.snapshot()).connectionState, { timeout: 20_000 })
      .toBe("connected");
    await expect.poll(async () => readPaneGrid(session!), { timeout: 20_000 }).toContain("KEYS[]");
    await expect
      .poll(async () => readPaneRenderCount(session!), { timeout: 15_000 })
      .toBeGreaterThan(0);

    const lifecycleBefore = await session.client.windowLifecycle();
    expect(lifecycleBefore.open).toBe(true);
    expect(lifecycleBefore.activeWork).toEqual(
      expect.arrayContaining([
        "workbench.terminal-streams",
        "layout.subscription",
        "projection.core-streams",
        "projection.coalesce",
        "inbox.stream",
        "handoff.watch",
      ]),
    );

    const comp = computerClient(session.client);
    await comp.computerSync();
    const daemonPid = (await comp.computerSnapshot()).daemonPid;
    expect(daemonPid).toBeGreaterThan(0);
    const probePid = (await core.probe()).pid;
    expect(probePid).toBeGreaterThan(0);

    await session.client.dispatchIntent({ type: "sendPaneInput", paneId: "pane-0", text: "A" });
    await expect
      .poll(async () => (await core!.probe()).keys, { timeout: 10_000 })
      .toContain(hex("A"));

    // Close the last workbench window: release pane render threads and window-only streams.
    const closed = await session.client.windowClose();
    expect(closed.visible).toBe(false);
    await expect
      .poll(async () => (await session!.client.windowLifecycle()).open, { timeout: 10_000 })
      .toBe(false);
    await expect
      .poll(async () => (await session!.client.windowLifecycle()).activeWork, { timeout: 10_000 })
      .toEqual([]);
    await expect
      .poll(async () => (await session!.client.paneMetrics("pane-0")).renderThreadAlive, {
        timeout: 10_000,
      })
      .toBe(false);

    // App menu/tray and the managed Host daemon stay alive while no window is open.
    expect(isPidAlive(session.pid)).toBe(true);
    expect(isPidAlive(daemonPid)).toBe(true);
    const tray = await session.client.traySnapshot();
    expect(tray.items.map((item) => item.id)).toContain("open-sigo");
    expect(tray.status).not.toBe("");

    // Reopen from the retained tray action: restore subscriptions and current terminal content.
    await session.client.clickTray("open-sigo");
    await expect
      .poll(async () => (await session!.client.windowLifecycle()).open, { timeout: 10_000 })
      .toBe(true);
    const reopenedLifecycle = await session.client.windowLifecycle();
    expect(reopenedLifecycle.reopens).toBeGreaterThanOrEqual(1);
    await expect
      .poll(async () => (await session!.client.windowLifecycle()).activeWork, {
        timeout: 10_000,
      })
      .toEqual(
        expect.arrayContaining([
          "workbench.terminal-streams",
          "layout.subscription",
          "projection.core-streams",
          "inbox.stream",
        ]),
      );
    await expect
      .poll(async () => (await session!.client.paneMetrics("pane-0")).renderThreadAlive, {
        timeout: 10_000,
      })
      .toBe(true);
    await expect
      .poll(async () => readPaneGrid(session!), { timeout: 15_000 })
      .toContain(`KEYS[${hex("A")}]`);

    // Same herdr-core PTY owner and same Host daemon continue serving after reopen.
    const reopenedProbe = await core.probe();
    expect(reopenedProbe.pid).toBe(probePid);
    expect(reopenedProbe.keys).toContain(hex("A"));
    expect((await comp.computerSnapshot()).daemonPid).toBe(daemonPid);
    expect(isPidAlive(daemonPid)).toBe(true);

    await session.client.dispatchIntent({ type: "sendPaneInput", paneId: "pane-0", text: "B" });
    await expect
      .poll(async () => (await core!.probe()).keys, { timeout: 10_000 })
      .toContain(hex("AB"));
  });

  test("minimized panes submit zero frames while VT updates, restore current state, and reopen after sleep/wake stays interactive", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc || !sigoBin, "Requires SIGO_TEST_HC and compiled Rust sigo binary.");
    test.setTimeout(120_000);

    root = mkdtempSync("/tmp/sigo-1146-min-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "win-minimize", coreSocket);
    await seedSinglePaneSpace(coreSocket);

    session = await launchNativeDesktop(root, {
      coreSocket,
      env: {
        SIGO_HOST_DAEMON_BIN: sigoBin,
        SIGO_MANAGE_HOST_DAEMON: "1",
      },
    });
    await expect
      .poll(async () => (await session!.client.snapshot()).connectionState, { timeout: 20_000 })
      .toBe("connected");
    await expect.poll(async () => readPaneGrid(session!), { timeout: 20_000 }).toContain("KEYS[]");
    await expect
      .poll(async () => readPaneRenderCount(session!), { timeout: 15_000 })
      .toBeGreaterThan(0);

    await session.client.windowMinimize();
    await new Promise((resolve) => setTimeout(resolve, 150));
    const hiddenBefore = (await session.client.paneMetrics("pane-0")).renderCount;

    // The probe terminal echoes received keys into the VT while the window is minimized, while
    // the parked render thread submits zero frames until restore draws the current state.
    await session.client.dispatchIntent({
      type: "sendPaneInput",
      paneId: "pane-0",
      text: "MINIMIZED",
    });
    await expect
      .poll(async () => readPaneGrid(session!), { timeout: 10_000 })
      .toContain(hex("MINIMIZED"));
    await new Promise((resolve) => setTimeout(resolve, 200));
    const hiddenAfter = (await session.client.paneMetrics("pane-0")).renderCount;
    expect(hiddenAfter).toBe(hiddenBefore);
    expect((await session.client.windowLifecycle()).open).toBe(true);

    await session.client.windowRestore();
    await expect
      .poll(async () => readPaneRenderCount(session!), { timeout: 10_000 })
      .toBeGreaterThan(hiddenAfter);
    expect(await readPaneGrid(session)).toContain(hex("MINIMIZED"));

    // Close, sleep/wake the host/core path while windowless, then reopen and interact promptly.
    await session.client.windowClose();
    await expect
      .poll(async () => (await session!.client.windowLifecycle()).open, { timeout: 10_000 })
      .toBe(false);
    const comp = computerClient(session.client);
    expect((await comp.corePower("suspend", Date.now())).state).toBe("suspended");
    expect((await comp.corePower("resume", Date.now())).state).toBe("probing");
    await expect
      .poll(async () => (await comp.computerSnapshot()).corePhase, { timeout: 15_000 })
      .toBe("connected");

    const reopened = await session.client.windowActivate();
    expect(reopened.visible).toBe(true);
    await expect
      .poll(async () => (await session!.client.windowLifecycle()).open, { timeout: 10_000 })
      .toBe(true);
    await expect
      .poll(async () => readPaneGrid(session!), { timeout: 15_000 })
      .toContain(hex("MINIMIZED"));
    await expect
      .poll(async () => (await session!.client.paneMetrics("pane-0")).renderThreadAlive, {
        timeout: 10_000,
      })
      .toBe(true);

    const started = performance.now();
    await session.client.dispatchIntent({
      type: "sendPaneInput",
      paneId: "pane-0",
      text: "REOPEN_AFTER_SLEEP",
    });
    await expect
      .poll(async () => readPaneGrid(session!), { timeout: 10_000 })
      .toContain(hex("REOPEN_AFTER_SLEEP"));
    const elapsedMs = performance.now() - started;
    console.log("SIGO-1146 reopen-after-sleep input latency ms:", elapsedMs.toFixed(1));
    expect(elapsedMs).toBeLessThan(2_000);
  });
});
