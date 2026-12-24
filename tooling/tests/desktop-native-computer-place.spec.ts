import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { signInOnWeb } from "../../apps/server/test/web-sign-in.ts";
import { createdPersonalAccessTokenSchema } from "../../contexts/accounts/src/contract.ts";
import { readCoreLayout } from "./cross-computer-fixture.ts";
import type { NativeDesktopClient } from "./desktop-native-fixture.ts";
import { signInNativeDesktop } from "./desktop-native-sign-in.ts";
import { clickView, expectViewVisible, messageText } from "./desktop-native-ui.ts";
import { runSigoCapture } from "./host-daemon-fixture.ts";
import {
  resolveSigoBin,
  setupTwoComputers,
  type TwoComputersEnv,
} from "./two-computers-fixture.ts";

// Two Sigos on one computer (SIGO-1298, ADR-0100, Decision 0185): Desktop and a CLI Host daemon with the same development
// label share one place in the account.

const COMPUTER = "Studio MacBook";
const NOTICE = "desktop-computer-conflict";
const ANSWER = "desktop-computer-conflict-answer";
const DIALOG = "desktop-computer-replace-dialog";
const evidence = process.env.SIGO_TEST_EVIDENCE_DIR;

const visibleIds = async (client: NativeDesktopClient) =>
  ((await client.call("test.ui.visibleIds")) as { ids: string[] }).ids;

async function expectGone(client: NativeDesktopClient, testId: string) {
  await expect
    .poll(() => visibleIds(client), { message: `${testId} is gone`, timeout: 20_000 })
    .not.toContain(testId);
}

const textOf = async (client: NativeDesktopClient, testId: string) =>
  ((await client.call("test.window.elementText", { testId })) as { text: string }).text;

/** Opens the dialog and lets it appear: a new dialog ignores a click in its first frames. */
async function openQuestion(client: NativeDesktopClient) {
  await clickView(client, ANSWER);
  await expectViewVisible(client, DIALOG);
  await new Promise((resolve) => setTimeout(resolve, 800));
}

async function expectReplacementFailed(client: NativeDesktopClient) {
  await expectViewVisible(client, "desktop-computer-replace-error");
  expect(await textOf(client, "desktop-computer-replace-error")).toBe(
    "It was not replaced. Check your network, then try again.",
  );
}

/** Pictures of one window in both themes, for the evidence of a visual check. */
async function picture(client: NativeDesktopClient, name: string, window: "settings" | "main") {
  if (!evidence) return;
  mkdirSync(evidence, { recursive: true });
  for (const theme of ["dark", "light"] as const) {
    await client.webviewSetAppearance({ theme });
    await new Promise((resolve) => setTimeout(resolve, 600));
    const path = join(evidence, `${name}.${theme}.png`);
    if (window === "main") await client.windowScreenshot({ path });
    else {
      const settings = await client.settingsWindowSnapshot();
      if (!settings) throw new Error("Settings is not open");
      execFileSync("screencapture", ["-x", "-o", `-l${settings.windowNumber}`, path]);
    }
  }
}

