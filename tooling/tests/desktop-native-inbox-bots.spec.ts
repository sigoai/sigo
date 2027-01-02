import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { DEFAULT_GITHUB_USER, fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { acceptDelivery, createBot, updateBot } from "../../contexts/bots/src/client.ts";
import { desktopLaunchEnvironment } from "../dev/src/desktop-launch.ts";
import { startAccountSite, type AccountSite } from "./account-fixture.ts";
import { seedFailedTask, seedPresentedTask } from "./bot-store-seed.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { withLocalDaemon } from "./desktop-daemon-client.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { signInNativeDesktop } from "./desktop-native-sign-in.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

// What waits on Local Tasks in the sidebar and in Next (SIGO-1203), through a real click on the shell, the Next menu item, a
// real isolated core, and the Host daemon's own Bot store.

const hc = process.env.SIGO_TEST_HC;

/** An agent that asks a question and waits. */
const WAITING_AGENT = String.raw`
import time
print('\x1b]7501;state=blocked:kind=question\x1b\\', end='', flush=True)
time.sleep(600)
`;

const sidebarSchema = z.object({
  needsYouCount: z.number(),
  entries: z.array(
    z.object({
      group: z.string(),
      target: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("terminal"), terminalId: z.string() }),
        z.object({ kind: z.literal("localTask"), botId: z.string(), taskId: z.string() }),
      ]),
    }),
  ),
});

function sigoBinary(): string | undefined {
  try {
    const bin = compiledSigo();
    return existsSync(bin) ? bin : undefined;
  } catch {
    return undefined;
  }
}

test.describe("native NSH desktop Local Tasks @desktop-native", () => {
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

  test("a Task that waits opens its card, leaves when it is answered, and Next reaches Bots and agents", async () => {
    test.setTimeout(150_000);
    const sigoBin = sigoBinary();
    test.skip(!sigoBin || !hc, "Requires compiled sigo daemon and SIGO_TEST_HC.");

    root = mkdtempSync("/tmp/sigo-n1203-");
    chmodSync(root, 0o700);
    const coreRoot = join(root, "core");
    core = await startCore(coreRoot, "inbox-bots");
    const github = fakeGitHub({ ...DEFAULT_GITHUB_USER });
    site = await startAccountSite({ github });
    session = await launchNativeDesktop(root, {
      coreSocket: core.socketPath,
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
    await signInNativeDesktop(session, site.service, github);

    const click = (testId: string) =>
      expect
        .poll(() => client.call("test.window.clickElement", { testId }), { timeout: 25_000 })
        .toEqual({ clicked: true });
    const sidebar = async () => sidebarSchema.parse(await client.call("inbox.sidebar"));
    // The window runs this Command, so choose the real item once the window knows who waits.
    const next = async (waiting: number) => {
      const head = { testId: "sidebar-fold-group:needs" };
      await expect
        .poll(async () => JSON.stringify(await client.call("test.window.elementLabel", head)), {
          timeout: 25_000,
        })
        .toContain(String(waiting));
      const item = ["Terminal", "Navigation", "Next needing you  ⇧⌘J"];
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

    const state = join(root, "state");
    const bot = await withLocalDaemon(
      state,
      async ({ rpc }) =>
        (await createBot(rpc, { name: "Iris", preset: "blank", avatar: { seed: 5, tone: 5 } })).bot,
    );
    const review = seedPresentedTask(state, {
      botId: bot.id,
      title: "Weekly report",
      summary: "The report is written",
    });
    // The Tasks are written beside the Host daemon, so something it does itself has to tell its clients.
    const tellClients = () =>
      withLocalDaemon(state, ({ rpc }) =>
        updateBot(rpc, { botId: bot.id, action: "rename", name: "Iris" }),
      );
    await tellClients();
    const cardOf = (task: string) => ({
      page: `/computers/${bot.environmentId}/bots/${bot.id}/tasks/${task}`,
      peek: null,
    });
    const groups = async () => (await sidebar()).entries.map(({ group }) => group);

    // The row of a result opens its card, never a peek.
    await expect.poll(groups, { timeout: 25_000 }).toEqual(["Needs you"]);
    await click(`sidebar-row-agent:localTask:${bot.environmentId}:${bot.id}:${review.id}`);
    await expect.poll(mainArea, { timeout: 25_000 }).toEqual(cardOf(review.id));

    // Answered anywhere, it leaves the list.
    await withLocalDaemon(state, ({ rpc }) =>
      acceptDelivery(rpc, { taskId: review.id, revision: 1, operationId: randomUUID() }),
    );
    await expect.poll(groups, { timeout: 25_000 }).toEqual([]);

    // The sidebar row of the Bot opens its conversation.
    await client.webviewHide();
    await expect.poll(mainArea).toEqual({ page: null, peek: null });
    await click(`sidebar-row-bot:${bot.id}`);
    await expect
      .poll(mainArea, { timeout: 25_000 })
      .toEqual({ page: `/computers/${bot.environmentId}/bots/${bot.id}`, peek: null });

    // Only the Bot waits: Next opens the card.
    await client.webviewHide();
    await expect.poll(mainArea).toEqual({ page: null, peek: null });
    const failed = seedFailedTask(state, {
      botId: bot.id,
      title: "Approve the release",
      said: "The release needs a key that is not here.",
    });
    await tellClients();
    const failure = cardOf(failed.id);
    await expect.poll(async () => (await sidebar()).needsYouCount, { timeout: 25_000 }).toBe(1);
    await next(1);
    await expect.poll(mainArea, { timeout: 25_000 }).toEqual(failure);

    // An agent waits too: Next moves from the Bot to the agent, then back to the Bot.
    execFileSync(
      hc!,
      [
        "run",
        "--bg",
        "--no-parent",
        "--no-notify",
        "--name",
        "ask",
        "python3",
        "-c",
        WAITING_AGENT,
      ],
      {
        cwd: coreRoot,
        env: {
          PATH: process.env.PATH,
          HOME: coreRoot,
          HC_SESSION: "core",
          HC_SOCKET: core.socketPath,
          XDG_RUNTIME_DIR: coreRoot,
          XDG_CONFIG_HOME: coreRoot,
          XDG_STATE_HOME: coreRoot,
          XDG_DATA_HOME: coreRoot,
          XDG_CACHE_HOME: coreRoot,
        },
        timeout: 15_000,
      },
    );
    await expect.poll(async () => (await sidebar()).needsYouCount, { timeout: 25_000 }).toBe(2);
    const agent = (await sidebar()).entries
      .map(({ target }) => target)
      .find((target) => target.kind === "terminal");
    await next(2);
    await expect
      .poll(mainArea, { timeout: 25_000 })
      .toEqual({ page: null, peek: agent?.terminalId });
    await next(2);
    await expect.poll(mainArea, { timeout: 25_000 }).toEqual(failure);
  });
});
