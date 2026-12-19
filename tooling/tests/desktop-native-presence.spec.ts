import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { createdPersonalAccessTokenSchema } from "../../contexts/accounts/src/contract.ts";
import {
  terminalDirectorySchema,
  type ControlRecord,
} from "../../contexts/terminals/src/contract.ts";
import { startAccountSite, type AccountSite } from "./account-fixture.ts";
import { seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import {
  createDevice,
  environmentRequest,
  proveDevice,
  proveGrant,
  type EnvironmentTarget,
  type TestDevice,
  type TestEnvironmentChannel,
} from "./environment-client.ts";
import { compiledSigo, runSigoCapture } from "./host-daemon-fixture.ts";
import { openDeviceRecords } from "./records-channel.ts";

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

const environmentsListSchema = z.object({
  environments: z.array(
    z.object({
      id: z.string(),
      publicKey: z.string(),
      online: z.boolean(),
    }),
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

async function setupLinkedDesktopWithPhone(
  root: string,
  coreSocket: string,
  sigoBin: string,
): Promise<{
  site: AccountSite;
  app: NativeDesktopSession;
  target: EnvironmentTarget;
  phone: TestDevice;
  session: TestEnvironmentChannel;
}> {
  const site = await startAccountSite({ persistRoot: join(root, "service") });
  const owner = await createTestAccount(await site.service.d1(), { name: "ada" });

  const patRes = await site.service.fetch("/api/auth/personal-access-token/create", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${owner.sessionToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ name: "desktop-presence", expiresInDays: 7 }),
  });
  expect(patRes.status).toBe(200);
  const pat = createdPersonalAccessTokenSchema.parse(await patRes.json());
  const linkEnv: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: root,
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
    SIGO_STATE_DIR: join(root, "state"),
    SIGO_SERVICE_ORIGIN: site.service.origin.origin,
    HC_SOCKET: coreSocket,
    SIGO_CORE_SOCKETS: "[]",
  };
  delete linkEnv.SIGO_RELAY_ORIGIN;
  const linked = runSigoCapture(
    linkEnv,
    ["computer", "link", "--token", "--json"],
    `${pat.token}\n`,
  );
  expect(linked.code, linked.output).toBe(0);

  const app = await launchNativeDesktop(root, {
    coreSocket,
    serviceOrigin: site.service.origin.origin,
    env: {
      SIGO_HOST_DAEMON_BIN: sigoBin,
      SIGO_MANAGE_HOST_DAEMON: "1",
    },
  });

  let envRecord: { id: string; publicKey: string } | undefined;
  await expect(async () => {
    const res = await site.service.fetch("/v1/account/environments", {
      headers: { Authorization: `Bearer ${owner.sessionToken}` },
    });
    expect(res.status).toBe(200);
    const { environments } = environmentsListSchema.parse(await res.json());
    const found = environments.find((e) => e.online);
    expect(found).toBeDefined();
    envRecord = found;
  }).toPass({ timeout: 30_000 });

  const tokenRes = await site.service.fetch("/api/auth/token", {
    headers: { Authorization: `Bearer ${owner.sessionToken}` },
  });
  const accountToken = z.object({ token: z.string() }).parse(await tokenRes.json()).token;

  const target: EnvironmentTarget = {
    relay: site.service.relayOrigin,
    webOrigin: site.service.webOrigin,
    environmentId: envRecord!.id,
    pin: envRecord!.publicKey,
    accountToken,
    account: { service: site.service.origin, session: owner.sessionToken },
  };

  const phone = await createDevice();
  const grantRes = await site.service.fetch(
    `/v1/account/environments/${target.environmentId}/grant`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${owner.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ key: phone.key }),
    },
  );
  expect(grantRes.status).toBe(200);
  const { grant } = z.object({ grant: z.string() }).parse(await grantRes.json());
  const grantProof = await proveGrant(target, phone);
  const grantReply = await environmentRequest(target, "/api/grant", {
    ...grantProof,
    grant,
    device: { name: "Ada's iPhone", kind: "phone" },
  });
  expect(grantReply.status).toBe(200);
  return { site, app, target, phone, session: grantReply.session! };
}

async function probeCore(
  target: EnvironmentTarget,
  device: TestDevice,
  session: TestEnvironmentChannel,
) {
  let coreId: string | undefined;
  await expect(async () => {
    const proof = await proveDevice(target, device, "directory", session);
    const reply = await environmentRequest(target, "/api/terminals", proof, session);
    expect(reply.status).toBe(200);
    const { cores } = terminalDirectorySchema.parse(reply.body);
    coreId = cores.find(({ terminals }) =>
      terminals.some(({ terminalId }) => terminalId === "t7"),
    )?.coreId;
    expect(coreId).toBeDefined();
  }).toPass({ timeout: 20_000 });
  return coreId!;
}

async function openPhoneMount(
  target: EnvironmentTarget,
  device: TestDevice,
  session: TestEnvironmentChannel,
  coreId: string,
) {
  const reference = { environmentId: target.environmentId, coreId, terminalId: "t7" };
  const { status, channel } = await openDeviceRecords(target, device, session);
  expect(status).toBe(200);
  const records = channel!;
  records.send({ kind: "mount", mountId: 1, visible: true, reference });
  const state = {
    get control() {
      return records.records.findLast(
        (record): record is ControlRecord => record.kind === "control" && record.mountId === 1,
      );
    },
  };
  await expect.poll(() => state.control, { timeout: 15_000 }).toBeDefined();
  return { records, state, reference, close: () => records.close() };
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

    const env = await setupLinkedDesktopWithPhone(root, coreSocket, sigoBin!);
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

    const env = await setupLinkedDesktopWithPhone(root, coreSocket, sigoBin!);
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
        resume: false,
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
        data: Buffer.from("STALE_PHONE_MUST_NOT_LAND").toString("base64"),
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
        resume: false,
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
