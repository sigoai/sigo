import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { startCoreFaultProxy, type CoreFaultProxy } from "./core-fault-fixture.ts";
import { coreRpc, layoutRpc, startCore } from "./core-fixture.ts";
import { computerClient } from "./desktop-native-computer-client.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { expectTerminalIdCopied } from "./desktop-native-ui.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

// Native NSH Desktop workbench layout, tabs, splits, focus, Peek, pane chrome, and live resize
// E2E parity suite (SIGO-1053, ADR-0087).
// Covers all 26 active SIGO-1053 DP items (DP-049..050, DP-052..057, DP-059..074, DP-076..077)
// against real isolated `herdr-core`, real Rust `sigo` Host daemon, and the packaged `.app`.

const hc = process.env.SIGO_TEST_HC;

function resolveSigoBin(): string | undefined {
  try {
    const bin = compiledSigo();
    return existsSync(bin) ? bin : undefined;
  } catch {
    return undefined;
  }
}

function leaf(id: string, terminal?: string, title?: string) {
  return {
    id,
    type: "block",
    ...(title ? { title } : {}),
    content: terminal ? { terminal } : {},
  };
}

test.describe("native NSH desktop workbench layout, splits, focus, Peek, and pane chrome @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );

  let root: string | undefined;
  let session: NativeDesktopSession | undefined;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let proxy: CoreFaultProxy | undefined;

  test.afterEach(async () => {
    if (session) {
      await session.close();
      session = undefined;
    }
    if (proxy) {
      await proxy.stop();
      proxy = undefined;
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

  test("DP-049, DP-050, DP-059, DP-060, DP-061, DP-062, DP-063, DP-076, DP-077: layout spaces, tabs, splits, rename, zoom, navigation, rapid-close coalescing, create agent, copy ID, full-screen alignment, and restart reopen-closed", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc, "Requires SIGO_TEST_HC for real isolated herdr-core PTY probe verification.");
    test.skip(!sigoBin, "Requires compiled Rust sigo binary.");
    test.setTimeout(150_000);

    root = mkdtempSync("/tmp/sigo-n1053-layout-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const shimBin = join(root, "bin");
    mkdirSync(shimBin, { mode: 0o700 });
    writeFileSync(
      join(shimBin, "claude"),
      "#!/bin/sh\necho sigo_claude_agent_ready\nexec /bin/sleep 30\n",
      { mode: 0o700 },
    );
    for (const profile of [".zprofile", ".bash_profile", ".profile"]) {
      writeFileSync(join(root, profile), `export PATH="${shimBin}:$PATH"\n`);
    }
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "wb-left", coreSocket, {
      extraTerminals: ["wb-right", "wb-second"],
    });
    const rightAddr = core.extraAddresses[0];
    const secondAddr = core.extraAddresses[1];
    expect(rightAddr).toBeDefined();
    expect(secondAddr).toBeDefined();

    // Seed layout with split tab, an unavailable empty tab (DP-077), and a second available tab.
    const layoutRes = await layoutRpc(coreSocket, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "sp-main",
            name: "Engineering",
            folder: root,
            tabs: [
              {
                id: "tb-split",
                name: "Split",
                root: {
                  id: "row-main",
                  type: "row",
                  children: [leaf("p-left", "t7", "Left"), leaf("p-right", rightAddr, "Right")],
                },
              },
              {
                id: "tb-empty",
                name: "Empty",
                root: leaf("p-empty"),
              },
              {
                id: "tb-second",
                name: "Second",
                root: leaf("p-second", secondAddr, "Second"),
              },
            ],
          },
        ],
      },
    });
    expect(layoutRes.result).toEqual({ version: 1 });

    session = await launchNativeDesktop(root, {
      coreSocket,
      env: {
        SIGO_HOST_DAEMON_BIN: sigoBin,
        SIGO_MANAGE_HOST_DAEMON: "1",
      },
    });

    await expect
      .poll(async () => (await session!.client.layoutSnapshot()).connected, { timeout: 20_000 })
      .toBe(true);
    await expect
      .poll(async () => (await session!.client.layoutSnapshot()).activeTabId, { timeout: 15_000 })
      .toBe("tb-split");

    // Signed out, the local Host is still this computer.
    const computers = () => session!.client.call("computers.snapshot");
    await expect.poll(computers).toMatchObject({ computers: [{ isSelf: true }] });

    // Verify both split panes mounted with real probe output.
    await expect
      .poll(async () => (await session!.client.paneGridText("p-left")).text, { timeout: 20_000 })
      .toContain("KEYS[]");
    await expect
      .poll(async () => (await session!.client.paneGridText("p-right")).text, { timeout: 20_000 })
      .toContain("KEYS[]");

    const initialProbePid = (await core.probe()).pid;
    expect(initialProbePid).toBeGreaterThan(0);

    // DP-049: Copy focused pane terminal ID places exact ID on clipboard without writing to PTY.
    await expectTerminalIdCopied(session.client, "t7");
    expect((await core.probe()).keys).toBe("");

    // DP-050: macOS full screen aligns sidebar toggle cleanly with Search.
    const windowed = await session.client.layoutSnapshot();
    expect(windowed.fullScreen).toBe(false);
    expect(windowed.sidebarToggleX).toBe(84);
    expect(windowed.sidebarToggleAlignedWithSearch).toBe(false);

    const fullScreen = await session.client.layoutDispatchIntent({
      type: "setFullScreen",
      fullScreen: true,
    });
    expect(fullScreen.fullScreen).toBe(true);
    expect(fullScreen.sidebarToggleX).toBe(fullScreen.searchIconX);
    expect(fullScreen.sidebarToggleAlignedWithSearch).toBe(true);

    await session.client.layoutDispatchIntent({ type: "setFullScreen", fullScreen: false });

    // DP-059: Renaming a pane updates pane chrome without mutating native window title.
    const renamed = await session.client.layoutDispatchIntent({
      type: "renamePane",
      paneId: "p-left",
      name: "API Review",
    });
    expect(renamed.windowTitle).toBe("Sigo");
    expect(renamed.panes.find((p) => p.paneId === "p-left")?.title).toBe("API Review");
    expect((await session.client.snapshot()).windowTitle).toBe("Sigo");

    // SIGO-1117: Record initial sigo.pane mount and render-thread spawn counts for p-left.
    await expect
      .poll(async () => (await session!.client.paneMetrics("p-left")).renderThreadSpawnCount ?? 0, {
        timeout: 15_000,
      })
      .toBe(1);
    const leftBeforeZoom = await session.client.paneMetrics("p-left");
    expect(leftBeforeZoom.mountCount).toBe(1);
    expect(leftBeforeZoom.renderThreadSpawnCount).toBe(1);

    // DP-076: Pane zoom toggle hides sibling visually while preserving split tree & running process.
    const zoomed = await session.client.layoutDispatchIntent({ type: "toggleZoomPane" });
    expect(zoomed.zoomedPaneId).toBe("p-left");
    expect(zoomed.panes.find((p) => p.paneId === "p-left")?.visible).toBe(true);
    expect(zoomed.panes.find((p) => p.paneId === "p-right")?.visible).toBe(false);
    expect(zoomed.stagePanes?.length).toBe(2);
    expect(zoomed.stageDividers?.length).toBe(0);
    expect((await core.probe()).pid).toBe(initialProbePid);

    const unzoomed = await session.client.layoutDispatchIntent({ type: "toggleZoomPane" });
    expect(unzoomed.zoomedPaneId).toBe("");
    expect(unzoomed.panes.find((p) => p.paneId === "p-right")?.visible).toBe(true);
    expect(unzoomed.stageDividers?.length).toBe(1);

    // SIGO-1117: Zero sigo.pane / render-thread rebuild across Zoom & restore.
    const leftAfterZoom = await session.client.paneMetrics("p-left");
    expect(leftAfterZoom.mountCount).toBe(1);
    expect(leftAfterZoom.renderThreadSpawnCount).toBe(1);

    // SIGO-1117: Zero sigo.pane / render-thread rebuild across Web tab switch & return.
    await session.client.webviewOpenTab({ route: "/workspaces", title: "Workspaces" });
    await new Promise((r) => setTimeout(r, 150));
    await session.client.webviewHide();
    await new Promise((r) => setTimeout(r, 150));
    const leftAfterWeb = await session.client.paneMetrics("p-left");
    expect(leftAfterWeb.mountCount).toBe(1);
    expect(leftAfterWeb.renderThreadSpawnCount).toBe(1);

    // DP-077: Tab navigation skips unavailable tab (`tb-empty`) and restores keyboard focus to active pane.
    const secondRendersBeforeStep = (await session.client.paneMetrics("p-second")).renderCount;
    const stepped = await session.client.layoutDispatchIntent({ type: "stepTab", delta: 1 });
    expect(stepped.activeTabId).toBe("tb-second");
    expect(stepped.focusedPaneId).toBe("p-second");

    await expect
      .poll(async () => (await session!.client.paneMetrics("p-second")).renderCount, {
        timeout: 10_000,
      })
      .toBeGreaterThan(secondRendersBeforeStep);

    // Deliver input to newly focused tab pane to prove restored keyboard focus reaches its real PTY.
    await session.client.dispatchIntent({
      type: "sendPaneInput",
      paneId: "p-second",
      text: "n",
    });
    await expect
      .poll(async () => (await core!.probeExtra!(1)).keys, { timeout: 10_000 })
      .toBe("6e");

    // Step back to `tb-split`, verify hidden-tab panes stayed alive and focus restored to `p-left`.
    const leftRendersBeforeReturn = (await session.client.paneMetrics("p-left")).renderCount;
    const back = await session.client.layoutDispatchIntent({ type: "stepTab", delta: -1 });
    expect(back.activeTabId).toBe("tb-split");
    expect(back.focusedPaneId).toBe("p-left");
    // Measure split stability only after the restored tab has presented a frame.
    await expect
      .poll(async () => (await session!.client.paneMetrics("p-left")).renderCount, {
        timeout: 10_000,
      })
      .toBeGreaterThan(leftRendersBeforeReturn);

    // DP-061: Splitting left and up works against real daemon without rebuilding p-left.
    const leftBeforeSplit = await session.client.paneMetrics("p-left");
    const splitLeft = await session.client.layoutDispatchIntent({
      type: "createSplit",
      direction: "left",
      command: "echo split_left_ok; sleep 5",
      name: "SplitLeft",
    });
    expect(splitLeft.panes.length).toBe(3);
    const splitLeftPaneId = splitLeft.panes.find(
      (p) => p.paneId !== "p-left" && p.paneId !== "p-right",
    )?.paneId;
    expect(splitLeftPaneId).toBeDefined();

    const splitUp = await session.client.layoutDispatchIntent({
      type: "createSplit",
      direction: "up",
      command: "echo split_up_ok; sleep 5",
      name: "SplitUp",
    });
    expect(splitUp.panes.length).toBe(4);
    await new Promise((r) => setTimeout(r, 150));
    const leftAfterSplit = await session.client.paneMetrics("p-left");
    expect(leftAfterSplit.mountCount).toBe(leftBeforeSplit.mountCount);
    expect(leftAfterSplit.renderThreadSpawnCount).toBe(leftBeforeSplit.renderThreadSpawnCount);

    // SIGO-1117: Closing a sibling pane keeps p-left mounted with zero rebuild.
    await session.client.layoutDispatchIntent({
      type: "closePane",
      paneId: splitLeftPaneId,
      disposition: "keep",
    });
    await new Promise((r) => setTimeout(r, 150));
    const leftAfterCloseSibling = await session.client.paneMetrics("p-left");
    expect(leftAfterCloseSibling.mountCount).toBe(leftBeforeSplit.mountCount);
    expect(leftAfterCloseSibling.renderThreadSpawnCount).toBe(
      leftBeforeSplit.renderThreadSpawnCount,
    );

    // DP-063: Create menu starts an agent terminal preset through local Host daemon.
    const tabCountBefore = splitUp.tabs.length;
    const withAgent = await session.client.layoutDispatchIntent({
      type: "createAgentTab",
      preset: "claude",
      name: "Claude Agent",
    });
    expect(withAgent.tabs.length).toBe(tabCountBefore + 1);

    // DP-062: Rapid consecutive pane closes coalesce into a single layout document write.
    await session.client.layoutDispatchIntent({
      type: "selectTab",
      spaceId: "sp-main",
      tabId: "tb-split",
    });
    const splitBeforeCoalesce = await session.client.layoutSnapshot();
    const writesBeforeCoalesce = splitBeforeCoalesce.editWriteCount;
    for (const pane of splitBeforeCoalesce.panes) {
      await session.client.layoutDispatchIntent({
        type: "queueRapidClosePane",
        spaceId: "sp-main",
        tabId: "tb-split",
        paneId: pane.paneId,
        disposition: "keep",
      });
    }
    const afterCoalesce = await session.client.layoutDispatchIntent({ type: "flushRapidCloses" });
    expect(afterCoalesce.editWriteCount).toBe(writesBeforeCoalesce + 1);
    expect(afterCoalesce.closedHistoryLen).toBeGreaterThanOrEqual(1);
    expect(afterCoalesce.undoToast.visible).toBe(true);

    // DP-060 & DP-061: Close Desktop completely -> underlying terminals keep running (same PID)
    // AND closed history survives restart so single-step Reopen Closed restores the closed tab!
    await session.close();
    session = undefined;
    expect((await core.probe()).pid).toBe(initialProbePid);

    session = await launchNativeDesktop(root, {
      coreSocket,
      env: {
        SIGO_HOST_DAEMON_BIN: sigoBin,
        SIGO_MANAGE_HOST_DAEMON: "1",
      },
    });
    await expect
      .poll(async () => (await session!.client.layoutSnapshot()).connected, { timeout: 20_000 })
      .toBe(true);
    expect((await session.client.layoutSnapshot()).closedHistoryLen).toBeGreaterThanOrEqual(1);

    const reopened = await session.client.layoutDispatchIntent({ type: "reopenClosed" });
    expect(reopened.tabs.some((t) => t.id === "tb-split")).toBe(true);
    expect((await core.probe()).pid).toBe(initialProbePid);
  });

  test("SIGO-1135: only a confirmed successful interactive shell exit collapses its pane", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc || !sigoBin, "Requires real isolated herdr-core and a compiled Host daemon.");
    test.setTimeout(90_000);

    const testRoot = mkdtempSync("/tmp/sigo-shell-exit-");
    root = testRoot;
    chmodSync(testRoot, 0o700);
    const shimBin = join(testRoot, "bin");
    mkdirSync(shimBin, { mode: 0o700 });
    writeFileSync(join(shimBin, "claude"), "#!/bin/sh\nprintf 'AGT!\\n'\nread -r reply\n", {
      mode: 0o700,
    });
    const coreHome = join(testRoot, "core");
    const coreSocket = join(testRoot, "herdr-core", "default.sock");
    mkdirSync(join(testRoot, "herdr-core"), { mode: 0o700 });
    core = await startCore(coreHome, "shell-exit-anchor", coreSocket);
    for (const home of [testRoot, coreHome]) {
      for (const profile of [".zprofile", ".zshrc", ".bash_profile", ".profile"]) {
        writeFileSync(join(home, profile), `export PATH="${shimBin}:$PATH"\n`);
      }
    }
    const anchor = await core.probe();
    const seed = await layoutRpc(coreSocket, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "exit-space",
            name: "Exit behavior",
            folder: testRoot,
            tabs: [{ id: "exit-tab", name: "Anchor", root: leaf("exit-anchor", "t7") }],
          },
        ],
      },
    });
    expect(seed.result).toEqual({ version: 1 });

    proxy = await startCoreFaultProxy(coreSocket, join(testRoot, "proxied.sock"));
    const fault = proxy;
    session = await launchNativeDesktop(testRoot, {
      coreSocket: fault.socketPath,
      env: { SIGO_HOST_DAEMON_BIN: sigoBin, SIGO_MANAGE_HOST_DAEMON: "1" },
    });
    const { client } = session;
    const computer = computerClient(client);
    await expect.poll(async () => (await client.layoutSnapshot()).activeTabId).toBe("exit-tab");

    const split = async (command?: string) => {
      const layout = await client.layoutDispatchIntent({
        type: "createSplit",
        paneId: "exit-anchor",
        direction: "right",
        ...(command ? { command } : {}),
      });
      const pane = layout.panes.find((item) => item.paneId === layout.focusedPaneId);
      if (!pane || pane.paneId === "exit-anchor" || !pane.terminalId) {
        throw new Error("The split did not create a terminal pane.");
      }
      return pane;
    };
    const sendKeys = async (terminal: string, keys: string[]) => {
      expect(
        (await coreRpc(coreSocket, "terminal.keys", { terminal, keys })).error,
      ).toBeUndefined();
    };
    const coreTerminal = async (terminal: string) =>
      (await coreRpc(coreSocket, "terminal.get", { terminal })).result;
    const waitForShell = async (pane: { paneId: string; terminalId: string }) => {
      const ready = await coreRpc(coreSocket, "terminal.send", {
        terminal: pane.terminalId,
        text: "printf '%s%s\\n' Y5 OK",
        force: true,
        wait: false,
      });
      expect(ready.error).toBeUndefined();
      await expect
        .poll(async () => (await client.paneGridText(pane.paneId)).text)
        .toContain("Y5OK");
    };
    const expectRetainedExit = async (
      pane: { paneId: string; terminalId: string },
      exitCode: number,
      output: string,
    ) => {
      await expect
        .poll(() => coreTerminal(pane.terminalId))
        .toMatchObject({
          state: "finished",
          reason: "exited",
          exit_code: exitCode,
          signal: null,
        });
      await expect
        .poll(async () =>
          (await client.layoutSnapshot()).panes.find((item) => item.paneId === pane.paneId),
        )
        .toMatchObject({ terminalId: pane.terminalId, exited: true });
      expect((await client.paneGridText(pane.paneId)).text).toContain(output);
    };

    const success = await split();
    await waitForShell(success);
    expect(await coreTerminal(success.terminalId)).toMatchObject({
      state: "live",
      labels: { "sigo.launch-kind": "interactive-shell", "sigo.launch-pane": success.paneId },
    });
    const withMirror = await client.layoutDispatchIntent({
      type: "splitPane",
      paneId: success.paneId,
      terminal: success.terminalId,
      direction: "left",
    });
    const mirror = withMirror.panes.find(
      (pane) => pane.terminalId === success.terminalId && pane.paneId !== success.paneId,
    );
    if (!mirror) throw new Error("The second pane showing the same terminal was not created.");
    expect(withMirror.panes.findIndex((pane) => pane.paneId === mirror.paneId)).toBeLessThan(
      withMirror.panes.findIndex((pane) => pane.paneId === success.paneId),
    );
    fault.setFreezeControl(true);
    fault.closeAllConnections();
    try {
      await expect
        .poll(async () => (await computer.computerSnapshot()).corePhase)
        .not.toBe("connected");
      expect((await client.layoutSnapshot()).panes).toContainEqual(
        expect.objectContaining({
          paneId: success.paneId,
          terminalId: success.terminalId,
        }),
      );
      expect(await coreTerminal(success.terminalId)).toMatchObject({ state: "live" });
      expect((await layoutRpc(coreSocket, "doc.get")).result).toMatchObject({ version: 3 });
    } finally {
      fault.setFreezeControl(false);
    }
    await computer.computerRetry();
    await expect.poll(async () => (await computer.computerSnapshot()).corePhase).toBe("connected");
    await expect
      .poll(async () => (await computer.computerSnapshot()).directoryFreshness)
      .toBe("fresh");

    await expect
      .poll(() => fault.stats().activeEventChannels, { timeout: 15_000 })
      .toBeGreaterThan(0);

    const confirmation = fault.holdNextReply("doc.get");
    try {
      await sendKeys(success.terminalId, ["e", "x", "i", "t", "space", "0", "enter"]);
      await expect
        .poll(() => coreTerminal(success.terminalId))
        .toMatchObject({
          state: "finished",
          reason: "exited",
          exit_code: 0,
          signal: null,
        });
      await expect
        .poll(async () => (await client.layoutSnapshot()).panes.map((item) => item.paneId))
        .toEqual(["exit-anchor", mirror.paneId]);
      await confirmation.held;
      expect((await layoutRpc(coreSocket, "doc.get")).result).toMatchObject({ version: 3 });
    } finally {
      confirmation.release();
    }
    await expect
      .poll(async () => {
        const doc = (await layoutRpc(coreSocket, "doc.get")).result;
        const value = JSON.stringify(doc.value);
        return {
          version: doc.version,
          original: value.includes(success.paneId),
          mirror: value.includes(mirror.paneId),
        };
      })
      .toEqual({ version: 4, original: false, mirror: true });
    expect((await client.layoutSnapshot()).closedHistoryLen).toBe(0);

    const failure = await split();
    await waitForShell(failure);
    await sendKeys(failure.terminalId, ["e", "x", "i", "t", "space", "7", "enter"]);
    await expectRetainedExit(failure, 7, "Y5OK");

    const signaled = await split();
    await waitForShell(signaled);
    const killed = await coreRpc(coreSocket, "terminal.send", {
      terminal: signaled.terminalId,
      text: "kill -9 $$",
      force: true,
      wait: false,
    });
    expect(killed.error).toBeUndefined();
    await expect
      .poll(() => coreTerminal(signaled.terminalId))
      .toMatchObject({
        state: "finished",
        exit_code: null,
        signal: 9,
      });
    await expect
      .poll(async () =>
        (await client.layoutSnapshot()).panes.find((item) => item.paneId === signaled.paneId),
      )
      .toMatchObject({ terminalId: signaled.terminalId, exited: true });

    const command = await split("printf 'CMD!\\n'; read -r reply");
    await expect
      .poll(async () => (await client.paneGridText(command.paneId)).text)
      .toContain("CMD!");
    await sendKeys(command.terminalId, ["enter"]);
    await expectRetainedExit(command, 0, "CMD!");

    // `Run again` starts the same command in a new terminal, in the same pane.
    const { paneId } = command;
    const { panes } = await client.layoutDispatchIntent({ type: "rerunPane", paneId });
    const rerun = panes.find((item) => item.paneId === paneId);
    expect(rerun?.terminalId).not.toBe(command.terminalId);
    await expect.poll(async () => (await client.paneGridText(paneId)).text).toContain("CMD!");
    expect(await coreTerminal(rerun?.terminalId ?? "")).toMatchObject({ state: "live" });

    const withAgent = await client.layoutDispatchIntent({
      type: "createAgentTab",
      preset: "claude",
    });
    const agent = withAgent.panes.find((item) => item.paneId === withAgent.focusedPaneId);
    if (!agent || !agent.terminalId) throw new Error("The agent tab has no terminal.");
    await expect.poll(async () => (await client.paneGridText(agent.paneId)).text).toContain("AGT!");
    await sendKeys(agent.terminalId, ["enter"]);
    await expectRetainedExit(agent, 0, "AGT!");

    await client.layoutDispatchIntent({ type: "selectTab", tabId: "exit-tab" });
    await client.layoutDispatchIntent({
      type: "closePane",
      paneId: "exit-anchor",
      disposition: "keep",
    });
    expect(await coreTerminal("t7")).toMatchObject({ state: "live", pid: anchor.pid });
    expect((await client.layoutSnapshot()).closedHistoryLen).toBe(1);
    await client.layoutDispatchIntent({ type: "reopenClosed" });
    await expect
      .poll(async () =>
        (await client.layoutSnapshot()).panes.some((item) => item.paneId === "exit-anchor"),
      )
      .toBe(true);
    expect(await coreTerminal("t7")).toMatchObject({ state: "live", pid: anchor.pid });
  });

  test("DP-052, DP-073, DP-074: live split divider drag (CATransaction), Observing viewer preserves PTY size, writer resizes smoothly and persists once on release", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc, "Requires SIGO_TEST_HC for real isolated herdr-core PTY probe verification.");
    test.skip(!sigoBin, "Requires compiled Rust sigo binary.");
    test.setTimeout(120_000);

    root = mkdtempSync("/tmp/sigo-n1053-drag-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "drag-left", coreSocket, {
      extraTerminals: ["drag-right"],
    });
    const rightAddr = core.extraAddresses[0];
    expect(rightAddr).toBeDefined();

    await layoutRpc(coreSocket, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "sp-drag",
            name: "Drag",
            folder: root,
            tabs: [
              {
                id: "tb-drag",
                name: "DragTab",
                root: {
                  id: "row-drag",
                  type: "row",
                  children: [leaf("p-left", "t7", "Left"), leaf("p-right", rightAddr, "Right")],
                },
              },
            ],
          },
        ],
      },
    });

    session = await launchNativeDesktop(root, {
      coreSocket,
      env: {
        SIGO_HOST_DAEMON_BIN: sigoBin,
        SIGO_MANAGE_HOST_DAEMON: "1",
      },
    });

    await expect
      .poll(async () => (await session!.client.layoutSnapshot()).connected, { timeout: 20_000 })
      .toBe(true);
    await expect
      .poll(async () => (await session!.client.paneGridText("p-left")).text, { timeout: 20_000 })
      .toContain("KEYS[]");
    await session.client.call("test.window.clickTerminal", { paneId: "p-left" });
    await expect
      .poll(
        async () => {
          const grid = await session!.client.paneGridText("p-left");
          const { renderCount } = await session!.client.paneMetrics("p-left");
          const probe = await core!.probe();
          return renderCount > 0 && probe.grid[0] === grid.cols && probe.grid[1] === grid.rows;
        },
        { timeout: 15_000 },
      )
      .toBe(true);
    await new Promise((r) => setTimeout(r, 150));

    // DP-073: Observing viewer split drag preserves fixed fit ratio and real PTY dimensions.
    const viewerGridBefore = (await core.probe()).grid;
    await session.client.layoutDispatchIntent({
      type: "beginDividerDrag",
      splitId: "row-drag",
      dividerIndex: 0,
      writerMode: false,
    });
    const viewerDuring = await session.client.layoutDispatchIntent({
      type: "updateDividerDrag",
      deltaFraction: 0.2,
      totalCols: 140,
      totalRows: 36,
    });
    expect(viewerDuring.editWriteCount).toBe(0);
    await new Promise((r) => setTimeout(r, 150));
    expect((await core.probe()).grid).toEqual(viewerGridBefore);
    await session.client.layoutDispatchIntent({ type: "finishDividerDrag" });

    // DP-052 & DP-074: Controlling writer split drag updates real PTY incrementally via CATransaction
    // and persists layout exactly ONCE on release.
    const writesBeforeWriter = (await session.client.layoutSnapshot()).editWriteCount;
    const presentsBeforeWriter = (await session.client.layoutSnapshot()).liveResizePresentCount;

    await session.client.layoutDispatchIntent({
      type: "beginDividerDrag",
      splitId: "row-drag",
      dividerIndex: 0,
      writerMode: true,
    });
    for (const delta of [0.05, 0.12, 0.2]) {
      const during = await session.client.layoutDispatchIntent({
        type: "updateDividerDrag",
        deltaFraction: delta,
        totalCols: 140,
        totalRows: 36,
      });
      // Zero layout writes while dragging.
      expect(during.editWriteCount).toBe(writesBeforeWriter);
    }

    const afterDragSteps = await session.client.layoutSnapshot();
    expect(afterDragSteps.liveResizePresentCount).toBeGreaterThan(presentsBeforeWriter);
    await expect
      .poll(async () => (await core!.probe()).grid[0], { timeout: 10_000 })
      .not.toBe(viewerGridBefore[0]);

    const afterRelease = await session.client.layoutDispatchIntent({ type: "finishDividerDrag" });
    expect(afterRelease.editWriteCount).toBe(writesBeforeWriter + 1);
  });

  test("DP-053..057, DP-064..072: Terminal Peek (Observing sizing, Escape take-control, pin, exited frame, immediate header, nested helpers in dark & light) and TUI/scene continuity", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc, "Requires SIGO_TEST_HC for real isolated herdr-core PTY probe verification.");
    test.skip(!sigoBin, "Requires compiled Rust sigo binary.");
    test.setTimeout(120_000);

    root = mkdtempSync("/tmp/sigo-n1053-peek-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "peek-main", coreSocket, {
      extraTerminals: ["peek-target", "peek-helper", "space-two"],
    });
    const peekAddr = core.extraAddresses[0];
    const helperAddr = core.extraAddresses[1];
    const spaceTwoAddr = core.extraAddresses[2];
    expect(peekAddr).toBeDefined();
    expect(helperAddr).toBeDefined();
    expect(spaceTwoAddr).toBeDefined();

    await layoutRpc(coreSocket, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "sp-1",
            name: "Space One",
            folder: root,
            tabs: [
              { id: "tb-1", name: "Tab One", root: leaf("p-main", "t7", "Main") },
              { id: "tb-2", name: "Tab Two", root: leaf("p-alt", spaceTwoAddr, "Alt") },
            ],
          },
          {
            id: "sp-2",
            name: "Space Two",
            folder: root,
            tabs: [{ id: "tb-sp2", name: "S2 Tab", root: leaf("p-sp2", spaceTwoAddr, "S2") }],
          },
        ],
      },
    });

    session = await launchNativeDesktop(root, {
      coreSocket,
      env: {
        SIGO_HOST_DAEMON_BIN: sigoBin,
        SIGO_MANAGE_HOST_DAEMON: "1",
      },
    });

    // A pane has its real size only once it is measured and the user turns to it (ADR-0095).
    const control = async () => (await session!.client.layoutSnapshot()).panes[0]?.controlState;
    await expect.poll(control, { timeout: 20_000 }).toBe("Observing");
    await session.client.call("test.window.clickTerminal", { paneId: "p-main" });
    await expect.poll(control, { timeout: 20_000 }).toBe("Controlled");
    await expect
      .poll(async () => (await session!.client.paneGridText("p-main")).text, { timeout: 20_000 })
      .toContain("KEYS[]");

    // DP-053..056 & DP-072: Switching tabs, spaces, and focusing target terminal preserves grid rows/continuity.
    const mainGridInitial = await session.client.paneGridText("p-main");
    await session.client.layoutDispatchIntent({
      type: "selectTab",
      spaceId: "sp-1",
      tabId: "tb-2",
    });
    await expect
      .poll(async () => (await session!.client.paneGridText("p-alt")).rows, { timeout: 10_000 })
      .toBeGreaterThan(0);

    // DP-054: Resize down to small grid before switching back to verify row continuity on switch.
    await session.client.dispatchIntent({
      type: "resizePane",
      paneId: "p-alt",
      cols: 40,
      rows: 12,
    });
    await session.client.layoutDispatchIntent({
      type: "selectTab",
      spaceId: "sp-1",
      tabId: "tb-1",
    });
    expect((await session.client.paneGridText("p-main")).rows).toBe(mainGridInitial.rows);

    // DP-055: Switching Spaces preserves row height and continuity.
    await session.client.layoutDispatchIntent({ type: "selectSpace", spaceId: "sp-2" });
    await session.client.layoutDispatchIntent({ type: "selectSpace", spaceId: "sp-1" });
    expect((await session.client.paneGridText("p-main")).rows).toBe(mainGridInitial.rows);

    // DP-056: Jumping via focusTerminal (Inbox navigation target) preserves continuity.
    await session.client.layoutDispatchIntent({ type: "focusTerminal", terminalId: "t7" });
    expect((await session.client.paneGridText("p-main")).rows).toBe(mainGridInitial.rows);

    // Verify Peek in BOTH dark (DP-066, DP-067, DP-068) and light (DP-069, DP-070, DP-071) themes!
    for (const theme of ["dark", "light"] as const) {
      const themed = await session.client.layoutDispatchIntent({ type: "setTheme", theme });
      expect(themed.theme).toBe(theme);

      // DP-057, DP-064, DP-067, DP-070: Open Peek -> header renders immediately, stays Observing,
      // sets initial grid without stealing input.
      const peekOpened = await session.client.layoutDispatchIntent({
        type: "openPeek",
        terminalId: peekAddr!,
        title: "Codex review",
        initialCols: 96,
        initialRows: 28,
        helpers: [{ terminalId: helperAddr!, title: "e2e shard 2", status: "inProgress" }],
      });
      expect(peekOpened.peek.open).toBe(true);
      expect(peekOpened.peek.title).toBe("Codex review");
      expect(peekOpened.peek.controlMode).toBe("Observing");
      expect(peekOpened.peek.cols).toBe(96);
      expect(peekOpened.peek.rows).toBe(28);
      expect((await core.probeExtra!(0)).keys).toBe("");

      // DP-049: Copy terminal ID while Peek is open copies Peek's terminal ID.
      await expectTerminalIdCopied(session.client, peekAddr!);

      // Wait for first frame in Peek, verify grid renders cleanly.
      await expect
        .poll(async () => (await session!.client.paneGridText("__sigo_peek__")).text, {
          timeout: 15_000,
        })
        .toContain("KEYS[]");
      await expect
        .poll(async () => (await session!.client.layoutSnapshot()).peek.loading, {
          timeout: 10_000,
        })
        .toBe(false);

      // DP-068 & DP-071: Browse nested helper terminal and navigate back to parent.
      const nested = await session.client.layoutDispatchIntent({
        type: "peekBrowseHelper",
        terminalId: helperAddr!,
        title: "e2e shard 2",
      });
      expect(nested.peek.terminalId).toBe(helperAddr);
      expect(nested.peek.parentTitle).toBe("Codex review");
      expect(nested.peek.depth).toBe(1);
      await expect
        .poll(async () => (await session!.client.paneGridText("__sigo_peek__")).text, {
          timeout: 15_000,
        })
        .toContain("KEYS[]");

      const backParent = await session.client.layoutDispatchIntent({ type: "peekNavigateParent" });
      expect(backParent.peek.terminalId).toBe(peekAddr);
      expect(backParent.peek.depth).toBe(0);
      await expect
        .poll(async () => (await session!.client.paneGridText("__sigo_peek__")).text, {
          timeout: 15_000,
        })
        .toContain("KEYS[]");

      // DP-066 & DP-069: Process finishes while Peek retains last styled frame.
      const exited = await session.client.layoutDispatchIntent({
        type: "peekMarkExited",
        exitCode: 0,
      });
      expect(exited.peek.open).toBe(true);
      expect(exited.peek.exited).toBe(true);
      expect(exited.peek.agentState).toBe("Done");
      expect((await session.client.paneGridText("__sigo_peek__")).text).toContain("KEYS[]");

      await session.client.layoutDispatchIntent({ type: "closePeek" });
    }

    // DP-065: Terminal Peek starts Observing, sends controlled Escape when keyed, and pins into workbench.
    await session.client.layoutDispatchIntent({
      type: "openPeek",
      terminalId: peekAddr!,
      title: "Pin target",
      initialCols: 96,
      initialRows: 28,
    });
    await expect
      .poll(async () => (await session!.client.paneGridText("__sigo_peek__")).text, {
        timeout: 15_000,
      })
      .toContain("KEYS[]");

    const afterEsc = await session.client.layoutDispatchIntent({
      type: "peekSendKey",
      code: "Escape",
      text: "",
    });
    expect(afterEsc.peek.controlMode).toBe("Controlled");
    await expect
      .poll(async () => (await core!.probeExtra!(0)).keys, { timeout: 10_000 })
      .toContain("1b");

    const pinned = await session.client.layoutDispatchIntent({
      type: "pinPeek",
      direction: "right",
    });
    expect(pinned.peek.open).toBe(false);
    expect(pinned.panes.some((p) => p.terminalId === peekAddr)).toBe(true);
  });
});
