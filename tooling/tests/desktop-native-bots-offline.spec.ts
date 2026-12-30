import { once } from "node:events";
import { chmodSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { DEFAULT_GITHUB_USER, fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { createBot } from "../../contexts/bots/src/client.ts";
import { startAccountSite, type AccountSite } from "./account-fixture.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { withLocalDaemon } from "./desktop-daemon-client.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { signInNativeDesktop } from "./desktop-native-sign-in.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

// The Bots of this computer are on this computer: signed in, the list and the page of a Bot open while
// the Service does not answer.

const pageSchema = z.object({ text: z.string(), loading: z.boolean() }).nullable();

/** The page of the Bot in front, once it is there. */
const READ_PAGE = `(() => {
  const page = document.querySelector('[data-active="true"] [data-slot="bot-page"]');
  return page && {
    text: page.innerText,
    loading: page.querySelector('[aria-busy="true"]') !== null,
  };
})()`;

/** Takes connections at the address of the Service and never answers, the slowest way to be offline. */
class SilentService {
  requests = 0;
  readonly #sockets = new Set<Socket>();
  readonly #server: Server = createServer((socket) => {
    this.#sockets.add(socket);
    socket.on("data", () => (this.requests += 1));
    socket.on("error", () => undefined);
    socket.on("close", () => this.#sockets.delete(socket));
  });

  async listen(origin: URL) {
    this.#server.listen(Number(origin.port), origin.hostname);
    await once(this.#server, "listening");
  }

  close() {
    for (const socket of this.#sockets) socket.destroy();
    this.#server.close();
  }
}

test.describe("native Desktop Bots without the Service @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Requires Apple Silicon macOS.",
  );

  let root: string | undefined;
  let site: AccountSite | undefined;
  let session: NativeDesktopSession | undefined;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let silent: SilentService | undefined;

  test.afterEach(async () => {
    await cleanUp(
      () => session?.close(),
      () => silent?.close(),
      () => site?.dispose(),
      () => core?.stop(),
      () => (root ? rmSync(root, { recursive: true, force: true }) : undefined),
    );
  });

  test("a signed-in Desktop that starts while the Service never answers lists and opens its Bots", async () => {
    test.setTimeout(180_000);
    test.skip(
      !process.env.SIGO_TEST_HC || !existsSync(compiledSigo()),
      "Requires the compiled sigo daemon and SIGO_TEST_HC.",
    );

    root = mkdtempSync("/tmp/sigo-bots-offline-");
    chmodSync(root, 0o700);
    core = await startCore(join(root, "core"), "bots-offline");
    const github = fakeGitHub({ ...DEFAULT_GITHUB_USER });
    site = await startAccountSite({ github });
    const origin = site.service.origin;
    // The page comes from the app, as it does for a person.
    const launch = {
      coreSocket: core.socketPath,
      serviceOrigin: origin.origin,
      daemon: true,
    };
    session = await launchNativeDesktop(root, launch);
    await signInNativeDesktop(session, site.service, github);
    const { bot } = await withLocalDaemon(join(root, "state"), ({ rpc }) =>
      createBot(rpc, { name: "Iris", preset: "blank", avatar: { seed: 5, tone: 5 } }),
    );
    await session.close();
    await site.dispose();
    site = undefined;
    silent = new SilentService();
    await silent.listen(origin);

    session = await launchNativeDesktop(root, launch);
    const { client } = session;
    const launched = Date.now();
    expect((await client.accountSnapshot()).phase).toBe("signedIn");
    // Shorter than the time after which a request to the Service gives up.
    await expect
      .poll(
        () => client.call("test.window.clickElement", { testId: `sidebar-row-bot:${bot.id}` }),
        { timeout: 8_000, intervals: [50] },
      )
      .toEqual({ clicked: true });
    const listed = Date.now();
    await expect
      .poll(async () => pageSchema.parse(await client.webviewEval(READ_PAGE).catch(() => null)), {
        timeout: 8_000,
        intervals: [50],
      })
      .toMatchObject({ text: expect.stringContaining("Iris"), loading: false });
    const opened = Date.now();
    test.info().annotations.push({
      type: "timing",
      description: `listed ${listed - launched} ms after launch, opened ${opened - listed} ms after the click`,
    });
    await client.windowScreenshot({ path: test.info().outputPath("bot-offline.png") });
    // It did ask, and nobody answered.
    expect(silent.requests).toBeGreaterThan(0);
  });
});
