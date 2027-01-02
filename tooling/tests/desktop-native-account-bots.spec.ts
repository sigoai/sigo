import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { createBot } from "../../contexts/bots/src/client.ts";
import { desktopLaunchEnvironment } from "../dev/src/desktop-launch.ts";
import { withLocalDaemon } from "./desktop-daemon-client.ts";
import { signInNativeDesktop } from "./desktop-native-sign-in.ts";
import { chooseMenuItem, clickView, expectViewVisible, openMenuFrom } from "./desktop-native-ui.ts";
import {
  resolveSigoBin,
  setupTwoComputers,
  type TwoComputersEnv,
} from "./two-computers-fixture.ts";

// The Bots of the whole account in the sidebar (decisions 0051 and 0212), over a real Relay and the Bot store of
// each Host daemon.

test.describe("native NSH desktop Bots of other computers @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );

  let fixture: TwoComputersEnv | undefined;

  test.afterEach(async () => {
    await fixture?.cleanup();
    fixture = undefined;
  });

  test("a Bot of another computer is listed, opens there, and leaves with its computer", async () => {
    test.skip(!process.env.SIGO_TEST_HC, "Requires SIGO_TEST_HC for isolated herdr-core.");
    test.skip(!resolveSigoBin(), "Requires compiled Rust sigo binary.");
    test.setTimeout(180_000);

    fixture = await setupTwoComputers({});
    const { remoteEnvId, remoteRoot, site } = fixture;
    const addBot = (name: string) =>
      withLocalDaemon(join(remoteRoot, "state"), async ({ rpc }) => {
        const { bot } = await createBot(rpc, {
          name,
          preset: "blank",
          avatar: { seed: 5, tone: 5 },
        });
        return bot;
      });
    const nova = await addBot("Nova");

    const { desktop, computers } = await fixture.launchDesktop({
      ...desktopLaunchEnvironment({ webOrigin: site.webOrigin, webData: "instance" }),
    });
    const { client } = desktop;
    const row = (botId: string) => `sidebar-row-bot:${botId}`;
    const rowLabel = async (botId: string) =>
      z
        .object({ label: z.string().nullable() })
        .parse(await client.call("test.window.elementLabel", { testId: row(botId) })).label;

    await signInNativeDesktop(desktop, site.service, fixture.github);
    // The sidebar starts with this computer alone.
    await expectViewVisible(client, "sidebar-computer-filter");
    await openMenuFrom(client, "sidebar-computer-filter");
    await chooseMenuItem(client, "All computers");
    await expect.poll(() => rowLabel(nova.id), { timeout: 30_000 }).toBe("Nova");

    await test.step("a new Bot there shows without a restart", async () => {
      const green = await addBot("PR Green");
      await expectViewVisible(client, row(green.id));
    });

    await test.step("its page opens on its own computer", async () => {
      await clickView(client, row(nova.id));
      await expect
        .poll(async () => (await client.webviewState()).activeRoute, { timeout: 20_000 })
        .toBe(`/computers/${remoteEnvId}/bots/${nova.id}`);
      await client.webviewHide();
    });

    await client.windowScreenshot({ path: test.info().outputPath("account-bots.png") });

    await test.step("it stays, as Offline, while its computer is away", async () => {
      await fixture!.stopRemoteDaemon();
      await expect.poll(() => rowLabel(nova.id), { timeout: 45_000 }).toContain("Offline");
      await fixture!.restartRemoteDaemon();
      await expect.poll(() => rowLabel(nova.id), { timeout: 45_000 }).toBe("Nova");
    });

    await test.step("it leaves with its computer", async () => {
      // Only a remote computer that is offline can be removed.
      await fixture!.stopRemoteDaemon();
      await expect
        .poll(
          async () => {
            const { computers: listed } = await computers.refresh();
            return listed.find(({ environmentId }) => environmentId === remoteEnvId)?.canRemove;
          },
          { timeout: 45_000 },
        )
        .toBe(true);
      await computers.requestRemove(remoteEnvId);
      await computers.confirmRemove(remoteEnvId);
      await expect.poll(() => rowLabel(nova.id).catch(() => null), { timeout: 20_000 }).toBe(null);
    });
  });
});
