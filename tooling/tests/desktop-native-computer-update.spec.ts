import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { signInNativeDesktop } from "./desktop-native-sign-in.ts";
import { chooseMenuItem, clickView, expectViewVisible, openMenuFrom } from "./desktop-native-ui.ts";
import {
  resolveSigoBin,
  setupTwoComputers,
  type TwoComputersEnv,
} from "./two-computers-fixture.ts";

const elementTextSchema = z.object({ text: z.string().nullable() });

test.describe("native NSH desktop and a computer of another version @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );

  let fixture: TwoComputersEnv | undefined;

  test.afterEach(async () => {
    await fixture?.cleanup();
    fixture = undefined;
  });

  test("a remote computer of another version says which side to update in its row, and connects after its update", async () => {
    test.skip(!process.env.SIGO_TEST_HC, "Requires SIGO_TEST_HC for isolated herdr-core.");
    test.skip(!resolveSigoBin(), "Requires compiled Rust sigo binary.");
    const incompatibleDaemon = fileURLToPath(
      new URL("../../target/debug/examples/incompatible_daemon", import.meta.url),
    );
    expect(
      existsSync(incompatibleDaemon),
      "Build cargo build -p sigo-daemon --example incompatible_daemon",
    ).toBe(true);
    test.setTimeout(180_000);

    fixture = await setupTwoComputers({});
    const { desktop, computers } = await fixture.launchDesktop();
    const { client } = desktop;
    const { remoteEnvId } = fixture;
    const row = `sidebar-row-computer:${remoteEnvId}`;
    const hint = async () =>
      elementTextSchema.parse(
        await client.call("test.window.elementText", {
          testId: `sidebar-extra-computer:${remoteEnvId}`,
        }),
      ).text;
    const status = async () => {
      const { computers: listed } = await computers.snapshot();
      return listed.find(({ environmentId }) => environmentId === remoteEnvId)?.status;
    };

    await signInNativeDesktop(desktop, fixture.site.service, fixture.github);
    await expect.poll(status, { timeout: 25_000 }).toBe("online");
    const localEnvId = (await computers.snapshot()).computers.find(
      ({ isSelf }) => isSelf,
    )!.environmentId;

    for (const { version, label, refusal, menu } of [
      {
        version: "1",
        label: "Needs an update",
        refusal: "update_computer",
        menu: ["Try again", "Update Sigo on vps-tokyo (off)"],
      },
      {
        version: "3",
        label: "Update Sigo",
        refusal: "update_app",
        menu: [
          "Update Sigo\u2026",
          "Try again",
          "vps-tokyo has a newer Sigo. Update Sigo on this computer (off)",
        ],
      },
    ]) {
      await test.step(`protocol version ${version}: ${label}`, async () => {
        await fixture!.stopRemoteDaemon();
        await fixture!.restartRemoteDaemon(incompatibleDaemon, {
          SIGO_FIXTURE_PROTOCOL_VERSION: version,
        });
        await expect.poll(hint, { timeout: 45_000 }).toBe(label);

        // Trying again asks the computer once more, and it still refuses.
        expect(await openMenuFrom(client, row, "right")).toEqual(expect.arrayContaining(menu));
        await chooseMenuItem(client, "Try again");
        await expect.poll(status, { timeout: 20_000 }).toBe(refusal);
        // The row under the pointer shows its retry button in place of the hint: point at another row.
        await clickView(client, `sidebar-row-computer:${localEnvId}`);
        await expect.poll(hint, { timeout: 20_000 }).toBe(label);
      });
    }
    await clickView(client, row);
    await expectViewVisible(client, "desk-settings-page-general");

    await test.step("its update brings it back without a restart of the app", async () => {
      await fixture!.stopRemoteDaemon();
      await fixture!.restartRemoteDaemon();
      await expect.poll(status, { timeout: 45_000 }).toBe("online");
      await expect.poll(hint).toBeNull();
    });
  });
});
