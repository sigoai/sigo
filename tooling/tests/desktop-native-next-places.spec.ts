import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { DEFAULT_GITHUB_USER, fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { createBot, updateBot } from "../../contexts/bots/src/client.ts";
import { desktopLaunchEnvironment } from "../dev/src/desktop-launch.ts";
import { startAccountSite, type AccountSite } from "./account-fixture.ts";
import { seedFailedTask } from "./bot-store-seed.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { withLocalDaemon } from "./desktop-daemon-client.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { signInNativeDesktop } from "./desktop-native-sign-in.ts";
import { readWaiting } from "./desktop-native-waiting.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

// Bots, Terminals and Workspaces in one ordered list (decision 0227, SIGO-1426), through the real
// menu item, a real isolated core, the Host daemon's own Bot store and a real Service.

const hc = process.env.SIGO_TEST_HC;

/** An agent that asks a question and waits. */
const WAITING_AGENT = String.raw`
import time
print('\x1b]7501;state=blocked:kind=question\x1b\\', end='', flush=True)
time.sleep(600)
`;

function sigoBinary(): string | undefined {
  try {
    const bin = compiledSigo();
    return existsSync(bin) ? bin : undefined;
  } catch {
    return undefined;
  }
}

/** Starts an agent that waits, in the core of `home`. */
function startWaitingAgent(home: string, socket: string) {
  execFileSync(
    hc!,
    ["run", "--bg", "--no-parent", "--no-notify", "--name", "ask", "python3", "-c", WAITING_AGENT],
    {
      cwd: home,
      env: {
        PATH: process.env.PATH,
        HOME: home,
        HC_SESSION: "core",
        HC_SOCKET: socket,
        XDG_RUNTIME_DIR: home,
        XDG_CONFIG_HOME: home,
        XDG_STATE_HOME: home,
        XDG_DATA_HOME: home,
        XDG_CACHE_HOME: home,
      },
      timeout: 15_000,
    },
  );
}

/** Leen invites the person that Desktop signs in as. Returns the id of the invitation. */
async function inviteAda(site: AccountSite): Promise<void> {
  const leen = await createTestAccount(await site.service.d1(), {
    name: "Leen",
    email: "leen@example.com",
  });
  const post = async (path: string, body: unknown) => {
    const response = await site.service.fetch(path, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${leen.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    expect(response.ok).toBe(true);
    return response.json();
  };
  const { id } = (await post("/v1/workspaces", {
    name: "Payments",
    key: "PAY",
    color: "tile-1",
  })) as { id: string };
  await post(`/v1/workspaces/${id}/invitations`, {
    emails: [DEFAULT_GITHUB_USER.email],
    role: "member",
  });
}

test.describe("native NSH desktop Next through the three Places @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );

  let root: string | undefined;
  let site: AccountSite | undefined;
  let session: NativeDesktopSession | undefined;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;

  test.afterEach(async () => {
    await cleanUp(
      () => session?.close(),
      () => site?.dispose(),
      () => core?.stop(),
      () => (root ? rmSync(root, { recursive: true, force: true }) : undefined),
    );
    session = undefined;
    site = undefined;
    core = undefined;
    root = undefined;
  });

  test("Next goes through Workspaces, Bots and Terminals by the longest wait, and the counts recover", async () => {
    test.setTimeout(240_000);
    const sigoBin = sigoBinary();
    test.skip(!sigoBin || !hc, "Requires compiled sigo daemon and SIGO_TEST_HC.");

    root = mkdtempSync("/tmp/sigo-n1426-");
    chmodSync(root, 0o700);
    // A core that is started again listens at the same place.
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "next-places", coreSocket);
    const github = fakeGitHub({ ...DEFAULT_GITHUB_USER });
    site = await startAccountSite({ github });
    await inviteAda(site);
    session = await launchNativeDesktop(root, {
      coreSocket,
      serviceOrigin: site.service.origin.origin,
      daemon: true,
      env: {
        ...desktopLaunchEnvironment({ webOrigin: site.webOrigin, webData: "instance" }),
        SIGO_TEST_MODE: "1",
      },
    });
    const { client } = session;
    await expect
      .poll(
        async () => {
          try {
            return (await client.daemonStatus()).daemon?.pid ?? 0;
          } catch {
            return 0;
          }
        },
        { timeout: 25_000 },
      )
      .toBeGreaterThan(0);

    const counts = async () => (await readWaiting(client)).counts;
    const next = async () => {
      const item = ["Terminal", "Navigation", "Next that needs you  ⇧⌘J"];
      expect(await client.applicationMenuItem(item, true)).toBe(true);
    };
    const mainArea = async () => {
      const web = await client.webviewState();
      const { peek } = await client.layoutSnapshot();
      return {
        page: web.presentation.kind === "page" ? web.activeRoute : null,
        peek: peek.open ? peek.terminalId : null,
      };
    };

    // No page is open: what waits in Workspaces comes from the Service.
    await signInNativeDesktop(session, site.service, github);
    await expect
      .poll(counts, { timeout: 25_000 })
      .toEqual({ bots: 0, terminals: 0, workspaces: 1 });
    expect((await client.webviewState()).host.kind).not.toBe("ready");

    const state = join(root, "state");
    const bot = await withLocalDaemon(
      state,
      async ({ rpc }) =>
        (await createBot(rpc, { name: "Iris", preset: "blank", avatar: { seed: 5, tone: 5 } })).bot,
    );
    const failed = seedFailedTask(state, {
      botId: bot.id,
      title: "Approve the release",
      said: "The release needs a key that is not here.",
    });
    // The Task is written beside the Host daemon, so something it does itself has to tell its clients.
    await withLocalDaemon(state, ({ rpc }) =>
      updateBot(rpc, { botId: bot.id, action: "rename", name: "Iris" }),
    );
    await expect
      .poll(counts, { timeout: 25_000 })
      .toEqual({ bots: 1, terminals: 0, workspaces: 1 });
    startWaitingAgent(join(root, "core"), coreSocket);
    const everywhere = { bots: 1, terminals: 1, workspaces: 1 };
    await expect.poll(counts, { timeout: 25_000 }).toEqual(everywhere);

    // The longest wait first, whatever the Place.
    const { things } = await readWaiting(client);
    const invitation = things[0]!.key.split("/").at(-1);
    expect(things.map(({ since }) => since)).toEqual(
      things.map(({ since }) => since).toSorted((a, b) => a - b),
    );
    const steps = [
      { page: `/?request=${invitation}`, peek: null },
      { page: `/?bot=${bot.id}&env=${bot.environmentId}&task=${failed.id}`, peek: null },
      { page: null, peek: expect.any(String) },
    ];
    for (const step of [...steps, steps[0]]) {
      await next();
      await expect.poll(mainArea, { timeout: 25_000 }).toEqual(step);
    }
    // The page is open now and says the same, which is not counted twice.
    await expect
      .poll(async () => (await client.webviewState()).host.kind, { timeout: 25_000 })
      .toBe("ready");
    await client.windowScreenshot({ path: test.info().outputPath("workspace-request.png") });
    expect(await counts()).toEqual(everywhere);

    // Its core ends with the agent in it. What waits elsewhere stays, and a new agent counts again.
    await core.stop();
    await expect
      .poll(counts, { timeout: 45_000 })
      .toEqual({ bots: 1, terminals: 0, workspaces: 1 });
    core = await startCore(join(root, "core-2"), "next-places-2", coreSocket);
    startWaitingAgent(join(root, "core-2"), coreSocket);
    await expect.poll(counts, { timeout: 45_000 }).toEqual(everywhere);

    // Signed out, nothing waits in Workspaces. Bots and Terminals are of this computer.
    expect((await client.accountSignOut()).phase).toBe("signedOut");
    await expect
      .poll(counts, { timeout: 25_000 })
      .toEqual({ bots: 1, terminals: 1, workspaces: 0 });
    await signInNativeDesktop(session, site.service, github);
    await expect.poll(counts, { timeout: 25_000 }).toEqual(everywhere);

    // An answer in the page takes the count down at once, long before the Service is asked again.
    await expect(async () => {
      await next();
      expect((await mainArea()).page).toBe(`/?request=${invitation}`);
    }).toPass({ timeout: 25_000 });
    const decline = `(() => {
      const button = [...document.querySelectorAll('[role="dialog"] button')]
        .find((each) => each.textContent.trim() === "Decline");
      button?.click();
      return Boolean(button);
    })()`;
    await expect.poll(() => client.webviewEval(decline), { timeout: 25_000 }).toBe(true);
    await expect
      .poll(counts, { timeout: 10_000 })
      .toEqual({ bots: 1, terminals: 1, workspaces: 0 });
  });
});
