import { chmodSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { DEFAULT_GITHUB_USER, fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { createBot } from "../../contexts/bots/src/client.ts";
import {
  completeConnectorOAuth,
  executeConnectorTool,
  listConnectors,
  parseOAuthCallbackFragment,
  setConnectionGrant,
  startConnectorOAuth,
} from "../../contexts/connectors/src/client.ts";
import { desktopLaunchEnvironment } from "../dev/src/desktop-launch.ts";
import { startAccountSite, type AccountSite } from "./account-fixture.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { withLocalDaemon } from "./desktop-daemon-client.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { signInNativeDesktop } from "./desktop-native-sign-in.ts";
import { chooseMenuItem, clickView, openMenuFrom } from "./desktop-native-ui.ts";
import {
  connectorServerEnv,
  startFakeConnectorService,
  type FakeConnectorService,
} from "./fake-connector-service.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

/** The answer that the page of the fake service gives when the owner allows it. */
async function allowedAnswer(authorizeUrl: string): Promise<string> {
  const page = await (await fetch(authorizeUrl)).text();
  const allow = /href="([^"]+)">Allow/.exec(page)?.[1]?.replaceAll("&amp;", "&") ?? "";
  return new URL(allow).search.slice(1);
}

function hasDaemon(): boolean {
  try {
    return existsSync(compiledSigo());
  } catch {
    return false;
  }
}

test("native Settings signs in to a connector again and ends it for every Bot (SIGO-1364) @desktop-native", async () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Requires Apple Silicon macOS.",
  );
  test.skip(
    !hasDaemon() || !process.env.SIGO_TEST_HC,
    "Requires compiled sigo daemon and SIGO_TEST_HC.",
  );
  test.setTimeout(150_000);

  const root = mkdtempSync("/tmp/sigo-n1364-");
  chmodSync(root, 0o700);
  const stateDirectory = join(root, "state");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let site: AccountSite | undefined;
  let session: NativeDesktopSession | undefined;
  let linear: FakeConnectorService | undefined;
  try {
    linear = await startFakeConnectorService({
      signIn: "oauth",
      tools: [{ name: "list_issues", readOnly: true, reply: "PAY-7 is open" }],
    });
    const { signIn } = linear;
    if (!signIn) throw new Error("The fake service has no sign-in.");
    core = await startCore(join(root, "core"), "connector-settings");
    const github = fakeGitHub({ ...DEFAULT_GITHUB_USER });
    site = await startAccountSite({ github });
    session = await launchNativeDesktop(root, {
      coreSocket: core.socketPath,
      serviceOrigin: site.service.origin.origin,
      daemon: true,
      env: {
        ...desktopLaunchEnvironment({ webOrigin: site.webOrigin, webData: "instance" }),
        SIGO_TEST_MODE: "1",
        ...connectorServerEnv({ linear }),
      },
    });
    const { client } = session;
    await expect
      .poll(
        () =>
          client.daemonStatus().then(
            ({ daemon }) => daemon?.pid ?? 0,
            () => 0,
          ),
        {
          timeout: 25_000,
        },
      )
      .toBeGreaterThan(0);
    await signInNativeDesktop(session, site.service, github);

    // Two Bots use one sign-in, which the service then ends.
    const connectionId = await withLocalDaemon(stateDirectory, async ({ rpc }) => {
      const avatar = { seed: 5, tone: 5 } as const;
      const iris = (await createBot(rpc, { name: "Iris", preset: "blank", avatar })).bot.id;
      const nova = (await createBot(rpc, { name: "Nova", preset: "blank", avatar })).bot.id;
      const started = await startConnectorOAuth(rpc, {
        connectorId: "linear",
        botId: iris,
        returnTo: "sh.sigo.desktop://oauth/callback",
      });
      const answer = parseOAuthCallbackFragment(await allowedAnswer(started.authorizeUrl));
      if (!answer) throw new Error("The fake service gave no answer.");
      const { id } = (await completeConnectorOAuth(rpc, answer)).connection;
      await setConnectionGrant(rpc, { botId: nova, connectionId: id, level: "read" });
      signIn.endSignIns();
      const call = { botId: iris, connectionId: id, toolName: "list_issues", args: {} };
      expect((await executeConnectorTool(rpc, call)).ok).toBe(false);
      return id;
    });
    const listed = () => withLocalDaemon(stateDirectory, ({ rpc }) => listConnectors(rpc));

    const text = async (testId: string) =>
      z
        .object({ text: z.string().nullable() })
        .parse(await client.call("test.window.elementText", { testId })).text ?? "";
    /** Empty while the page of the main window is not loaded yet. */
    const webDialog = () =>
      client
        .webviewEval(`document.querySelector('[data-slot="connector-dialog"]')?.innerText ?? ""`)
        .catch(() => "");

    await client.call("shortcuts.setSettingsState", { open: true, section: "connectors" });
    const row = `desk-settings-connection-${connectionId}`;
    await expect.poll(() => text(row), { timeout: 25_000 }).toContain("Sign-in expired");
    await expect.poll(() => text(row), { timeout: 25_000 }).toContain("Nova");
    expect(await text(row)).toContain("Iris");

    // Reconnect opens the dialog over the main window, and the page in the system browser.
    await client.clearExternalUrls();
    await clickView(client, `desk-settings-connection-fix-${connectionId}`);
    await expect.poll(webDialog, { timeout: 25_000 }).toContain("Linear is open in your browser.");
    const service = new URL(linear.url).origin;
    const authorize = async () =>
      (await client.externalUrls()).find((url) => url.startsWith(service)) ?? "";
    await expect.poll(authorize, { timeout: 15_000 }).not.toBe("");
    const answer = await allowedAnswer(await authorize());
    await client.injectWorkbenchDeepLink(`sh.sigo.desktop://oauth/callback#${answer}`);
    await expect.poll(() => text(row), { timeout: 25_000 }).toContain("Connected");
    await expect
      .poll(async () => (await client.webviewState()).openTabs.map(({ tabId }) => tabId))
      .not.toContain("connector");
    expect((await listed()).connections).toMatchObject([{ id: connectionId, status: "active" }]);

    // The service does not confirm the end. The sign-in is gone from this computer all the same.
    signIn.revocationFails = true;
    expect(await openMenuFrom(client, `desk-settings-connection-more-${connectionId}`)).toEqual([
      "Sign in again",
      "Disconnect…",
    ]);
    await chooseMenuItem(client, "Disconnect…");
    await expect
      .poll(() => text("desk-settings-disconnect-bots"), { timeout: 10_000 })
      .toMatch(/Iris[\s\S]*Read and write[\s\S]*Nova[\s\S]*Read only/);
    // A dialog ignores a click in its first frames, and its button does nothing while it works.
    const leftover = () => text("desk-settings-connectors-leftover");
    await expect(async () => {
      if (!(await leftover())) await clickView(client, "desk-settings-disconnect-confirm");
      await expect.poll(leftover, { timeout: 3_000 }).not.toBe("");
    }).toPass({ timeout: 25_000 });
    expect(await leftover()).toContain("Linear did not confirm that the sign-in ended.");
    expect(await listed()).toMatchObject({ connections: [], grants: [] });
    // Nothing is left, so the page asks which Bot needs a connector first.
    await expect.poll(() => text("desk-settings-connectors-empty")).toContain("Nova");
  } finally {
    await cleanUp(
      () => session?.close(),
      () => site?.dispose(),
      () => core?.stop(),
      () => linear?.close(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
