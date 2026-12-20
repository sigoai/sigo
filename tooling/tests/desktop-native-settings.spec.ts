import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

const hc = process.env.SIGO_TEST_HC;
const settingsState = z.object({
  settingsOpen: z.boolean(),
  settingsSection: z.string(),
  menuGeneration: z.number(),
});

test("native Settings window is reused, remembers selection and has independent native controls @desktop-native", async () => {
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
    expect(first?.contentBounds.width).toBe(780);
    expect(first?.contentBounds.height).toBeLessThan(440);
    expect(settingsState.parse(await client.call("shortcuts.snapshot")).settingsSection).toBe(
      "general",
    );
    expect((await client.windowPlacement()).visible).toBe(true);

    // Shortcuts is the longest page. It grows within the same window and keeps the width stable.
    await client.call("shortcuts.setSettingsState", { open: true, section: "shortcuts" });
    await expect
      .poll(async () => (await client.settingsWindowSnapshot())?.contentBounds.height ?? 0)
      .toBeGreaterThan(first?.contentBounds.height ?? 0);
    const long = await client.settingsWindowSnapshot();
    expect(long?.windowNumber).toBe(first?.windowNumber);
    expect(long?.contentBounds.width).toBe(780);
    expect(long?.contentBounds.height).toBeLessThanOrEqual(632);
    // The initial growth may need to move into the work area. Shrinking must keep that top edge.
    await client.call("shortcuts.setSettingsState", { open: true, section: "general" });
    await expect
      .poll(async () => (await client.settingsWindowSnapshot())?.contentBounds.height ?? 0)
      .toBeLessThan(long?.contentBounds.height ?? 0);
    const short = await client.settingsWindowSnapshot();
    expect((short?.bounds.y ?? 0) + (short?.bounds.height ?? 0)).toBeCloseTo(
      (long?.bounds.y ?? 0) + (long?.bounds.height ?? 0),
      0,
    );

    for (const section of ["computer", "updates"] as const) {
      await client.call("shortcuts.setSettingsState", { open: true, section });
      await expect
        .poll(
          async () => settingsState.parse(await client.call("shortcuts.snapshot")).settingsSection,
        )
        .toBe(section);
      expect((await client.settingsWindowSnapshot())?.windowNumber).toBe(first?.windowNumber);
    }

    await client.call("shortcuts.setSettingsState", { open: true, section: "terminal" });
    await expect
      .poll(
        async () => settingsState.parse(await client.call("shortcuts.snapshot")).settingsSection,
      )
      .toBe("terminal");
    expect((await client.settingsWindowSnapshot())?.windowNumber).toBe(first?.windowNumber);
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
    expect(settingsState.parse(await client.call("shortcuts.snapshot")).settingsSection).toBe(
      "terminal",
    );
    expect((await client.windowPlacement()).visible).toBe(true);
  } finally {
    await session?.close();
    await core?.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
