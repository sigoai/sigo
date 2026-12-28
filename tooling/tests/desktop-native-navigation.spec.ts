import { chmodSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { DEFAULT_GITHUB_USER, fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { signInOnWeb } from "../../apps/server/test/web-sign-in.ts";
import {
  cancelLocalTask,
  createBot,
  deleteBot,
  updateBot,
} from "../../contexts/bots/src/client.ts";
import { desktopLaunchEnvironment } from "../dev/src/desktop-launch.ts";
import { startAccountSite, type AccountSite } from "./account-fixture.ts";
import { seedFailedTask } from "./bot-store-seed.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { withLocalDaemon } from "./desktop-daemon-client.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { signInNativeDesktop } from "./desktop-native-sign-in.ts";
import { clickView, expectViewVisible, openPlace } from "./desktop-native-ui.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

// The navigation at the left edge and its three native lists, beside the pages of the Web surface
// (decision 0227), with a real isolated core, the Host daemon and a real Service.

test.describe("native Desktop navigation @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Requires Apple Silicon macOS.",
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

  test("the Places lead back to their pages, and the native lists and the page stay together", async () => {
    test.setTimeout(240_000);
    test.skip(
      !process.env.SIGO_TEST_HC || !existsSync(compiledSigo()),
      "Requires the compiled sigo daemon and SIGO_TEST_HC.",
    );
    root = mkdtempSync("/tmp/sigo-n1428-");
    chmodSync(root, 0o700);
    core = await startCore(join(root, "core"), "navigation");
    const github = fakeGitHub({ ...DEFAULT_GITHUB_USER });
    site = await startAccountSite({ github, bindings: { SIGO_EXPLAINERS_ENABLED: "true" } });
    const bearer = await signInOnWeb(site.service, github);
    const makeWorkspace = async (name: string, key: string) => {
      const response = await site!.service.fetch("/v1/workspaces", {
        method: "POST",
        headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
        body: JSON.stringify({ name, key, color: "tile-1" }),
      });
      expect(response.status).toBe(201);
      return z.object({ id: z.string() }).parse(await response.json()).id;
    };
    const payments = await makeWorkspace("Payments", "PAY");
    const crit = await makeWorkspace("Design Crit", "CRIT");

    const launch = () =>
      launchNativeDesktop(root!, {
        coreSocket: core!.socketPath,
        serviceOrigin: site!.service.origin.origin,
        daemon: true,
        env: desktopLaunchEnvironment({ webOrigin: site!.webOrigin, webData: "instance" }),
      });
    session = await launch();
    const state = join(root, "state");
    await signInNativeDesktop(session, site.service, github);
    const bots = await withLocalDaemon(state, async ({ rpc }) => {
      const make = async (name: string, seed: number) =>
        (await createBot(rpc, { name, preset: "blank", avatar: { seed, tone: 5 } })).bot;
      return { iris: await make("Iris", 5), nova: await make("Nova", 7) };
    });

    const client = () => session!.client;
    const visible = async () => {
      const found = (await client().call("test.ui.visibleIds", {})) as Record<string, unknown>;
      return z.array(z.string()).parse(Object.values(found)[0]);
    };
    const label = async (testId: string) =>
      z
        .object({ label: z.string().nullish() })
        .parse(await client().call("test.window.elementLabel", { testId })).label;
    /** Whether the row is drawn, and read to screen readers, as the page in front. */
    const selected = async (testId: string) =>
      z
        .object({ selected: z.boolean().nullable() })
        .parse(await client().call("test.window.elementLabel", { testId })).selected;
    const front = async () => {
      const { presentation, activeRoute } = await client().webviewState();
      return presentation.kind === "page" ? activeRoute : null;
    };
    const lists = async () => (await visible()).filter((id) => id.startsWith("sidebar-list-"));
    /** The page that the Web surface itself draws. */
    const drawn = () =>
      client()
        .webviewEval(
          `document.querySelector('[data-slot="desktop-web-tab"][data-active="true"]')?.closest("[data-tab-id]")?.dataset.route`,
        )
        .catch(() => undefined);
    const picture = (name: string) =>
      client().windowScreenshot({ path: test.info().outputPath(`${name}.png`) });
    const botRoute = (bot: typeof bots.iris) => `/?bot=${bot.id}&env=${bot.environmentId}`;
    const pageRow = (workspace: string, page: string) =>
      `sidebar-row-workspace:${workspace}:${page}`;

    await test.step("an icon shows the list of its Place and the page it was left on", async () => {
      expect(await lists()).toEqual(["sidebar-list-terminals"]);
      expect(await front()).toBe(null);
      await openPlace(client(), "bots");
      await clickView(client(), `sidebar-row-bot:${bots.nova.id}`);
      await expect.poll(front, { timeout: 25_000 }).toBe(botRoute(bots.nova));
      await openPlace(client(), "workspaces");
      await clickView(client(), `sidebar-row-workspace:${crit}`);
      await clickView(client(), pageRow(crit, "Documents"));
      const documents = `/?workspaces=${crit}&tab=documents`;
      await expect.poll(front, { timeout: 25_000 }).toBe(documents);
      await picture("workspaces");

      await openPlace(client(), "bots");
      await expect.poll(front).toBe(botRoute(bots.nova));
      await picture("bots");
      await openPlace(client(), "terminals");
      await expect.poll(front).toBe(null);
      expect(await lists()).toEqual(["sidebar-list-terminals"]);
      await openPlace(client(), "workspaces");
      await expect.poll(front).toBe(documents);
    });

    await test.step("a step inside the page moves the native list", async () => {
      expect(await selected(pageRow(crit, "Documents"))).toBe(true);
      // While the list is folded, the name of the page opens the others.
      await client().toggleSidebar();
      const clickInPage = async (found: string) => {
        const place = z.object({ x: z.number(), y: z.number() }).nullish().catch(undefined);
        const at = async () =>
          place.parse(
            await client().webviewEval(`(() => {
              const element = ${found};
              if (!element) return null;
              const { x, y, width, height } = element.getBoundingClientRect();
              return { x: x + width / 2, y: y + height / 2 };
            })()`),
          );
        await expect.poll(at, { timeout: 25_000 }).toBeTruthy();
        expect(await client().call("test.window.clickWebPage", { ...(await at()) })).toEqual({
          clicked: true,
        });
      };
      const active = `document.querySelector('[data-slot="desktop-web-tab"][data-active="true"]')`;
      await clickInPage(
        `${active}?.querySelector('[aria-label="Documents, other pages of Design Crit"]')`,
      );
      const choices = `[...document.querySelectorAll('[role="menuitemradio"]')]`;
      await expect
        .poll(() => client().webviewEval(`${choices}.map((each) => each.textContent.trim())`))
        .toEqual(["Tasks", "Projects", "Documents", "Explainers"]);
      await picture("page-menu");
      await clickInPage(`${choices}.find((each) => each.textContent.trim() === "Projects")`);
      await expect.poll(front).toBe(`/?workspaces=${crit}&tab=projects`);
      await picture("folded");
      await client().toggleSidebar();
      await expectViewVisible(client(), pageRow(crit, "Projects"));
      await expect.poll(() => selected(pageRow(crit, "Projects"))).toBe(true);
      expect(await selected(pageRow(crit, "Documents"))).toBe(false);
      await expect
        .poll(() => client().webviewEval(`${active}?.querySelector("h1")?.textContent`))
        .toBe("Projects");
      // Another Workspace opened by the page opens in the list, with its pages under it.
      await client().webviewOpenTab({
        tabId: "workspaces",
        route: `/?workspaces=${payments}`,
        title: "Payments",
      });
      await expectViewVisible(client(), pageRow(payments, "Tasks"));
      expect(await visible()).not.toContain(pageRow(crit, "Projects"));
      await expectViewVisible(client(), "sidebar-row-my-explainers");
    });

    await test.step("of several fast clicks the last one stays", async () => {
      const click = async (testId: string) =>
        expect(await client().call("test.window.clickElement", { testId }), testId).toEqual({
          clicked: true,
        });
      for (const page of ["Documents", "Projects", "Explainers", "Tasks", "Documents"]) {
        await click(pageRow(payments, page));
      }
      await openPlace(client(), "bots");
      await click(`sidebar-row-bot:${bots.iris.id}`);
      await click(`sidebar-row-bot:${bots.nova.id}`);
      await click(`sidebar-row-bot:${bots.iris.id}`);
      const iris = botRoute(bots.iris);
      await expect.poll(front).toBe(iris);
      await expect.poll(drawn, { timeout: 25_000 }).toBe(iris);
      // A late report of an earlier page would bring that page back.
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      expect(await front()).toBe(iris);
      expect(await drawn()).toBe(iris);
      expect(await lists()).toEqual(["sidebar-list-bots"]);
      await openPlace(client(), "workspaces");
      await expect.poll(front).toBe(`/?workspaces=${payments}&tab=documents`);
    });

    await test.step("the number of a Place follows what waits there", async () => {
      expect(await label("navigation-bots")).toBe("Bots");
      const failed = seedFailedTask(state, {
        botId: bots.iris.id,
        title: "Approve the release",
        said: "The release needs a key that is not here.",
      });
      // The Task is written beside the Host daemon, so something it does itself has to tell its clients.
      await withLocalDaemon(state, ({ rpc }) =>
        updateBot(rpc, { botId: bots.iris.id, action: "rename", name: "Iris" }),
      );
      await expect
        .poll(() => label("navigation-bots"), { timeout: 25_000 })
        .toBe("Bots, 1 needs you");
      await expectViewVisible(client(), "navigation-bots-count");
      // The list beside it can be hidden, and the number stays.
      const beside = Number(await client().webviewEval("innerWidth"));
      await client().toggleSidebar();
      await expect
        .poll(() => client().webviewEval("innerWidth").then(Number))
        .toBeGreaterThan(beside);
      await expectViewVisible(client(), "navigation-bots-count");
      await picture("count-without-list");
      await client().toggleSidebar();

      // A Task outlives its Bot: it goes to the person, and the number still leads to a row.
      await withLocalDaemon(state, ({ rpc }) => deleteBot(rpc, bots.iris.id));
      await openPlace(client(), "bots");
      await expectViewVisible(client(), `sidebar-row-task:${failed.id}`);
      expect(await visible()).not.toContain(`sidebar-row-bot:${bots.iris.id}`);
      expect(await label("navigation-bots")).toBe("Bots, 1 needs you");
      await withLocalDaemon(state, ({ rpc }) =>
        cancelLocalTask(rpc, { taskId: failed.id, operationId: crypto.randomUUID() }),
      );
      await expect.poll(() => label("navigation-bots"), { timeout: 25_000 }).toBe("Bots");
      expect(await visible()).not.toContain("navigation-bots-count");
    });

    await test.step("a new start opens where the app was left, and still knows the other pages", async () => {
      const restart = async () => {
        await session!.close();
        session = await launch();
        await expect
          .poll(async () => (await client().accountSnapshot()).phase, { timeout: 25_000 })
          .toBe("signedIn");
      };
      await openPlace(client(), "bots");
      await clickView(client(), `sidebar-row-bot:${bots.nova.id}`);
      await expect.poll(front).toBe(botRoute(bots.nova));
      await restart();
      await expect.poll(front, { timeout: 25_000 }).toBe(botRoute(bots.nova));
      await expect.poll(drawn, { timeout: 25_000 }).toBe(botRoute(bots.nova));
      expect(await lists()).toEqual(["sidebar-list-bots"]);

      await openPlace(client(), "workspaces");
      const documents = `/?workspaces=${payments}&tab=documents`;
      await expect.poll(front, { timeout: 25_000 }).toBe(documents);
      await restart();
      await expect.poll(front, { timeout: 25_000 }).toBe(documents);

      await openPlace(client(), "terminals");
      await expect.poll(front).toBe(null);
      await restart();
      await expectViewVisible(client(), "sidebar-list-terminals");
      // Nothing comes to the front later either.
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      expect(await front()).toBe(null);
      await openPlace(client(), "bots");
      await expect.poll(front, { timeout: 25_000 }).toBe(botRoute(bots.nova));
    });

    await test.step("a page that is gone leads to Bots, and nobody is told about an error", async () => {
      await openPlace(client(), "workspaces");
      await expect.poll(front, { timeout: 25_000 }).toBe(`/?workspaces=${payments}&tab=documents`);
      await session!.close();
      const deleted = await site!.service.fetch(`/v1/workspaces/${payments}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
        body: JSON.stringify({ version: 1 }),
      });
      expect(deleted.ok).toBe(true);
      session = await launch();
      await expect.poll(front, { timeout: 40_000 }).toBe(botRoute(bots.nova));
      const alerts = await client().webviewEval(
        `[...document.querySelectorAll('[role="alert"], [data-sonner-toast]')].map((each) => each.innerText)`,
      );
      expect(alerts).toEqual([]);
      const { openTabs } = await client().webviewState();
      expect(openTabs.map(({ route }) => route)).not.toContain(
        `/?workspaces=${payments}&tab=documents`,
      );
    });
  });
});
