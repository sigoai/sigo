import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { startCoreFaultProxy, type CoreFaultProxy } from "./core-fault-fixture.ts";
import { cleanUp, coreRpc, layoutRpc, linkCoreMachine, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

const hc = process.env.SIGO_TEST_HC;
const probeIdentity = z.object({ core: z.object({ id: z.string() }) });

test("native Remote machine splits keep input ownership across confirmation and reconnect @desktop-native", async () => {
  const testInfo = test.info();
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64" || !hc,
    "Requires Apple Silicon macOS Native Desktop and isolated real herdr-core.",
  );
  if (!hc) throw new Error("Missing isolated herdr-core.");
  test.setTimeout(90_000);

  const root = mkdtempSync("/tmp/sigo-remote-split-");
  const frontHome = join(root, "front");
  const machineHome = join(root, "machine");
  let front: Awaited<ReturnType<typeof startCore>> | undefined;
  let machine: Awaited<ReturnType<typeof startCore>> | undefined;
  let frontWire: CoreFaultProxy | undefined;
  let machineWire: CoreFaultProxy | undefined;
  let desktop: NativeDesktopSession | undefined;

  try {
    front = await startCore(frontHome, "front-probe");
    machine = await startCore(machineHome, "machine-probe", undefined, {
      extraTerminals: ["source"],
    });
    frontWire = await startCoreFaultProxy(front.socketPath, join(root, "front-wire.sock"));
    machineWire = await startCoreFaultProxy(machine.socketPath, join(root, "machine-wire.sock"));
    await linkCoreMachine(
      hc,
      { home: frontHome, socket: front.socketPath },
      { home: machineHome, socket: machineWire.socketPath },
      join(root, "via"),
    );
    const frontCore = probeIdentity.parse(
      (await coreRpc(front.socketPath, "server.status", {})).result,
    ).core.id;
    const machineCore = probeIdentity.parse(
      (await coreRpc(machine.socketPath, "server.status", {})).result,
    ).core.id;
    const sourceAddress = machine.extraAddresses[0];
    if (!sourceAddress) throw new Error("Missing machine source probe.");
    const block = (id: string, terminal: string) => ({ id, type: "block", content: { terminal } });
    const space = (name: string, panes: object[]) => ({
      id: "space",
      name,
      tabs: [{ id: "tab", root: { id: "root", type: "row", children: panes } }],
    });
    const frontLayout = { spaces: [space("Front", [block("anchor", "t7")])] };
    const machineLayout = {
      spaces: [space("Machine", [block("anchor", "t7"), block("source", sourceAddress)])],
    };
    await layoutRpc(front.socketPath, "doc.set", { version: 0, value: frontLayout });
    await layoutRpc(machine.socketPath, "doc.set", { version: 0, value: machineLayout });
    machine.update?.("r");

    desktop = await launchNativeDesktop(root, {
      coreSocket: frontWire.socketPath,
      env: { SIGO_HOST_DAEMON_BIN: compiledSigo(), SIGO_MANAGE_HOST_DAEMON: "1" },
    });
    const { client } = desktop;
    await expect.poll(async () => (await client.layoutSnapshot()).coreId).toBe(frontCore);
    const { environmentId } = await client.snapshot();
    const launch = (shift: boolean) =>
      client.call("shortcuts.dispatchKey", {
        key: "d",
        code: "KeyD",
        meta: true,
        shift,
        focus: "terminal",
      });
    const select = (paneId: string) => client.call("test.window.clickTerminal", { paneId });
    await client.layoutDispatchIntent({
      type: "selectRemoteMachine",
      environmentId,
      machineId: machineCore,
    });
    await expect.poll(async () => (await client.layoutSnapshot()).coreId).toBe(machineCore);
    await expect.poll(async () => (await client.paneGridText("anchor")).text).toContain("KEYS[72]");
    await expect.poll(() => select("source")).toEqual({ clicked: true });
    await expect.poll(async () => (await client.layoutSnapshot()).focusedPaneId).toBe("source");
    await expect
      .poll(async () => (await client.paneMetrics("source")).controlState)
      .toBe("Controlled");
    const secureInput = z
      .object({ osReportedEnabled: z.boolean() })
      .parse(await client.call("pane.secureInput"));
    if (secureInput.osReportedEnabled) {
      testInfo.annotations.push({
        type: "secure input",
        description: "macOS Secure Input is active. Verify blocked text delivery.",
      });
    }
    const sourceProbe = await machine.probeExtra?.(0);
    const frontProbe = await front.probe();

    const firstReply = frontWire.holdNextReply("terminal.run");
    let secondReply: ReturnType<CoreFaultProxy["holdNextReply"]> | undefined;
    let attach: ReturnType<CoreFaultProxy["holdNextTerminalAttach"]> | undefined;
    let first: Promise<unknown> | undefined;
    let second: Promise<unknown> | undefined;
    let firstPaneId = "";
    let secondPaneId = "";
    try {
      first = launch(false);
      await firstReply.held;
      await expect.poll(async () => (await client.layoutSnapshot()).waitingPaneIds).toHaveLength(1);
      const pending = await client.layoutSnapshot();
      firstPaneId = pending.waitingPaneIds?.[0] ?? "";
      expect(pending.version).toBe(1);
      expect(pending.focusedPaneId).toBe(firstPaneId);
      expect(pending.panes.find(({ paneId }) => paneId === firstPaneId)?.terminalId).toBe("");
      expect((await layoutRpc(machine.socketPath, "doc.get")).result).toMatchObject({ version: 1 });
      const firstTerminal = z
        .object({ terminals: z.array(z.object({ address: z.string(), state: z.string() })) })
        .parse((await coreRpc(machine.socketPath, "terminal.list", { all: true })).result)
        .terminals.find(
          ({ address, state }) => state === "live" && address !== "t7" && address !== sourceAddress,
        );
      if (!firstTerminal) throw new Error("Expected the first launch behind the held reply.");
      attach = frontWire.holdNextTerminalAttach(`box/${firstTerminal.address}`);
      let attachHeld = false;
      void attach.held.then(() => {
        attachHeld = true;
      });
      await client.paneIme("source", { action: "setMarkedText", text: "z" });
      await client.paneIme("source", {
        action: "commitWithStrayCommand",
        text: "z",
        unmark_first: true,
      });
      secondReply = frontWire.holdNextReply("terminal.run");
      second = launch(true);
      await expect.poll(async () => (await client.layoutSnapshot()).waitingPaneIds).toHaveLength(2);
      secondPaneId = (await client.layoutSnapshot()).waitingPaneIds?.[1] ?? "";
      await client.paneIme("source", { action: "setMarkedText", text: "x" });
      await client.paneIme("source", {
        action: "commitWithStrayCommand",
        text: "x",
        unmark_first: true,
      });
      await expect.poll(() => select("anchor")).toEqual({ clicked: true });
      const waiting = await client.windowScreenshot({
        path: testInfo.outputPath("remote-waiting.png"),
      });
      expect(waiting.path).toBeTruthy();
      firstReply.release();
      await test.step("Confirm both queued split operations", async () => {
        await secondReply?.held;
        secondReply?.release();
        await Promise.all([first, second]);
      });
      await expect.poll(() => attachHeld).toBe(true);
      const attachedLater = await client.layoutSnapshot();
      expect(attachedLater.focusedPaneId).toBe("anchor");
      expect(attachedLater.panes.find(({ paneId }) => paneId === firstPaneId)).toMatchObject({
        terminalId: firstTerminal.address,
      });
      expect(
        attachedLater.panes.find(({ paneId }) => paneId === firstPaneId)?.controlState,
      ).not.toBe("Controlled");
    } finally {
      firstReply.release();
      secondReply?.release();
      attach?.release();
      await Promise.all([first, second]);
    }

    await expect.poll(async () => (await client.layoutSnapshot()).waitingPaneIds).toEqual([]);
    const confirmed = await client.layoutSnapshot();
    const firstPane = confirmed.panes.find(({ paneId }) => paneId === firstPaneId);
    const secondPane = confirmed.panes.find(({ paneId }) => paneId === secondPaneId);
    if (!firstPane || !secondPane) throw new Error("Missing confirmed panes.");
    expect(confirmed.focusedPaneId).toBe("anchor");
    for (const [pane, key] of [
      [firstPane, "z"],
      [secondPane, "x"],
    ] as const) {
      await expect
        .poll(async () => {
          const metrics = await client.paneMetrics(pane.paneId);
          const screen = await coreRpc(machine!.socketPath, "terminal.read", {
            terminal: pane.terminalId,
            lines: 0,
          });
          return {
            inputBytes: metrics.inputBytes,
            state: metrics.controlState,
            screen: screen.result,
          };
        })
        .toMatchObject({
          inputBytes: secureInput.osReportedEnabled ? 0 : 1,
          state: "Controlled",
          screen: {
            text: secureInput.osReportedEnabled
              ? expect.not.stringMatching(new RegExp(`${key}\\s*$`))
              : expect.stringMatching(new RegExp(`${key}\\s*$`)),
          },
        });
    }
    expect((await machine.probeExtra?.(0))?.keys).toBe(sourceProbe?.keys);
    expect((await front.probe()).keys).toBe(frontProbe.keys);
    const remoteSetCount = frontWire.stats().methodCounts["doc.set"];
    const remoteRuns = frontWire.stats().methodCounts["terminal.run"];

    machineWire.setAcceptConnections(false);
    machineWire.closeAllConnections();
    await expect
      .poll(
        async () => {
          const reply = await coreRpc(front!.socketPath, "machine.list");
          return z
            .object({ machines: z.array(z.object({ id: z.string(), state: z.string() })) })
            .parse(reply.result)
            .machines.find(({ id }) => id === machineCore)?.state;
        },
        { timeout: 15_000 },
      )
      .not.toBe("connected");
    expect((await client.layoutSnapshot()).panes.map(({ paneId }) => paneId)).toEqual(
      confirmed.panes.map(({ paneId }) => paneId),
    );
    await expect(launch(false)).rejects.toThrow(/unavailable|unconfirmed|reconnect/i);
    await expect.poll(async () => (await client.layoutSnapshot()).waitingPaneIds).toEqual([]);
    const attemptsAfterFailure = frontWire.stats().methodCounts["terminal.run"] ?? 0;
    expect(attemptsAfterFailure - (remoteRuns ?? 0)).toBeLessThanOrEqual(1);
    expect((await client.layoutSnapshot()).panes.every(({ exited }) => !exited)).toBe(true);
    const prior = (await layoutRpc(machine.socketPath, "doc.get")).result;
    const offlineEdit = z
      .object({
        version: z.number(),
        value: z
          .object({ spaces: z.array(z.object({ name: z.string() }).passthrough()) })
          .passthrough(),
      })
      .parse(prior);
    offlineEdit.value.spaces[0]!.name = "Updated while offline";
    expect((await layoutRpc(machine.socketPath, "doc.set", offlineEdit)).result).toEqual({
      version: 4,
    });
    machineWire.setAcceptConnections(true);
    await coreRpc(front.socketPath, "machine.connect", { machine: "box" });
    await expect
      .poll(async () => (await client.layoutSnapshot()).version, { timeout: 20_000 })
      .toBe(4);
    expect((await client.layoutSnapshot()).coreId).toBe(machineCore);
    expect((await client.layoutSnapshot()).spaces[0]?.name).toBe("Updated while offline");
    expect((await client.layoutSnapshot()).focusedPaneId).toBe("anchor");
    expect(frontWire.stats().methodCounts["terminal.run"]).toBe(attemptsAfterFailure);
    expect(frontWire.stats().methodCounts["doc.set"]).toBe(remoteSetCount);
    expect((await layoutRpc(front.socketPath, "doc.get")).result).toEqual({
      version: 1,
      value: frontLayout,
    });

    const exit = async (terminal: string, status: string) => {
      expect(
        (
          await coreRpc(machine!.socketPath, "terminal.keys", {
            terminal,
            keys: ["ctrl+u", "e", "x", "i", "t", "space", status, "enter"],
          })
        ).error,
      ).toBeUndefined();
    };
    await exit(firstPane.terminalId, "0");
    await expect
      .poll(async () => (await client.layoutSnapshot()).panes.map(({ paneId }) => paneId))
      .not.toContain(firstPaneId);
    await exit(secondPane.terminalId, "7");
    await expect
      .poll(async () =>
        (await client.layoutSnapshot()).panes.find(({ paneId }) => paneId === secondPaneId),
      )
      .toMatchObject({ exited: true });
    await client.windowScreenshot({ path: testInfo.outputPath("remote-exit.png") });
  } finally {
    await cleanUp(
      () => desktop?.close(),
      () => frontWire?.stop(),
      () => machineWire?.stop(),
      () => front?.stop(),
      () => machine?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
