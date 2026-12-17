import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import {
  terminalDirectorySchema,
  type ControlRecord,
} from "../../contexts/terminals/src/contract.ts";
import { seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import type { TestEnvironmentChannel } from "./environment-client.ts";
import {
  createDevice,
  environmentRequest,
  proveDevice,
  type EnvironmentTarget,
  type TestDevice,
} from "./environment-client.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { openDeviceRecords } from "./records-channel.ts";
import { openWorkbenchTerminal } from "./scene-fixture.ts";

// SIGO-72: When another party takes control of a terminal, devices viewing via Relay learn who took it from control records.
// A Trusted device taking control carries its display name in the Environment; the Local owner (Local workbench page, sharing identity with the desktop window, ADR-0014) displays as "This computer".
// Devices open a data channel on the Node side via an end-to-end encrypted tunnel (ADR-0028); probe bytes are read from KEYS[...] in terminal output (protocol fixture matches real hc probe format).

test.setTimeout(120_000);

const GRID = { cols: 80, rows: 24 };

/** Find the core hosting probe t7 from the Environment's terminal directory (real core IDs are not names). */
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
      terminals.some(({ terminalId: address }) => address === "t7"),
    )?.coreId;
    expect(coreId).toBeDefined();
  }).toPass({ timeout: 20_000 });
  return coreId!;
}

/** Open a data channel via Relay and mount the probe; read control records and probe-received bytes in the background. */
async function observe(
  target: EnvironmentTarget,
  device: TestDevice,
  session: TestEnvironmentChannel,
  coreId: string,
) {
  const reference = { environmentId: target.environmentId, coreId, terminalId: "t7" };
  const { status, channel } = await openDeviceRecords(target, device, session);
  expect(status).toBe(200);
  const records = channel!;
  const mountId = 1;
  records.send({ kind: "mount", mountId, visible: true, reference });
  const latestControl = () =>
    records.records.findLast(
      (record): record is ControlRecord => record.kind === "control" && record.mountId === mountId,
    );
  const state = {
    get control() {
      return latestControl();
    },
    get keys() {
      const screen = records.output(mountId).toString();
      return [...screen.matchAll(/KEYS\[([0-9a-f]*)\]/g)].at(-1)?.[1];
    },
  };
  await expect.poll(() => state.control).toBeDefined();
  let takeId = 0;
  let nextSeq = 1;
  return {
    state,
    /** Take control at GRID dimensions and wait for receipt; return the epoch of this takeover (must be included in input). */
    async take() {
      takeId += 1;
      records.send({ kind: "take", mountId, takeId, ...GRID });
      const control = await records.control(mountId, takeId);
      expect(control).toMatchObject({ take: "taken", owner: "self" });
      return control.epoch;
    },
    /** Send input with a takeover epoch; when the epoch is stale, Host daemon drops it and replies with rejection (PTY never receives it). */
    send(epoch: number, text: string) {
      records.send({ kind: "input", mountId, epoch, seq: nextSeq++, data: Buffer.from(text) });
    },
    close: () => records.close(),
  };
}

