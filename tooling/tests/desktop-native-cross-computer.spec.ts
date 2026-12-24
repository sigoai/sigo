import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { signInOnWeb } from "../../apps/server/test/web-sign-in.ts";
import { createdPersonalAccessTokenSchema } from "../../contexts/accounts/src/contract.ts";
import { startAccountSite, type AccountSite } from "./account-fixture.ts";
import { multiChunkPng } from "./clipboard-image-fixture.ts";
import { cleanUp, readProbe } from "./core-fixture.ts";
import {
  blockedAgent,
  deviceId,
  isolatedCore,
  makeRepository,
  probeScript,
  readCoreLayout,
  space,
  writeSpaces,
} from "./cross-computer-fixture.ts";
import { ComputersAutomationClient } from "./desktop-native-computers-client.ts";
import {
  AutomationRpcError,
  launchNativeDesktop,
  type NativeDesktopSession,
} from "./desktop-native-fixture.ts";
import { signInNativeDesktop } from "./desktop-native-sign-in.ts";
import {
  compiledSigo,
  runDevices,
  runDevicesAsync,
  runHostDaemon,
  runSigoCapture,
  trustNewDevices,
} from "./host-daemon-fixture.ts";

// Native NSH Desktop Cross-Computer Relay v2 + Noise NK E2E suite (SIGO-1055, ADR-0066, ADR-0087).
// Covers DP-032 (revoke, no auto-poll, Retry), DP-033 (BootstrapGrant computer device + Observing -> Active),
// DP-034 (approval verification code + remote Space/worktree creation), DP-035 (multi-computer browsing,
// Inbox aggregation, Offline snapshot & auto-reconnect), DP-036 (atomic cross-computer
// switch & Back history without remounting), and DP-090 (multi-chunk image paste across Relay).

const hc = process.env.SIGO_TEST_HC;

function resolveSigoBin(): string | undefined {
  try {
    const bin = compiledSigo();
    return existsSync(bin) ? bin : undefined;
  } catch {
    return undefined;
  }
}

function parseBracketedPastePath(beforeHex: string, afterHex: string): string {
  expect(afterHex.startsWith(beforeHex)).toBe(true);
  const text = Buffer.from(afterHex.slice(beforeHex.length), "hex").toString("utf8");
  expect(text.startsWith("\x1b[200~")).toBe(true);
  expect(text.endsWith("\x1b[201~")).toBe(true);
  const argument = text.slice(6, -6);
  expect(argument).not.toMatch(/[\r\n]/u);
  expect(argument).not.toContain("\x1b");
  return execFileSync(
    "python3",
    ["-c", "import shlex, sys; [path] = shlex.split(sys.argv[1]); print(path)", argument],
    { encoding: "utf8" },
  ).trimEnd();
}

function probeArgv(base: string, index: number): string[] {
  return [
    "/bin/sh",
    "-c",
    "printf '\\033]7501;state=blocked:kind=question\\033\\\\'; exec python3 -u \"$@\"",
    "probe",
    probeScript,
    join(base, index % 2 === 0 ? "scene.sock" : "scene-side.sock"),
    "scene",
    String(index),
  ];
}

interface TwoComputersEnv {
  root: string;
  localRoot: string;
  remoteRoot: string;
  local: ReturnType<typeof isolatedCore>;
  remote: ReturnType<typeof isolatedCore>;
  remoteRepo: string;
  remoteEnv: NodeJS.ProcessEnv;
  remoteEnvId: string;
  alphaAgent: string;
  betaAgent: string;
  site: AccountSite;
  github: ReturnType<typeof fakeGitHub>;
  remoteDaemon: ReturnType<typeof runHostDaemon>;
  stopRemoteDaemon(): Promise<void>;
  restartRemoteDaemon(): Promise<void>;
  launchDesktop(
    extraEnv?: Record<string, string>,
  ): Promise<{ desktop: NativeDesktopSession; computers: ComputersAutomationClient }>;
  cleanup(): Promise<void>;
}

