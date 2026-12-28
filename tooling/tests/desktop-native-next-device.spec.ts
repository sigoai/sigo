import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import type { AccountSite } from "./account-fixture.ts";
import { cleanUp, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { setupLinkedDesktopWithPhone } from "./desktop-native-phone-fixture.ts";
import { expectViewVisible } from "./desktop-native-ui.ts";
import { openNext } from "./desktop-native-waiting.ts";
import { createDevice, environmentRequest, proveGrant } from "./environment-client.ts";
import { compiledSigo, runDevicesAsync } from "./host-daemon-fixture.ts";

// `Next that needs you` onto a device that asks to be let in (decision 0227, SIGO-1429), through the real menu item, a
// real isolated core and a second device over the Relay.

test("Next leads to a new device that waits, and lets nobody in by itself @desktop-native", async () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Requires Apple Silicon macOS.",
  );
  test.skip(
    !process.env.SIGO_TEST_HC || !existsSync(compiledSigo()),
    "Requires the compiled sigo daemon and SIGO_TEST_HC.",
  );
  test.setTimeout(150_000);

  const root = mkdtempSync("/tmp/sigo-n1429-");
  chmodSync(root, 0o700);
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let site: AccountSite | undefined;
  let app: NativeDesktopSession | undefined;
  let linkEnv: NodeJS.ProcessEnv = {};
  try {
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "next-device", coreSocket);
    await seedSinglePaneSpace(coreSocket);
    const linked = await setupLinkedDesktopWithPhone(root, coreSocket, (env, serviceOrigin) => {
      linkEnv = env;
      return launchNativeDesktop(root, { coreSocket, serviceOrigin, daemon: true });
    });
    ({ site, app } = linked);
    const { target } = linked;
    const { client } = app;

    const asks = await runDevicesAsync(linkEnv, "approval", "on");
    expect(asks.code, asks.output).toBe(0);
    const tablet = await createDevice();
    const reply = await site.service.fetch(
      `/v1/account/environments/${target.environmentId}/grant`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${target.account!.session}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ key: tablet.key }),
      },
    );
    const { grant } = z.object({ grant: z.string() }).parse(await reply.json());
    const asked = await environmentRequest(target, "/api/grant", {
      ...(await proveGrant(target, tablet)),
      grant,
      device: { name: "Ada's iPad", kind: "phone" },
    });
    expect(asked.session).toBeUndefined();

    await openNext(client, 1);
    await expectViewVisible(client, "desk-settings-page-devices");
    const visible = async () =>
      z
        .array(z.string())
        .parse(
          Object.values(
            (await client.call("test.ui.visibleIds", {})) as Record<string, unknown>,
          )[0],
        );
    await expect
      .poll(async () => (await visible()).filter((id) => id.startsWith("device-approval-")))
      .toHaveLength(1);
    await client.windowScreenshot({ path: test.info().outputPath("new-device.png") });
    const devices = await runDevicesAsync(linkEnv, "list", "--json");
    expect(devices.code, devices.output).toBe(0);
    expect(devices.output).not.toMatch(/"name":\s*"Ada's iPad"[^}]*"status":\s*"trusted"/);
  } finally {
    await cleanUp(
      () => app?.close(),
      () => site?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
