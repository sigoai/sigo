import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { createdPersonalAccessTokenSchema } from "../../contexts/accounts/src/contract.ts";
import {
  applyInboxEvent,
  HANDOFF_DWELL_MS,
  HANDOFF_IDLE_MS,
  HANDOFF_TTL_MS,
  inboxEventSchema,
  terminalDirectorySchema,
  type TerminalInbox,
} from "../../contexts/terminals/src/contract.ts";
import { startAccountSite, type AccountSite } from "./account-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import {
  createDevice,
  environmentRequest,
  environmentStream,
  proveDevice,
  proveGrant,
  type EnvironmentTarget,
} from "./environment-client.ts";
import { compiledSigo, runSigoCapture, trustNewDevices } from "./host-daemon-fixture.ts";
import { clientInstance, openDeviceRecords } from "./records-channel.ts";

// Native NSH Desktop Handoff E2E parity suite (SIGO-1056, DP-051, ADR-0007, ADR-0014, ADR-0087).
// Verifies against real isolated herdr-core, real Rust Host daemon managed by packaged NSH Desktop,
// and a paired phone device over Relay v2 + Noise NK:
// - brief glance (<30s) emits nothing on screen lock;
// - focusing >30s then locking surfaces the same terminal in phone Inbox with 2h TTL;
// - unlocking clears handoff;
// - going idle hands off by itself, and closing the window first hands off nothing;
// - locking again without changing focus resurfaces handoff, and opening on phone clears it.

const hc = process.env.SIGO_TEST_HC;

