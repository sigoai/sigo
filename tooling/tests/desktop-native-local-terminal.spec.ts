import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { loadavg } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { layoutRpc, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { compiledSigo, runHostDaemon } from "./host-daemon-fixture.ts";
import { DEFAULT_PROTO_PROTOCOL_VERSIONS } from "./proto-backend/index.ts";

// Native NSH Desktop tracer-bullet & parity E2E suite (SIGO-1049, ADR-0087).
// Covers DP-018, DP-026, DP-027, DP-028, DP-031 plus SIGO-1049 rendering/thread invariants against
// real isolated `herdr-core`, real Rust `sigo` Host daemon, and the packaged automation `.app`.

const hc = process.env.SIGO_TEST_HC;

function resolveSigoBin(): string | undefined {
  try {
    const bin = compiledSigo();
    return existsSync(bin) ? bin : undefined;
  } catch {
    return undefined;
  }
}

function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] ?? Number.NaN;
}

test.describe("native NSH desktop local terminal tracer bullet @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );

  let root: string | undefined;
  let session: NativeDesktopSession | undefined;
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;

  test.afterEach(async () => {
    if (session) {
      await session.close();
      session = undefined;
    }
    if (daemon) {
      await daemon.stop();
      daemon = undefined;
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

  test("DP-018: managed Host daemon renders split panes natively, matches PTY probe size, gates hidden/idle renders, and joins threads on unmount", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc, "Requires SIGO_TEST_HC for real isolated herdr-core PTY probe verification.");
    test.skip(
      !sigoBin,
      "Requires compiled Rust sigo binary (target/debug/sigo or target/release/sigo).",
    );
    test.setTimeout(120_000);

    root = mkdtempSync("/tmp/sigo-n1049-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "nsh-left", coreSocket, {
      extraTerminals: ["nsh-right"],
    });
    const rightAddr = core.extraAddresses[0];
    expect(rightAddr).toBeDefined();

    const leaf = (id: string, terminal: string) => ({ id, type: "block", content: { terminal } });
    const layoutRes = await layoutRpc(coreSocket, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "space-local",
            name: "Local",
            folder: "",
            tabs: [
              {
                id: "tab-split",
                name: "Split",
                root: {
                  id: "row-1",
                  type: "row",
                  children: [leaf("left", "t7"), leaf("right", rightAddr!)],
                },
              },
            ],
          },
        ],
      },
    });
    expect(layoutRes.result).toEqual({ version: 1 });

    session = await launchNativeDesktop(root, {
      coreSocket,
      env: {
        SIGO_HOST_DAEMON_BIN: sigoBin,
        SIGO_MANAGE_HOST_DAEMON: "1",
      },
    });

    // Unauthenticated launch connects to the managed Host daemon and auto-mounts both split panes.
    await expect
      .poll(async () => (await session!.client.snapshot()).connectionState, { timeout: 20_000 })
      .toBe("connected");
    await expect
      .poll(async () => (await session!.client.snapshot()).panes.length, { timeout: 20_000 })
      .toBe(2);

    // Both panes render initial probe output natively.
    await expect
      .poll(async () => (await session!.client.snapshot()).connectionState, { timeout: 20_000 })
      .toBe("connected");
    await expect
      .poll(async () => (await session!.client.snapshot()).panes.length, { timeout: 20_000 })
      .toBeGreaterThanOrEqual(1);
    await expect
      .poll(async () => (await session!.client.paneGridText("pane-0")).text, { timeout: 20_000 })
      .toContain("KEYS[]");
    await expect
      .poll(async () => (await session!.client.paneGridText("pane-1")).text, { timeout: 20_000 })
      .toContain("KEYS[]");

    // Both panes have live Metal render threads and presented at least once.
    await expect
      .poll(async () => (await session!.client.paneMetrics("pane-0")).renderCount, {
        timeout: 15_000,
      })
      .toBeGreaterThan(0);
    await expect
      .poll(async () => (await session!.client.paneMetrics("pane-1")).renderCount, {
        timeout: 15_000,
      })
      .toBeGreaterThan(0);
    expect((await session.client.paneMetrics("pane-0")).renderThreadAlive).toBe(true);
    expect((await session.client.paneMetrics("pane-1")).renderThreadAlive).toBe(true);

    // Real PTY probe dimensions match the pane's rendered grid without sending any keys.
    await expect
      .poll(
        async () => {
          const grid = await session!.client.paneGridText("pane-0");
          const probe = await core!.probe();
          return probe.grid[0] === grid.cols && probe.grid[1] === grid.rows;
        },
        { timeout: 15_000 },
      )
      .toBe(true);
    expect((await core.probe()).keys).toBe("");

    // Type encoded keys (a, b, Enter, Ctrl+C) via sigo-vt KeyEncoder -> PTY probe bytes match in order.
    await session.client.dispatchIntent({
      type: "sendPaneKey",
      paneId: "pane-0",
      code: "KeyA",
      text: "a",
    });
    await session.client.dispatchIntent({
      type: "sendPaneKey",
      paneId: "pane-0",
      code: "KeyB",
      text: "b",
    });
    await session.client.dispatchIntent({
      type: "sendPaneKey",
      paneId: "pane-0",
      code: "Enter",
      text: "\r",
    });
    await session.client.dispatchIntent({
      type: "sendPaneKey",
      paneId: "pane-0",
      code: "KeyC",
      text: "",
      mods: 2,
    });

    await expect.poll(async () => (await core!.probe()).keys, { timeout: 10_000 }).toBe("61620d03");
    await expect
      .poll(async () => (await session!.client.paneGridText("pane-0")).text, { timeout: 10_000 })
      .toContain("KEYS[61620d03]");
    expect((await core.probeExtra!(0)).keys).toBe("");

    // Product-path keystroke-to-echo latency sanity check (20 measured samples after 3 warmup).
    const loadBefore = loadavg()[0] ?? 0;
    let expectedHex = "61620d03";
    const samplesMs: number[] = [];
    // A split pane is narrow enough to wrap the line of keys.
    const paneText = async () =>
      (await session!.client.paneGridText("pane-0")).text.replaceAll("\n", "");
    for (let i = 0; i < 23; i++) {
      const ch = "abcdefghij"[i % 10]!;
      expectedHex += ch.charCodeAt(0).toString(16);
      const t0 = performance.now();
      await session.client.dispatchIntent({
        type: "sendPaneKey",
        paneId: "pane-0",
        code: `Key${ch.toUpperCase()}`,
        text: ch,
      });
      await expect
        .poll(paneText, { timeout: 5_000, intervals: [5] })
        .toContain(`KEYS[${expectedHex}]`);
      const elapsed = performance.now() - t0;
      if (i >= 3) samplesMs.push(elapsed);
    }
    const loadAfter = loadavg()[0] ?? 0;
    const presentUs = (await session.client.paneMetrics("pane-0")).lastPresentUs;
    console.log(
      "SIGO-1049 product-path latency sanity:",
      JSON.stringify({
        n: samplesMs.length,
        p50Ms: Number(percentile(samplesMs, 0.5).toFixed(2)),
        p95Ms: Number(percentile(samplesMs, 0.95).toFixed(2)),
        lastPresentUs: presentUs,
        loadBefore: Number(loadBefore.toFixed(2)),
        loadAfter: Number(loadAfter.toFixed(2)),
      }),
    );

    // Idle pane performs 0 renders (0 FPS when idle), once the last layout sync of the launch is over.
    const framesWhileIdle = async () => {
      const before = (await session!.client.paneMetrics("pane-0")).renderCount;
      await new Promise((r) => setTimeout(r, 500));
      return (await session!.client.paneMetrics("pane-0")).renderCount - before;
    };
    await expect.poll(framesWhileIdle, { timeout: 5_000 }).toBe(0);

    // Hidden pane performs 0 GPU renders while VT keeps receiving PTY output; first frame on show renders latest state.
    // The layout does not know the pane is hidden, so a layout sync shows it again: `null`, try again.
    const framesWhileHidden = async () => {
      const { client } = session!;
      await client.dispatchIntent({
        type: "setPaneVisibility",
        paneId: "pane-0",
        visible: false,
      });
      await new Promise((r) => setTimeout(r, 120));
      const before = (await client.paneMetrics("pane-0")).renderCount;
      await client.dispatchIntent({ type: "sendPaneInput", paneId: "pane-0", text: "z" });
      expectedHex += "7a";
      await expect.poll(paneText, { timeout: 10_000 }).toContain(`KEYS[${expectedHex}]`);
      await new Promise((r) => setTimeout(r, 200));
      const after = await client.paneMetrics("pane-0");
      return after.visible ? null : after.renderCount - before;
    };
    let hiddenFrames = await framesWhileHidden();
    for (let i = 0; hiddenFrames === null && i < 5; i += 1)
      hiddenFrames = await framesWhileHidden();
    expect(hiddenFrames).toBe(0);
    const hiddenAfter = (await session.client.paneMetrics("pane-0")).renderCount;

    await session.client.dispatchIntent({
      type: "setPaneVisibility",
      paneId: "pane-0",
      visible: true,
    });
    await expect
      .poll(async () => (await session!.client.paneMetrics("pane-0")).renderCount, {
        timeout: 10_000,
      })
      .toBeGreaterThan(hiddenAfter);

    // A pane keeps its view, its last frame and its thread while the layout names it, also between
    // two mounts of its terminal (SIGO-1117). Closing it drops the view, which joins the thread.
    await session.client.layoutDispatchIntent({
      type: "closePane",
      paneId: "right",
      disposition: "keep",
    });
    await expect
      .poll(async () => (await session!.client.paneMetrics("right")).renderThreadAlive, {
        timeout: 10_000,
      })
      .toBe(false);
    expect((await session.client.paneMetrics("left")).renderThreadAlive).toBe(true);
  });

  test("DP-026 & DP-028: connects over Unix socket for hello/status/diagnostics and reconnects silently after daemon restart", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!sigoBin, "Requires compiled Rust sigo binary.");
    test.setTimeout(60_000);

    root = mkdtempSync("/tmp/sigo-n1049-sock-");
    chmodSync(root, 0o700);
    const stateDir = join(root, "state");
    mkdirSync(stateDir, { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");

    const daemonEnv = {
      PATH: process.env.PATH ?? "",
      HOME: root,
      SIGO_STATE_DIR: stateDir,
      HC_SOCKET: coreSocket,
      SIGO_PORT: "0",
    };

    daemon = runHostDaemon(daemonEnv, 20_000, false, sigoBin);
    await daemon.origin;
    const firstPid = daemon.pid;
    expect(firstPid).toBeGreaterThan(0);

    session = await launchNativeDesktop(root, {
      coreSocket,
      env: {
        SIGO_STATE_DIR: stateDir,
        SIGO_MANAGE_HOST_DAEMON: "0",
      },
    });

    await expect
      .poll(async () => (await session!.client.snapshot()).connectionState, { timeout: 15_000 })
      .toBe("connected");

    const hello = await session.client.daemonHello();
    const status = await session.client.daemonStatus();
    const diagnostics = await session.client.daemonDiagnostics();
    expect(hello.protocolVersion).toBe(DEFAULT_PROTO_PROTOCOL_VERSIONS[0]);
    expect(hello.daemon?.pid).toBe(firstPid);
    expect(status.daemon?.pid).toBe(firstPid);
    expect(status.linkState).toBe("not_linked");
    expect(diagnostics.daemon?.pid).toBe(firstPid);

    // Restart the Rust Host daemon on the same state directory: sigo-environment-client reconnects silently.
    await daemon.stop();
    daemon = runHostDaemon(daemonEnv, 20_000, false, sigoBin);
    await daemon.origin;
    const secondPid = daemon.pid;
    expect(secondPid).toBeGreaterThan(0);
    expect(secondPid).not.toBe(firstPid);

    await expect
      .poll(async () => (await session!.client.daemonStatus()).daemon?.pid, { timeout: 15_000 })
      .toBe(secondPid);
  });

  test("DP-027: connects via the short private fallback Unix socket when SIGO_STATE_DIR exceeds sun_path ceiling", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!sigoBin, "Requires compiled Rust sigo binary.");
    test.setTimeout(60_000);

    root = mkdtempSync("/tmp/sigo-n1049-long-");
    chmodSync(root, 0o700);
    const longStateDir = join(
      root,
      "very_long_state_segment_one_1234567890_abcdef",
      "very_long_state_segment_two_1234567890_abcdef",
      "state",
    );
    mkdirSync(longStateDir, { recursive: true, mode: 0o700 });
    chmodSync(longStateDir, 0o700);
    const coreSocket = join(root, "herdr-core", "default.sock");

    daemon = runHostDaemon(
      {
        PATH: process.env.PATH ?? "",
        HOME: root,
        SIGO_STATE_DIR: longStateDir,
        HC_SOCKET: coreSocket,
        SIGO_PORT: "0",
      },
      20_000,
      false,
      sigoBin,
    );
    await daemon.origin;
    const pid = daemon.pid;

    session = await launchNativeDesktop(root, {
      coreSocket,
      env: {
        SIGO_STATE_DIR: longStateDir,
        SIGO_MANAGE_HOST_DAEMON: "0",
      },
    });

    await expect
      .poll(async () => (await session!.client.snapshot()).connectionState, { timeout: 15_000 })
      .toBe("connected");

    const sockInfo = await session.client.daemonSocketInfo();
    expect(sockInfo.isFallback).toBe(true);
    const hello = await session.client.daemonHello();
    const status = await session.client.daemonStatus();
    expect(hello.protocolVersion).toBe(DEFAULT_PROTO_PROTOCOL_VERSIONS[0]);
    expect(hello.daemon?.pid).toBe(pid);
    expect(status.daemon?.pid).toBe(pid);
  });

  test("DP-031: discovers local herdr-core offline, edits layout and terminal input, and restores the same running program after reopening Desktop", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc, "Requires SIGO_TEST_HC for real isolated herdr-core.");
    test.skip(!sigoBin, "Requires compiled Rust sigo binary.");
    test.setTimeout(90_000);

    root = mkdtempSync("/tmp/sigo-n1049-reopen-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "nsh-reopen", coreSocket);
    // Only a terminal in a Space is drawn, and a pane takes control once it is measured (ADR-0095).
    await seedSinglePaneSpace(coreSocket, "t7");

    // Launch #1 (offline): discover local core, verify input, and edit layout to add a terminal.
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
    await expect
      .poll(async () => (await session!.client.snapshot()).panes.length, { timeout: 20_000 })
      .toBeGreaterThanOrEqual(1);
    await expect
      .poll(async () => (await session!.client.paneGridText("pane-0")).text, { timeout: 20_000 })
      .toContain("KEYS[]");

    await session.client.dispatchIntent({
      type: "sendPaneInput",
      paneId: "pane-0",
      text: "hi",
    });
    await expect.poll(async () => (await core!.probe()).keys, { timeout: 10_000 }).toBe("6869");
    const firstProbePid = (await core.probe()).pid;
    expect(firstProbePid).toBeGreaterThan(0);

    // Edit the Space via LayoutService/EditLayout (CreateLocalTerminal), verifying layout persistence
    // alongside the existing running probe.
    await session.client.dispatchIntent({
      type: "createLocalTerminal",
      command: "echo sigo_layout_edit_ok; sleep 5",
      name: "layout-edit-term",
    });
    await expect
      .poll(async () => (await session!.client.snapshot()).panes.length, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(2);

    // Close Desktop completely.
    await session.close();
    session = undefined;

    // Launch #2: reopen Desktop offline against the same isolated core -> restores same running probe program.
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
    await expect
      .poll(async () => (await session!.client.snapshot()).panes.length, { timeout: 20_000 })
      .toBeGreaterThanOrEqual(1);
    await expect
      .poll(async () => (await session!.client.paneGridText("pane-0")).text, { timeout: 20_000 })
      .toContain("KEYS[6869]");

    await session.client.dispatchIntent({
      type: "sendPaneInput",
      paneId: "pane-0",
      text: "!",
    });
    await expect.poll(async () => (await core!.probe()).keys, { timeout: 10_000 }).toBe("686921");
    expect((await core.probe()).pid).toBe(firstProbePid);
  });
});
