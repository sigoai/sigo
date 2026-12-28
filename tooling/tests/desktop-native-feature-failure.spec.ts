import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { DEFAULT_GITHUB_USER, fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { createBot, listBotInbox } from "../../contexts/bots/src/client.ts";
import { desktopLaunchEnvironment } from "../dev/src/desktop-launch.ts";
import { startAccountSite, type AccountSite } from "./account-fixture.ts";
import { followCoreEvents, isSizeEvent } from "./core-events.ts";
import { cleanUp, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { gateDaemonSocket, type DaemonSocketGate } from "./daemon-socket-gate.ts";
import { withLocalDaemon } from "./desktop-daemon-client.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { waitForStablePaneGrids } from "./desktop-native-grid-fixture.ts";
import { signInNativeDesktop } from "./desktop-native-sign-in.ts";
import { openPlace } from "./desktop-native-ui.ts";
import { compiledSigo, runHostDaemon } from "./host-daemon-fixture.ts";

// A feature that always fails leaves the Secure channel and the terminals alone (SIGO-1156, ADR-0095):
// native Desktop, a real Host daemon and a real isolated `herdr-core`.

const hc = process.env.SIGO_TEST_HC;
/** The pane that `seedSinglePaneSpace` lays out for the probe terminal. */
const PANE = "probe-pane";
const QUIET_MS = 30_000;
const hex = (text: string) => Buffer.from(text, "utf8").toString("hex");
const controlSchema = z.object({
  panes: z.array(z.object({ paneId: z.string(), controlState: z.string() })),
});

function sigoIsBuilt(): boolean {
  try {
    return existsSync(compiledSigo());
  } catch {
    return false;
  }
}

/** Opening Desktop only observes; the click takes control (ADR-0095). */
async function takeControl(client: NativeDesktopSession["client"]) {
  const paneControl = async () => {
    const { panes } = controlSchema.parse(await client.call("workbench.snapshot"));
    return panes.find(({ paneId }) => paneId === PANE)?.controlState;
  };
  await expect.poll(paneControl, { timeout: 20_000 }).toBe("Observing");
  await client.call("test.window.clickTerminal", { paneId: PANE });
  await expect.poll(paneControl, { timeout: 20_000 }).toBe("Controlled");
}

test.describe("native NSH desktop with a failing feature @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );

  let root: string | undefined;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let site: AccountSite | undefined;
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  let gate: DaemonSocketGate | undefined;
  let app: NativeDesktopSession | undefined;
  let events: ReturnType<typeof followCoreEvents> | undefined;

  test.afterEach(async () => {
    await cleanUp(
      () => app?.close(),
      () => events?.stop(),
      () => gate?.close(),
      () => daemon?.stop(),
      () => site?.dispose(),
      () => core?.stop(),
      () => (root ? rmSync(root, { recursive: true, force: true }) : undefined),
    );
    app = events = gate = daemon = site = core = root = undefined;
  });

  /** An isolated core with one Space, and a Host daemon whose Bots database fails every Inbox read. */
  async function startWithFailingBots() {
    root = mkdtempSync("/tmp/sigo-n1156-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "feature-failure", coreSocket);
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

    const readBotInbox = () => withLocalDaemon(stateDir, ({ rpc }) => listBotInbox(rpc));

    // The first Bot creates the tables. The column it loses then fails every Bot inbox read.
    daemon = runHostDaemon(env, 20_000);
    await daemon.origin;
    await withLocalDaemon(stateDir, ({ rpc }) =>
      createBot(rpc, { name: "Iris", preset: "blank", avatar: { seed: 5, tone: 5 } }),
    );
    await expect(readBotInbox()).resolves.toMatchObject({ localTasks: [] });
    await daemon.stop();
    const bots = new DatabaseSync(join(stateDir, "bots.sqlite"));
    bots.exec("ALTER TABLE attempt_work RENAME COLUMN created_at TO lost_created_at");
    bots.close();
    daemon = runHostDaemon(env, 20_000);
    await daemon.origin;
    await expect(readBotInbox()).rejects.toThrow();
    return { coreSocket, stateDir, env, readBotInbox };
  }

  test("a Bots database that always fails resizes no terminal and stops no typing", async () => {
    test.setTimeout(150_000);
    test.skip(!hc || !sigoIsBuilt(), "Requires SIGO_TEST_HC and compiled Rust sigo binary.");
    const { coreSocket, stateDir, env, readBotInbox } = await startWithFailingBots();

    gate = await gateDaemonSocket(stateDir);
    events = followCoreEvents(hc!, env);
    const sizeEvents = () => events!.lines().filter(isSizeEvent).length;
    await expect.poll(() => events!.lines().length, { timeout: 10_000 }).toBeGreaterThan(0);
    app = await launchNativeDesktop(root!, { coreSocket });
    const { client } = app;
    await takeControl(client);
    const [before] = await waitForStablePaneGrids(client, [{ paneId: PANE, probe: core!.probe }]);
    // Desktop took the terminal at its own size, so this reader does see size events.
    expect(sizeEvents()).toBeGreaterThan(0);

    const reading = () => ({ sizeEvents: sizeEvents(), channel: gate!.oldestConnection() });
    const atStart = reading();
    expect(atStart.channel).toBeDefined();
    await delay(QUIET_MS);
    expect(events.running()).toBe(true);
    expect(reading()).toEqual(atStart);
    expect((await core!.probe()).winches).toBe(before!.winches);

    await client.dispatchIntent({ type: "sendPaneInput", paneId: PANE, text: "ok" });
    await expect.poll(async () => (await core!.probe()).keys, { timeout: 10_000 }).toBe(hex("ok"));
    await expect(readBotInbox()).rejects.toThrow();
  });

  test("a failing Bots database says Bots unavailable, and the terminal still takes typing", async () => {
    test.setTimeout(150_000);
    test.skip(!hc || !sigoIsBuilt(), "Requires SIGO_TEST_HC and compiled Rust sigo binary.");
    const { coreSocket, stateDir } = await startWithFailingBots();
    const github = fakeGitHub({ ...DEFAULT_GITHUB_USER });
    site = await startAccountSite({ github });
    app = await launchNativeDesktop(root!, {
      coreSocket,
      serviceOrigin: site.service.origin.origin,
      env: desktopLaunchEnvironment({ webOrigin: site.webOrigin, webData: "instance" }),
    });
    const { client } = app;
    // Signed out there are no Bots to miss.
    await signInNativeDesktop(app, site.service, github);

    await openPlace(client, "bots");
    const label = async (testId: string) =>
      z
        .object({ label: z.string().nullish() })
        .parse(await client.call("test.window.elementLabel", { testId })).label ?? "";
    await expect
      .poll(() => label("sidebar-bots-unavailable"), { timeout: 30_000 })
      .toContain("Bots unavailable");
    expect(await label("sidebar-inbox-unavailable")).toBe("");

    await openPlace(client, "terminals");
    await takeControl(client);
    await client.dispatchIntent({ type: "sendPaneInput", paneId: PANE, text: "ok" });
    await expect.poll(async () => (await core!.probe()).keys, { timeout: 10_000 }).toBe(hex("ok"));

    // The way back: the database fits again, and Try again does not wait for the next try.
    const bots = new DatabaseSync(join(stateDir, "bots.sqlite"));
    bots.exec("PRAGMA busy_timeout = 5000");
    bots.exec("ALTER TABLE attempt_work RENAME COLUMN lost_created_at TO created_at");
    bots.close();
    await openPlace(client, "bots");
    await client.call("test.window.clickElement", { testId: "sidebar-bots-unavailable-action" });
    await expect.poll(() => label("sidebar-bots-unavailable"), { timeout: 5_000 }).toBe("");
  });
});
