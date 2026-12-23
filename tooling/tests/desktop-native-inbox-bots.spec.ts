import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { DEFAULT_GITHUB_USER, fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { createBot, createBotTask, updateBotTask } from "../../contexts/bots/src/client.ts";
import { desktopLaunchEnvironment } from "../dev/src/desktop-launch.ts";
import { startAccountSite, type AccountSite } from "./account-fixture.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { withLocalDaemon } from "./desktop-daemon-client.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { signInNativeDesktop } from "./desktop-native-sign-in.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

// Bot tasks on Home and in Next (SIGO-1203), through a real click on the shell, the Next menu item, a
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
        z.object({ kind: z.literal("botTask"), botId: z.string(), taskId: z.string() }),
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

test.describe("native NSH desktop Bot tasks @desktop-native", () => {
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

  test("opening a Bot task shows its Bot and clears it from Done, and Next reaches Bots and agents", async () => {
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
      env: {
        SIGO_HOST_DAEMON_BIN: sigoBin,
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
      const home = { testId: "sidebar-row-home" };
      await expect
        .poll(async () => JSON.stringify(await client.call("test.window.elementLabel", home)), {
          timeout: 25_000,
        })
        .toContain(`${waiting} waiting`);
      const item = ["Terminal", "Navigation", "Next needing you  ⇧⌘J"];
      expect(await client.applicationMenuItem(item, true)).toBe(true);
    };
    const mainArea = async () => {
      const web = await client.webviewState();
      const { peek } = await client.layoutSnapshot();
      return {
        page: web.presentation.kind === "page" ? web.activeRoute : null,
        home: web.presentation.kind === "home",
        peek: peek.open ? peek.terminalId : null,
      };
    };

    const { bot, waiting } = await withLocalDaemon(join(root, "state"), async ({ rpc }) => {
      const { bot } = await createBot(rpc, {
        name: "Iris",
        preset: "blank",
        avatar: { seed: 5, tone: 5 },
      });
      const add = async (title: string, status: "done" | "in_progress") => {
        const { task } = await createBotTask(rpc, { botId: bot.id, title, startSession: false });
        await updateBotTask(rpc, {
          botId: bot.id,
          taskId: task.id,
          action: "set_status",
          status,
        });
        return task;
      };
      await add("Weekly report", "done");
      return {
        bot,
        waiting: await add("Approve the release", "in_progress"),
      };
    });
    const botPage = { page: `/?bot=${bot.id}&env=${bot.environmentId}`, home: false, peek: null };

    // Opening the finished task shows its Bot, never a peek, and the row leaves Done.
    await expect
      .poll(async () => (await sidebar()).entries.map(({ group }) => group), { timeout: 25_000 })
      .toEqual(["Done", "In progress"]);
    await click("sidebar-row-home");
    // Home shows the one result as its card.
    await click("home-open");
    await expect.poll(mainArea, { timeout: 25_000 }).toEqual(botPage);
    await expect
      .poll(async () => (await sidebar()).entries.map(({ group }) => group), { timeout: 25_000 })
      .toEqual(["In progress"]);

    // The sidebar row of the Bot does the same for a result that finished meanwhile.
    await click("sidebar-row-home");
    await expect.poll(mainArea).toEqual({ page: null, home: true, peek: null });
    await withLocalDaemon(join(root, "state"), async ({ rpc }) => {
      const { task } = await createBotTask(rpc, {
        botId: bot.id,
        title: "Monthly report",
        startSession: false,
      });
      await updateBotTask(rpc, {
        botId: bot.id,
        taskId: task.id,
        action: "set_status",
        status: "done",
      });
    });
    await expect
      .poll(async () => (await sidebar()).entries.map(({ group }) => group), { timeout: 25_000 })
      .toEqual(["Done", "In progress"]);
    await click(`sidebar-row-bot:${bot.id}`);
    await expect.poll(mainArea, { timeout: 25_000 }).toEqual(botPage);
    await expect
      .poll(async () => (await sidebar()).entries.map(({ group }) => group), { timeout: 25_000 })
      .toEqual(["In progress"]);

    // Only the Bot waits: Next opens it.
    await click("sidebar-row-home");
    await expect.poll(mainArea).toEqual({ page: null, home: true, peek: null });
    await withLocalDaemon(join(root, "state"), ({ rpc }) =>
      updateBotTask(rpc, {
        botId: bot.id,
        taskId: waiting.id,
        action: "set_status",
        status: "needs_you",
      }),
    );
    await expect.poll(async () => (await sidebar()).needsYouCount, { timeout: 25_000 }).toBe(1);
    await next(1);
    await expect.poll(mainArea, { timeout: 25_000 }).toEqual(botPage);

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
      .toEqual({ page: null, home: false, peek: agent?.terminalId });
    await next(2);
    await expect.poll(mainArea, { timeout: 25_000 }).toEqual(botPage);
  });
});
