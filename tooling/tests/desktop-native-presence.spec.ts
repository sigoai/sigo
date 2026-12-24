import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import type { AccountSite } from "./account-fixture.ts";
import { seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import {
  openPhoneMount,
  probeCore,
  setupLinkedDesktopWithPhone,
} from "./desktop-native-phone-fixture.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

// Native NSH Desktop viewer presence & two-client Take control vs Observing E2E suite
// (SIGO-1056, DP-075, ADR-0014, ADR-0016, ADR-0073, ADR-0087).
// Verifies against real isolated herdr-core (with PTY probe), real Rust Host daemon, and a paired
// phone device over Relay v2 + Noise NK:
// 1. DP-075: Leaving terminal view in native Desktop releases mounts so phone stops seeing
//    "This computer" in viewer presence, while Desktop displays "<Device> is observing" while active.
// 2. Two-client contention: phone vs native Desktop Taking control, Observing mode + holder copy
//    (never `read-only` or `Run`), presize PTY dimension ownership, stale-epoch rejection, and
//    implicit takeover on typing verified via real PTY probe bytes and size.

const hc = process.env.SIGO_TEST_HC;

const extendedPaneSchema = z.object({
  paneId: z.string(),
  terminalId: z.string(),
  title: z.string(),
  cols: z.number(),
  rows: z.number(),
  visible: z.boolean(),
  focused: z.boolean(),
  controlState: z.string(),
  otherHolder: z.string(),
  viewers: z.array(z.string()),
  viewerPresenceLabel: z.string(),
});

const extendedShellSchema = z.object({
  connectionState: z.string(),
  panes: z.array(extendedPaneSchema),
});

function resolveSigoBin(): string | undefined {
  try {
    const bin = compiledSigo();
    return existsSync(bin) ? bin : undefined;
  } catch {
    return undefined;
  }
}

/** Desktop starts and manages its own Host daemon. */
function managedDesktop(root: string, coreSocket: string, sigoBin: string) {
  return (_linkEnv: NodeJS.ProcessEnv, serviceOrigin: string) =>
    launchNativeDesktop(root, {
      coreSocket,
      serviceOrigin,
      env: { SIGO_HOST_DAEMON_BIN: sigoBin, SIGO_MANAGE_HOST_DAEMON: "1" },
    });
}

test.setTimeout(150_000);

test("DP-075: leaving terminal view in native Desktop releases viewer presence so phone no longer lists This computer @desktop-native", async () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );
  const sigoBin = resolveSigoBin();
  test.skip(!hc, "Requires SIGO_TEST_HC for real isolated herdr-core verification.");
  test.skip(!sigoBin, "Requires compiled Rust sigo binary.");

  const root = mkdtempSync("/tmp/sigo-n1056-presence-");
  chmodSync(root, 0o700);
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let site: AccountSite | undefined;
  let app: NativeDesktopSession | undefined;
  try {
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "desk-presence", coreSocket);
    await seedSinglePaneSpace(coreSocket);

    const env = await setupLinkedDesktopWithPhone(
      root,
      coreSocket,
      managedDesktop(root, coreSocket, sigoBin!),
    );
    site = env.site;
    app = env.app;
    const { target, phone, session } = env;

    const getShell = async () =>
      extendedShellSchema.parse(await app!.client.call("workbench.snapshot"));

    // Wait for Desktop to mount the seeded terminal pane.
    await expect
      .poll(async () => (await getShell()).panes.length, { timeout: 20_000 })
      .toBeGreaterThan(0);

    const coreId = await probeCore(target, phone, session);
    const phoneMount = await openPhoneMount(target, phone, session, coreId);
    try {
      // Phone sees "This computer" observing, and Desktop sees "Ada's iPhone is observing".
      await expect
        .poll(() => phoneMount.state.control?.viewers, { timeout: 15_000 })
        .toEqual([{ kind: "computer" }]);
      await expect
        .poll(async () => (await getShell()).panes[0]?.viewerPresenceLabel, { timeout: 15_000 })
        .toBe("Ada's iPhone is observing");

      // Leaving terminal view releases all mounts immediately -> phone stops listing This computer.
      await app.client.call("workbench.leaveTerminalView");
      expect((await getShell()).panes).toHaveLength(0);
      await expect
        .poll(() => phoneMount.state.control?.viewers ?? [], { timeout: 15_000 })
        .toEqual([]);
    } finally {
      phoneMount.close();
    }
  } finally {
    await app?.close();
    await site?.dispose();
    try {
      await core?.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("SIGO-1056: two-client Take control vs Observing contention enforces presize, stale-epoch rejection, and canonical Observing copy @desktop-native", async () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );
  const sigoBin = resolveSigoBin();
  test.skip(!hc, "Requires SIGO_TEST_HC for real isolated herdr-core PTY probe verification.");
  test.skip(!sigoBin, "Requires compiled Rust sigo binary.");

  const root = mkdtempSync("/tmp/sigo-n1056-contention-");
  chmodSync(root, 0o700);
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let site: AccountSite | undefined;
  let app: NativeDesktopSession | undefined;
  try {
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "contention-probe", coreSocket);

    const env = await setupLinkedDesktopWithPhone(
      root,
      coreSocket,
      managedDesktop(root, coreSocket, sigoBin!),
    );
    site = env.site;
    app = env.app;
    const { target, phone, session } = env;

    const getShell = async () =>
      extendedShellSchema.parse(await app!.client.call("workbench.snapshot"));

    // Wait for initial connection, then release any auto-mounted pane so phone claims control first.
    await expect
      .poll(async () => (await getShell()).connectionState, { timeout: 20_000 })
      .toBe("connected");
    await app.client.call("workbench.leaveTerminalView");

    const coreId = await probeCore(target, phone, session);
    const phoneMount = await openPhoneMount(target, phone, session, coreId);
    try {
      // 1. Phone takes control at 72x22 -> real PTY resizes to 72x22.
      phoneMount.records.send({
        kind: "take",
        mountId: 1,
        takeId: 1,
        cols: 72,
        rows: 22,
      });
      await expect.poll(() => phoneMount.state.control?.owner, { timeout: 10_000 }).toBe("self");
      const phoneEpoch1 = phoneMount.state.control!.epoch;
      expect(phoneEpoch1).toBeGreaterThan(0);
      await expect
        .poll(async () => (await core!.probe()).grid, { timeout: 10_000 })
        .toEqual([72, 22]);

      // 2. Desktop mounts the same terminal in Observing mode (autoTake = false, 96x30).
      //    Must stay Observing with holder "Ada's iPhone", never steal PTY size (stays 72x22).
      await app.client.dispatchIntent({
        type: "mountPane",
        paneId: "pane-obs",
        terminalId: "t7",
        cols: 96,
        rows: 30,
        visible: true,
        focused: true,
        autoTake: false,
      });
      await expect
        .poll(
          async () => {
            const pane = (await getShell()).panes.find((p) => p.paneId === "pane-obs");
            return pane ? { state: pane.controlState, holder: pane.otherHolder } : undefined;
          },
          { timeout: 15_000 },
        )
        .toEqual({ state: "Observing", holder: "Ada's iPhone" });
      expect((await core.probe()).grid).toEqual([72, 22]);
      const desktopPaneBeforeTake = (await getShell()).panes.find((p) => p.paneId === "pane-obs")!;
      expect(desktopPaneBeforeTake.cols).toBeGreaterThan(0);
      expect(desktopPaneBeforeTake.rows).toBeGreaterThan(0);

      // 3. Desktop explicitly clicks Take control -> becomes Controlled, PTY presizes to Desktop's
      //    live AppKit surface grid, phone drops to Observing, and phone's stale-epoch input is
      //    rejected without reaching PTY.
      await app.client.call("pane.takeControl", { paneId: "pane-obs" });
      await expect
        .poll(
          async () => (await getShell()).panes.find((p) => p.paneId === "pane-obs")?.controlState,
          { timeout: 10_000 },
        )
        .toBe("Controlled");
      const desktopPaneAfterTake = (await getShell()).panes.find((p) => p.paneId === "pane-obs")!;
      await expect
        .poll(async () => (await core!.probe()).grid, { timeout: 10_000 })
        .toEqual([desktopPaneAfterTake.cols, desktopPaneAfterTake.rows]);
      await expect.poll(() => phoneMount.state.control?.owner, { timeout: 10_000 }).toBe("other");

      // Stale-epoch input from displaced phone MUST NOT reach real PTY.
      phoneMount.records.send({
        kind: "input",
        mountId: 1,
        epoch: phoneEpoch1,
        seq: 1,
        data: Buffer.from("STALE_PHONE_MUST_NOT_LAND"),
      });

      const readProbeText = async () =>
        Buffer.from((await core!.probe()).keys, "hex").toString("utf8");

      // Desktop sends input under its granted lease -> lands in real PTY probe.
      await app.client.dispatchIntent({
        type: "sendPaneInput",
        paneId: "pane-obs",
        text: "DESKTOP_CTRL_OK",
      });
      await expect.poll(readProbeText, { timeout: 10_000 }).toContain("DESKTOP_CTRL_OK");
      expect(await readProbeText()).not.toContain("STALE_PHONE_MUST_NOT_LAND");

      // 4. Phone takes control back at 64x20 -> Desktop cleanly drops to Observing.
      phoneMount.records.send({
        kind: "take",
        mountId: 1,
        takeId: 2,
        cols: 64,
        rows: 20,
      });
      await expect.poll(() => phoneMount.state.control?.owner, { timeout: 10_000 }).toBe("self");
      await expect
        .poll(
          async () => {
            const pane = (await getShell()).panes.find((p) => p.paneId === "pane-obs");
            return pane ? { state: pane.controlState, holder: pane.otherHolder } : undefined;
          },
          { timeout: 10_000 },
        )
        .toEqual({ state: "Observing", holder: "Ada's iPhone" });
      await expect
        .poll(async () => (await core!.probe()).grid, { timeout: 10_000 })
        .toEqual([64, 20]);

      // 5. Desktop types while Observing -> implicit Take control regains lease and delivers bytes.
      await app.client.dispatchIntent({
        type: "sendPaneInput",
        paneId: "pane-obs",
        text: "IMPLICIT_TAKE_OK",
      });
      await expect
        .poll(
          async () => (await getShell()).panes.find((p) => p.paneId === "pane-obs")?.controlState,
          { timeout: 10_000 },
        )
        .toBe("Controlled");
      await expect.poll(readProbeText, { timeout: 10_000 }).toContain("IMPLICIT_TAKE_OK");
    } finally {
      phoneMount.close();
    }
  } finally {
    await app?.close();
    await site?.dispose();
    try {
      await core?.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});
