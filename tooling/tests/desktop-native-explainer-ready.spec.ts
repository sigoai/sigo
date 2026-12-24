import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { accountSessionSchema } from "#test-fixtures/accounts-contract";

import { DEFAULT_GITHUB_USER, fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { signInOnWeb } from "../../apps/server/test/web-sign-in.ts";
import {
  DecidePublicationConsentRequest_Choice,
  ExplainerPublicationService,
} from "../../packages/daemon-protocol/src/index.ts";
import { desktopLaunchEnvironment } from "../dev/src/desktop-launch.ts";
import { startAccountSite, type AccountSite } from "./account-fixture.ts";
import { coreRpc, hcRunReceiptSchema, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { signInNativeDesktop } from "./desktop-native-sign-in.ts";
import { clickView, expectViewVisible } from "./desktop-native-ui.ts";
import { compiledSigo, runHostDaemon } from "./host-daemon-fixture.ts";
import { connectProtoLocalDaemon } from "./proto-backend/index.ts";

// SIGO-1217: an agent publishes from a real terminal, and its card comes up in that terminal.
// The publication goes through the real CLI, an isolated Host, a local Service and the Environment
// stream. The Host is the `explainer_delivery_fixture` example, because the released Host reads the
// Account token from the login Keychain.

const PANE = "probe-pane";
const OPEN = { text: "X", keyCode: 7, command: true, shift: true } as const;
const ESCAPE = { text: "\u001b", keyCode: 53, throughApplication: true } as const;
const LETTER = { text: "z", keyCode: 6 } as const;

/**
 * Runs on the PTY: records the bytes and the sizes it gets, and publishes `publish-<n>` when that
 * file is there, as an agent in this terminal would.
 */
const PUBLISHER = `
import os, pathlib, select, subprocess, sys, tty
root = pathlib.Path(sys.argv[1])
sigo = sys.argv[2]
tty.setraw(0)
# Only a terminal that reports an agent is named as the publisher.
os.write(1, b"\\x1b]7501;state=working\\x1b\\\\PUBLISHER_READY\\r\\n")
size, done = None, 0
while True:
    now = tuple(os.get_terminal_size(0))
    if now != size:
        size = now
        with (root / "sizes").open("a") as log:
            log.write("%dx%d\\n" % now)
    if select.select([0], [], [], 0.05)[0]:
        with (root / "input").open("a") as log:
            log.write(os.read(0, 4096).hex())
    page = root / ("publish-%d.html" % (done + 1))
    if page.exists():
        done += 1
        result = subprocess.run(
            [sigo, "--json", "explainer", "publish", str(page), "--title", "Guide %d" % done,
             "--source-note", "Fixture."],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        with (root / "results").open("a") as log:
            log.write("%d\\n" % result.returncode)
`;

test.describe("native Desktop ready Explainer @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Requires Apple Silicon macOS.",
  );

  let root: string | undefined;
  let site: AccountSite | undefined;
  let host: ReturnType<typeof runHostDaemon> | undefined;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let session: NativeDesktopSession | undefined;

  test.afterEach(async () => {
    await session?.close();
    session = undefined;
    await host?.stop();
    host = undefined;
    await core?.stop();
    core = undefined;
    await site?.dispose();
    site = undefined;
    if (root) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  test("a publication from a terminal shows a card that opens by click and by key, without WebKit before it and without touching the PTY", async () => {
    const fixtureHost = process.env.SIGO_TEST_DELIVERY_HOST;
    test.skip(
      !process.env.SIGO_TEST_HC || !fixtureHost,
      "Requires an isolated real herdr-core and SIGO_TEST_DELIVERY_HOST (the Rust explainer_delivery_fixture example).",
    );
    test.setTimeout(180_000);

    // The fixture Host only serves a root with this name.
    root = mkdtempSync("/tmp/sigo-remote-ready-");
    chmodSync(root, 0o700);
    const stateDir = join(root, "host", "state");
    const work = join(root, "work");
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    mkdirSync(work);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const read = (name: string) =>
      existsSync(join(work, name)) ? readFileSync(join(work, name), "utf8") : "";

    const github = fakeGitHub({ ...DEFAULT_GITHUB_USER });
    site = await startAccountSite({ github });
    const { service } = site;
    const bearer = await signInOnWeb(service, github);
    const account = accountSessionSchema.parse(
      await (
        await service.fetch("/api/auth/get-session", {
          headers: { Authorization: `Bearer ${bearer}` },
        })
      ).json(),
    );
    if (!account) throw new Error("Fixture Account missing");

    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "publisher-core", coreSocket);
    const script = join(work, "publisher.py");
    writeFileSync(script, PUBLISHER);
    const launched = await coreRpc(coreSocket, "terminal.run", {
      argv: [
        "/usr/bin/env",
        `SIGO_STATE_DIR=${stateDir}`,
        `SIGO_SERVICE_ORIGIN=${service.origin.origin}`,
        "python3",
        "-u",
        script,
        work,
        compiledSigo(),
      ],
      cwd: work,
      no_parent: true,
    });
    const { address } = hcRunReceiptSchema.parse(launched.result);
    await seedSinglePaneSpace(coreSocket, address);

    host = runHostDaemon(
      {
        PATH: process.env.PATH ?? "",
        HOME: root,
        SIGO_STATE_DIR: stateDir,
        HC_SOCKET: coreSocket,
        SIGO_PORT: "0",
      },
      20_000,
      false,
      fixtureHost,
      `${JSON.stringify({ service: service.origin.origin, account: account.user.id, bearer })}\n`,
    );
    await host.origin;

    session = await launchNativeDesktop(root, {
      coreSocket,
      serviceOrigin: service.origin.origin,
      env: {
        SIGO_STATE_DIR: stateDir,
        SIGO_MANAGE_HOST_DAEMON: "0",
        ...desktopLaunchEnvironment({ webOrigin: site.webOrigin, webData: "instance" }),
      },
    });
    const { client } = session;
    await expect
      .poll(async () => (await client.paneGridText(PANE)).text, { timeout: 20_000 })
      .toContain("PUBLISHER_READY");
    const signedIn = await signInNativeDesktop(session, service, github);
    expect(signedIn.accountId).toBe(account.user.id);
    await expect
      .poll(async () => (await client.daemonStatus()).linkState, { timeout: 20_000 })
      .toBe("linked");

    const press = (key: Record<string, unknown>, from = PANE) =>
      expect
        .poll(
          () =>
            client.call("test.window.keyDown", {
              windowPaneId: PANE,
              expectedPaneId: from,
              ...key,
            }),
          { timeout: 20_000 },
        )
        .toEqual({ firstResponderPaneId: from });
    const publish = async (number: number) => {
      const page = join(work, `publish-${number}.html`);
      writeFileSync(page, `<!doctype html><p>Page ${number}</p>`);
    };
    const visibleIds = async () => JSON.stringify(await client.call("test.ui.visibleIds"));
    const expectNoCard = () =>
      expect.poll(visibleIds, { timeout: 10_000 }).not.toContain(`explainer-ready-${PANE}`);
    const expectPeek = (title: string) =>
      expect
        .poll(() => client.webviewState(), { timeout: 10_000 })
        .toMatchObject({
          presentation: { kind: "peek" },
          peekTitle: title,
          peekRoute: expect.stringMatching(/^\/\?explainers=[0-9a-f-]{36}$/),
        });
    const expectWorkbench = () =>
      expect
        .poll(async () => (await client.webviewState()).presentation.kind, { timeout: 10_000 })
        .toBe("workbench");

    await client.call("test.window.clickTerminal", { paneId: PANE });
    await expect
      .poll(async () => (await client.paneMetrics(PANE)).controlState, { timeout: 15_000 })
      .toBe("Controlled");
    // The PTY has the size of the pane before the first card.
    await expect
      .poll(async () => {
        const { cols, rows } = await client.paneGridText(PANE);
        return read("sizes").trimEnd().split("\n").at(-1) === `${cols}x${rows}`;
      })
      .toBe(true);
    const sizes = read("sizes");
    expect(read("input")).toBe("");

    // The first publication asks for consent; until it is given nothing is ready.
    await publish(1);
    const owner = await connectProtoLocalDaemon(stateDir);
    try {
      const methods = ExplainerPublicationService.method;
      let pending = "";
      await expect
        .poll(
          async () => {
            pending = (await owner.rpc.unary(methods.getPublicationConsent, {})).pending?.id ?? "";
            return pending;
          },
          { timeout: 20_000 },
        )
        .not.toBe("");
      expect(await visibleIds()).not.toContain(`explainer-ready-${PANE}`);
      await owner.rpc.unary(methods.decidePublicationConsent, {
        id: pending,
        choice: DecidePublicationConsentRequest_Choice.KEEP_ON_SIGO,
      });
    } finally {
      owner.close();
    }

    // The card is there while WebKit has never started, and the terminal knows nothing of it.
    await expectViewVisible(client, `explainer-ready-${PANE}`);
    expect(await client.webviewState()).toMatchObject({
      host: { kind: "dormant" },
      presentation: { kind: "workbench" },
    });
    expect(read("sizes")).toBe(sizes);
    expect(read("input")).toBe("");

    await clickView(client, `explainer-ready-open-${PANE}`);
    await expectPeek("Guide 1");
    await expectNoCard();
    await press(ESCAPE, "webview");
    await expectWorkbench();

    // The keyboard is back in the terminal, so the key acts on it.
    await publish(2);
    await expectViewVisible(client, `explainer-ready-${PANE}`);
    await press(OPEN);
    await expectPeek("Guide 2");
    await expectNoCard();
    await press(ESCAPE, "webview");
    await expectWorkbench();
    expect(read("sizes")).toBe(sizes);
    expect(read("input")).toBe("");

    // Typing in the terminal is the answer "not now", and it opens nothing.
    await publish(3);
    await expectViewVisible(client, `explainer-ready-${PANE}`);
    await press(LETTER);
    await expectNoCard();
    await expect.poll(() => read("input")).toBe("7a");
    expect((await client.webviewState()).presentation.kind).toBe("workbench");
    expect(read("sizes")).toBe(sizes);
  });
});
