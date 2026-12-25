import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { expect, test } from "@playwright/test";

import { cleanUp, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { gateDaemonSocket, type DaemonSocketGate } from "./daemon-socket-gate.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { compiledSigo, runHostDaemon } from "./host-daemon-fixture.ts";

// ADR-0093: a healthy connection to the Host daemon is not probed, so an idle Desktop opens no
// connection to it (SIGO-1160). Native Desktop, a real Host daemon and a real isolated `herdr-core`.

const hc = process.env.SIGO_TEST_HC;
/** The pane that `seedSinglePaneSpace` lays out for the probe terminal. */
const PANE = "probe-pane";
const QUIET_MS = 30_000;

function sigoIsBuilt(): boolean {
  try {
    return existsSync(compiledSigo());
  } catch {
    return false;
  }
}

test.describe("native NSH desktop on a healthy connection @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );

  let root: string | undefined;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  let gate: DaemonSocketGate | undefined;
  let app: NativeDesktopSession | undefined;

  test.afterEach(async () => {
    await cleanUp(
      () => app?.close(),
      () => gate?.close(),
      () => daemon?.stop(),
      () => core?.stop(),
      () => (root ? rmSync(root, { recursive: true, force: true }) : undefined),
    );
    app = gate = daemon = core = root = undefined;
  });

  test("an idle window opens no new connection, before and after a reconnect", async () => {
    test.setTimeout(180_000);
    test.skip(!hc || !sigoIsBuilt(), "Requires SIGO_TEST_HC and compiled Rust sigo binary.");
    root = mkdtempSync("/tmp/sigo-n1160-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "idle-channel", coreSocket);
    await seedSinglePaneSpace(coreSocket);
    const stateDir = join(root, "state");
    mkdirSync(stateDir, { mode: 0o700 });
    const env = {
      PATH: process.env.PATH ?? "",
      HOME: root,
      XDG_RUNTIME_DIR: root,
      HC_SOCKET: coreSocket,
      SIGO_STATE_DIR: stateDir,
      SIGO_PORT: "0",
    };
    daemon = runHostDaemon(env, 20_000);
    await daemon.origin;
    gate = await gateDaemonSocket(stateDir);
    app = await launchNativeDesktop(root, { coreSocket, env: { SIGO_MANAGE_HOST_DAEMON: "0" } });
    const { client } = app;
    const paneText = async () => (await client.paneGridText(PANE)).text;
    await expect(async () => expect(await paneText()).toContain("KEYS[]")).toPass({
      timeout: 20_000,
    });
    // Startup reads end on their own.
    await delay(5_000);

    const idle = gate.accepted();
    await delay(QUIET_MS);
    expect(gate.accepted()).toBe(idle);

    const { pid } = await core.probe();
    gate.disconnect();
    await delay(1_000);
    gate.reconnect();
    await expect
      .poll(async () => (await client.paneMetrics(PANE)).controlState, { timeout: 20_000 })
      .toBe("Observing");
    await delay(5_000);

    const reconnected = gate.accepted();
    expect(reconnected).toBeGreaterThan(idle);
    await delay(QUIET_MS);
    expect(gate.accepted()).toBe(reconnected);
    expect(await paneText()).toContain("KEYS[]");
    expect((await core.probe()).pid).toBe(pid);
  });
});
