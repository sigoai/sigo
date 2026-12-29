import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { DEFAULT_GITHUB_USER, fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { signInOnWeb } from "../../apps/server/test/web-sign-in.ts";
import { startAccountSite, type AccountSite } from "./account-fixture.ts";
import { cleanUp, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { signInNativeDesktop } from "./desktop-native-sign-in.ts";
import { clickView, expectViewVisible } from "./desktop-native-ui.ts";
import { openNext } from "./desktop-native-waiting.ts";
import {
  createDevice,
  type EnvironmentTarget,
  environmentRequest,
  proveGrant,
} from "./environment-client.ts";
import { compiledSigo, runDevicesAsync } from "./host-daemon-fixture.ts";

// `Next that needs you` onto a device that asks to be let in (decision 0227, SIGO-1429), through the real menu item, a
// real isolated core and a second device over the Relay.

const environmentsSchema = z.object({
  environments: z.array(z.object({ id: z.string(), publicKey: z.string(), online: z.boolean() })),
});

test("Next opens the card of a new device, and only a press on it lets the device in @desktop-native", async () => {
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
  try {
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "next-device", coreSocket);
    await seedSinglePaneSpace(coreSocket);
    const github = fakeGitHub({ ...DEFAULT_GITHUB_USER });
    site = await startAccountSite({ github });
    app = await launchNativeDesktop(root, {
      coreSocket,
      serviceOrigin: site.service.origin.origin,
      daemon: true,
    });
    const { client } = app;
    // Signing in links this computer, which asks about every new device from the start.
    await signInNativeDesktop(app, site.service, github);
    const bearer = await signInOnWeb(site.service, github);
    const headers = { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" };
    const read = async (
      path: string,
      init: { method?: string; body?: string } = {},
    ): Promise<unknown> => (await site!.service.fetch(path, { headers, ...init })).json();
    let computer: { id: string; publicKey: string } | undefined;
    await expect(async () => {
      const { environments } = environmentsSchema.parse(await read("/v1/account/environments"));
      computer = environments.find(({ online }) => online);
      expect(computer).toBeDefined();
    }).toPass({ timeout: 30_000 });
    const target: EnvironmentTarget = {
      relay: site.service.relayOrigin,
      webOrigin: site.service.webOrigin,
      environmentId: computer!.id,
      pin: computer!.publicKey,
      accountToken: z.object({ token: z.string() }).parse(await read("/api/auth/token")).token,
      account: { service: site.service.origin, session: bearer },
    };
    const tablet = await createDevice();
    const { grant } = z.object({ grant: z.string() }).parse(
      await read(`/v1/account/environments/${target.environmentId}/grant`, {
        method: "POST",
        body: JSON.stringify({ key: tablet.key }),
      }),
    );
    const asked = await environmentRequest(target, "/api/grant", {
      ...(await proveGrant(target, tablet)),
      grant,
      device: { name: "Ada's iPad", kind: "phone" },
    });
    expect(asked.status).toBe(202);

    await openNext(client, 1);
    await expectViewVisible(client, "request-card-approve");
    const visible = async () =>
      z
        .array(z.string())
        .parse(
          Object.values(
            (await client.call("test.ui.visibleIds", {})) as Record<string, unknown>,
          )[0],
        );
    const env = {
      PATH: process.env.PATH,
      HOME: root,
      HC_SOCKET: coreSocket,
      SIGO_STATE_DIR: join(root, "state"),
    };
    /** The devices that this computer still asks about. */
    const pending = async () => {
      const { stdout } = await runDevicesAsync(env, "list", "--json");
      return z
        .object({ pending: z.array(z.object({ deviceId: z.string() })) })
        .parse(JSON.parse(stdout))
        .pending.map(({ deviceId }) => deviceId);
    };
    const [waiting, ...others] = await pending();
    expect([waiting, others]).toEqual([expect.any(String), []]);
    const row = `sidebar-row-agent:device:${target.environmentId}:${waiting}`;
    expect(await visible()).toEqual(expect.arrayContaining([row, "request-card"]));
    await client.windowScreenshot({ path: test.info().outputPath("new-device.png") });
    // To look at it lets nobody in: it still waits.
    expect(await pending()).toEqual([waiting]);

    // The card says how it ended until it is closed, and the row is gone at once.
    await clickView(client, "request-card-approve");
    await expectViewVisible(client, "request-card-status");
    expect(await pending()).toEqual([]);
    await expect.poll(visible).not.toContain(row);
    expect(await visible()).toContain("request-card");
    await clickView(client, "request-card-close");
    await expect.poll(visible).not.toContain("request-card");
  } finally {
    await cleanUp(
      () => app?.close(),
      () => site?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
