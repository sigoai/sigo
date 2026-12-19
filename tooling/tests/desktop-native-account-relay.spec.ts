import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { followDesktopSignIn } from "../../apps/server/test/desktop.ts";
import { createEnvironment, link } from "../../apps/server/test/environments.ts";
import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { signInOnWeb } from "../../apps/server/test/web-sign-in.ts";
import { startAccountSite, type AccountSite } from "./account-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { ComputersAutomationClient } from "./desktop-native-computers-client.ts";
import {
  AutomationRpcError,
  launchNativeDesktop,
  type NativeDesktopSession,
} from "./desktop-native-fixture.ts";
import { compiledSigo, runHostDaemon } from "./host-daemon-fixture.ts";

// Native NSH Desktop Account-Relay & My Computers parity E2E suite (SIGO-1055, ADR-0087).
// Covers DP-037 (external CLI Host daemon already running links immediately on sign-in),
// DP-038 (dev-mode non-managed Host daemon links immediately on sign-in), and
// DP-045 (My computers offline removal confirmation, quota update, self/online guard).

const hc = process.env.SIGO_TEST_HC;

function resolveSigoBin(): string | undefined {
  try {
    const bin = compiledSigo();
    return existsSync(bin) ? bin : undefined;
  } catch {
    return undefined;
  }
}

function hostDaemonEnv(
  root: string,
  serviceOrigin: string,
  coreSocket?: string,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: root,
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
    SIGO_STATE_DIR: join(root, "state"),
    SIGO_PORT: "0",
    SIGO_SERVICE_ORIGIN: serviceOrigin,
    ...(coreSocket && { HC_SOCKET: coreSocket, SIGO_CORE_SOCKETS: "[]" }),
  };
  return env;
}

async function signInNativeDesktop(
  session: NativeDesktopSession,
  site: AccountSite,
  github: ReturnType<typeof fakeGitHub>,
) {
  await session.client.clearExternalUrls();
  const signingIn = await session.client.accountSignIn();
  expect(signingIn.phase).toBe("signingIn");
  const urls = await session.client.externalUrls();
  const signInUrl = urls.at(-1);
  if (!signInUrl) throw new Error("Desktop sign-in did not emit an external browser URL.");
  const { deepLink } = await followDesktopSignIn(site.service, github, signInUrl);
  await session.client.injectDeepLink(deepLink);
  await expect
    .poll(async () => (await session.client.accountSnapshot()).phase, { timeout: 20_000 })
    .toBe("signedIn");
}

