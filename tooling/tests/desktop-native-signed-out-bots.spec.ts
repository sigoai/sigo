import { chmodSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { DEFAULT_GITHUB_USER, fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { listBots, updateBot } from "../../contexts/bots/src/client.ts";
import { encodeOpenHeader } from "../../packages/daemon-protocol/src/index.ts";
import {
  decodeNativeToWebBase64,
  encodeWebToNativeBase64,
} from "../../packages/desktop-bridge/src/index.ts";
import { desktopLaunchEnvironment } from "../dev/src/desktop-launch.ts";
import { startAccountSite, type AccountSite } from "./account-fixture.ts";
import { seedFailedTask, seedPresentedTask } from "./bot-store-seed.ts";
import { startScriptedApiModel } from "./bot-streaming-fixture.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { withLocalDaemon } from "./desktop-daemon-client.ts";
import {
  launchNativeDesktop,
  type NativeDesktopClient,
  type NativeDesktopSession,
} from "./desktop-native-fixture.ts";
import { signInNativeDesktop } from "./desktop-native-sign-in.ts";
import { clickView, expectViewVisible, openPlace } from "./desktop-native-ui.ts";
import { countWaiting, openNext } from "./desktop-native-waiting.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";
import { localOwnerFetch } from "./local-environment.ts";

// The Bots of this computer without an account (decision 0227): made, used and deleted while signed out, and the
// same ones after signing in and out. Nobody but the person starts a sign-in.

/** What a person sees of the Web page in front, and does in it. */
function pageOf(client: NativeDesktopClient) {
  const run = (body: string) =>
    client.webviewEval(`(() => {
      const front = document.querySelector('[data-slot="desktop-web-tab"][data-active="true"]');
      const roots = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]'), front].filter(Boolean);
      const all = (selector) => roots.flatMap((root) => [...root.querySelectorAll(selector)]);
      const nameOf = (element) => {
        const copy = element.cloneNode(true);
        for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
        return (element.getAttribute("aria-label") ?? copy.textContent).trim();
      };
      ${body}
    })()`);
  const eventually = (what: string, body: string) =>
    expect.poll(() => run(body), { message: what, timeout: 25_000 }).toBe(true);
  return {
    run,
    text: async () => String(await run(`return roots.map((root) => root.innerText).join("\\n");`)),
    press: (name: string, within = "") =>
      eventually(
        `press ${name}`,
        `const region = ${JSON.stringify(within)};
         const inRegion = (each) => !region || all("section, [role='region']").some((card) =>
           card.contains(each) && (card.getAttribute("aria-label") ?? "").startsWith(region));
         const button = all("button").find((each) =>
           nameOf(each) === ${JSON.stringify(name)} && !each.disabled && inRegion(each));
         button?.click();
         return Boolean(button);`,
      ),
    /** The label around the message also holds a copy of what is typed. */
    fill: (name: string, value: string) =>
      eventually(
        `fill ${name}`,
        `const field = all("input, textarea").find((each) =>
           (each.getAttribute("aria-label") ?? each.labels?.[0]?.textContent ?? "").trim().startsWith(${JSON.stringify(name)}));
         if (!field || field.disabled) return false;
         field.focus();
         Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value").set.call(field, ${JSON.stringify(value)});
         field.dispatchEvent(new Event("input", { bubbles: true }));
         return true;`,
      ),
    replies: async () =>
      z
        .array(z.string())
        .parse(
          await run(
            `return all('[data-slot="bot-assistant-message"]').map((each) => each.innerText.trim());`,
          ),
        ),
    alerts: async () =>
      z
        .array(z.string())
        .parse(
          await client.webviewEval(
            `[...document.querySelectorAll('[role="alert"], [data-sonner-toast]')].map((each) => each.innerText)`,
          ),
        ),
  };
}

const visibleIds = async (client: NativeDesktopClient) =>
  z
    .array(z.string())
    .parse(
      Object.values((await client.call("test.ui.visibleIds", {})) as Record<string, unknown>)[0],
    );

/** How native refuses a stream that the page opens itself. */
async function refusal(
  client: NativeDesktopClient,
  streamId: number,
  method: string,
  environmentId: string,
) {
  const open = encodeWebToNativeBase64({
    requestId: "",
    payload: {
      case: "carrierOpenStream",
      value: {
        streamId,
        environmentId,
        priority: 0,
        compressible: false,
        openHeader: encodeOpenHeader({ method, deadlineMs: 5_000, traceId: `refused-${streamId}` }),
      },
    },
  });
  const frames = z.array(z.string()).parse(
    await client.webviewEval(`new Promise((resolve) => {
      const frames = [];
      const off = window.sigoDesktopBridge.subscribe((bytes) => frames.push(btoa(String.fromCharCode(...bytes))));
      setTimeout(() => { off(); resolve(frames); }, 2000);
      window.sigoDesktopBridge.send(Uint8Array.from(atob(${JSON.stringify(open)}), (each) => each.charCodeAt(0)));
    })`),
  );
  for (const frame of frames) {
    const { payload } = decodeNativeToWebBase64(frame);
    if (payload.case === "carrierStreamReset" && payload.value.streamId === streamId)
      return payload.value.domainCode;
  }
  return undefined;
}

test.describe("native Desktop Bots without an account @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Requires Apple Silicon macOS.",
  );

  let root: string | undefined;
  let site: AccountSite | undefined;
  let session: NativeDesktopSession | undefined;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let model: Awaited<ReturnType<typeof startScriptedApiModel>> | undefined;

  test.afterEach(async () => {
    await cleanUp(
      () => session?.close(),
      () => site?.dispose(),
      () => model?.dispose(),
      () => core?.stop(),
      () => (root ? rmSync(root, { recursive: true, force: true }) : undefined),
    );
    session = undefined;
    site = undefined;
    model = undefined;
    core = undefined;
    root = undefined;
  });

  test("a Bot is made, answers and is deleted while signed out, and stays through signing in and out", async () => {
    test.setTimeout(240_000);
    test.skip(
      !process.env.SIGO_TEST_HC || !existsSync(compiledSigo()),
      "Requires the compiled sigo daemon and SIGO_TEST_HC.",
    );

    root = mkdtempSync("/tmp/sigo-n1423-");
    chmodSync(root, 0o700);
    const state = join(root, "state");
    core = await startCore(join(root, "core"), "signed-out-bots");
    model = await startScriptedApiModel();
    const scripted = model;
    const github = fakeGitHub({ ...DEFAULT_GITHUB_USER });
    site = await startAccountSite({ github });
    const options = {
      coreSocket: core.socketPath,
      serviceOrigin: site.service.origin.origin,
      daemon: true,
      firstUse: true,
      env: {
        ...desktopLaunchEnvironment({ webOrigin: site.webOrigin, webData: "instance" }),
        ...model.env,
      },
    };
    session = await launchNativeDesktop(root, options);
    const { client } = session;
    const page = pageOf(client);
    const route = async () => (await client.webviewState()).activeRoute;
    const waiting = () => countWaiting(client);
    const bots = () => withLocalDaemon(state, async ({ rpc }) => (await listBots(rpc)).bots);
    const picture = (name: string) =>
      client.windowScreenshot({ path: test.info().outputPath(`${name}.png`) });
    const ready = () =>
      expect
        .poll(async () => (await client.webviewState()).host.kind, { timeout: 25_000 })
        .toBe("ready");
    /** Makes a Bot in New Bot, which opens its conversation. */
    const make = async (name: string) => {
      await clickView(client, "sidebar-group-add-bots");
      await ready();
      await page.fill("Name", name);
      await page.press("Create Bot");
      await expect
        .poll(async () => (await bots()).some((bot) => bot.name === name), { timeout: 25_000 })
        .toBe(true);
      const bot = (await bots()).find((each) => each.name === name)!;
      await expect.poll(route, { timeout: 25_000 }).toContain(`bot=${bot.id}`);
      await expectViewVisible(client, `sidebar-row-bot:${bot.id}`);
      return bot;
    };
    const talk = async (says: string, answer: string) => {
      await page.fill("Message Iris", says);
      await page.press("Send");
      // The reply before this one is still known, and it has ended.
      await expect
        .poll(() => scripted.connected() && !scripted.disconnected(), { timeout: 25_000 })
        .toBe(true);
      scripted.send(answer);
      scripted.finish();
      await expect
        .poll(async () => (await page.replies()).at(-1), { timeout: 25_000 })
        .toBe(answer);
    };

    expect((await client.accountSnapshot()).phase).toBe("signedOut");
    await client.clearExternalUrls();

    // The first use opens on Bots, which is the page that makes the first one.
    await expectViewVisible(client, "sidebar-list-bots");
    await ready();
    await expect.poll(route, { timeout: 25_000 }).toContain("bot=first");
    const iris = await make("Iris");
    await scripted.connect(await localOwnerFetch(state, join(state, "daemon.sock")), iris.id);

    await test.step("it answers", async () => {
      await talk("Are you there?", "I am here without an account.");
      expect(await page.alerts()).toEqual([]);
      await picture("signed-out-reply");
    });

    const review = seedPresentedTask(state, {
      botId: iris.id,
      title: "Weekly report",
      summary: "The report is written",
    });
    const failed = seedFailedTask(state, {
      botId: iris.id,
      title: "Approve the release",
      said: "The release needs a key that is not here.",
    });
    // The Tasks are written beside the Host daemon, so something it does itself has to tell its clients.
    await withLocalDaemon(state, ({ rpc }) =>
      updateBot(rpc, { botId: iris.id, action: "rename", name: "Iris" }),
    );

    await test.step("a Review and a question are listed and answered", async () => {
      await expect.poll(waiting, { timeout: 25_000 }).toBe(2);
      /** Both may have waited equally long, so Next goes on until it is there. */
      const open = (task: { readonly id: string }, count: number) =>
        expect(async () => {
          await openNext(client, count);
          await expect.poll(route, { timeout: 5_000 }).toContain(task.id);
        }).toPass({ timeout: 45_000 });
      await open(review, 2);
      await page.press("Accept", "Review: Weekly report");
      await expect.poll(waiting, { timeout: 25_000 }).toBe(1);
      await open(failed, 1);
      await page.press("Cancel Task\u2026", "Question, failed");
      await page.press("Cancel Task", "Question, failed");
      await expect.poll(waiting, { timeout: 25_000 }).toBe(0);
    });

    await test.step("its settings change, and nothing leads to the cloud", async () => {
      await page.press("Settings");
      await page.press("Pause");
      const status = async () => (await bots()).find(({ id }) => id === iris.id)?.status;
      await expect.poll(status).toBe("paused");
      await page.press("Resume");
      await expect.poll(status).toBe("active");
      expect(await page.text()).not.toMatch(/cloud|upgrade/i);
      await picture("signed-out-settings");
    });

    await test.step("another one is deleted", async () => {
      const nova = await make("Nova");
      await page.press("Settings");
      await page.press("Delete\u2026");
      await page.press("Delete");
      await expect
        .poll(async () => (await bots()).map(({ id }) => id), { timeout: 25_000 })
        .toEqual([iris.id]);
      await expect
        .poll(() => visibleIds(client), { timeout: 25_000 })
        .not.toContain(`sidebar-row-bot:${nova.id}`);
    });

    await test.step("the page reaches no other computer and no owner action", async () => {
      await clickView(client, `sidebar-row-bot:${iris.id}`);
      await expect.poll(route).toContain(iris.id);
      const list = "/sigo.bots.v1.BotsService/ListBots";
      expect(await refusal(client, 900, list, "env_somewhere_else")).toBe("unavailable");
      const approve = "/sigo.access.v1.OwnerAccessService/ApproveOwnerDevice";
      expect(await refusal(client, 901, approve, iris.environmentId)).toBe(
        "carrier_service_denied",
      );
      const input = "/sigo.terminals.v1.TerminalService/SendInput";
      expect(await refusal(client, 902, input, iris.environmentId)).toBe("carrier_service_denied");
    });

    // Nothing above opened the browser to sign in.
    expect(await client.externalUrls()).toEqual([]);

    const draft = () =>
      page.run(`return all("textarea").find((each) =>
        each.labels?.[0]?.textContent.trim().startsWith("Message Iris"))?.value;`);
    const opens = async (replies: readonly string[]) => {
      await openPlace(client, "bots");
      await clickView(client, `sidebar-row-bot:${iris.id}`);
      await ready();
      // The first words are its greeting.
      await expect
        .poll(async () => (await page.replies()).slice(1), { timeout: 25_000 })
        .toEqual(replies);
      await page.press("Tasks");
      await expect.poll(page.text, { timeout: 25_000 }).toContain("Weekly report");
    };

    await test.step("signing in keeps the Bot, its conversation, its Tasks and what is not sent yet", async () => {
      await clickView(client, `sidebar-row-bot:${iris.id}`);
      await page.fill("Message Iris", "Not sent yet");
      await expect.poll(draft).toBe("Not sent yet");
      await signInNativeDesktop(session!, site!.service, github);
      await opens(["I am here without an account."]);
      await expect.poll(draft, { timeout: 25_000 }).toBe("Not sent yet");
      await talk("And now?", "Still here, signed in.");
      await picture("signed-in");
    });

    await test.step("signing out does too, and it goes on", async () => {
      expect((await client.accountSignOut()).phase).toBe("signedOut");
      await client.clearExternalUrls();
      await opens(["I am here without an account.", "Still here, signed in."]);
      await talk("And without?", "Here again.");
      expect(await page.alerts()).toEqual([]);
      expect(await client.externalUrls()).toEqual([]);
      await picture("signed-out-again");
    });

    await test.step("a new start opens the Bot that was open, still without an account", async () => {
      await clickView(client, `sidebar-row-bot:${iris.id}`);
      await session!.close();
      session = await launchNativeDesktop(root!, options);
      const again = session.client;
      await expect
        .poll(async () => (await again.webviewState()).activeRoute, { timeout: 25_000 })
        .toBe(`/?bot=${iris.id}&env=${iris.environmentId}`);
      expect((await again.accountSnapshot()).phase).toBe("signedOut");
      expect(await again.externalUrls()).toEqual([]);
    });
  });
});
