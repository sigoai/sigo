import { chmodSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { DEFAULT_GITHUB_USER, fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { createBot, submitDeliveryProof } from "../../contexts/bots/src/client.ts";
import { desktopLaunchEnvironment } from "../dev/src/desktop-launch.ts";
import { startAccountSite, type AccountSite } from "./account-fixture.ts";
import { seedEarlierTask } from "./bot-store-seed.ts";
import { cleanUp } from "./core-fixture.ts";
import { withLocalDaemon } from "./desktop-daemon-client.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { signInNativeDesktop } from "./desktop-native-sign-in.ts";
import { clickView } from "./desktop-native-ui.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

// SIGO-1215: `Open preview` on a Bot's delivery opens the site in a window of its own. The click is
// a real mouse click in the Web surface, and the link comes from the real Host daemon.

const previewsSchema = z.object({
  windows: z.array(
    z.object({ id: z.string(), focusRequest: z.number(), title: z.string(), state: z.string() }),
  ),
});

const pointSchema = z.object({ x: z.number(), y: z.number() }).nullable();

/** The site of a Bot. It records what was asked for. */
async function startSite(port = 0) {
  const paths: string[] = [];
  const server: Server = createServer((request, response) => {
    paths.push(request.url ?? "");
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end("<!doctype html><title>Pay</title><h1>Checkout</h1>");
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The site has no port");
  const stop = () =>
    new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  return { paths, port: address.port, stop };
}

test.describe("native Desktop Live Preview @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Requires Apple Silicon macOS.",
  );

  let root: string | undefined;
  let site: AccountSite | undefined;
  let session: NativeDesktopSession | undefined;
  let upstream: Awaited<ReturnType<typeof startSite>> | undefined;

  test.afterEach(async () => {
    await cleanUp(
      () => session?.close(),
      () => site?.dispose(),
      () => upstream?.stop(),
      () => (root ? rmSync(root, { recursive: true, force: true }) : undefined),
    );
    session = undefined;
    site = undefined;
    upstream = undefined;
    root = undefined;
  });

  test("Open preview opens one window of its own, keeps its link to itself, and comes back when the site does", async () => {
    test.setTimeout(150_000);
    const sigoBin = compiledSigo();
    test.skip(!existsSync(sigoBin), "Requires the compiled sigo daemon.");

    root = mkdtempSync("/tmp/sigo-n1215-");
    chmodSync(root, 0o700);
    upstream = await startSite();
    const targetUrl = `http://127.0.0.1:${upstream.port}/pay`;
    const github = fakeGitHub({ ...DEFAULT_GITHUB_USER });
    site = await startAccountSite({ github });
    session = await launchNativeDesktop(root, {
      serviceOrigin: site.service.origin.origin,
      daemon: true,
      env: {
        ...desktopLaunchEnvironment({ webOrigin: site.webOrigin, webData: "instance" }),
        SIGO_TEST_MODE: "1",
      },
    });
    const { client, logs } = session;
    const daemonPid = async () => {
      try {
        return (await client.daemonStatus()).daemon?.pid ?? 0;
      } catch {
        return 0;
      }
    };
    await expect.poll(daemonPid, { timeout: 25_000 }).toBeGreaterThan(0);
    await signInNativeDesktop(session, site.service, github);

    const bot = await withLocalDaemon(join(root, "state"), async ({ rpc }) => {
      const { bot } = await createBot(rpc, {
        name: "Iris",
        preset: "blank",
        avatar: { seed: 5, tone: 5 },
      });
      const task = seedEarlierTask(join(root!, "state"), {
        botId: bot.id,
        title: "Fix the pay page",
      });
      await submitDeliveryProof(rpc, {
        botId: bot.id,
        taskId: task.id,
        summary: ["The pay button works again"],
        checks: ["Tests passed"],
        preview: { state: "ready", title: "Safari pay click", targetUrl },
        files: [],
      });
      return bot;
    });

    const previews = async () =>
      previewsSchema.parse(await client.call("livePreview.snapshot")).windows;
    const states = async () => (await previews()).map(({ state }) => state);
    /** How many windows of a preview are on screen, from AppKit and not from the snapshot. */
    const framesOnScreen = async () => {
      const { ids } = z
        .object({ ids: z.array(z.string()) })
        .parse(await client.call("test.ui.visibleIds", {}));
      return ids.filter((id) => id === "live-preview").length;
    };
    const openPreview = async () => {
      let point: z.infer<typeof pointSchema> = null;
      // The web surface mounts after the click; until then evaluating in it is an error.
      await expect(async () => {
        point = pointSchema.parse(
          await client.webviewEval(`(() => {
                const button = [...document.querySelectorAll("button")]
                  .find((each) => each.textContent?.trim() === "Open preview" && !each.disabled);
                if (!button) return null;
                button.scrollIntoView({ block: "center" });
                const box = button.getBoundingClientRect();
                return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
              })()`),
        );
        expect(point, "the delivery offers Open preview").not.toBeNull();
      }).toPass({ timeout: 25_000 });
      expect(await client.call("test.window.clickWebPage", point ?? {})).toEqual({ clicked: true });
    };

    await client.clearExternalUrls();
    // The sign-in went to the browser; from here on nothing does.
    const { lastExternalUrl } = await client.snapshot();
    await clickView(client, `sidebar-row-bot:${bot.id}`);
    expect(await previews()).toEqual([]);
    await openPreview();
    await expect.poll(states, { timeout: 25_000 }).toEqual(["ready"]);
    const [first] = await previews();
    expect(first?.title).toBe("Safari pay click");
    expect(await framesOnScreen()).toBe(1);
    expect(upstream.paths.filter((path) => path === "/pay")).toHaveLength(1);

    // The same preview again comes to the front and keeps its page.
    await client.windowActivate();
    await openPreview();
    await expect
      .poll(async () => (await previews()).map(({ id, focusRequest }) => ({ id, focusRequest })))
      .toEqual([{ id: first?.id, focusRequest: 1 }]);
    expect(await framesOnScreen()).toBe(1);
    expect(upstream.paths.filter((path) => path === "/pay")).toHaveLength(1);

    // The site stops: the window says so in Sigo's words, and goes on by itself.
    const { port } = upstream;
    await upstream.stop();
    await clickView(client, "live-preview-reload");
    await expect.poll(states, { timeout: 25_000 }).toEqual(["serverStopped"]);
    upstream = await startSite(port);
    await expect.poll(states, { timeout: 25_000 }).toEqual(["ready"]);

    // The link stays with the window that uses it.
    const shell = JSON.stringify(await client.snapshot());
    const shown = JSON.stringify(await client.call("livePreview.snapshot"));
    expect((await client.snapshot()).lastExternalUrl).toBe(lastExternalUrl);
    expect(await client.externalUrls()).toEqual([]);
    for (const text of [shell, shown, logs()]) {
      expect(text).not.toContain("preview/redeem");
      expect(text).not.toContain("preview/app");
    }

    // Closed is gone. Opening it again is a new window with a new session.
    const closeKey = { testId: "live-preview", text: "w", keyCode: 13, command: true };
    expect(await client.call("test.window.pressKey", closeKey)).toEqual({ pressed: true });
    await expect.poll(previews, { timeout: 15_000 }).toEqual([]);
    await expect.poll(framesOnScreen).toBe(0);
    await openPreview();
    await expect.poll(states, { timeout: 25_000 }).toEqual(["ready"]);
    expect((await previews())[0]?.id).not.toBe(first?.id);
  });
});
