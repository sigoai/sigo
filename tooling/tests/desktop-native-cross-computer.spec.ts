import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { multiChunkPng } from "./clipboard-image-fixture.ts";
import { readProbe } from "./core-fixture.ts";
import { deviceId, readCoreLayout } from "./cross-computer-fixture.ts";
import type { ComputersAutomationClient } from "./desktop-native-computers-client.ts";
import { AutomationRpcError, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { signInNativeDesktop } from "./desktop-native-sign-in.ts";
import {
  chooseMenuItem,
  clickView,
  expectViewVisible,
  messageText,
  openMenuFrom,
} from "./desktop-native-ui.ts";
import { runDevices, runDevicesAsync, runSigoCapture } from "./host-daemon-fixture.ts";
import {
  resolveSigoBin,
  setupTwoComputers,
  type TwoComputersEnv,
} from "./two-computers-fixture.ts";

// Native NSH Desktop Cross-Computer Relay v2 + Noise NK E2E suite (SIGO-1055, ADR-0066, ADR-0087).
// Covers DP-032 (revoke, no auto-poll, Retry), DP-033 (BootstrapGrant computer device + Observing -> Active),
// DP-034 (approval verification code + remote Space/worktree creation), DP-035 (multi-computer browsing,
// Inbox aggregation, Offline snapshot & auto-reconnect), DP-036 (atomic cross-computer
// switch & Back history without remounting), and DP-090 (multi-chunk image paste across Relay).

const hc = process.env.SIGO_TEST_HC;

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
      takeControl: true,
    });
    expect(localOpen.environmentId).toBe(selfEnvId);
    const localBefore = await readProbe(localProbeSock);
    const remoteBefore = await readProbe(remoteProbeSock);

    // Switch atomically to remote beta-agent and send first keystroke "y" (0x79).
    const remoteOpen = await computers.openTerminal({
      environmentId: fixture.remoteEnvId,
      terminalId: fixture.betaAgent,
      takeControl: true,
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

  test("New Space on another online computer creates it there, and an offline computer says why it cannot open", async () => {
    test.skip(!hc, "Requires SIGO_TEST_HC for isolated herdr-core.");
    test.skip(!resolveSigoBin(), "Requires compiled Rust sigo binary.");
    test.setTimeout(150_000);

    fixture = await setupTwoComputers({ probes: false });
    const { desktop } = await fixture.launchDesktop();
    const { client } = desktop;
    await signInNativeDesktop(desktop, fixture.site.service, fixture.github);
    const { remoteEnvId } = fixture;
    const spaceIds = async (socket: string) =>
      (await readCoreLayout(socket)).value.spaces.map(({ id }) => id);
    const front = async () => {
      const { coreId, activeSpaceId } = await client.layoutSnapshot();
      return { coreId, activeSpaceId };
    };
    await expect.poll(async () => (await front()).activeSpaceId).toBe("sp-alpha");
    const here = await front();
    const { environmentId } = await client.snapshot();
    const localRow = `sidebar-row-space:${environmentId}:${here.coreId}:sp-alpha`;

    const computerRow = `computer:${remoteEnvId}`;
    const visible = async () =>
      z.object({ ids: z.array(z.string()) }).parse(await client.call("test.ui.visibleIds")).ids;
    const filterBy = async (name: string) => {
      const names = await openMenuFrom(client, "sidebar-computer-filter");
      const chosen = names.find((row) => row.startsWith(name));
      expect(chosen, names.join(", ")).toBeDefined();
      await chooseMenuItem(client, chosen!);
      return names;
    };

    // The sidebar starts with this computer. Another one takes its place, and nothing in front moves.
    await expectViewVisible(client, "sidebar-computer-filter");
    await expectViewVisible(client, localRow);
    expect(await visible()).not.toContain(`sidebar-row-${computerRow}`);
    await filterBy("vps-tokyo");
    await expectViewVisible(client, `sidebar-row-${computerRow}`);
    await expect.poll(visible).not.toContain(localRow);
    expect(await front()).toEqual(here);

    // A new Space goes to the computer that is listed, as with Cmd+N.
    await client.layoutDispatchIntent({ type: "createSpace" });
    await expect.poll(() => spaceIds(fixture!.remote.socket), { timeout: 20_000 }).toHaveLength(2);
    const created = (await spaceIds(fixture.remote.socket)).find((id) => id !== "sp-beta")!;
    await expect.poll(async () => (await front()).activeSpaceId).toBe(created);
    const there = await front();
    expect(there.coreId).not.toBe(here.coreId);
    expect(await spaceIds(fixture.local.socket)).toEqual(["sp-alpha"]);

    // The filter follows the Space someone goes to.
    const remoteRow = `sidebar-row-space:${remoteEnvId}:${there.coreId}:sp-beta`;
    const selectSpace = (environment: string, coreId: string, spaceId: string) =>
      client.layoutDispatchIntent({
        type: "selectSpace",
        target: { environmentId: environment, coreId },
        spaceId,
      });
    await selectSpace(environmentId, here.coreId, "sp-alpha");
    await expectViewVisible(client, localRow);
    await expect.poll(visible).not.toContain(remoteRow);
    await selectSpace(remoteEnvId, there.coreId, created);
    await expectViewVisible(client, remoteRow);
    await expect.poll(visible).not.toContain(localRow);

    // With all of them, both computers keep their Spaces in the sidebar, and a click goes to either.
    // The agent of this computer waits, which the menu says while it is not listed.
    await client.windowScreenshot({ path: test.info().outputPath("filtered.png") });
    expect(await filterBy("All computers")).toContain("This computer (1 needs you)");
    await client.windowScreenshot({ path: test.info().outputPath("all.png") });
    await clickView(client, `sidebar-row-computer:${environmentId}`);
    await expectViewVisible(client, localRow);
    await clickView(client, remoteRow);
    await expect.poll(front).toEqual({ ...there, activeSpaceId: "sp-beta" });
    await clickView(client, localRow);
    await expect.poll(front).toEqual(here);
    expect(await spaceIds(fixture.local.socket)).toEqual(["sp-alpha"]);

    // What someone opened stays open, also when it is not in front.
    await clickView(client, `sidebar-row-${computerRow}`);
    await expectViewVisible(client, remoteRow);
    // It goes away: its Spaces stay, and opening one says what to do.
    await fixture.stopRemoteDaemon();
    await expectViewVisible(client, `sidebar-extra-${computerRow}`);
    await clickView(client, remoteRow);
    const message = await messageText(client);
    expect(message).toContain("vps-tokyo is offline");
    expect(message).toContain("then try again");
    expect(await front()).toEqual(here);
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

    // ...explicit Retry asks again. The revocation turned New-device approval on (SIGO-1265), so the owner approves it...
    await computers.retry(fixture.remoteEnvId);
    await expect
      .poll(
        async () => {
          const snap = await computers.snapshot();
          return snap.computers.find((c) => c.environmentId === fixture!.remoteEnvId)?.status;
        },
        { timeout: 25_000 },
      )
      .toBe("pending_approval");
    const approved = await runDevicesAsync(fixture.remoteEnv, "approve", id);
    expect(approved.code, approved.output).toBe(0);

    // ...and that brings "beta" back online.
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
      takeControl: true,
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