test.describe("native NSH desktop account relay link & My computers management @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );

  let root: string | undefined;
  let site: AccountSite | undefined;
  let session: NativeDesktopSession | undefined;
  let cliDaemon: ReturnType<typeof runHostDaemon> | undefined;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;

  test.afterEach(async () => {
    if (session) {
      await session.close();
      session = undefined;
    }
    if (cliDaemon) {
      await cliDaemon.stop();
      cliDaemon = undefined;
    }
    if (site) {
      await site.dispose();
      site = undefined;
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

  for (const mode of ["external", "dev"] as const) {
    const dp = mode === "external" ? "DP-037" : "DP-038";
    test(`${dp}: desktop without managed Host daemon (${mode === "external" ? "CLI running first" : "dev mode"}) links account on sign-in and connects Host daemon to relay immediately`, async () => {
      const sigoBin = resolveSigoBin();
      test.skip(
        !sigoBin,
        "Requires compiled Rust sigo binary (target/debug/sigo or target/release/sigo).",
      );
      test.setTimeout(120_000);

      root = mkdtempSync("/tmp/sigo-n1055-ar-");
      chmodSync(root, 0o700);
      const github = fakeGitHub();
      site = await startAccountSite({ github });
      cliDaemon = runHostDaemon(hostDaemonEnv(root, site.service.origin.origin));
      const daemonOrigin = await cliDaemon.origin;

      session = await launchNativeDesktop(root, {
        serviceOrigin: site.service.origin.origin,
        env: {
          SIGO_MANAGE_HOST_DAEMON: "0",
          ...(mode === "dev" && { SIGO_DEV_WEB_ORIGIN: daemonOrigin }),
        },
      });

      // Desktop is signed out initially and connected to the already-running CLI Host daemon.
      expect((await session.client.accountSnapshot()).phase).toBe("signedOut");
      await expect
        .poll(async () => Boolean((await session!.client.daemonStatus()).daemon?.environmentId), {
          timeout: 15_000,
        })
        .toBe(true);

      // Sign in: native controller calls CoreManagementService/LinkAccount over the local socket,
      // waking the external/dev Host daemon's Relay supervisor immediately without restart.
      await signInNativeDesktop(session, site, github);
      const computers = new ComputersAutomationClient(session.client);
      await expect
        .poll(
          async () => {
            const snap = await computers.refresh();
            const self = snap.computers.find((entry) => entry.isSelf);
            return self?.serviceOnline ?? false;
          },
          { timeout: 20_000 },
        )
        .toBe(true);
    });
  }

  test("DP-045: My computers removes a seeded offline computer after confirming while This computer and online computers cannot be removed", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc, "Requires SIGO_TEST_HC for isolated herdr-core.");
    test.skip(
      !sigoBin,
      "Requires compiled Rust sigo binary (target/debug/sigo or target/release/sigo).",
    );
    test.setTimeout(120_000);

    root = mkdtempSync("/tmp/sigo-n1055-mc-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "devices-probe", coreSocket);
    const github = fakeGitHub();
    site = await startAccountSite({ github });

    session = await launchNativeDesktop(root, {
      serviceOrigin: site.service.origin.origin,
      coreSocket,
      env: {
        SIGO_HOST_DAEMON_BIN: sigoBin,
        SIGO_COMPUTER_NAME: "Studio MacBook",
      },
    });
    await signInNativeDesktop(session, site, github);
    const computers = new ComputersAutomationClient(session.client);

    // Wait for This computer to be linked and online on Relay.
    await expect
      .poll(
        async () => {
          const snap = await computers.refresh();
          const self = snap.computers.find((entry) => entry.isSelf);
          return Boolean(self?.serviceOnline);
        },
        { timeout: 20_000 },
      )
      .toBe(true);

    // Seed an offline lost computer on the same account: linked, never connects to Relay.
    const sessionToken = await signInOnWeb(site.service, github);
    const sessionRes = await site.service.fetch("/api/auth/get-session", {
      headers: { Authorization: `Bearer ${sessionToken}` },
    });
    const sessionData = z
      .object({ user: z.object({ id: z.string() }) })
      .parse(await sessionRes.json());
    const owner = { accountId: sessionData.user.id, name: "", email: "", sessionToken };
    const seeded = createEnvironment();
    expect((await link(site.service, owner, seeded, "home-mini")).status).toBe(200);

    await expect
      .poll(
        async () => {
          const snap = await computers.refresh();
          const lost = snap.computers.find((entry) => entry.name === "home-mini");
          return lost
            ? {
                status: lost.status,
                canRemove: lost.canRemove,
                count: snap.computers.length,
                quota: snap.quota,
              }
            : null;
        },
        { timeout: 20_000 },
      )
      .toEqual({ status: "offline", canRemove: true, count: 2, quota: 3 });

    const before = await computers.snapshot();
    const self = before.computers.find((entry) => entry.isSelf);
    const lost = before.computers.find((entry) => entry.name === "home-mini");
    expect(self).toBeDefined();
    expect(lost).toBeDefined();
    expect(self?.canRemove).toBe(false);
    expect(lost?.canRemove).toBe(true);

    // Attempting to remove This computer is rejected.
    await expect(computers.requestRemove(self!.environmentId)).rejects.toBeInstanceOf(
      AutomationRpcError,
    );

    // Requesting removal of the offline computer opens confirmation; confirming removes it and updates quota.
    const pending = await computers.requestRemove(lost!.environmentId);
    expect(pending.removeConfirmEnvironmentId).toBe(lost!.environmentId);
    expect(pending.removeConfirmName).toBe("home-mini");

    const after = await computers.confirmRemove();
    expect(after.removeConfirmEnvironmentId).toBe("");
    expect(after.computers.find((entry) => entry.name === "home-mini")).toBeUndefined();
    expect(after.computers).toHaveLength(1);
    expect(after.quota).toBe(3);
    expect(after.computers[0]?.isSelf).toBe(true);
  });
});
