import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import type { AccountSite } from "./account-fixture.ts";
import { followCoreEvents, isSizeEvent } from "./core-events.ts";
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
/** Runs `hc attach` in a 71x21 pseudo-terminal until it is killed. */
const ATTACH_IN_PTY = `
import fcntl, os, pty, signal, struct, sys, termios
pid, fd = pty.fork()
if pid == 0:
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", 21, 71, 0, 0))
    os.execv(sys.argv[1], [sys.argv[1], "attach", sys.argv[2]])
def stop(*_):
    os.kill(pid, signal.SIGTERM)
    os._exit(0)
signal.signal(signal.SIGTERM, stop)
while True:
    try:
        if not os.read(fd, 65536): break
    except OSError:
        break
`;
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
  let events: ReturnType<typeof followCoreEvents> | undefined;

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
    const info = test.info();
    if (info.status !== info.expectedStatus && daemon)
      await info.attach("host-daemon.log", { body: daemon.output(), contentType: "text/plain" });
    await app?.close();
    await events?.stop();
    await gate?.close();
    await daemon?.stop();
    await site?.dispose();
    await core?.stop();
    app = events = gate = daemon = site = core = undefined;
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

  /** The Host daemon's answer to the pane's last take; a remount alone does not change it. */
  const lastTake = async () => (await app!.client.paneMetrics(PANE)).lastTake;

  async function dropDesktopChannel(durationMs: number, whileAway?: () => Promise<void>) {
    gate!.disconnect();
    const until = Date.now() + durationMs;
    await whileAway?.();
    await delay(Math.max(0, until - Date.now()));
    expect(gate!.connections()).toBe(0);
    gate!.reconnect();
    await expect.poll(() => gate!.connections(), { timeout: 20_000 }).toBeGreaterThan(0);
  }

  /** Follows the core's events; the result counts the size events since this call. */
  async function followSizes() {
    events = followCoreEvents(hc!, {
      PATH: process.env.PATH ?? "",
      HOME: root,
      XDG_RUNTIME_DIR: root,
      HC_SOCKET: coreSocket,
    });
    await expect.poll(() => events!.lines().length, { timeout: 10_000 }).toBeGreaterThan(0);
    const count = () => events!.lines().filter(isSizeEvent).length;
    const before = count();
    return () => {
      expect(events!.running(), "hc events must still follow the core").toBe(true);
      return count() - before;
    };
  }

  const visibleIds = async (prefix: string) => {
    const [ids] = z.tuple([z.array(z.string())]).parse(
      Object.values(
        z
          .object({})
          .loose()
          .parse(await app!.client.call("test.ui.visibleIds")),
      ),
    );
    return ids.filter((id) => id.startsWith(prefix));
  };
  /** Words at the end of a sidebar row; a row that says nothing there has no such view. */
  const sidebarEndWords = () => visibleIds("sidebar-extra-");
  /** The bar that says "<device> is typing here". */
  const typingBars = () => visibleIds("terminal-pane-observing-");
  /** The bar of a pane that lost its computer. It takes rows from the terminal while it is there. */
  const offlineBars = () => visibleIds("pane-offline-bar-");

  /** Desktop is a real window: keys pressed on this Mac during the run reach the terminal too. */
  function expectOnlyOwnKeys(reading: { keys: string }, expected: string) {
    expect(
      reading.keys,
      "The terminal received keys this test did not send. Hold the display lock and leave the keyboard alone.",
    ).toBe(expected);
  }

  /** Opening Desktop only observes (ADR-0095); the click is what takes control. */
  async function clickPane() {
    await expect
      .poll(async () => (await paneControl())?.controlState, { timeout: 20_000 })
      .toBe("Observing");
    await app!.client.call("test.window.clickTerminal", { paneId: PANE });
  }

  async function openControllingPane() {
    await startGatedDesktop({
      PATH: process.env.PATH ?? "",
      HOME: root,
      XDG_RUNTIME_DIR: root,
      HC_SOCKET: coreSocket,
    });
    await clickPane();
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
    const sizeEvents = await followSizes();
    await dropDesktopChannel(INSIDE_GRACE_MS);
    await expect
      .poll(async () => (await paneControl())?.controlState, { timeout: 20_000 })
      .toBe("Controlled");
    // Outlive the grace: a lease that was not reclaimed would release the PTY size here.
    await delay(PAST_GRACE_MS - INSIDE_GRACE_MS);

    const after = await core!.probe();
    expect(after).toMatchObject({ pid: before.pid, grid: before.grid, keys: before.keys });
    expect(after.winches).toBe(before.winches);
    expect(sizeEvents()).toBe(0);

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

  test("a program that attaches to the core directly keeps its size until the user types in Desktop", async () => {
    const before = await openControllingPane();
    // Another controlling attach on the core's own socket, in a 71x21 terminal of its own.
    const other = spawn("python3", ["-c", ATTACH_IN_PTY, hc!, "t7"], {
      env: { ...process.env, HOME: root, HC_SOCKET: coreSocket, TERM: "xterm-256color" },
      stdio: "ignore",
    });
    try {
      await expect
        .poll(async () => (await core!.probe()).grid, { timeout: 10_000 })
        .toEqual([71, 21]);
      const moved = (await core!.probe()).winches;
      await delay(2_000);
      expect(await core!.probe()).toMatchObject({ grid: [71, 21], winches: moved });
      expect((await paneControl())?.controlState).toBe("Controlled");

      await app!.client.dispatchIntent({ type: "sendPaneInput", paneId: PANE, text: "B" });
      await expect
        .poll(async () => (await core!.probe()).keys, { timeout: 10_000 })
        .toBe(hex("AB"));
      await expect
        .poll(async () => (await core!.probe()).grid, { timeout: 10_000 })
        .toEqual(before.grid);
    } finally {
      other.kill();
    }
  });

  test("the Host daemon stops for longer than the grace, and Desktop takes control again at the pane's size", async () => {
    const env = {
      PATH: process.env.PATH ?? "",
      HOME: root,
      XDG_RUNTIME_DIR: root,
      HC_SOCKET: coreSocket,
      SIGO_STATE_DIR: join(root, "state"),
      SIGO_PORT: "0",
    };
    mkdirSync(env.SIGO_STATE_DIR, { mode: 0o700 });
    daemon = runHostDaemon(env, 20_000);
    await daemon.origin;
    app = await launchNativeDesktop(root, { coreSocket, env: { SIGO_MANAGE_HOST_DAEMON: "0" } });
    await clickPane();
    await expect
      .poll(async () => (await paneControl())?.controlState, { timeout: 20_000 })
      .toBe("Controlled");
    const [before] = await waitForStablePaneGrids(app.client, [
      { paneId: PANE, probe: core!.probe },
    ]);

    await daemon.stop();
    await delay(PAST_GRACE_MS);
    // Nobody controls the terminal now, so the core gave the PTY another size.
    const away = (await core!.probe()).grid;
    expect(away).not.toEqual(before!.grid);
    daemon = runHostDaemon(env, 20_000);
    await daemon.origin;

    await expect
      .poll(async () => (await paneControl())?.controlState, { timeout: 30_000 })
      .toBe("Controlled");
    await expect.poll(sidebarEndWords, { timeout: 10_000 }).toEqual([]);
    await expect.poll(offlineBars, { timeout: 10_000 }).toEqual([]);
    // No other device is here, so the pane must not say that one is typing. That bar would also
    // take rows from the terminal.
    await expect.poll(typingBars, { timeout: 10_000 }).toEqual([]);
    expect(await lastTake()).toBe("taken");
    expectOnlyOwnKeys(await core!.probe(), before!.keys);
    await expect
      .poll(async () => (await core!.probe()).grid, { timeout: 15_000 })
      .toEqual(before!.grid);
    const [after] = await waitForStablePaneGrids(app.client, [
      { paneId: PANE, probe: core!.probe },
    ]);
    expectOnlyOwnKeys(after!, before!.keys);
    expect(after).toMatchObject({ pid: before!.pid, grid: before!.grid });
  });

  test("a phone that already holds control keeps it and its size when Desktop reconnects", async () => {
    const linked = await setupLinkedDesktopWithPhone(root, coreSocket, startGatedDesktop);
    site = linked.site;
    const { target, phone, session } = linked;
    const coreId = await probeCore(target, phone, session);
    const phoneMount = await openPhoneMount(target, phone, session, coreId);
    try {
      phoneMount.records.send({ kind: "take", mountId: 1, takeId: 1, cols: 72, rows: 22 });
      await expect
        .poll(() => phoneMount.state.control, { timeout: 10_000 })
        .toMatchObject({ takeId: 1, take: "taken", owner: "self" });
      await expect
        .poll(paneControl, { timeout: 20_000 })
        .toMatchObject({ controlState: "Observing", otherHolder: "Ada's iPhone" });
      await expect
        .poll(async () => (await core!.probe()).grid, { timeout: 10_000 })
        .toEqual([72, 22]);
      const { epoch } = phoneMount.state.control!;
      const before = await core!.probe();
      const sizeEvents = await followSizes();

      for (const durationMs of [INSIDE_GRACE_MS, PAST_GRACE_MS]) {
        await dropDesktopChannel(durationMs, async () => {
          // The phone sees Desktop leave, so what follows is about a real reconnect.
          await expect
            .poll(() => phoneMount.state.control?.viewers, { timeout: 2_500 })
            .toEqual([]);
        });
        await expect
          .poll(() => phoneMount.state.control?.viewers.length, { timeout: 20_000 })
          .toBe(1);
        await expect
          .poll(paneControl, { timeout: 20_000 })
          .toMatchObject({ controlState: "Observing", otherHolder: "Ada's iPhone" });
        await delay(1_000);
        expect(phoneMount.state.control).toMatchObject({ owner: "self", epoch });
        expect(await core!.probe()).toMatchObject({
          pid: before.pid,
          grid: [72, 22],
          winches: before.winches,
          keys: "",
        });
        expect(sizeEvents()).toBe(0);
      }

      // The phone still types without another take.
      phoneMount.records.send({ kind: "input", mountId: 1, epoch, seq: 1, data: Buffer.from("P") });
      await expect.poll(async () => (await core!.probe()).keys, { timeout: 10_000 }).toBe(hex("P"));
      // A real resize is counted, so the zero above is not an event stream that says nothing.
      phoneMount.records.send({ kind: "resize", mountId: 1, epoch, seq: 1, cols: 70, rows: 20 });
      await expect.poll(sizeEvents, { timeout: 10_000 }).toBeGreaterThan(0);
    } finally {
      phoneMount.close();
    }
  });

  test("a phone that takes control while Desktop is away keeps it and its size", async () => {
    const linked = await setupLinkedDesktopWithPhone(root, coreSocket, startGatedDesktop);
    site = linked.site;
    const { target, phone, session } = linked;
    const coreId = await probeCore(target, phone, session);
    const phoneMount = await openPhoneMount(target, phone, session, coreId);
    try {
      let keys = "";
      let takeId = 0;
      for (const durationMs of [INSIDE_GRACE_MS, PAST_GRACE_MS]) {
        // Only a holder resumes, so Desktop holds control when its channel drops.
        await app!.client.dispatchIntent({ type: "sendPaneInput", paneId: PANE, text: "D" });
        keys += "D";
        await expect
          .poll(async () => (await core!.probe()).keys, { timeout: 10_000 })
          .toBe(hex(keys));
        await expect
          .poll(async () => (await paneControl())?.controlState, { timeout: 20_000 })
          .toBe("Controlled");
        expect(await lastTake()).toBe("taken");

        let held: { epoch: number; winches: number } | undefined;
        await dropDesktopChannel(durationMs, async () => {
          takeId += 1;
          phoneMount.records.send({ kind: "take", mountId: 1, takeId, cols: 72, rows: 22 });
          await expect
            .poll(() => phoneMount.state.control, { timeout: 10_000 })
            .toMatchObject({ takeId, take: "taken", owner: "self", grid: { cols: 72, rows: 22 } });
          await expect
            .poll(async () => (await core!.probe()).grid, { timeout: 10_000 })
            .toEqual([72, 22]);
          held = {
            epoch: phoneMount.state.control!.epoch,
            winches: (await core!.probe()).winches!,
          };
        });

        // The last answer was `taken` before the drop, so this one is for the resume Desktop sent after
        // it came back, and it was refused.
        await expect.poll(lastTake, { timeout: 20_000 }).toBe("conflict");
        await expect
          .poll(paneControl, { timeout: 5_000 })
          .toMatchObject({ controlState: "Observing", otherHolder: "Ada's iPhone" });
        await expect.poll(typingBars, { timeout: 5_000 }).toHaveLength(1);
        await delay(1_000);
        expect(phoneMount.state.control).toMatchObject({ owner: "self", epoch: held!.epoch });
        const after = await core!.probe();
        expect(after).toMatchObject({ grid: [72, 22], keys: hex(keys) });
        expect(after.winches).toBe(held!.winches);
      }
    } finally {
      phoneMount.close();
    }
  });

  test("a phone that took control while Desktop was away keeps its size after it goes to the background", async () => {
    const linked = await setupLinkedDesktopWithPhone(root, coreSocket, startGatedDesktop);
    site = linked.site;
    const { target, phone, session } = linked;
    const coreId = await probeCore(target, phone, session);
    const phoneMount = await openPhoneMount(target, phone, session, coreId);
    try {
      await app!.client.dispatchIntent({ type: "sendPaneInput", paneId: PANE, text: "D" });
      await expect.poll(async () => (await core!.probe()).keys, { timeout: 10_000 }).toBe(hex("D"));
      const [before] = await waitForStablePaneGrids(app!.client, [
        { paneId: PANE, probe: core!.probe },
      ]);
      expect(await lastTake()).toBe("taken");

      let winches: number | undefined;
      await dropDesktopChannel(INSIDE_GRACE_MS, async () => {
        phoneMount.records.send({ kind: "take", mountId: 1, takeId: 1, cols: 72, rows: 22 });
        await expect
          .poll(() => phoneMount.state.control, { timeout: 10_000 })
          .toMatchObject({ takeId: 1, take: "taken", owner: "self" });
        phoneMount.records.send({ kind: "visibility", mountId: 1, visible: false });
        await expect
          .poll(() => phoneMount.state.control, { timeout: 10_000 })
          .toMatchObject({ owner: "none" });
        await expect
          .poll(async () => (await core!.probe()).grid, { timeout: 10_000 })
          .toEqual([72, 22]);
        winches = (await core!.probe()).winches;
      });

      // Nobody is in control now, but the phone was since Desktop left, so the resume is refused.
      await expect.poll(lastTake, { timeout: 20_000 }).toBe("conflict");
      await expect
        .poll(paneControl, { timeout: 5_000 })
        .toMatchObject({ controlState: "Observing", otherHolder: "" });
      await delay(1_000);
      expect(await core!.probe()).toMatchObject({ grid: [72, 22], winches, keys: hex("D") });

      // The user's own typing still takes control, at the pane's size.
      await app!.client.dispatchIntent({ type: "sendPaneInput", paneId: PANE, text: "E" });
      await expect
        .poll(async () => (await core!.probe()).keys, { timeout: 10_000 })
        .toBe(hex("DE"));
      await expect
        .poll(async () => (await paneControl())?.controlState, { timeout: 5_000 })
        .toBe("Controlled");
      await expect
        .poll(async () => (await core!.probe()).grid, { timeout: 10_000 })
        .toEqual(before!.grid);
    } finally {
      phoneMount.close();
    }
  });
});
