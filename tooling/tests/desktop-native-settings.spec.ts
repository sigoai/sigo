import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { startCore } from "./core-fixture.ts";
import {
  launchNativeDesktop,
  type NativeDesktopSession,
  type NativeDesktopClient,
} from "./desktop-native-fixture.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

const hc = process.env.SIGO_TEST_HC;
const settingsState = z.object({
  settingsOpen: z.boolean(),
  settingsSection: z.string(),
  menuGeneration: z.number(),
});

async function expectSettingsCenteredOverWorkbench(client: NativeDesktopClient) {
  const workbench = (await client.windowPlacement()).bounds;
  const settings = (await client.settingsWindowSnapshot())?.bounds;
  if (!workbench || !settings) throw new Error("Expected Settings and workbench window bounds");
  expect(
    Math.abs(settings.x + settings.width / 2 - (workbench.x + workbench.width / 2)),
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(settings.y + settings.height / 2 - (workbench.y + workbench.height / 2)),
  ).toBeLessThanOrEqual(1);
}

test("native Settings opens over the workbench, reuses its window and remembers the section @desktop-native", async () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Requires Apple Silicon macOS.",
  );
  test.skip(!hc, "Requires SIGO_TEST_HC for the isolated real core.");
  const sigo = compiledSigo();
  test.setTimeout(120_000);

  const root = mkdtempSync("/tmp/sigo-settings-");
  chmodSync(root, 0o700);
  const coreSocket = join(root, "core.sock");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let session: NativeDesktopSession | undefined;
  try {
    core = await startCore(join(root, "core"), "settings-window", coreSocket);
    session = await launchNativeDesktop(root, {
      coreSocket,
      env: { SIGO_HOST_DAEMON_BIN: sigo, SIGO_MANAGE_HOST_DAEMON: "1" },
    });
    const client = session.client;
    await expect.poll(async () => (await client.windowPlacement()).visible).toBe(true);
    // The automation resize keeps the workbench's top-left corner, so its center moves.
    await client.windowSetSize({ width: 900, height: 640 });
    // NSH settles AppKit bounds for 150 ms before reporting them to the window component.
    await delay(200);
    await expect
      .poll(async () => settingsState.parse(await client.call("shortcuts.snapshot")).menuGeneration)
      .toBeGreaterThan(0);

    const menuGeneration = settingsState.parse(
      await client.call("shortcuts.snapshot"),
    ).menuGeneration;
    await client.call("shortcuts.invokeMenuItem", {
      id: "settings",
      expectedGeneration: menuGeneration,
    });
    await expect.poll(async () => (await client.settingsWindowSnapshot())?.visible).toBe(true);
    const first = await client.settingsWindowSnapshot();
    expect(first).toMatchObject({
      visible: true,
      closable: true,
      minimizable: false,
      maximizable: false,
      movable: true,
    });
    expect(first?.contentBounds).toMatchObject({ width: 760, height: 560 });
    expect(first?.contentBounds).toEqual(first?.bounds);
    await expectSettingsCenteredOverWorkbench(client);
    expect(settingsState.parse(await client.call("shortcuts.snapshot")).settingsSection).toBe(
      "general",
    );
    expect((await client.windowPlacement()).visible).toBe(true);

    // Keyboard scrolls within the same window and keeps the frame stable.
    await client.call("shortcuts.setSettingsState", { open: true, section: "keyboard" });
    expect(settingsState.parse(await client.call("shortcuts.snapshot")).settingsSection).toBe(
      "keyboard",
    );
    const shortcuts = await client.settingsWindowSnapshot();
    expect(shortcuts?.windowNumber).toBe(first?.windowNumber);
    expect(shortcuts?.bounds).toEqual(first?.bounds);

    for (const section of ["general", "models"] as const) {
      await client.call("shortcuts.setSettingsState", { open: true, section });
      await expect
        .poll(
          async () => settingsState.parse(await client.call("shortcuts.snapshot")).settingsSection,
        )
        .toBe(section);
      expect((await client.settingsWindowSnapshot())?.windowNumber).toBe(first?.windowNumber);
    }

    await client.windowSetSize({ width: 1020, height: 720 });
    await client.call("shortcuts.setSettingsState", { open: true, section: "appearance" });
    await expect
      .poll(
        async () => settingsState.parse(await client.call("shortcuts.snapshot")).settingsSection,
      )
      .toBe("appearance");
    const reopenedEntry = await client.settingsWindowSnapshot();
    expect(reopenedEntry?.windowNumber).toBe(first?.windowNumber);
    expect(reopenedEntry?.bounds).toEqual(first?.bounds);
    await client.call("shortcuts.setSettingsState", { open: false, section: "" });
    await expect
      .poll(async () => (await client.settingsWindowSnapshot())?.visible ?? false)
      .toBe(false);

    await client.call("shortcuts.dispatchKey", {
      key: ",",
      code: "Comma",
      meta: true,
      focus: "workbench",
    });
    await expect.poll(async () => (await client.settingsWindowSnapshot())?.visible).toBe(true);
    await expectSettingsCenteredOverWorkbench(client);
    expect(settingsState.parse(await client.call("shortcuts.snapshot")).settingsSection).toBe(
      "appearance",
    );
    expect((await client.windowPlacement()).visible).toBe(true);
  } finally {
    await session?.close();
    await core?.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
