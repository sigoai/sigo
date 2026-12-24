import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import type { AccountSite } from "./account-fixture.ts";
import { seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { gateDaemonSocket, type DaemonSocketGate } from "./daemon-socket-gate.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { waitForStablePaneGrids } from "./desktop-native-grid-fixture.ts";
import {
  openPhoneMount,
  probeCore,
  setupLinkedDesktopWithPhone,
} from "./desktop-native-phone-fixture.ts";
import { compiledSigo, runHostDaemon } from "./host-daemon-fixture.ts";

// Control grace across a dropped Secure channel (SIGO-1270, ADR-0095): native Desktop, a real Host
// daemon and a real isolated `herdr-core`. Only Desktop's channel drops; the Host daemon keeps running.

const hc = process.env.SIGO_TEST_HC;
/** The Host daemon's CONTROL_GRACE is 10 s. */
const INSIDE_GRACE_MS = 3_000;
const PAST_GRACE_MS = 13_000;
/** The pane that `seedSinglePaneSpace` lays out for the probe terminal. */
const PANE = "probe-pane";
const hex = (text: string) => Buffer.from(text, "utf8").toString("hex");

const controlSchema = z.object({
  panes: z.array(
    z.object({ paneId: z.string(), controlState: z.string(), otherHolder: z.string() }),
  ),
});

function resolveSigoBin(): string | undefined {
  try {
    const bin = compiledSigo();
    return existsSync(bin) ? bin : undefined;
  } catch {
    return undefined;
  }
}

test.describe("native NSH desktop Control grace @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );
  test.setTimeout(150_000);

  let root: string;
  let coreSocket: string;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  let gate: DaemonSocketGate | undefined;
  let app: NativeDesktopSession | undefined;
  let site: AccountSite | undefined;

  test.beforeEach(async () => {
    test.skip(!hc || !resolveSigoBin(), "Requires SIGO_TEST_HC and compiled Rust sigo binary.");
    root = mkdtempSync("/tmp/sigo-n1270-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "grace-probe", coreSocket);
    await seedSinglePaneSpace(coreSocket);
  });

  test.afterEach(async () => {
    await app?.close();
    await gate?.close();
    await daemon?.stop();
    await site?.dispose();
    await core?.stop();
    app = gate = daemon = site = core = undefined;
    if (root) rmSync(root, { recursive: true, force: true });
  });

  /** Starts the Host daemon, gates its local socket, then opens Desktop through the gate. */
  async function startGatedDesktop(daemonEnv: NodeJS.ProcessEnv, serviceOrigin?: string) {
    const stateDir = join(root, "state");
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    daemon = runHostDaemon({ ...daemonEnv, SIGO_STATE_DIR: stateDir, SIGO_PORT: "0" }, 20_000);
    await daemon.origin;
    gate = await gateDaemonSocket(stateDir);
    app = await launchNativeDesktop(root, {
      coreSocket,
      ...(serviceOrigin && { serviceOrigin }),
      env: { SIGO_MANAGE_HOST_DAEMON: "0" },
    });
    return app;
  }

  const paneControl = async () => {
    const { panes } = controlSchema.parse(await app!.client.call("workbench.snapshot"));
    return panes.find(({ paneId }) => paneId === PANE);
  };

  async function dropDesktopChannel(durationMs: number) {
    gate!.disconnect();
    await delay(durationMs);
    expect(gate!.connections()).toBe(0);
    gate!.reconnect();
    await expect.poll(() => gate!.connections(), { timeout: 20_000 }).toBeGreaterThan(0);
  }

  /** Words at the end of a sidebar row; a row that says nothing there has no such view. */
  const sidebarEndWords = async () => {
    const [ids] = z.tuple([z.array(z.string())]).parse(
      Object.values(
        z
          .object({})
          .loose()
          .parse(await app!.client.call("test.ui.visibleIds")),
      ),
    );
    return ids.filter((id) => id.startsWith("sidebar-extra-"));
  };

  async function openControllingPane() {
    await startGatedDesktop({
      PATH: process.env.PATH ?? "",
      HOME: root,
      XDG_RUNTIME_DIR: root,
      HC_SOCKET: coreSocket,
    });
    await expect
      .poll(async () => (await paneControl())?.controlState, { timeout: 20_000 })
      .toBe("Controlled");
    await app!.client.dispatchIntent({ type: "sendPaneInput", paneId: PANE, text: "A" });
    await expect.poll(async () => (await core!.probe()).keys, { timeout: 10_000 }).toBe(hex("A"));
    const [reading] = await waitForStablePaneGrids(app!.client, [
      { paneId: PANE, probe: core!.probe },
    ]);
    return reading!;
  }

  test("a reconnect inside the grace keeps control with zero size changes and zero input bytes", async () => {
    const before = await openControllingPane();
    await dropDesktopChannel(INSIDE_GRACE_MS);
    await expect
      .poll(async () => (await paneControl())?.controlState, { timeout: 20_000 })
      .toBe("Controlled");
    // Outlive the grace: a lease that was not reclaimed would release the PTY size here.
    await delay(PAST_GRACE_MS - INSIDE_GRACE_MS);

    const after = await core!.probe();
    expect(after).toMatchObject({ pid: before.pid, grid: before.grid, keys: before.keys });
    expect(after.winches).toBe(before.winches);

    await app!.client.dispatchIntent({ type: "sendPaneInput", paneId: PANE, text: "B" });
    await expect.poll(async () => (await core!.probe()).keys, { timeout: 10_000 }).toBe(hex("AB"));
  });

  test("a reconnect past the grace takes control again and returns the PTY to the pane's size", async () => {
    const before = await openControllingPane();
    const dropped = dropDesktopChannel(PAST_GRACE_MS);
    // This computer says "Offline" while the channel is down, and stops saying it afterwards.
    await expect.poll(sidebarEndWords, { timeout: PAST_GRACE_MS }).toHaveLength(1);
    await dropped;
    await expect
      .poll(async () => (await paneControl())?.controlState, { timeout: 20_000 })
      .toBe("Controlled");
    await expect.poll(sidebarEndWords, { timeout: 10_000 }).toEqual([]);

    // Rendered too: the recovery page covered the pane while the channel was down.
    const [after] = await waitForStablePaneGrids(app!.client, [
      { paneId: PANE, probe: core!.probe },
    ]);
    expect(after).toMatchObject({ pid: before.pid, grid: before.grid, keys: before.keys });

    await app!.client.dispatchIntent({ type: "sendPaneInput", paneId: PANE, text: "B" });
    await expect.poll(async () => (await core!.probe()).keys, { timeout: 10_000 }).toBe(hex("AB"));
  });

  test("a phone that holds control keeps it and its size across a Desktop reconnect", async () => {
    const linked = await setupLinkedDesktopWithPhone(root, coreSocket, startGatedDesktop);
    site = linked.site;
    const { target, phone, session } = linked;
    await expect
      .poll(async () => (await paneControl())?.controlState, { timeout: 20_000 })
      .toBe("Controlled");

    const coreId = await probeCore(target, phone, session);
    const phoneMount = await openPhoneMount(target, phone, session, coreId);
    try {
      phoneMount.records.send({ kind: "take", mountId: 1, takeId: 1, cols: 72, rows: 22 });
      await expect.poll(() => phoneMount.state.control?.owner, { timeout: 10_000 }).toBe("self");
      await expect
        .poll(async () => (await core!.probe()).grid, { timeout: 10_000 })
        .toEqual([72, 22]);
      await expect
        .poll(async () => (await paneControl())?.otherHolder, { timeout: 10_000 })
        .toBe("Ada's iPhone");
      const before = await core!.probe();
      const { epoch } = phoneMount.state.control!;

      for (const durationMs of [INSIDE_GRACE_MS, PAST_GRACE_MS]) {
        await dropDesktopChannel(durationMs);
        await expect
          .poll(paneControl, { timeout: 20_000 })
          .toMatchObject({ controlState: "Observing", otherHolder: "Ada's iPhone" });
        await delay(1_000);
        expect(phoneMount.state.control).toMatchObject({ owner: "self", epoch });
        const after = await core!.probe();
        expect(after).toMatchObject({ grid: [72, 22], keys: before.keys });
        expect(after.winches).toBe(before.winches);
      }
    } finally {
      phoneMount.close();
    }
  });
});