const handoffStateSchema = z.object({
  phase: z.string(),
  away: z.boolean(),
  focusedCoreId: z.string(),
  focusedTerminalId: z.string(),
  focusedSinceMs: z.number(),
  handoffActive: z.boolean(),
  handoffTerminalId: z.string(),
  handoffTitle: z.string(),
  handoffLeftAt: z.number(),
  handoffExpiresAt: z.number(),
  focusReportsSent: z.number(),
  presenceReportsSent: z.number(),
  revision: z.number(),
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

test.setTimeout(150_000);

interface HandoffScene {
  readonly desktop: NativeDesktopSession;
  readonly target: EnvironmentTarget;
  /** Paired phone and its session. */
  readonly phone: Awaited<ReturnType<typeof createDevice>>;
  readonly session: NonNullable<Awaited<ReturnType<typeof environmentRequest>>["session"]>;
  /** The probe terminal on the isolated core. */
  readonly reference: { environmentId: string; coreId: string; terminalId: string };
  /** Handoff entry in the phone's live Inbox stream. */
  readonly handoff: () => TerminalInbox["handoff"];
  readonly state: () => Promise<z.infer<typeof handoffStateSchema>>;
}

/** Runs `verify` with packaged Desktop on a real isolated core and a phone paired over Relay. */
async function withHandoffScene(verify: (scene: HandoffScene) => Promise<void>): Promise<void> {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );
  const sigoBin = resolveSigoBin();
  test.skip(!hc, "Requires SIGO_TEST_HC for real isolated herdr-core verification.");
  test.skip(!sigoBin, "Requires compiled Rust sigo binary.");

  const root = mkdtempSync("/tmp/sigo-handoff-");
  chmodSync(root, 0o700);
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let site: AccountSite | undefined;
  let app: NativeDesktopSession | undefined;
  try {
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "handoff-probe", coreSocket);
    site = await startAccountSite({ persistRoot: join(root, "service") });
    const owner = await createTestAccount(await site.service.d1(), { name: "ada" });

    // Link the isolated state directory directly via Personal Access Token (no browser needed).
    const patRes = await site.service.fetch("/api/auth/personal-access-token/create", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${owner.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "desktop-handoff", expiresInDays: 7 }),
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
    const linkResult = runSigoCapture(
      linkEnv,
      ["computer", "link", "--token", "--json"],
      `${pat.token}\n`,
    );
    expect(linkResult.code, linkResult.output).toBe(0);
    trustNewDevices(linkEnv);

    // Launch packaged native Desktop managing the linked Host daemon.
    app = await launchNativeDesktop(root, {
      coreSocket,
      serviceOrigin: site.service.origin.origin,
      env: {
        SIGO_HOST_DAEMON_BIN: sigoBin,
        SIGO_MANAGE_HOST_DAEMON: "1",
      },
    });
    const desktop = app;

    // Wait for Desktop's managed Host daemon to come online on Relay.
    let envRecord: { id: string; publicKey: string } | undefined;
    await expect(async () => {
      const res = await site!.service.fetch("/v1/account/environments", {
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

    // Trust a paired phone over the Account BootstrapGrant + Relay v2 Noise NK channel.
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
    const session = grantReply.session!;

    await expect
      .poll(async () => (await desktop.client.layoutSnapshot()).connected, { timeout: 20_000 })
      .toBe(true);

    let coreId = "";
    await expect(async () => {
      const proof = await proveDevice(target, phone, "directory", session);
      const reply = await environmentRequest(target, "/api/terminals", proof, session);
      expect(reply.status).toBe(200);
      const { cores } = terminalDirectorySchema.parse(reply.body);
      coreId =
        cores.find(({ terminals }) => terminals.some(({ terminalId }) => terminalId === "t7"))
          ?.coreId ?? "";
      expect(coreId).not.toBe("");
    }).toPass({ timeout: 20_000 });
    const reference = { environmentId: target.environmentId, coreId, terminalId: "t7" };

    // Phone subscribes to real Inbox stream over E2EE Relay channel.
    const inboxProof = await proveDevice(target, phone, "inbox", session);
    const stream = await environmentStream(target, "/api/inbox/stream", inboxProof, session);
    expect(stream.status).toBe(200);
    const phoneInbox: { inbox?: TerminalInbox } = {};
    void (async () => {
      try {
        for await (const line of stream.lines) {
          phoneInbox.inbox = applyInboxEvent(phoneInbox.inbox, inboxEventSchema.parse(line));
        }
      } catch {
        // Stream closes cleanly on test teardown.
      }
    })();
    await expect.poll(() => phoneInbox.inbox, { timeout: 15_000 }).toBeDefined();
    const handoff = () => phoneInbox.inbox?.handoff;

    const getHandoffState = async () =>
      handoffStateSchema.parse(await desktop.client.call("handoff.state"));

    try {
      await verify({
        desktop,
        target,
        phone,
        session,
        reference,
        handoff,
        state: getHandoffState,
      });
    } finally {
      stream.close();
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
}

/** Opens the probe terminal in Peek and waits until Desktop tracks it as focused. */
async function openProbe({ desktop, state }: HandoffScene): Promise<void> {
  await desktop.client.layoutDispatchIntent({
    type: "openPeek",
    terminalId: "t7",
    title: "handoff-probe",
  });
  await expect.poll(async () => (await state()).focusedTerminalId, { timeout: 10_000 }).toBe("t7");
}

test("DP-051: native desktop handoff ignores brief glance, surfaces >30s dwell on screen lock, and clears on unlock or phone open @desktop-native", async () => {
  await withHandoffScene(async (scene) => {
    const { desktop, target, phone, session, reference, handoff, state: getHandoffState } = scene;
    // 1. Brief glance: open Peek for a couple seconds and lock screen -> no handoff.
    await openProbe(scene);
    await expect
      .poll(async () => (await getHandoffState()).focusReportsSent, { timeout: 10_000 })
      .toBeGreaterThan(0);

    const glance = handoffStateSchema.parse(await desktop.client.call("handoff.lockScreen"));
    // Only a person who is away can hand off, so without this nothing below would be checked.
    expect(glance).toMatchObject({ away: true, handoffActive: false });
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    expect(handoff()).toBeUndefined();
    await desktop.client.call("handoff.unlockScreen");

    // 2. Dismiss Peek, reopen it, and dwell >30s before locking -> handoff surfaces on phone.
    await desktop.client.layoutDispatchIntent({ type: "closePeek" });
    await expect
      .poll(async () => (await getHandoffState()).focusedTerminalId, { timeout: 10_000 })
      .toBe("");

    const focusedAt = Date.now();
    await openProbe(scene);

    await new Promise((resolve) => setTimeout(resolve, HANDOFF_DWELL_MS + 1_500));
    const lockState = handoffStateSchema.parse(await desktop.client.call("handoff.lockScreen"));
    const lockedAt = Date.now();
    expect(lockState.handoffActive).toBe(true);
    expect(lockState.handoffTerminalId).toBe("t7");

    await expect.poll(handoff, { timeout: 10_000 }).toBeDefined();
    expect(handoff()).toMatchObject({ reference, title: "handoff-probe" });
    const activeHandoff = handoff();
    expect(activeHandoff).toBeDefined();
    expect(activeHandoff!.leftAt).toBeGreaterThanOrEqual(focusedAt + HANDOFF_DWELL_MS);
    expect(activeHandoff!.leftAt).toBeLessThanOrEqual(lockedAt);
    expect(activeHandoff!.expiresAt - activeHandoff!.leftAt).toBe(HANDOFF_TTL_MS);

    // 3. Returning to computer (unlock) clears handoff.
    await desktop.client.call("handoff.unlockScreen");
    await expect.poll(handoff, { timeout: 10_000 }).toBeUndefined();

    // 4. Focus unchanged and still dwelt: locking again resurfaces handoff; phone open clears it.
    await desktop.client.call("handoff.lockScreen");
    await expect.poll(handoff, { timeout: 10_000 }).toMatchObject({ reference });
    const { status: recStatus, channel: viewer } = await openDeviceRecords(target, phone, session);
    try {
      expect(recStatus).toBe(200);
      viewer!.send({
        kind: "mount",
        mountId: 1,
        clientInstance,
        visible: true,
        reference,
        grid: { cols: 80, rows: 24 },
      });
      await expect.poll(handoff, { timeout: 10_000 }).toBeUndefined();
    } finally {
      viewer?.close();
    }
    await desktop.client.call("handoff.unlockScreen");
  });
});

test("DP-051: leaving the computer idle hands off the dwelt terminal, and a closed window hands off nothing @desktop-native", async () => {
  await withHandoffScene(async (scene) => {
    const { desktop, reference, handoff, state } = scene;
    // Longer than the 15 s idle poll of the app.
    const polled = { timeout: 25_000 };

    const focusedAt = Date.now();
    await openProbe(scene);
    await new Promise((resolve) => setTimeout(resolve, HANDOFF_DWELL_MS + 1_500));
    expect((await state()).away).toBe(false);

    // 1. No input for five minutes: Desktop notices by itself and the phone gets the handoff.
    writeFileSync(desktop.idleSecondsFile, `${HANDOFF_IDLE_MS / 1000}`);
    await expect.poll(handoff, polled).toMatchObject({ reference, title: "handoff-probe" });
    expect(handoff()!.leftAt).toBeGreaterThanOrEqual(focusedAt + HANDOFF_DWELL_MS);

    // 2. Input again clears it.
    writeFileSync(desktop.idleSecondsFile, "0");
    await expect.poll(handoff, polled).toBeUndefined();
    expect((await state()).away).toBe(false);

    // 3. Closing the window drops the focused terminal, so leaving later hands off nothing.
    const { focusReportsSent } = await state();
    await desktop.client.windowClose();
    await expect
      .poll(async () => (await state()).focusReportsSent, { timeout: 10_000 })
      .toBeGreaterThan(focusReportsSent);
    expect((await state()).focusedTerminalId).toBe("");
    writeFileSync(desktop.idleSecondsFile, `${HANDOFF_IDLE_MS / 1000}`);
    await expect.poll(async () => (await state()).away, polled).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    expect(handoff()).toBeUndefined();
  });
});
