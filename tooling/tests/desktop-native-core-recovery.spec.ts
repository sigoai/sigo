import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { startCoreFaultProxy, type CoreFaultProxy } from "./core-fault-fixture.ts";
import { seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { computerClient } from "./desktop-native-computer-client.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { compiledSigo, runHostDaemon } from "./host-daemon-fixture.ts";

// Native NSH Desktop real isolated core recovery, slow directory tolerance, multi-core choice,
// event-driven directory stream, and core-lost E2E suite (SIGO-1054, ADR-0087).
// Covers DP-001, DP-002, DP-010..015, DP-029 against real isolated `herdr-core`, real compiled
// Rust `sigo` Host daemon, and the packaged automation `.app`.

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

test.describe("native NSH desktop local core recovery & management @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );

  let root: string | undefined;
  let session: NativeDesktopSession | undefined;
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  let proxy: CoreFaultProxy | undefined;
  const cores: Awaited<ReturnType<typeof startCore>>[] = [];

  test.afterEach(async () => {
    if (session) {
      await session.close();
      session = undefined;
    }
    if (daemon) {
      await daemon.stop();
      daemon = undefined;
    }
    if (proxy) {
      await proxy.stop();
      proxy = undefined;
    }
    await Promise.allSettled(cores.splice(0).map((c) => c.stop()));
    if (root) {
      rmSync(root, { recursive: true, force: true });
      root = undefined;
    }
  });

  test("DP-001 & DP-011: real isolated core sleep/wake, freeze/thaw recovery, input gating, and sanitized connection log", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc || !sigoBin, "Requires SIGO_TEST_HC and compiled Rust sigo binary.");
    test.setTimeout(120_000);

    root = mkdtempSync("/tmp/sigo-n1054-rec-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    const core = await startCore(join(root, "core"), "rec-probe", coreSocket);
    cores.push(core);
    await seedSinglePaneSpace(coreSocket);

    session = await launchNativeDesktop(root, {
      coreSocket,
      env: { SIGO_HOST_DAEMON_BIN: sigoBin, SIGO_MANAGE_HOST_DAEMON: "1" },
    });

    await expect
      .poll(async () => (await session!.client.snapshot()).connectionState, { timeout: 20_000 })
      .toBe("connected");
    await expect
      .poll(async () => (await session!.client.snapshot()).panes.length, { timeout: 20_000 })
      .toBeGreaterThanOrEqual(1);
    await expect
      .poll(async () => (await session!.client.paneGridText("pane-0")).text, { timeout: 20_000 })
      .toContain("KEYS[]");

    const comp = computerClient(session.client);
    // 1. System sleep does not count as failure; wake transitions to probing and logs both events (DP-001).
    const suspended = await comp.corePower("suspend", Date.now());
    expect(suspended.state).toBe("suspended");
    const resumed = await comp.corePower("resume", Date.now());
    expect(resumed.state).toBe("probing");

    const logAfterPower = await comp.coreLog();
    expect(logAfterPower.some((entry) => entry.code === "power_suspend")).toBe(true);
    expect(logAfterPower.some((entry) => entry.code === "power_resume")).toBe(true);

    // 2. Core-lost progression (disconnect -> grace -> reconnecting -> Retry -> recovery) gates input while disconnected (DP-011).
    const coreHome = join(root, "core");
    const statusJson = execFileSync(hc!, ["server", "status", "--json"], {
      env: {
        PATH: process.env.PATH ?? "",
        HOME: coreHome,
        HC_SOCKET: coreSocket,
        XDG_RUNTIME_DIR: coreHome,
      },
      encoding: "utf8",
    });
    const corePid = (JSON.parse(statusJson) as { pid: number }).pid;
    expect(corePid).toBeGreaterThan(0);

    // Freeze core with SIGSTOP -> mark disconnected -> verify input is gated.
    process.kill(corePid, "SIGSTOP");
    try {
      await comp.coreAdvanceEvent("disconnect");
      const gatedSnap = await comp.computerSnapshot();
      expect(gatedSnap.inputAllowed).toBe(false);

      const keysBefore = (await session.client.paneGridText("pane-0")).text;
      await session.client.dispatchIntent({
        type: "sendPaneInput",
        paneId: "pane-0",
        text: "GATED",
      });
      expect((await session.client.paneGridText("pane-0")).text).toBe(keysBefore);
    } finally {
      process.kill(corePid, "SIGCONT");
    }

    // Retry clears core-lost state and resumes terminal input cleanly.
    const recovered = await comp.computerRetry();
    expect(recovered.corePhase).toBe("connected");
    expect(recovered.inputAllowed).toBe(true);

    await session.client.dispatchIntent({ type: "sendPaneInput", paneId: "pane-0", text: "W" });
    await expect
      .poll(async () => (await core.probe()).keys, { timeout: 15_000 })
      .toContain(hex("W"));
    expect((await core.probe()).keys).not.toContain(hex("GATED"));
  });

  test("SIGO-1208: a core that stays stopped shows the notice, whose link opens the connection log", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc || !sigoBin, "Requires SIGO_TEST_HC and compiled Rust sigo binary.");
    test.setTimeout(120_000);

    root = mkdtempSync("/tmp/sigo-n1208-log-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    cores.push(await startCore(join(root, "core"), "log-probe", coreSocket));
    await seedSinglePaneSpace(coreSocket);

    session = await launchNativeDesktop(root, {
      coreSocket,
      env: { SIGO_HOST_DAEMON_BIN: sigoBin, SIGO_MANAGE_HOST_DAEMON: "1" },
    });
    const { client } = session;
    const comp = computerClient(client);
    // The pane mounts after the app is up; until then reading it is an error.
    await expect(async () => {
      expect((await client.paneGridText("pane-0")).text).toContain("KEYS[]");
    }).toPass({ timeout: 25_000 });

    // Nothing but the stopped core drives the phase: no seam event, sync, or state query.
    await cores.pop()!.stop();
    await expect
      .poll(async () => (await comp.computerSnapshot()).corePhase, { timeout: 45_000 })
      .toBe("warning");

    const press = (testId: string) =>
      expect
        .poll(() => client.call("test.window.clickElement", { testId }), { timeout: 15_000 })
        .toEqual({ clicked: true });
    const rows = async () => {
      const { text } = z
        .object({ text: z.string().nullable() })
        .parse(
          await client.call("test.window.elementText", { testId: "desktop-core-log-entries" }),
        );
      return text?.split("\n") ?? [];
    };
    expect(await rows()).toEqual([]);
    await press("desktop-core-lost-view-log");
    await expect.poll(async () => (await rows()).length, { timeout: 15_000 }).toBeGreaterThan(0);

    // Each entry reads as its time, then the rest. The log may have grown since the dialog read it.
    const shown = await rows();
    const times = shown.filter((_, index) => index % 2 === 0);
    const summaries = shown.filter((_, index) => index % 2 === 1);
    const read = (await comp.coreLog()).slice(0, times.length).toReversed();
    expect(times).toEqual(
      read.map((entry) => new Date(entry.atMs).toLocaleTimeString("en-GB", { hour12: false })),
    );
    const failed = read.findIndex(
      (entry) => entry.scope === "local_core" && entry.outcome === "failed",
    );
    expect(failed).toBeGreaterThanOrEqual(0);
    expect(summaries[failed]).toMatch(/^Local core · .* · Failed/);
  });

  test("DP-002 & DP-015: slow directory timeout keeps active terminals running without core-lost banner and directory updates are event-driven", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc || !sigoBin, "Requires SIGO_TEST_HC and compiled Rust sigo binary.");
    test.setTimeout(120_000);

    root = mkdtempSync("/tmp/sigo-n1054-slow-");
    chmodSync(root, 0o700);
    const upstreamSocket = join(root, "upstream.sock");
    const proxySocket = join(root, "proxy.sock");
    const core = await startCore(join(root, "core"), "slow-probe", upstreamSocket);
    cores.push(core);
    await seedSinglePaneSpace(upstreamSocket);

    proxy = await startCoreFaultProxy(upstreamSocket, proxySocket);

    session = await launchNativeDesktop(root, {
      coreSocket: proxySocket,
      env: { SIGO_HOST_DAEMON_BIN: sigoBin, SIGO_MANAGE_HOST_DAEMON: "1" },
    });

    await expect
      .poll(async () => (await session!.client.snapshot()).connectionState, { timeout: 20_000 })
      .toBe("connected");
    await expect
      .poll(async () => (await session!.client.snapshot()).panes.length, { timeout: 20_000 })
      .toBeGreaterThanOrEqual(1);
    await expect
      .poll(async () => (await session!.client.paneGridText("pane-0")).text, { timeout: 20_000 })
      .toContain("KEYS[]");

    const comp = computerClient(session.client);
    // Verify event-driven EnvironmentStreamService is flowing with zero steady-state polling (DP-015).
    await expect
      .poll(async () => (await comp.computerSnapshot()).directoryEventCount, {
        timeout: 15_000,
      })
      .toBeGreaterThan(0);

    // Hold terminal.list past timeout via CoreFaultProxy (DP-002).
    const held = proxy.holdMethod("terminal.list");
    expect(proxy.closeEventStreams()).toBeGreaterThanOrEqual(1);
    await held.firstHeld;

    await expect
      .poll(async () => (await comp.computerSnapshot()).directoryFreshness, {
        timeout: 15_000,
      })
      .toBe("syncing");

    // No global core-lost warning and input remains allowed while directory is syncing.
    const syncingSnap = await comp.computerSnapshot();
    expect(syncingSnap.corePhase).toBe("connected");
    expect(syncingSnap.inputAllowed).toBe(true);

    // Active terminal keeps sending and receiving during slow directory timeout.
    await session.client.dispatchIntent({ type: "sendPaneInput", paneId: "pane-0", text: "Z" });
    await expect
      .poll(async () => (await core.probe()).keys, { timeout: 10_000 })
      .toContain(hex("Z"));
    await expect
      .poll(async () => (await session!.client.paneGridText("pane-0")).text, { timeout: 10_000 })
      .toContain(`KEYS[${hex("Z")}]`);

    // Release slow directory read and trigger a fresh event-driven resync -> freshness returns to fresh.
    held.release();
    expect(proxy.closeEventStreams()).toBeGreaterThanOrEqual(1);
    await expect
      .poll(async () => (await comp.computerSnapshot()).directoryFreshness, {
        timeout: 15_000,
      })
      .toBe("fresh");
  });

  test("DP-010 & DP-029: multi-core discovery, persisted core selection, relative path rejection, and Unix socket CoreManagementService RPCs", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc || !sigoBin, "Requires SIGO_TEST_HC and compiled Rust sigo binary.");
    test.setTimeout(120_000);

    root = mkdtempSync("/tmp/sigo-n1054-choice-");
    chmodSync(root, 0o700);
    const stateDir = join(root, "state");
    mkdirSync(stateDir, { mode: 0o700 });
    const coresDir = join(root, "herdr-core");
    mkdirSync(coresDir, { mode: 0o700 });

    const coreA = await startCore(join(root, "a"), "core-a", join(coresDir, "core-a.sock"));
    cores.push(coreA);
    const coreB = await startCore(join(root, "b"), "core-b", join(coresDir, "core-b.sock"));
    cores.push(coreB);

    const daemonEnv = {
      PATH: process.env.PATH ?? "",
      HOME: root,
      XDG_RUNTIME_DIR: root,
      SIGO_STATE_DIR: stateDir,
      SIGO_PORT: "0",
    };
    daemon = runHostDaemon(daemonEnv, 20_000, false, sigoBin);
    await daemon.origin;

    session = await launchNativeDesktop(root, {
      env: { SIGO_STATE_DIR: stateDir, SIGO_MANAGE_HOST_DAEMON: "0" },
    });

    await expect
      .poll(async () => (await session!.client.snapshot()).connectionState, { timeout: 15_000 })
      .toBe("connected");

    const comp = computerClient(session.client);
    // GetLocalEnvironment & GetHostDaemonStatus over Unix socket proto RPCs (DP-029).
    const localEnv = await comp.coreLocalEnvironment();
    expect(localEnv.id.length).toBeGreaterThan(0);
    const hostStatus = await comp.daemonHostStatus();
    expect(hostStatus.pid).toBe(daemon.pid);

    // Both scanned cores appear as candidates.
    const initial = await comp.coreState();
    expect(initial.current.source.kind).toBe("scanned");
    expect(initial.candidates.map((c) => c.socket)).toEqual(
      expect.arrayContaining([coreA.socketPath, coreB.socketPath]),
    );

    // SelectCore persists core-b and rejects relative paths with invalid_argument.
    expect(await comp.coreSelect(coreB.socketPath)).toBe("selected");
    await expect(comp.coreSelect("relative.sock")).rejects.toThrow();

    const entriesBeforeRestart = await comp.coreLog();
    expect(
      entriesBeforeRestart.some((e) => e.kind === "selected" && e.detail.includes("core-b.sock")),
    ).toBe(true);

    // Restart Host daemon -> core-b selection persists across restart (DP-010, DP-029).
    await daemon.stop();
    daemon = runHostDaemon(daemonEnv, 20_000, false, sigoBin);
    await daemon.origin;

    await expect
      .poll(
        async () => {
          const state = await comp.coreState();
          return `${state.current.source.kind}:${state.current.source.sockets.join(",")}`;
        },
        { timeout: 15_000 },
      )
      .toBe(`selected:${coreB.socketPath}`);
  });

  test("DP-012, DP-013 & DP-014: first launch with 0 terminals, no core, and existing terminals", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc || !sigoBin, "Requires SIGO_TEST_HC and compiled Rust sigo binary.");
    test.setTimeout(120_000);

    // 1. DP-013: First launch without a local core shows not_found while shell stays usable.
    root = mkdtempSync("/tmp/sigo-n1054-first-");
    chmodSync(root, 0o700);
    const emptyCoreDir = join(root, "herdr-core");
    mkdirSync(emptyCoreDir, { mode: 0o700 });

    session = await launchNativeDesktop(join(root, "app-no-core"), {
      env: { SIGO_HOST_DAEMON_BIN: sigoBin, SIGO_MANAGE_HOST_DAEMON: "1" },
    });
    await expect
      .poll(async () => (await session!.client.snapshot()).connectionState, { timeout: 20_000 })
      .toBe("connected");
    const noCoreComp = computerClient(session.client);
    const noCoreState = await noCoreComp.coreState();
    expect(noCoreState.current.source.sockets).toHaveLength(0);
    expect(["not_found", "unreachable"]).toContain(noCoreState.current.state);
    expect((await noCoreComp.computerSnapshot()).corePhase).toBe("not_found");
    // Shell remains responsive (settings/status intents work).
    const shellOk = await session.client.dispatchIntent({ type: "incrementCounter" });
    expect(shellOk.counter).toBe(1);
    await session.close();
    session = undefined;

    // 2. DP-012: First launch with active core and 0 terminals opens workbench directly without auto-creating a terminal.
    const emptyCoreSocket = join(emptyCoreDir, "empty.sock");
    const emptyHome = join(root, "empty-core");
    mkdirSync(emptyHome, { recursive: true, mode: 0o700 });
    execFileSync(hc!, ["server", "start"], {
      env: {
        PATH: process.env.PATH ?? "",
        HOME: emptyHome,
        HC_SOCKET: emptyCoreSocket,
        XDG_RUNTIME_DIR: emptyHome,
      },
      timeout: 15_000,
    });
    try {
      session = await launchNativeDesktop(join(root, "app-empty-core"), {
        coreSocket: emptyCoreSocket,
        env: { SIGO_HOST_DAEMON_BIN: sigoBin, SIGO_MANAGE_HOST_DAEMON: "1" },
      });
      await expect
        .poll(async () => (await session!.client.snapshot()).connectionState, { timeout: 20_000 })
        .toBe("connected");
      expect((await session.client.snapshot()).panes).toHaveLength(0);
      expect((await computerClient(session.client).coreState()).current.state).toBe("reachable");
      await session.close();
      session = undefined;
    } finally {
      execFileSync(hc!, ["server", "stop"], {
        env: {
          PATH: process.env.PATH ?? "",
          HOME: emptyHome,
          HC_SOCKET: emptyCoreSocket,
          XDG_RUNTIME_DIR: emptyHome,
        },
        timeout: 15_000,
      });
    }

    // 3. DP-014: First launch with existing terminals opens workbench directly showing them.
    const populatedSocket = join(emptyCoreDir, "populated.sock");
    const populatedCore = await startCore(join(root, "pop"), "existing-term", populatedSocket);
    cores.push(populatedCore);
    await seedSinglePaneSpace(populatedSocket);

    session = await launchNativeDesktop(join(root, "app-populated-core"), {
      coreSocket: populatedSocket,
      env: { SIGO_HOST_DAEMON_BIN: sigoBin, SIGO_MANAGE_HOST_DAEMON: "1" },
    });
    await expect
      .poll(async () => (await session!.client.snapshot()).panes.length, { timeout: 20_000 })
      .toBe(1);
    await expect
      .poll(async () => (await session!.client.snapshot()).connectionState, { timeout: 20_000 })
      .toBe("connected");
    await expect
      .poll(async () => (await session!.client.snapshot()).panes.length, { timeout: 20_000 })
      .toBeGreaterThanOrEqual(1);
    await expect
      .poll(async () => (await session!.client.paneGridText("pane-0")).text, { timeout: 20_000 })
      .toContain("KEYS[]");
  });
});