test.describe("native NSH desktop on a computer with two Sigos @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );
  test.skip(!process.env.SIGO_TEST_HC, "Requires SIGO_TEST_HC for isolated herdr-core.");

  let fixture: TwoComputersEnv | undefined;
  test.afterEach(async () => {
    await fixture?.cleanup();
    fixture = undefined;
  });

  /** The CLI Host daemon runs as this computer from now on. */
  async function runRivalHere(env: TwoComputersEnv) {
    await env.stopRemoteDaemon();
    await env.restartRemoteDaemon(undefined, { SIGO_COMPUTER_NAME: COMPUTER });
  }

  async function linkedIds(env: TwoComputersEnv) {
    const db = await env.site.service.d1();
    const { results } = await db
      .prepare("SELECT environment_id AS id FROM environment_links WHERE origin_label = ?")
      .bind(COMPUTER)
      .all<{ id: string }>();
    return results.map(({ id }) => id);
  }

  test("signing in while the place is taken asks in Devices, and losing it later is said once", async () => {
    test.skip(!resolveSigoBin(), "Requires compiled Rust sigo binary.");
    test.setTimeout(240_000);
    const env = (fixture = await setupTwoComputers({}));
    await runRivalHere(env);
    await expect.poll(() => linkedIds(env), { timeout: 20_000 }).toEqual([env.remoteEnvId]);

    let { desktop, computers } = await env.launchDesktop();
    await signInNativeDesktop(desktop, env.site.service, env.github);

    // Nobody opened Settings.
    await expectViewVisible(desktop.client, NOTICE);
    expect(await textOf(desktop.client, NOTICE)).toContain("This computer is not in your account");
    expect(await linkedIds(env)).toEqual([env.remoteEnvId]);
    await picture(desktop.client, "not-in-account", "settings");

    // The Service fails: the dialog says so, and the same press works afterwards.
    await openQuestion(desktop.client);
    await picture(desktop.client, "replace-ask", "settings");
    const db = await env.site.service.d1();
    await db
      .prepare(
        "CREATE TRIGGER refuse_links BEFORE INSERT ON environment_links BEGIN SELECT RAISE(ABORT, 'refused'); END",
      )
      .run();
    await clickView(desktop.client, "desktop-computer-replace-confirm");
    await expectReplacementFailed(desktop.client);
    await picture(desktop.client, "replace-failed", "settings");
    await db.prepare("DROP TRIGGER refuse_links").run();
    // Command-Return answers the dialog.
    await desktop.client.call("test.window.pressKey", {
      testId: DIALOG,
      text: "\r",
      keyCode: 36,
      command: true,
    });
    await expectGone(desktop.client, DIALOG);
    await expectGone(desktop.client, NOTICE);
    const own = (await computers.snapshot()).computers.find((entry) => entry.isSelf);
    expect(await linkedIds(env)).toEqual([own?.environmentId]);

    // The other one takes the place back while this window is open.
    await desktop.client.call("shortcuts.setSettingsState", { open: false, section: "" });
    const bearer = await signInOnWeb(env.site.service, env.github);
    const created = await env.site.service.fetch("/api/auth/personal-access-token/create", {
      method: "POST",
      headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "rival", expiresInDays: 7 }),
    });
    const { token } = createdPersonalAccessTokenSchema.parse(await created.json());
    const taken = runSigoCapture(
      { ...env.remoteEnv, SIGO_COMPUTER_NAME: COMPUTER },
      ["computer", "link", "--token", "--replace", "--json"],
      `${token}\n`,
    );
    expect(taken.code, taken.output).toBe(0);
    await desktop.client.windowActivate();
    await expectViewVisible(desktop.client, "toast-item-computer-place-lost");
    expect(await messageText(desktop.client)).toContain("This computer is not in your account");
    await picture(desktop.client, "place-lost", "main");

    // The local core goes on: a new terminal opens and takes input.
    const terminals = env.local.terminals().length;
    await desktop.client.layoutDispatchIntent({ type: "createTab" });
    await expect.poll(() => env.local.terminals().length, { timeout: 15_000 }).toBe(terminals + 1);

    // A restart does not say it again, and Devices still asks.
    await desktop.close();
    ({ desktop, computers } = await env.launchDesktop());
    await expect
      .poll(async () => (await computers.refresh()).signedIn, { timeout: 20_000 })
      .toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    expect(await visibleIds(desktop.client)).not.toContain("toast-item-computer-place-lost");
    await desktop.client.call("shortcuts.setSettingsState", { open: true, section: "devices" });
    await expectViewVisible(desktop.client, NOTICE);
    expect(await readCoreLayout(env.local.socket)).toBeTruthy();
  });

  test("a computer that is listed twice keeps this one, also when the other one is offline", async () => {
    test.skip(!resolveSigoBin(), "Requires compiled Rust sigo binary.");
    test.setTimeout(180_000);
    const env = (fixture = await setupTwoComputers({}));
    const { desktop, computers } = await env.launchDesktop();
    await signInNativeDesktop(desktop, env.site.service, env.github);
    const self = async () => (await computers.refresh()).computers.find((entry) => entry.isSelf);
    await expect.poll(async () => (await self())?.serviceOnline, { timeout: 20_000 }).toBe(true);

    await runRivalHere(env);
    await expect.poll(async () => (await linkedIds(env)).length, { timeout: 20_000 }).toBe(2);
    await desktop.client.call("shortcuts.setSettingsState", { open: true, section: "devices" });
    await expectViewVisible(desktop.client, NOTICE);
    expect(await textOf(desktop.client, NOTICE)).toContain("This computer is listed twice");
    await picture(desktop.client, "listed-twice", "settings");

    await openQuestion(desktop.client);
    await env.stopRemoteDaemon();
    await clickView(desktop.client, "desktop-computer-replace-confirm");
    await expectGone(desktop.client, DIALOG);
    await expectGone(desktop.client, NOTICE);
    expect(await linkedIds(env)).toEqual([(await self())?.environmentId]);
  });

  test("a computer that was replaced while it was closed asks instead of taking its place back", async () => {
    test.skip(!resolveSigoBin(), "Requires compiled Rust sigo binary.");
    test.setTimeout(180_000);
    const env = (fixture = await setupTwoComputers({}));
    let { desktop, computers } = await env.launchDesktop();
    await signInNativeDesktop(desktop, env.site.service, env.github);
    const self = async () => (await computers.refresh()).computers.find((entry) => entry.isSelf);
    await expect.poll(async () => (await self())?.serviceOnline, { timeout: 20_000 }).toBe(true);
    await desktop.close();

    // The other one takes the place, and nobody else holds it online when this app starts again.
    await runRivalHere(env);
    await expect.poll(() => linkedIds(env), { timeout: 20_000 }).toEqual([env.remoteEnvId]);
    await env.stopRemoteDaemon();

    ({ desktop, computers } = await env.launchDesktop());
    await desktop.client.call("shortcuts.setSettingsState", { open: true, section: "devices" });
    await expectViewVisible(desktop.client, NOTICE);
    expect(await textOf(desktop.client, NOTICE)).toContain("This computer is not in your account");
    expect(await linkedIds(env)).toEqual([env.remoteEnvId]);
  });

  test("without a network the dialog says why and stays open", async () => {
    test.skip(!resolveSigoBin(), "Requires compiled Rust sigo binary.");
    test.setTimeout(180_000);
    const env = (fixture = await setupTwoComputers({}));
    await runRivalHere(env);
    await expect.poll(() => linkedIds(env), { timeout: 20_000 }).toEqual([env.remoteEnvId]);
    const { desktop } = await env.launchDesktop();
    await signInNativeDesktop(desktop, env.site.service, env.github);
    await expectViewVisible(desktop.client, NOTICE);
    await openQuestion(desktop.client);

    await env.stopService();
    await clickView(desktop.client, "desktop-computer-replace-confirm");
    await expectReplacementFailed(desktop.client);
    expect(await visibleIds(desktop.client)).toContain(NOTICE);
  });
});