test("受信设备接管带显示名；被接走后旧回执不再送达，接回来后草稿字节只送达一次", async ({
  browser,
}) => {
  const root = mkdtempSync("/tmp/sigo-holder-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let linked: LinkedEnvironment | undefined;
  try {
    core = await startCore(join(root, "core"), "holder-probe");
    linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
    const [phone, laptop] = await Promise.all([createDevice(), createDevice()]);
    const phoneSession = await linked.trust(phone, { name: "Ada 的 iPhone", kind: "phone" });
    const laptopSession = await linked.trust(laptop, { name: "MacBook Pro", kind: "computer" });
    const coreId = await probeCore(linked.target, phone, phoneSession);
    const a = await observe(linked.target, phone, phoneSession, coreId);
    const b = await observe(linked.target, laptop, laptopSession, coreId);
    try {
      expect(a.state.control).toMatchObject({ owner: "none" });
      expect(a.state.control).not.toHaveProperty("holder");

      // A takes control and sends input.
      const first = await a.take();
      await expect
        .poll(() => b.state.control)
        .toMatchObject({
          owner: "other",
          holder: { kind: "device", name: "Ada 的 iPhone" },
        });
      a.send(first, "a");
      await expect.poll(() => a.state.keys).toBe("61");

      // B takes control: A receives a control event with B's display name, and A's stale receipt stops delivering ("Keep observing").
      await b.take();
      await expect
        .poll(() => a.state.control)
        .toMatchObject({
          owner: "other",
          holder: { kind: "device", name: "MacBook Pro" },
        });
      // Input from the stale epoch is dropped: the ordered barrier below confirms these bytes never entered the PTY.
      a.send(first, "lost\r");

      // A "Take control and send": take control then send the draft once; the probe receives the exact text bytes.
      const again = await a.take();
      await expect
        .poll(() => b.state.control)
        .toMatchObject({
          owner: "other",
          holder: { kind: "device", name: "Ada 的 iPhone" },
        });
      a.send(again, "继续\r");
      const draft = Buffer.from("继续\r").toString("hex");
      await expect.poll(() => a.state.keys).toBe("61" + draft);
      // Ordered barrier: send one more byte on the same control epoch. PTY receives input in order; when the barrier byte appears,
      // any duplicate draft delivery would precede it, so both screens must show "draft once + barrier".
      a.send(again, ".");
      await expect.poll(() => a.state.keys).toBe("61" + draft + "2e");
      await expect.poll(() => b.state.keys).toBe("61" + draft + "2e");
    } finally {
      a.close();
      b.close();
    }
  } finally {
    await linked?.dispose();
    try {
      await core?.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("本机工作台标题栏写出刚输入设备的显示名和行列，继续输入即接回；设备看到「这台电脑」接管", async ({
  page,
  browser,
}) => {
  const root = mkdtempSync("/tmp/sigo-holder-web-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let linked: LinkedEnvironment | undefined;
  try {
    core = await startCore(join(root, "core"), "pill-probe");
    await seedSinglePaneSpace(core.socketPath);
    linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
    const phone = await createDevice();
    const session = await linked.trust(phone, { name: "Ada 的 iPhone", kind: "phone" });
    // Keystrokes in the local browser go through the data channel to Host daemon (ADR-0028); bytes delivered to core are verified by the fixture/probe.
    const probe = core;
    // Local workbench: local page of the same Host daemon, Local owner identity (same as desktop window, holder is "This computer").
    await page.goto(await linked.signInLocal(page));
    await openWorkbenchTerminal(
      page,
      page.getByRole("link", { name: "pill-probe", exact: true }),
      page.getByRole("region", { name: "pill-probe", exact: true }),
    );
    await expect(page.locator('[data-slot="pane-grid"]')).toBeVisible();
    await expect(page.getByRole("button", { name: "Take control", exact: true })).toHaveCount(0);

    const a = await observe(
      linked.target,
      phone,
      session,
      await probeCore(linked.target, phone, session),
    );
    try {
      // Phone types: header shows "<name> just typed", and dimensions follow the cols/rows set by the phone.
      const receipt = await a.take();
      await expect(page.locator('[data-slot="pane-other-input"]')).toHaveText(
        "Ada 的 iPhone just typed",
      );
      await expect(page.locator('[data-slot="pane-grid"]')).toHaveText(`${GRID.cols}×${GRID.rows}`);

      // First local keystroke takes control back: phone sees takeover by "This computer", and its stale receipt stops delivering.
      const output = page.getByRole("region", { name: "Terminal screen" });
      await output.press("Enter");
      await page.keyboard.type("x");
      await expect(page.locator('[data-slot="pane-other-input"]')).toHaveCount(0);
      await expect
        .poll(() => a.state.control, { timeout: 15_000 })
        .toMatchObject({ owner: "other", holder: { kind: "computer" } });
      a.send(receipt, "x");
      // Wait for that browser keystroke (`x` = 78) to actually reach core before letting the phone take control.
      await expect.poll(async () => (await probe.probe()).keys, { timeout: 15_000 }).toBe("78");

      // G6a (SIGO-110): browser is taken over by phone while typing; a banner appears below the header with no "Take control" button.
      const banner = page.locator('[data-slot="pane-takeover"]');
      await expect(banner).toHaveCount(0);
      const phoneAgain = await a.take();
      await expect(banner).toContainText("Ada 的 iPhone just typed in this terminal");
      await expect(banner).toContainText(
        "The view now lays out at the other device's size; type here to switch back to this computer's size.",
      );
      await expect(banner.getByRole("button")).toHaveCount(0);
      // Continuing to type here switches back to this computer's size and dismisses the banner.
      await output.press("Enter");
      await page.keyboard.type("y");
      await expect(banner).toHaveCount(0);
      await expect
        .poll(() => a.state.control, { timeout: 15_000 })
        .toMatchObject({ owner: "other", holder: { kind: "computer" } });
      a.send(phoneAgain, "x");
      // Phone types again: bytes are delivered, and the local header shows the phone's display name and dimensions again.
      const third = await a.take();
      a.send(third, "y");
      // Neither stale-epoch `x` entered the PTY: browser's x, y and phone's y, each once in order.
      await expect.poll(async () => (await probe.probe()).keys, { timeout: 15_000 }).toBe("787979");
      await expect.poll(() => a.state.keys).toBe("787979");
      await expect(page.locator('[data-slot="pane-other-input"]')).toHaveText(
        "Ada 的 iPhone just typed",
      );
      await expect(page.locator('[data-slot="pane-grid"]')).toHaveText(`${GRID.cols}×${GRID.rows}`);
    } finally {
      a.close();
    }
  } finally {
    await linked?.dispose();
    try {
      await core?.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});
