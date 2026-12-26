import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { startAccountSite, type AccountSite } from "./account-fixture.ts";
import { coreRpc, layoutRpc, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { computerClient } from "./desktop-native-computer-client.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { signInNativeDesktop } from "./desktop-native-sign-in.ts";
import {
  compiledSigo,
  readInstanceHolder,
  runHostDaemon,
  runSigoCapture,
} from "./host-daemon-fixture.ts";

// The Host daemon under native NSH Desktop: reconnect, planned restart, service states, quit and
// login item (SIGO-1054, SIGO-1312, ADR-0101). An automation build never changes a service, so the
// test starts and replaces the daemon the way the service manager does. The release gate
// `tooling/tests/desktop-upgrade-gate.spec.ts` covers launchd and the upgrade itself.
// Covers DP-003..009, DP-016..017, DP-019..025, DP-030 against real isolated `herdr-core`,
// real compiled Rust `sigo` Host daemon, and the packaged automation `.app`.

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

async function terminalPid(coreSocket: string, terminal: string): Promise<number> {
  const reply = await coreRpc(coreSocket, "terminal.get", { terminal });
  return z.object({ result: z.object({ pid: z.number().positive() }) }).parse(reply).result.pid;
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Environment of the daemon that `launchNativeDesktop(root)` connects to. */
function hostEnv(root: string, coreSocket: string) {
  return {
    PATH: process.env.PATH ?? "",
    HOME: root,
    XDG_RUNTIME_DIR: root,
    SIGO_STATE_DIR: join(root, "state"),
    HC_SOCKET: coreSocket,
    SIGO_PORT: "0",
  };
}

test.describe("native NSH desktop Host daemon & reconnect @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );

  let root: string | undefined;
  let session: NativeDesktopSession | undefined;
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let site: AccountSite | undefined;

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
    if (site) {
      await site.dispose();
      site = undefined;
    }
    if (root) {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      root = undefined;
    }
  });

  test("DP-023 & DP-030: planned Host daemon restart drains with zero interruption, resumes stream with no drops/duplicates, and carries CJK input", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc || !sigoBin, "Requires SIGO_TEST_HC and compiled Rust sigo binary.");
    test.setTimeout(120_000);

    root = mkdtempSync("/tmp/sigo-n1054-planned-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    const trigger = join(root, "go");
    const tokens = 120;
    const emitter = `
import os, sys, time
print("ready", end="", flush=True)
while not os.path.exists(sys.argv[1]):
    time.sleep(0.02)
for i in range(${tokens}):
    print(f"{i:04d}", end="", flush=True)
    time.sleep(0.01)
print("<END>", end="", flush=True)
time.sleep(600)
`;
    const expected = `ready${Array.from({ length: tokens }, (_, i) => String(i).padStart(4, "0")).join("")}<END>`;

    core = await startCore(join(root, "core"), "planned-probe", coreSocket);
    const started = await coreRpc(coreSocket, "terminal.run", {
      argv: ["python3", "-c", emitter, trigger],
      name: "emitter",
      no_parent: true,
      no_notify: true,
    });
    const emitterAddr = z.object({ result: z.object({ address: z.string() }) }).parse(started)
      .result.address;

    const layout = await layoutRpc(coreSocket, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "space-planned",
            name: "Planned",
            folder: "",
            tabs: [
              {
                id: "tab-planned",
                name: "Emitter",
                root: {
                  id: "row-planned",
                  type: "row",
                  children: [
                    { id: "p-emit", type: "block", content: { terminal: emitterAddr } },
                    { id: "p-probe", type: "block", content: { terminal: "t7" } },
                  ],
                },
              },
            ],
          },
        ],
      },
    });
    expect(layout.result).toEqual({ version: 1 });

    session = await launchNativeDesktop(root, { coreSocket, daemon: true });

    await expect
      .poll(async () => (await session!.client.snapshot()).connectionState, { timeout: 20_000 })
      .toBe("connected");
    // The pane mounts a moment after the connection, and asking for it before that is an error.
    await expect(async () => {
      const { text } = await session!.client.paneGridText("pane-0");
      expect(text.replaceAll(/\s/g, "")).toContain("ready");
    }).toPass({ timeout: 20_000 });

    // Verify CJK UTF-8 input delivery over the single local Secure channel (DP-030).
    await expect
      .poll(async () => (await session!.client.paneGridText("pane-1")).text, { timeout: 15_000 })
      .toContain("KEYS[]");
    await session.client.dispatchIntent({
      type: "sendPaneInput",
      paneId: "pane-1",
      text: "你好",
    });
    await expect
      .poll(async () => (await core!.probe()).keys, { timeout: 10_000 })
      .toContain(hex("你好"));

    const beforeStatus = await session.client.daemonStatus();
    const beforePid = beforeStatus.daemon?.pid ?? 0;
    expect(beforePid).toBeGreaterThan(0);
    const comp = computerClient(session.client);
    await comp.clearInterruptionNotices();
    const programs = async () => ({
      emitter: await terminalPid(coreSocket, emitterAddr),
      probe: (await core!.probe()).pid,
    });
    const programsBefore = await programs();

    // Start emitting output and invoke PrepareRestart mid-stream.
    writeFileSync(trigger, "");
    await expect
      .poll(async () => (await session!.client.paneGridText("pane-0")).text.replaceAll(/\s/g, ""), {
        timeout: 15_000,
      })
      .toContain("0020");

    const handoff = await comp.daemonPrepareRestart();
    expect(handoff.newPid).toBeGreaterThan(0);
    expect(handoff.newPid).not.toBe(beforePid);

    await expect
      .poll(async () => (await session!.client.paneGridText("pane-0")).text.replaceAll(/\s/g, ""), {
        timeout: 25_000,
      })
      .toContain("<END>");

    const rendered = (await session.client.paneGridText("pane-0")).text.replaceAll(/\s/g, "");
    expect(rendered).toContain(expected);
    expect(await comp.computerInterruptionNotices()).toEqual([]);
    // The restart replaces the Host daemon and leaves the programs in the core alone.
    expect(await programs()).toEqual(programsBefore);

    // Wait for pane-1's post-restart remount ack before delivering input.
    await expect
      .poll(async () => (await session!.client.paneMetrics("pane-1")).controlState, {
        timeout: 10_000,
      })
      .toMatch(/^(Controlled|Observing)$/);

    // Post-restart input still reaches the same PTY probe.
    await session.client.dispatchIntent({
      type: "sendPaneInput",
      paneId: "pane-1",
      text: "OK",
    });
    await expect
      .poll(async () => (await core!.probe()).keys, { timeout: 10_000 })
      .toContain(hex("OK"));

    // The replacement serves on after Desktop quits. The fixture did not start it, so stop it here.
    try {
      await session.client.requestQuit();
      await expect.poll(() => isPidAlive(session!.pid), { timeout: 10_000 }).toBe(false);
      expect(isPidAlive(handoff.newPid)).toBe(true);
    } finally {
      process.kill(handoff.newPid, "SIGTERM");
    }
    await expect.poll(() => isPidAlive(handoff.newPid), { timeout: 10_000 }).toBe(false);
  });

  test("DP-024 & DP-025: unexpected Host daemon exit shows one reconnecting banner, gates input, and auto-restores panes without resetting window", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc || !sigoBin, "Requires SIGO_TEST_HC and compiled Rust sigo binary.");
    test.setTimeout(120_000);

    root = mkdtempSync("/tmp/sigo-n1054-iso-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "iso-probe", coreSocket);
    await seedSinglePaneSpace(coreSocket);

    const env = hostEnv(root, coreSocket);
    mkdirSync(env.SIGO_STATE_DIR, { mode: 0o700 });
    daemon = runHostDaemon(env, 20_000, false, sigoBin);
    await daemon.origin;
    session = await launchNativeDesktop(root, { coreSocket });

    await expect
      .poll(async () => (await session!.client.snapshot()).connectionState, { timeout: 20_000 })
      .toBe("connected");
    await expect
      .poll(async () => (await session!.client.snapshot()).panes.length, { timeout: 20_000 })
      .toBeGreaterThanOrEqual(1);
    await expect
      .poll(async () => (await session!.client.paneGridText("pane-0")).text, { timeout: 20_000 })
      .toContain("KEYS[]");
    const initialProbe = await core.probe();

    // Preserve window state (counter / status draft) across daemon crash & reconnect (DP-025).
    await session.client.dispatchIntent({
      type: "setStatusLabel",
      label: "Draft preserved",
    });
    await session.client.dispatchIntent({ type: "sendPaneInput", paneId: "pane-0", text: "P1" });
    await expect
      .poll(async () => (await core!.probe()).keys, { timeout: 10_000 })
      .toContain(hex("P1"));

    const comp = computerClient(session.client);
    await comp.computerSync();
    const beforePid = (await session.client.daemonStatus()).daemon?.pid ?? 0;
    expect(beforePid).toBeGreaterThan(0);

    // Kill ONLY the Host daemon subprocess; herdr-core stays alive.
    process.kill(beforePid, "SIGKILL");

    await expect
      .poll(async () => (await comp.computerSnapshot()).transportBannerVisible, {
        timeout: 10_000,
      })
      .toBe(true);
    const downSnap = await comp.computerSnapshot();
    expect(downSnap.inputAllowed).toBe(false);
    expect(downSnap.corePhase).not.toBe("warning");

    // Keys typed while daemon is down do NOT leak to the PTY probe.
    const keysWhileDown = (await core.probe()).keys;
    await session.client.dispatchIntent({ type: "sendPaneInput", paneId: "pane-0", text: "LEAK" });
    await new Promise((r) => setTimeout(r, 400));
    expect((await core.probe()).keys).toBe(keysWhileDown);

    await daemon.stop();
    daemon = runHostDaemon(env, 20_000, false, sigoBin);
    await daemon.origin;

    // A replacement daemon serves -> banner clears, window preserved, panes resume.
    await expect
      .poll(
        async () => {
          const snap = await comp.computerSnapshot();
          return !snap.transportBannerVisible && snap.daemonPid > 0 && snap.daemonPid !== beforePid;
        },
        { timeout: 25_000 },
      )
      .toBe(true);

    expect((await session.client.snapshot()).statusLabel).toBe("Draft preserved");

    await session.client.dispatchIntent({ type: "sendPaneInput", paneId: "pane-0", text: "R3" });
    await expect
      .poll(async () => (await core!.probe()).keys, { timeout: 15_000 })
      .toContain(hex("R3"));
    const finalProbe = await core.probe();
    expect(finalProbe.pid).toBe(initialProbe.pid);
    expect(finalProbe.keys).not.toContain(hex("LEAK"));
  });

  test("DP-003, DP-004, DP-017 & DP-019: Desktop uses the running daemon, starts none of its own, renders split panes, and quits without a question", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc || !sigoBin, "Requires SIGO_TEST_HC and compiled Rust sigo binary.");
    test.setTimeout(120_000);

    root = mkdtempSync("/tmp/sigo-n1054-cli-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "state"), { mode: 0o700 });
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "cli-left", coreSocket, {
      extraTerminals: ["cli-right"],
    });
    const rightAddr = core.extraAddresses[0]!;
    await layoutRpc(coreSocket, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "sp-cli",
            name: "CLI",
            folder: "",
            tabs: [
              {
                id: "tb-cli",
                name: "Split",
                root: {
                  id: "row-cli",
                  type: "row",
                  children: [
                    { id: "left", type: "block", content: { terminal: "t7" } },
                    { id: "right", type: "block", content: { terminal: rightAddr } },
                  ],
                },
              },
            ],
          },
        ],
      },
    });

    const env = hostEnv(root, coreSocket);
    daemon = runHostDaemon(env, 20_000, false, sigoBin);
    await daemon.origin;
    const { pid } = daemon;
    session = await launchNativeDesktop(root, { coreSocket });

    await expect
      .poll(async () => (await session!.client.snapshot()).panes.length, { timeout: 20_000 })
      .toBe(2);
    const comp = computerClient(session.client);
    await comp.computerSync();

    expect(await comp.computerSnapshot()).toMatchObject({
      service: { kind: "running" },
      daemonPid: pid,
    });
    expect((await session.client.traySnapshot()).labels).toEqual([
      "Sign in…",
      "Open Sigo",
      "New agent",
      "Turn off on this computer",
      "Quit Sigo",
    ]);

    // Split panes deliver keyboard input accurately (DP-019).
    await session.client.dispatchIntent({ type: "sendPaneInput", paneId: "pane-0", text: "A" });
    await expect
      .poll(async () => (await core!.probe()).keys, { timeout: 10_000 })
      .toContain(hex("A"));

    // One daemon per state directory: a second start fails and says who serves (DP-004).
    expect(runSigoCapture(env, ["daemon", "run"], "", sigoBin).code).not.toBe(0);

    // A daemon that ended stays ended: Desktop has no child to put in its place (DP-003).
    await daemon.stop();
    daemon = undefined;
    await expect
      .poll(async () => (await comp.computerSnapshot()).service.kind, { timeout: 25_000 })
      .toBe("startFailed");
    expect(await readInstanceHolder(env.SIGO_STATE_DIR, { waitForHolder: false })).toBeUndefined();

    // Quit asks nothing and leaves the daemon alone (DP-017).
    daemon = runHostDaemon(env, 20_000, false, sigoBin);
    await daemon.origin;
    await expect
      .poll(async () => (await comp.computerSnapshot()).service.kind, { timeout: 20_000 })
      .toBe("running");
    const replacement = daemon.pid ?? 0;
    await session.client.requestQuit();
    await expect.poll(() => isPidAlive(session!.pid), { timeout: 10_000 }).toBe(false);
    expect(isPidAlive(replacement)).toBe(true);
  });

  test("DP-005 & DP-006: surfaces startup failure diagnostics until recovery and lists degraded modules while terminals keep working", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc || !sigoBin, "Requires SIGO_TEST_HC and compiled Rust sigo binary.");
    test.setTimeout(120_000);

    root = mkdtempSync("/tmp/sigo-n1054-health-");
    chmodSync(root, 0o700);
    const stateDir = join(root, "state");
    mkdirSync(stateDir, { mode: 0o700 });
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "health-probe", coreSocket);
    await seedSinglePaneSpace(coreSocket);

    // 1. Corrupt instance.lock so compiled daemon records StartupHealth::Failed (DP-005).
    const lockFile = join(stateDir, "instance.lock");
    writeFileSync(lockFile, "corrupt-instance-lock-header", { mode: 0o600 });
    const failEnv = {
      PATH: process.env.PATH ?? "",
      HOME: root,
      SIGO_STATE_DIR: stateDir,
      HC_SOCKET: coreSocket,
      SIGO_DAEMON_MANAGED: "1",
      SIGO_DAEMON_RETRY_BASE_MS: "50",
    };
    expect(runSigoCapture(failEnv, ["daemon", "run"], "", sigoBin).code).toBe(1);
    expect(runSigoCapture(failEnv, ["daemon", "run"], "", sigoBin).code).toBe(1);

    session = await launchNativeDesktop(root, { coreSocket });

    const comp = computerClient(session.client);
    await expect
      .poll(async () => (await comp.computerSnapshot()).service, { timeout: 30_000 })
      .toMatchObject({ kind: "startFailed", damaged: false });
    const { service } = await comp.computerSnapshot();
    if (service.kind !== "startFailed") throw new Error(`Unexpected service ${service.kind}`);
    expect(service.attempts).toBeGreaterThanOrEqual(2);
    expect(service.details).toContain("store_corrupt");
    expect(await session.client.settingsWindowSnapshot()).toBeNull();
    await session.client.windowScreenshot({ path: test.info().outputPath("startup-failed.png") });
    await session.client.call("shortcuts.dispatchKey", {
      key: ",",
      code: "Comma",
      meta: true,
      focus: "workbench",
    });
    await expect
      .poll(async () => (await session!.client.settingsWindowSnapshot())?.visible)
      .toBe(true);
    await session.client.call("shortcuts.setSettingsState", { open: false, section: "" });
    await expect
      .poll(async () => (await session!.client.settingsWindowSnapshot())?.visible ?? false)
      .toBe(false);

    // 2. Fix instance.lock but corrupt bots.sqlite to test degraded module + live terminals (DP-006).
    rmSync(lockFile);
    writeFileSync(join(stateDir, "bots.sqlite"), "not-a-valid-sqlite-database-header", {
      mode: 0o600,
    });
    daemon = runHostDaemon(
      {
        PATH: process.env.PATH ?? "",
        HOME: root,
        SIGO_STATE_DIR: stateDir,
        HC_SOCKET: coreSocket,
        SIGO_PORT: "0",
      },
      20_000,
      false,
      sigoBin,
    );
    await daemon.origin;

    await expect
      .poll(() => comp.computerSnapshot(), { timeout: 20_000 })
      .toMatchObject({ service: { kind: "running" }, degradedCount: 1 });
    await session.client.windowScreenshot({
      path: test.info().outputPath("startup-recovered.png"),
    });
    const degraded = await comp.computerDegraded();
    expect(degraded.some((m) => m.module.toLowerCase().includes("bot"))).toBe(true);

    // Healthy terminals keep working even with a degraded module.
    await expect
      .poll(async () => (await session!.client.paneGridText("pane-0")).text, { timeout: 15_000 })
      .toContain("KEYS[]");
    await session.client.dispatchIntent({ type: "sendPaneInput", paneId: "pane-0", text: "H" });
    await expect
      .poll(async () => (await core!.probe()).keys, { timeout: 10_000 })
      .toContain(hex("H"));
  });

  test("blocked startup identifies both protocol mismatch directions and recovers once compatible", async () => {
    const fixture =
      process.env.SIGO_TEST_MISMATCH_FIXTURE ??
      fileURLToPath(new URL("../../target/debug/examples/local_version_mismatch", import.meta.url));
    const sigoBin = resolveSigoBin();
    test.skip(!hc || !sigoBin, "Requires real hc and the compiled Host daemon.");
    expect(
      existsSync(fixture),
      "Build cargo build -p sigo-environment-client --example local_version_mismatch",
    ).toBe(true);
    test.setTimeout(120_000);

    for (const [direction, service] of [
      ["desktop", { kind: "updateDesktop" }],
      ["computer", { kind: "updateFailed", terminalsOpen: false }],
    ] as const) {
      root = mkdtempSync("/tmp/sigo-version-mismatch-");
      chmodSync(root, 0o700);
      const stateDir = join(root, "state");
      mkdirSync(stateDir, { mode: 0o700 });
      const coreSocket = join(root, "core.sock");
      core = await startCore(join(root, "core"), "mismatch-probe", coreSocket);
      const peer = spawn(fixture, [stateDir, direction], { stdio: "inherit" });
      try {
        await expect.poll(() => existsSync(join(stateDir, "daemon.sock"))).toBe(true);
        session = await launchNativeDesktop(root, {
          env: {
            SIGO_STATE_DIR: stateDir,
            HC_SOCKET: coreSocket,
            SIGO_DISABLE_AUTO_UPDATE: "1",
          },
        });
        const computer = computerClient(session.client);
        await expect.poll(() => computer.computerSnapshot()).toMatchObject({ service });
        expect(await session.client.settingsWindowSnapshot()).toBeNull();
        await session.client.windowScreenshot({
          path: test.info().outputPath(`${service.kind}.png`),
        });
        const peerExit = once(peer, "exit");
        peer.kill();
        await peerExit;
        rmSync(join(stateDir, "daemon.sock"), { force: true });
        daemon = runHostDaemon(
          {
            PATH: process.env.PATH ?? "",
            HOME: root,
            SIGO_STATE_DIR: stateDir,
            SIGO_PORT: "0",
            HC_SOCKET: coreSocket,
          },
          20_000,
          false,
          sigoBin,
        );
        await daemon.origin;
        await expect
          .poll(() => computer.computerSnapshot(), { timeout: 20_000 })
          .toMatchObject({ service: { kind: "running" } });
      } finally {
        if (peer.exitCode === null && peer.signalCode === null) {
          const exited = once(peer, "exit");
          peer.kill();
          await exited;
        }
        await session?.close();
        session = undefined;
        await daemon?.stop();
        daemon = undefined;
        await core?.stop();
        core = undefined;
        rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        root = undefined;
      }
    }
  });

  test("DP-007, DP-008, DP-009, DP-016 & DP-022: launch without a daemon, Turn off and on, Remove Sigo, window close, and quit without a question", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!sigoBin, "Requires compiled Rust sigo binary.");
    test.setTimeout(120_000);

    root = mkdtempSync("/tmp/sigo-n1054-life-");
    chmodSync(root, 0o700);

    // 1. Without a daemon or an account the window opens and says what is wrong (DP-008, DP-009).
    session = await launchNativeDesktop(root);
    const alone = computerClient(session.client);
    expect((await alone.computerSnapshot()).windowOpen).toBe(true);
    await expect
      .poll(async () => (await alone.computerSnapshot()).service.kind, { timeout: 30_000 })
      .toBe("startFailed");
    await session.close();
    session = undefined;

    // 2. Signed in, the other devices reach this computer, and the menu bar says it stays online.
    const github = fakeGitHub();
    site = await startAccountSite({ github });
    session = await launchNativeDesktop(root, {
      serviceOrigin: site.service.origin.origin,
      daemon: true,
    });
    await expect
      .poll(async () => (await session!.client.snapshot()).connectionState, { timeout: 20_000 })
      .toBe("connected");
    const comp = computerClient(session.client);
    await signInNativeDesktop(session, site.service, github);
    await expect
      .poll(async () => (await session!.client.traySnapshot()).status, { timeout: 15_000 })
      .toBe("Online");
    const daemonPid = (await comp.daemonProcessInfo()).daemonPid ?? 0;
    expect(daemonPid).toBeGreaterThan(0);

    expect((await comp.computerCloseWindow()).windowOpen).toBe(false);
    expect(isPidAlive(daemonPid)).toBe(true);

    // 3. Turned off it stays off, until the person turns it on (DP-007).
    expect((await comp.computerTurnOff()).service.kind).toBe("turnedOff");
    expect((await session.client.traySnapshot()).labels).toEqual([
      "Turn on",
      "Open Sigo",
      "Quit Sigo",
    ]);
    expect((await comp.computerSync()).service.kind).toBe("turnedOff");
    expect((await comp.computerTurnOn()).service.kind).toBe("running");
    await expect
      .poll(async () => (await comp.computerSnapshot()).daemonPid, { timeout: 15_000 })
      .toBe(daemonPid);

    const removed = await comp.computerRemoveSigo();
    expect(removed.service.kind).toBe("turnedOff");
    expect(removed.openAtLogin).toBe(false);
    await comp.computerTurnOn();

    // 4. Quit asks nothing, and the same daemon process goes on (DP-016, DP-022).
    await session.client.requestQuit();
    await expect.poll(() => isPidAlive(session!.pid), { timeout: 10_000 }).toBe(false);
    expect(isPidAlive(daemonPid)).toBe(true);
  });

  test("DP-020 & DP-021: login item follows account state until manual override, rejects invalid values, and --hidden starts without a window", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!sigoBin, "Requires compiled Rust sigo binary.");
    test.setTimeout(120_000);

    root = mkdtempSync("/tmp/sigo-n1054-login-");
    chmodSync(root, 0o700);
    const github = fakeGitHub();
    site = await startAccountSite({ github });

    session = await launchNativeDesktop(root, {
      serviceOrigin: site.service.origin.origin,
      daemon: true,
    });

    const comp = computerClient(session.client);
    // Initially signed out -> login item disabled (autoFollow).
    expect((await comp.loginItemSnapshot()).openAtLogin).toBe(false);

    // Sign in -> auto-enables; sign out -> auto-disables (DP-020).
    await signInNativeDesktop(session, site.service, github);
    await expect
      .poll(async () => (await comp.loginItemSnapshot()).openAtLogin, {
        timeout: 10_000,
      })
      .toBe(true);

    await session.client.accountSignOut();
    await expect
      .poll(async () => (await comp.loginItemSnapshot()).openAtLogin, {
        timeout: 10_000,
      })
      .toBe(false);

    // Manual override sticks across sign-in and sign-out.
    await signInNativeDesktop(session, site.service, github);
    await expect
      .poll(async () => (await comp.loginItemSnapshot()).openAtLogin, {
        timeout: 10_000,
      })
      .toBe(true);
    await session.client.setLoginItem(false);
    expect((await comp.loginItemSnapshot()).policy).toBe("manualOverride");

    await session.client.accountSignOut();
    await signInNativeDesktop(session, site.service, github);
    expect((await comp.loginItemSnapshot()).openAtLogin).toBe(false);

    // Invalid non-boolean rejected with stable error without leaking internals.
    await expect(comp.setLoginItemRaw("yes")).rejects.toThrow(/Invalid login item setting\./);
    await session.close();
    session = undefined;

    // DP-021: Start-at-login (--hidden / SIGO_DESKTOP_START_HIDDEN=1) connects in the background with no window until Dock activation.
    session = await launchNativeDesktop(root, {
      serviceOrigin: site.service.origin.origin,
      daemon: true,
      env: { SIGO_DESKTOP_START_HIDDEN: "1" },
    });
    const hiddenComp = computerClient(session.client);
    await expect
      .poll(async () => (await session!.client.snapshot()).connectionState, { timeout: 20_000 })
      .toBe("connected");
    await hiddenComp.computerSync();
    const hiddenSnap = await hiddenComp.computerSnapshot();
    expect(hiddenSnap.startedHidden).toBe(true);
    expect(hiddenSnap.windowOpen).toBe(false);
    expect(hiddenSnap.daemonPid).toBeGreaterThan(0);

    const activated = await hiddenComp.computerActivateWindow();
    expect(activated.windowOpen).toBe(true);
  });
});
