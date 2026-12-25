import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import type { AccountSite } from "./account-fixture.ts";
import { followCoreEvents, isSizeEvent } from "./core-events.ts";
import { cleanUp, layoutRpc, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { waitForStablePaneGrids } from "./desktop-native-grid-fixture.ts";
import {
  openPhoneMount,
  probeCore,
  setupLinkedDesktopWithPhone,
} from "./desktop-native-phone-fixture.ts";
import { compiledSigo, runHostDaemon } from "./host-daemon-fixture.ts";

// Opening Desktop only observes; the user turning to a pane takes control (SIGO-1159, ADR-0095):
// native Desktop, a real Host daemon and a real isolated `herdr-core`.

const hc = process.env.SIGO_TEST_HC;
/** Longer than a mount, a first frame and a resize take together. */
const QUIET_MS = 3_000;
const hex = (text: string) => Buffer.from(text, "utf8").toString("hex");
const controlSchema = z.object({
  panes: z.array(
    z.object({ paneId: z.string(), controlState: z.string(), otherHolder: z.string() }),
  ),
});

function sigoIsBuilt(): boolean {
  try {
    return existsSync(compiledSigo());
  } catch {
    return false;
  }
}

test.describe("native NSH desktop opens passively @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );
  test.setTimeout(150_000);

  let root: string;
  let coreSocket: string;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  let app: NativeDesktopSession | undefined;
  let site: AccountSite | undefined;
  let events: ReturnType<typeof followCoreEvents> | undefined;

  test.beforeEach(() => {
    test.skip(!hc || !sigoIsBuilt(), "Requires SIGO_TEST_HC and compiled Rust sigo binary.");
    root = mkdtempSync("/tmp/sigo-n1159-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    coreSocket = join(root, "herdr-core", "default.sock");
  });

  test.afterEach(async () => {
    await cleanUp(
      () => app?.close(),
      () => events?.stop(),
      () => daemon?.stop(),
      () => site?.dispose(),
      () => core?.stop(),
      () => (root ? rmSync(root, { recursive: true, force: true }) : undefined),
    );
    app = events = daemon = site = core = undefined;
  });

  async function startDaemon(env: NodeJS.ProcessEnv) {
    const stateDir = join(root, "state");
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    daemon = runHostDaemon({ ...env, SIGO_STATE_DIR: stateDir, SIGO_PORT: "0" }, 20_000);
    await daemon.origin;
  }

  async function openDesktop(serviceOrigin?: string) {
    app = await launchNativeDesktop(root, {
      coreSocket,
      ...(serviceOrigin && { serviceOrigin }),
      env: { SIGO_MANAGE_HOST_DAEMON: "0" },
    });
    return app;
  }

  const paneControl = async (paneId: string) => {
    const { panes } = controlSchema.parse(await app!.client.call("workbench.snapshot"));
    const pane = panes.find((entry) => entry.paneId === paneId);
    return pane && { state: pane.controlState, holder: pane.otherHolder };
  };

  async function followSizes() {
    events = followCoreEvents(hc!, {
      PATH: process.env.PATH ?? "",
      HOME: root,
      XDG_RUNTIME_DIR: root,
      HC_SOCKET: coreSocket,
    });
    await expect.poll(() => events!.lines().length, { timeout: 10_000 }).toBeGreaterThan(0);
    return () => events!.lines().filter(isSizeEvent).length;
  }

  test("a phone that holds control keeps it and its size when Desktop opens, until the user turns to the pane", async () => {
    const pane = "probe-pane";
    core = await startCore(join(root, "core"), "passive-probe", coreSocket);
    await seedSinglePaneSpace(coreSocket);
    let origin = "";
    const linked = await setupLinkedDesktopWithPhone(root, coreSocket, async (env, service) => {
      origin = service;
      await startDaemon(env);
      return openDesktop(service);
    });
    site = linked.site;
    const { target, phone, session } = linked;
    const coreId = await probeCore(target, phone, session);
    const phoneMount = await openPhoneMount(target, phone, session, coreId);
    const phoneTakes = async (takeId: number) => {
      phoneMount.records.send({ kind: "take", mountId: 1, takeId, cols: 72, rows: 22 });
      await expect
        .poll(() => phoneMount.state.control, { timeout: 10_000 })
        .toMatchObject({ takeId, take: "taken", owner: "self" });
      await expect
        .poll(async () => (await core!.probe()).grid, { timeout: 10_000 })
        .toEqual([72, 22]);
    };
    try {
      await app!.close();
      app = undefined;
      await expect
        .poll(() => phoneMount.state.control?.viewers ?? [], { timeout: 15_000 })
        .toEqual([]);
      await phoneTakes(1);
      const sizeEvents = await followSizes();
      const before = { epoch: phoneMount.state.control!.epoch, probe: await core.probe() };
      const sizesBefore = sizeEvents();

      await openDesktop(origin);
      await expect
        .poll(() => paneControl(pane), { timeout: 20_000 })
        .toEqual({ state: "Observing", holder: "Ada's iPhone" });
      await expect
        .poll(async () => (await app!.client.paneGridText(pane)).text, { timeout: 20_000 })
        .toContain("KEYS[");
      await delay(QUIET_MS);
      expect(phoneMount.state.control).toMatchObject({ owner: "self", epoch: before.epoch });
      expect(sizeEvents() - sizesBefore).toBe(0);
      expect(await core.probe()).toMatchObject({
        pid: before.probe.pid,
        grid: [72, 22],
        winches: before.probe.winches,
        keys: "",
      });

      // Focus moving in takes control, and the program gets the size of the pane.
      await app!.client.call("test.window.clickTerminal", { paneId: pane });
      await expect
        .poll(() => paneControl(pane), { timeout: 10_000 })
        .toEqual({ state: "Controlled", holder: "" });
      const [focused] = await waitForStablePaneGrids(app!.client, [
        { paneId: pane, probe: core.probe },
      ]);
      expect(focused!.grid).not.toEqual([72, 22]);

      // So does typing.
      await phoneTakes(2);
      await expect
        .poll(() => paneControl(pane), { timeout: 10_000 })
        .toEqual({ state: "Observing", holder: "Ada's iPhone" });
      await app!.client.dispatchIntent({ type: "sendPaneInput", paneId: pane, text: "D" });
      await expect.poll(async () => (await core!.probe()).keys, { timeout: 10_000 }).toBe(hex("D"));
      const [typed] = await waitForStablePaneGrids(app!.client, [
        { paneId: pane, probe: core.probe },
      ]);
      expect(typed!.grid).toEqual(focused!.grid);
    } finally {
      phoneMount.close();
    }
  });

  test("a terminal in a Tab behind the front one keeps its size until the user opens that Tab", async () => {
    core = await startCore(join(root, "core"), "passive-hidden", coreSocket, {
      extraTerminals: ["passive-front"],
    });
    const front = core.extraAddresses[0];
    expect(front).toBeDefined();
    const tab = (name: string, terminal: string) => ({
      id: `tb-${name}`,
      name,
      root: { id: `p-${name}`, type: "block", content: { terminal } },
    });
    await layoutRpc(coreSocket, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "sp",
            name: "Passive",
            folder: root,
            tabs: [tab("front", front!), tab("behind", "t7")],
          },
        ],
      },
    });
    await startDaemon({
      PATH: process.env.PATH ?? "",
      HOME: root,
      XDG_RUNTIME_DIR: root,
      HC_SOCKET: coreSocket,
    });
    const before = await core.probe();
    const sizeEvents = await followSizes();
    const sizesBefore = sizeEvents();

    const { client } = await openDesktop();
    // It has a measured grid, so it is mounted, and it only observes.
    await expect
      .poll(() => paneControl("p-behind"), { timeout: 20_000 })
      .toEqual({ state: "Observing", holder: "" });
    await delay(QUIET_MS);
    expect(await paneControl("p-front")).toEqual({ state: "Observing", holder: "" });
    expect(sizeEvents() - sizesBefore).toBe(0);
    expect(await core.probe()).toMatchObject({
      pid: before.pid,
      grid: before.grid,
      winches: before.winches,
    });

    await client.layoutDispatchIntent({ type: "selectTab", spaceId: "sp", tabId: "tb-behind" });
    await expect
      .poll(() => paneControl("p-behind"), { timeout: 10_000 })
      .toEqual({ state: "Controlled", holder: "" });
    const [shown] = await waitForStablePaneGrids(client, [
      { paneId: "p-behind", probe: core.probe },
    ]);
    // The grid it was given while hidden is the one it has on screen: one resize, not two.
    expect(shown!.winches! - before.winches!).toBe(1);
  });
});