async function setupTwoComputers(options: {
  approval?: boolean;
  probes?: boolean;
}): Promise<TwoComputersEnv> {
  const sigoBin = resolveSigoBin();
  if (!sigoBin) throw new Error("Missing compiled sigo binary.");

  const root = realpathSync(mkdtempSync("/tmp/sigo-n1055-"));
  chmodSync(root, 0o700);
  const localRoot = join(root, "local");
  mkdirSync(join(localRoot, "herdr-core"), { recursive: true, mode: 0o700 });
  const local = isolatedCore(
    join(localRoot, "core"),
    join(localRoot, "herdr-core", "default.sock"),
  );
  local.start();
  const alphaAgent = local.run(
    "alpha-agent",
    localRoot,
    ...(options.probes ? probeArgv(localRoot, 0) : blockedAgent()),
  );
  await writeSpaces(local.socket, [space("sp-alpha", "alpha", alphaAgent)]);

  const remoteRoot = join(root, "remote");
  const remote = isolatedCore(join(remoteRoot, "core"), join(remoteRoot, "core", "core.sock"));
  const remoteRepo = makeRepository(remote, join(remoteRoot, "core"), "beta");
  remote.start();
  const betaAgent = remote.run(
    "beta-agent",
    remoteRepo,
    ...(options.probes ? probeArgv(remoteRoot, 4) : blockedAgent()),
  );
  await writeSpaces(remote.socket, [space("sp-beta", "beta", betaAgent)]);

  const github = fakeGitHub();
  const site = await startAccountSite({ github });
  const webBearer = await signInOnWeb(site.service, github);
  const patRes = await site.service.fetch("/api/auth/personal-access-token/create", {
    method: "POST",
    headers: { Authorization: `Bearer ${webBearer}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "remote-computer", expiresInDays: 7 }),
  });
  expect(patRes.status).toBe(200);
  const pat = createdPersonalAccessTokenSchema.parse(await patRes.json());

  const remoteEnv: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: remoteRoot,
    XDG_RUNTIME_DIR: remoteRoot,
    XDG_CONFIG_HOME: remoteRoot,
    XDG_STATE_HOME: remoteRoot,
    XDG_DATA_HOME: remoteRoot,
    XDG_CACHE_HOME: remoteRoot,
    SIGO_STATE_DIR: join(remoteRoot, "state"),
    SIGO_SERVICE_ORIGIN: site.service.origin.origin,
    HC_SOCKET: remote.socket,
    SIGO_CORE_SOCKETS: "[]",
    SIGO_PORT: "0",
  };
  delete remoteEnv.SIGO_RELAY_ORIGIN;

  const linked = runSigoCapture(
    remoteEnv,
    ["computer", "link", "--token", "--json"],
    `${pat.token}\n`,
  );
  expect(linked.code, linked.output).toBe(0);

  // Distinguish remote computer from local computer on the same macOS host.
  const db = await site.service.d1();
  await db.prepare("UPDATE environment_links SET name = 'vps-tokyo'").run();
  const row = await db
    .prepare("SELECT environment_id FROM environment_links WHERE name = 'vps-tokyo' LIMIT 1")
    .first<{ environment_id: string }>();
  if (!row?.environment_id) throw new Error("Missing linked remote environment_id in D1.");
  const remoteEnvId = row.environment_id;

  if (!options.approval) trustNewDevices(remoteEnv);

  let remoteDaemon = runHostDaemon(remoteEnv);
  await remoteDaemon.origin;

  let activeDesktop: NativeDesktopSession | undefined;
  return {
    root,
    localRoot,
    remoteRoot,
    local,
    remote,
    remoteRepo,
    remoteEnv,
    remoteEnvId,
    alphaAgent,
    betaAgent,
    site,
    github,
    get remoteDaemon() {
      return remoteDaemon;
    },
    async stopRemoteDaemon() {
      await remoteDaemon.stop();
    },
    async restartRemoteDaemon() {
      remoteDaemon = runHostDaemon(remoteEnv);
      await remoteDaemon.origin;
    },
    async launchDesktop(extraEnv?: Record<string, string>) {
      if (activeDesktop) await activeDesktop.close();
      activeDesktop = await launchNativeDesktop(localRoot, {
        serviceOrigin: site.service.origin.origin,
        coreSocket: local.socket,
        env: {
          SIGO_HOST_DAEMON_BIN: sigoBin,
          SIGO_COMPUTER_NAME: "Studio MacBook",
          ...extraEnv,
        },
      });
      return {
        desktop: activeDesktop,
        computers: new ComputersAutomationClient(activeDesktop.client),
      };
    },
    async cleanup() {
      await cleanUp(
        () => activeDesktop?.close(),
        () => remoteDaemon.stop(),
        () => site.dispose(),
        () => local.stop(),
        () => remote.stop(),
      );
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test.describe("native NSH desktop cross-computer Relay v2 + Noise NK @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );

  let fixture: TwoComputersEnv | undefined;

  test.afterEach(async () => {
    if (fixture) {
      await fixture.cleanup();
      fixture = undefined;
    }
  });

  test("DP-035: multi-computer sidebar browsing, Inbox aggregation across restart, Offline snapshot & auto-reconnect", async () => {
    test.skip(!hc, "Requires SIGO_TEST_HC for isolated herdr-core.");
    test.skip(!resolveSigoBin(), "Requires compiled Rust sigo binary.");
    test.setTimeout(150_000);

    fixture = await setupTwoComputers({ probes: false });
    let { desktop, computers } = await fixture.launchDesktop();

    // Signed out: only the local computer is present.
    await expect
      .poll(async () => (await computers.refresh()).computers.length, {
        timeout: 15_000,
      })
      .toBe(1);
    const signedOutSnap = await computers.snapshot();
    expect(signedOutSnap.signedIn).toBe(false);
    expect(signedOutSnap.computers[0]?.isSelf).toBe(true);

    // Sign in: This computer comes first and vps-tokyo second, with Spaces (alpha, beta) and
    // aggregated Inbox (alpha-agent, beta-agent).
    await signInNativeDesktop(desktop, fixture.site.service, fixture.github);
    await expect
      .poll(
        async () => {
          const snap = await computers.refresh();
          const remote = snap.computers.find((c) => c.environmentId === fixture!.remoteEnvId);
          return remote?.status === "online" && remote.spaces.some((s) => s.name === "beta");
        },
        { timeout: 25_000 },
      )
      .toBe(true);

    const allSnap = await computers.snapshot();
    expect(allSnap.computers[0]?.isSelf).toBe(true);
    expect(allSnap.computers[1]?.name).toBe("vps-tokyo");
    expect(allSnap.computers[0]?.spaces.map((s) => s.name)).toContain("alpha");
    expect(allSnap.computers[1]?.spaces.map((s) => s.name)).toContain("beta");
    await expect
      .poll(
        async () => {
          const snap = await computers.refresh();
          const titles = new Set(snap.inbox.map((row) => row.title));
          return titles.has("alpha-agent") && titles.has("beta-agent");
        },
        { timeout: 15_000 },
      )
      .toBe(true);

    // Restart Desktop: the account and every computer come back.
    ({ desktop, computers } = await fixture.launchDesktop());
    await expect
      .poll(async () => (await desktop.client.accountSnapshot()).phase, { timeout: 15_000 })
      .toBe("signedIn");

    await expect
      .poll(
        async () => {
          const snap = await computers.refresh();
          const remote = snap.computers.find((c) => c.environmentId === fixture!.remoteEnvId);
          return remote?.status === "online" && remote.spaces.some((s) => s.name === "beta");
        },
        { timeout: 25_000 },
      )
      .toBe(true);

    // Open remote terminal so last terminal grid is cached before remote goes offline.
    const opened = await computers.openTerminal({
      environmentId: fixture.remoteEnvId,
      terminalId: fixture.betaAgent,
      autoTake: false,
    });
    expect(opened.paneId.length).toBeGreaterThan(0);

    // Stop remote Host daemon -> transitions to "offline" ("Computer offline") while preserving
    // Offline snapshot (beta space + last terminal grid) and blocking creation.
    await fixture.stopRemoteDaemon();
    await expect
      .poll(
        async () => {
          const snap = await computers.snapshot();
          const remote = snap.computers.find((c) => c.environmentId === fixture!.remoteEnvId);
          return remote?.status;
        },
        { timeout: 20_000 },
      )
      .toBe("offline");

    const offlineSnap = await computers.snapshot();
    const offlineRemote = offlineSnap.computers.find(
      (c) => c.environmentId === fixture!.remoteEnvId,
    );
    expect(offlineRemote?.statusMessage).toBe("Computer offline");
    expect(offlineRemote?.canCreate).toBe(false);
    expect(offlineRemote?.spaces.map((s) => s.name)).toContain("beta");
    const cachedGrid = await computers.paneGridText(fixture.remoteEnvId, opened.paneId);
    expect(cachedGrid.cols).toBeGreaterThan(0);
    await expect(
      computers.createTerminal({
        environmentId: fixture.remoteEnvId,
        spaceName: "blocked-offline",
      }),
    ).rejects.toBeInstanceOf(AutomationRpcError);

    // Restart remote Host daemon -> auto-reconnects to "online" without manual intervention.
    await fixture.restartRemoteDaemon();
    await expect
      .poll(
        async () => {
          const snap = await computers.snapshot();
          return snap.computers.find((c) => c.environmentId === fixture!.remoteEnvId)?.status;
        },
        { timeout: 25_000 },
      )
      .toBe("online");
  });

  test("DP-036: cross-computer switch delivers first keystroke to remote PTY and Back restores live local PTY without remounting", async () => {
    test.skip(!hc, "Requires SIGO_TEST_HC for isolated herdr-core.");
    test.skip(!resolveSigoBin(), "Requires compiled Rust sigo binary.");
    test.setTimeout(150_000);

    fixture = await setupTwoComputers({ probes: true });
    const { desktop, computers } = await fixture.launchDesktop();
    await signInNativeDesktop(desktop, fixture.site.service, fixture.github);

    await expect
      .poll(
        async () => {
          const snap = await computers.refresh();
          const self = snap.computers.find((c) => c.isSelf);
          const remote = snap.computers.find((c) => c.environmentId === fixture!.remoteEnvId);
          return Boolean(self && remote?.status === "online");
        },
        { timeout: 25_000 },
      )
      .toBe(true);

    const selfEnvId = (await computers.snapshot()).computers.find((c) => c.isSelf)!.environmentId;
    const localProbeSock = join(fixture.localRoot, "scene.sock");
    const remoteProbeSock = join(fixture.remoteRoot, "scene.sock");

    // Open local alpha-agent first and confirm live frame.
    const localOpen = await computers.openTerminal({
      environmentId: selfEnvId,
      terminalId: fixture.alphaAgent,
      autoTake: true,
    });
    expect(localOpen.environmentId).toBe(selfEnvId);
    const localBefore = await readProbe(localProbeSock);
    const remoteBefore = await readProbe(remoteProbeSock);

    // Switch atomically to remote beta-agent and send first keystroke "y" (0x79).
    const remoteOpen = await computers.openTerminal({
      environmentId: fixture.remoteEnvId,
      terminalId: fixture.betaAgent,
      autoTake: true,
      waitForFirstFrameMs: 10_000,
    });
    expect(remoteOpen.environmentId).toBe(fixture.remoteEnvId);
    expect(remoteOpen.snapshot.canGoBack).toBe(true);
    await computers.sendKey(fixture.remoteEnvId, remoteOpen.paneId, "KeyY", "y");

    await expect
      .poll(async () => (await readProbe(remoteProbeSock)).keys, { timeout: 10_000 })
      .toBe(`${remoteBefore.keys}79`);
    expect((await readProbe(localProbeSock)).keys).toBe(localBefore.keys);

    // Navigate Back: restores the background-mounted local alpha-agent pane without remounting.
    const backSnap = await computers.historyBack();
    expect(backSnap.activeEnvironmentId).toBe(selfEnvId);
    expect(backSnap.activePaneId).toBe(localOpen.paneId);
    expect(backSnap.canGoForward).toBe(true);

    await computers.sendKey(selfEnvId, localOpen.paneId, "KeyZ", "z");
    await expect
      .poll(async () => (await readProbe(localProbeSock)).keys, { timeout: 10_000 })
      .toBe(`${localBefore.keys}7a`);
    expect((await readProbe(remoteProbeSock)).keys).toBe(`${remoteBefore.keys}79`);
  });

  test("DP-033: a stored trust choice connects Desktop as a computer device, observes without takeover, and takes control on first keystroke", async () => {
    test.skip(!hc, "Requires SIGO_TEST_HC for isolated herdr-core.");
    test.skip(!resolveSigoBin(), "Requires compiled Rust sigo binary.");
    test.setTimeout(150_000);

    fixture = await setupTwoComputers({ probes: true });
    const { desktop, computers } = await fixture.launchDesktop();
    await signInNativeDesktop(desktop, fixture.site.service, fixture.github);

    await expect
      .poll(
        async () => {
          const snap = await computers.refresh();
          return snap.computers.find((c) => c.environmentId === fixture!.remoteEnvId)?.status;
        },
        { timeout: 25_000 },
      )
      .toBe("online");

    // Remote Host daemon identifies Desktop as a `computer` device (never Chrome/Electron/browser).
    const daemonLog = fixture.remoteDaemon.output();
    expect(daemonLog).toContain("New device connected: Studio MacBook (computer)");
    expect(daemonLog).not.toMatch(/Chrome|Electron|browser/i);

    const listedDevices = runDevices(fixture.remoteEnv).output;
    expect(listedDevices).toContain("Studio MacBook");
    expect(listedDevices).toContain("computer");
    expect(listedDevices).toContain("Account sign-in");
    expect(listedDevices).toContain("New device, unconfirmed");

    // Open remote probe terminal in Observing mode: 0 keys written to PTY until first input.
    const remoteProbeSock = join(fixture.remoteRoot, "scene.sock");
    const before = await readProbe(remoteProbeSock);
    const opened = await computers.openTerminal({
      environmentId: fixture.remoteEnvId,
      terminalId: fixture.betaAgent,
      autoTake: false,
    });
    expect(opened.controlState).toBe("Observing");
    expect((await readProbe(remoteProbeSock)).keys).toBe(before.keys);

    // First keystroke "B" (0x42) takes control and lands in remote PTY probe.
    await computers.sendKey(fixture.remoteEnvId, opened.paneId, "KeyB", "B");
    await expect
      .poll(async () => (await readProbe(remoteProbeSock)).keys, { timeout: 10_000 })
      .toBe(`${before.keys}42`);
  });

  test("DP-034: remote new-device approval displays verification code, gates writes, and enables remote Space/worktree creation after approval", async () => {
    test.skip(!hc, "Requires SIGO_TEST_HC for isolated herdr-core.");
    test.skip(!resolveSigoBin(), "Requires compiled Rust sigo binary.");
    test.setTimeout(150_000);

    fixture = await setupTwoComputers({ approval: true, probes: false });
    const { desktop, computers } = await fixture.launchDesktop();
    await signInNativeDesktop(desktop, fixture.site.service, fixture.github);

    // Waiting for approval with XXXX-XXXX verification code; creation is blocked.
    await expect
      .poll(
        async () => {
          const snap = await computers.refresh();
          const remote = snap.computers.find((c) => c.environmentId === fixture!.remoteEnvId);
          return (
            remote?.status === "pending_approval" &&
            /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(remote.verificationCode)
          );
        },
        { timeout: 25_000 },
      )
      .toBe(true);

    const pendingSnap = await computers.snapshot();
    const pendingRemote = pendingSnap.computers.find(
      (c) => c.environmentId === fixture!.remoteEnvId,
    )!;
    expect(pendingRemote.statusMessage).toBe("Waiting for approval on this computer");
    expect(pendingRemote.canCreate).toBe(false);
    await expect(
      computers.createTerminal({
        environmentId: fixture.remoteEnvId,
        spaceName: "blocked-pending",
      }),
    ).rejects.toBeInstanceOf(AutomationRpcError);

    // Verify remote CLI shows the exact same verification code, then approve it.
    const pendingCli = runDevices(fixture.remoteEnv).output;
    expect(pendingCli).toContain(pendingRemote.verificationCode);
    const id = deviceId(fixture.remoteEnv, "Studio MacBook");
    const approved = await runDevicesAsync(fixture.remoteEnv, "approve", id);
    expect(approved.code, approved.output).toBe(0);

    // Desktop upgrades the existing pending channel to online automatically.
    await expect
      .poll(
        async () => {
          const snap = await computers.snapshot();
          const remote = snap.computers.find((c) => c.environmentId === fixture!.remoteEnvId);
          return remote?.status === "online" && remote.canCreate;
        },
        { timeout: 25_000 },
      )
      .toBe(true);

    const localBeforeTerminals = fixture.local.terminals();

    // Create a Space on the remote computer, rename it to "gamma", and verify on remote core only.
    const createdSpace = await computers.createTerminal({
      environmentId: fixture.remoteEnvId,
      spaceName: "temp-space",
    });
    expect(createdSpace.outcome).toBe("settled");
    const createdSpaceEntry = (await computers.snapshot()).computers
      .find((c) => c.environmentId === fixture!.remoteEnvId)
      ?.spaces.find((s) => s.name === "temp-space");
    expect(createdSpaceEntry).toBeDefined();
    await computers.renameSpace({
      environmentId: fixture.remoteEnvId,
      spaceId: createdSpaceEntry!.id,
      name: "gamma",
    });
    const remoteLayout = await readCoreLayout(fixture.remote.socket);
    expect(remoteLayout.value.spaces.map((s) => s.name)).toContain("gamma");
    const localLayout = await readCoreLayout(fixture.local.socket);
    expect(localLayout.value.spaces.map((s) => s.name)).not.toContain("gamma");

    // Create a terminal in remote repo beta's worktree "beta-feat" and verify cwd on remote core.
    const worktreePath = join(fixture.remoteRoot, "core", "beta-feat");
    const remoteBeforeTerminals = new Set(fixture.remote.terminals());
    const createdTerm = await computers.createTerminal({
      environmentId: fixture.remoteEnvId,
      spaceId: "sp-beta",
      name: "feat-shell",
      worktree: worktreePath,
    });
    expect(createdTerm.outcome).toBe("settled");
    const addedRemote = fixture.remote
      .terminals()
      .filter((addr) => !remoteBeforeTerminals.has(addr));
    expect(addedRemote).toHaveLength(1);
    expect(realpathSync(fixture.remote.get(addedRemote[0]!).cwd)).toBe(realpathSync(worktreePath));
    expect(fixture.local.terminals()).toEqual(localBeforeTerminals);
  });

  test("DP-032: revoking Desktop from remote computer shows refused state without auto-polling and Retry reconnects cleanly", async () => {
    test.skip(!hc, "Requires SIGO_TEST_HC for isolated herdr-core.");
    test.skip(!resolveSigoBin(), "Requires compiled Rust sigo binary.");
    test.setTimeout(150_000);

    fixture = await setupTwoComputers({ probes: false });
    const { desktop, computers } = await fixture.launchDesktop();
    await signInNativeDesktop(desktop, fixture.site.service, fixture.github);

    await expect
      .poll(
        async () => {
          const snap = await computers.refresh();
          return snap.computers.find((c) => c.environmentId === fixture!.remoteEnvId)?.status;
        },
        { timeout: 25_000 },
      )
      .toBe("online");

    // Revoke Desktop on remote computer -> transitions to refused ("This computer refused access").
    const id = deviceId(fixture.remoteEnv, "Studio MacBook");
    const revoked = await runDevicesAsync(fixture.remoteEnv, "revoke", id);
    expect(revoked.code, revoked.output).toBe(0);

    await expect
      .poll(
        async () => {
          const snap = await computers.snapshot();
          const remote = snap.computers.find((c) => c.environmentId === fixture!.remoteEnvId);
          return remote?.status;
        },
        { timeout: 20_000 },
      )
      .toBe("refused");

    const refusedSnap = await computers.snapshot();
    const refusedRemote = refusedSnap.computers.find(
      (c) => c.environmentId === fixture!.remoteEnvId,
    )!;
    expect(refusedRemote.statusMessage).toBe("This computer refused access");
    expect(refusedRemote.canCreate).toBe(false);

    // Restore the device on the remote computer: Desktop must stay refused without auto-polling...
    const restored = await runDevicesAsync(fixture.remoteEnv, "restore", id);
    expect(restored.code, restored.output).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    expect(
      (await computers.snapshot()).computers.find((c) => c.environmentId === fixture!.remoteEnvId)
        ?.status,
    ).toBe("refused");

    // ...explicit Retry reconnects cleanly and brings "beta" back online.
    await computers.retry(fixture.remoteEnvId);
    await expect
      .poll(
        async () => {
          const snap = await computers.snapshot();
          const remote = snap.computers.find((c) => c.environmentId === fixture!.remoteEnvId);
          return remote?.status === "online" && remote.spaces.some((s) => s.name === "beta");
        },
        { timeout: 25_000 },
      )
      .toBe(true);
  });

  const trustedOn = (env: NodeJS.ProcessEnv): string[] => {
    const listed = runSigoCapture(env, ["device", "list", "--json"]);
    expect(listed.code, listed.output).toBe(0);
    const { devices } = JSON.parse(listed.stdout) as { devices: { id: string }[] };
    return devices.map(({ id }) => id);
  };
  const deviceKeys = async (desktop: NativeDesktopSession) =>
    (await desktop.client.keychainList()).filter((name) => name.includes("device-identity"));
  const signInAndConnect = async (
    { site, github, remoteEnvId }: TwoComputersEnv,
    desktop: NativeDesktopSession,
    computers: ComputersAutomationClient,
  ) => {
    await signInNativeDesktop(desktop, site.service, github);
    await expect
      .poll(
        async () =>
          (await computers.refresh()).computers.find((c) => c.environmentId === remoteEnvId)
            ?.status,
        { timeout: 25_000 },
      )
      .toBe("online");
  };

  test("signing out ends Desktop's trust and keeps local terminals, and an expired session keeps the trust (SIGO-1272)", async () => {
    test.skip(!hc, "Requires SIGO_TEST_HC for isolated herdr-core.");
    test.skip(!resolveSigoBin(), "Requires compiled Rust sigo binary.");
    test.setTimeout(150_000);

    fixture = await setupTwoComputers({ approval: false, probes: true });
    const { desktop, computers } = await fixture.launchDesktop();
    await signInAndConnect(fixture, desktop, computers);
    const enrolled = trustedOn(fixture.remoteEnv);
    expect(enrolled).toHaveLength(1);
    expect(await deviceKeys(desktop)).toHaveLength(1);

    // An expired session signs out, but keeps the key: signing in again is the same device.
    await (await fixture.site.service.d1()).prepare("DELETE FROM account_sessions").run();
    await desktop.client.accountMintJwt(true).catch(() => undefined);
    await expect.poll(async () => (await desktop.client.accountSnapshot()).phase).toBe("signedOut");
    expect(await deviceKeys(desktop)).toHaveLength(1);
    await signInAndConnect(fixture, desktop, computers);
    expect(trustedOn(fixture.remoteEnv)).toEqual(enrolled);

    // Signing out revokes the device and deletes the key.
    const signedOut = await desktop.client.accountSignOut("user_action");
    expect(signedOut.unreachedComputers).toEqual([]);
    expect(trustedOn(fixture.remoteEnv)).toEqual([]);
    expect(await deviceKeys(desktop)).toEqual([]);

    // The terminals of this computer still take input.
    const localProbe = join(fixture.localRoot, "scene.sock");
    const before = await readProbe(localProbe);
    const local = (await computers.refresh()).computers.find((c) => c.isSelf);
    expect(local?.status).toBe("online");
    const opened = await computers.openTerminal({
      environmentId: local!.environmentId,
      terminalId: fixture.alphaAgent,
      autoTake: false,
    });
    await computers.sendKey(local!.environmentId, opened.paneId, "KeyB", "B");
    await expect
      .poll(async () => (await readProbe(localProbe)).keys, { timeout: 10_000 })
      .toBe(`${before.keys}42`);
  });

  test("signing out finishes while a computer is offline and names it (SIGO-1272)", async () => {
    test.skip(!hc, "Requires SIGO_TEST_HC for isolated herdr-core.");
    test.skip(!resolveSigoBin(), "Requires compiled Rust sigo binary.");
    test.setTimeout(150_000);

    fixture = await setupTwoComputers({ approval: false, probes: true });
    const { desktop, computers } = await fixture.launchDesktop();
    await signInAndConnect(fixture, desktop, computers);
    const enrolled = trustedOn(fixture.remoteEnv);
    await fixture.stopRemoteDaemon();

    const signedOut = await desktop.client.accountSignOut("user_action");
    expect(signedOut.phase).toBe("signedOut");
    expect(signedOut.unreachedComputers).toEqual(["vps-tokyo"]);
    expect(await deviceKeys(desktop)).toEqual([]);
    // The computer was not told, so the row stays there for the user to remove.
    expect(trustedOn(fixture.remoteEnv)).toEqual(enrolled);
  });

  test("DP-090: multi-chunk image paste delivers exact PNG bytes across Relay v2 + Noise NK into remote PTY without touching local core", async () => {
    test.skip(!hc, "Requires SIGO_TEST_HC for isolated herdr-core.");
    test.skip(!resolveSigoBin(), "Requires compiled Rust sigo binary.");
    test.setTimeout(150_000);

    fixture = await setupTwoComputers({ probes: true });
    const { desktop, computers } = await fixture.launchDesktop();
    await signInNativeDesktop(desktop, fixture.site.service, fixture.github);

    await expect
      .poll(
        async () => {
          const snap = await computers.refresh();
          return snap.computers.find((c) => c.environmentId === fixture!.remoteEnvId)?.status;
        },
        { timeout: 25_000 },
      )
      .toBe("online");

    const localProbeSock = join(fixture.localRoot, "scene.sock");
    const remoteProbeSock = join(fixture.remoteRoot, "scene.sock");
    const localBefore = await readProbe(localProbeSock);
    const remoteBefore = await readProbe(remoteProbeSock);

    const opened = await computers.openTerminal({
      environmentId: fixture.remoteEnvId,
      terminalId: fixture.betaAgent,
      autoTake: true,
    });

    const image = multiChunkPng();
    const pasted = await computers.pasteImage(
      fixture.remoteEnvId,
      opened.paneId,
      image.toString("base64"),
      "image/png",
    );
    expect(pasted).toBe("done");

    await expect
      .poll(async () => (await readProbe(remoteProbeSock)).keys.length, { timeout: 15_000 })
      .toBeGreaterThan(remoteBefore.keys.length);
    const afterPaste = await readProbe(remoteProbeSock);
    const remoteFilePath = parseBracketedPastePath(remoteBefore.keys, afterPaste.keys);
    expect(realpathSync(remoteFilePath).startsWith(realpathSync(fixture.remoteRoot))).toBe(true);
    expect(readFileSync(remoteFilePath)).toEqual(image);

    // Subsequent keystroke "x" (0x78) lands cleanly right after the pasted path; local PTY untouched.
    await computers.sendKey(fixture.remoteEnvId, opened.paneId, "KeyX", "x");
    await expect
      .poll(async () => (await readProbe(remoteProbeSock)).keys, { timeout: 10_000 })
      .toBe(`${afterPaste.keys}78`);
    expect((await readProbe(localProbeSock)).keys).toBe(localBefore.keys);
  });
});
