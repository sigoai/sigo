import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { signInNativeDesktop } from "./desktop-native-sign-in.ts";
import { chooseMenuItem, clickView, expectViewVisible, openMenuFrom } from "./desktop-native-ui.ts";
import { DEFAULT_PROTO_PROTOCOL_VERSIONS } from "./proto-backend/index.ts";
import {
  resolveSigoBin,
  setupTwoComputers,
  type TwoComputersEnv,
} from "./two-computers-fixture.ts";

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
    const incompatibleDaemon = process.env.CARGO_TARGET_DIR
      ? join(process.env.CARGO_TARGET_DIR, "debug/examples/incompatible_daemon")
      : fileURLToPath(new URL("../../target/debug/examples/incompatible_daemon", import.meta.url));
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
    // Not the hint in the row: the pointer stays on the row after its menu, and a row under the
    // pointer shows its retry button in that place.
    const rowLabel = async () =>
      z
        .object({ label: z.string().nullable() })
        .parse(await client.call("test.window.elementLabel", { testId: row })).label;
    const status = async () => {
      const { computers: listed } = await computers.snapshot();
      return listed.find(({ environmentId }) => environmentId === remoteEnvId)?.status;
    };

    await signInNativeDesktop(desktop, fixture.site.service, fixture.github);
    await expect.poll(status, { timeout: 25_000 }).toBe("online");
    // The sidebar starts with this computer alone.
    await openMenuFrom(client, "sidebar-computer-filter");
    await chooseMenuItem(client, "All computers");

    for (const { version, label, refusal, menu } of [
      {
        version: "7",
        label: "Needs an update",
        refusal: "update_computer",
        menu: ["Try again", "Update Sigo on vps-tokyo (off)"],
      },
      {
        version: String(DEFAULT_PROTO_PROTOCOL_VERSIONS[0]! + 1),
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
        await expect.poll(rowLabel, { timeout: 45_000 }).toBe(`vps-tokyo, ${label}`);

        // Trying again asks the computer once more, and it still refuses.
        expect(await openMenuFrom(client, row, "right")).toEqual(expect.arrayContaining(menu));
        await chooseMenuItem(client, "Try again");
        await expect.poll(status, { timeout: 20_000 }).toBe(refusal);
        await expect.poll(rowLabel, { timeout: 20_000 }).toBe(`vps-tokyo, ${label}`);
      });
    }
    await clickView(client, row);
    await expectViewVisible(client, "desk-settings-page-general");

    await test.step("its update brings it back without a restart of the app", async () => {
      await fixture!.stopRemoteDaemon();
      await fixture!.restartRemoteDaemon();
      await expect.poll(status, { timeout: 45_000 }).toBe("online");
      await expect.poll(rowLabel).toBe("vps-tokyo");
    });
  });
});
