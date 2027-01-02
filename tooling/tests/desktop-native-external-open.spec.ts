import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { DEFAULT_GITHUB_USER, fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { desktopLaunchEnvironment } from "../dev/src/desktop-launch.ts";
import { startAccountSite, type AccountSite } from "./account-fixture.ts";
import { coreRpc, layoutRpc, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { signInNativeDesktop } from "./desktop-native-sign-in.ts";
import { NativeTerminalInteractions } from "./desktop-native-terminal-client.ts";
import { chooseMenuItem, clickView, expectViewVisible, openMenuFrom } from "./desktop-native-ui.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

// What leaves the app when the user clicks (SIGO-1211): links go to the browser or the mail app,
// and local paths go to Finder or an editor. Every click is an AppKit mouse event sent through the
// window; automation builds record what would open instead of opening it.

const hc = process.env.SIGO_TEST_HC;
const SPACE = "space-links";
const PANE = "pane-links";

// Prints a file each time it changes, so a test can draw its links again after a repaint.
const PRINT_ON_CHANGE = String.raw`
import pathlib, sys, time
source = pathlib.Path(sys.argv[1])
last = None
while True:
    current = source.read_text() if source.exists() else last
    if current != last:
        sys.stdout.write(current)
        sys.stdout.flush()
        last = current
    time.sleep(0.05)
`;

function osc8(url: string, text: string): string {
  return `\x1b]8;;${url}\x07${text}\x1b]8;;\x07`;
}

function resolveSigoBin(): string | undefined {
  try {
    const bin = compiledSigo();
    return existsSync(bin) ? bin : undefined;
  } catch {
    return undefined;
  }
}

test.describe("native NSH desktop external links and local files @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );

  let root: string | undefined;
  let site: AccountSite | undefined;
  let session: NativeDesktopSession | undefined;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;

  test.afterEach(async () => {
    await session?.close();
    session = undefined;
    await site?.dispose();
    site = undefined;
    await core?.stop();
    core = undefined;
    if (root) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  async function click(method: string, params: Record<string, unknown>) {
    await expect
      .poll(() => session!.client.call(`test.window.${method}`, params), { timeout: 20_000 })
      .toEqual({ clicked: true });
  }

  async function localFileOpens() {
    return z
      .object({ opens: z.array(z.array(z.string())) })
      .parse(await session!.client.call("test.localFiles.list")).opens;
  }

  /** Opens the native menu of a view and chooses one of its rows. */
  async function choose(testId: string, title: string, button: "left" | "right" = "left") {
    expect(await openMenuFrom(session!.client, testId, button)).toContain(title);
    await chooseMenuItem(session!.client, title);
  }

  test("terminal links open mail, and local files and folders go through one checked path", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc, "Requires SIGO_TEST_HC for real isolated herdr-core.");
    test.skip(!sigoBin, "Requires compiled Rust sigo binary.");
    test.setTimeout(120_000);

    root = realpathSync(mkdtempSync("/tmp/sigo-n1211-term-"));
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "open-seed", coreSocket);

    const folder = join(root, "project");
    mkdirSync(folder);
    const notes = join(folder, "notes.txt");
    writeFileSync(notes, "hello\n");
    const page = join(folder, "design.html");
    writeFileSync(page, "<!doctype html><p>hello</p>\n");
    const output = join(root, "links.out");
    const links = [
      osc8("mailto:a@b.c", "MAIL"),
      "mailto:plain@b.c",
      osc8("javascript:alert(1)", "SCRIPT"),
      osc8("file:///etc/passwd", "FILE"),
      osc8("data:text/html,hi", "DATA"),
      `\x1b]7;${pathToFileURL(folder).href}\x07notes.txt design.html`,
    ].join(" ");
    const run = await coreRpc(coreSocket, "terminal.run", {
      argv: ["python3", "-u", "-c", PRINT_ON_CHANGE, output],
      cwd: folder,
      name: "links",
      no_parent: true,
      no_notify: true,
    });
    const { address } = z.object({ address: z.string() }).parse(run.result);
    const seeded = await layoutRpc(coreSocket, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: SPACE,
            name: "Project",
            folder,
            tabs: [
              {
                id: "tab-links",
                name: "Links",
                root: { id: PANE, type: "block", content: { terminal: address } },
              },
            ],
          },
        ],
      },
    });
    expect(seeded.result).toEqual({ version: 1 });

    session = await launchNativeDesktop(root, {
      coreSocket,
      daemon: true,
    });
    const { client } = session;
    const cell = async (text: string) => {
      const { lines } = await client.paneGridText(PANE);
      const row = lines.findIndex((line) => line.includes(text));
      expect(row).toBeGreaterThanOrEqual(0);
      return { col: lines[row]!.indexOf(text) + 1, row };
    };
    const ux = new NativeTerminalInteractions(client);
    const expectMailLink = async () => {
      const { col, row } = await cell("MAIL");
      expect((await ux.hoverLink(PANE, col, row)).link).not.toBeNull();
    };
    // The click takes control and resizes the program, before anything is drawn (ADR-0095).
    await click("clickTerminal", { paneId: PANE });
    // Core repaints a resized pane without its OSC 8 links, so draw them until they stay.
    let draws = 0;
    await expect(async () => {
      draws += 1;
      writeFileSync(`${output}.tmp`, `\x1b[2J\x1b[H${links}\r\ndraw ${draws}`);
      renameSync(`${output}.tmp`, output);
      await expect
        .poll(async () => (await client.paneGridText(PANE)).text)
        .toContain(`draw ${draws}`);
      await new Promise((resolve) => {
        setTimeout(resolve, 700);
      });
      await expectMailLink();
    }).toPass({ timeout: 40_000 });

    const commandClick = async (text: string) =>
      click("clickTerminal", { paneId: PANE, ...(await cell(text)), command: true });

    for (const refused of ["SCRIPT", "DATA"]) await commandClick(refused);
    await expectMailLink();
    await commandClick("MAIL");
    await commandClick("mailto:plain");
    await expect.poll(() => client.externalUrls()).toEqual(["mailto:a@b.c", "mailto:plain@b.c"]);

    // File Peek: Open in default app opens the file, Reveal in Finder selects it.
    await commandClick("notes.txt");
    await choose("file-peek-more-actions", "Open in default app");
    await expect.poll(localFileOpens).toEqual([[notes]]);
    await choose("file-peek-more-actions", "Reveal in Finder");
    await expect.poll(localFileOpens).toEqual([[notes], ["-R", notes]]);
    await clickView(client, "file-peek-close");

    // A page goes to the browser without File Peek.
    await commandClick("design.html");
    await expect.poll(async () => (await localFileOpens()).at(-1)).toEqual([page]);
    expect(await ux.filePeek()).toMatchObject({ peek: { open: false } });

    // Claude Code takes the mouse and prints files as `file:` links. Command still belongs to Sigo.
    const missing = "/tmp/sigo-no-such-file.txt";
    writeFileSync(
      `${output}.tmp`,
      `\x1b[?1003h\x1b[?1006h\x1b[2J\x1b[H${osc8(pathToFileURL(notes).href, "SHOT")} ${missing}\r\nMOUSE`,
    );
    renameSync(`${output}.tmp`, output);
    await expect.poll(async () => (await client.paneGridText(PANE)).text).toContain("MOUSE");
    const hover = async (text: string, command: boolean) => {
      const moved = await client.call("test.window.hoverTerminal", {
        paneId: PANE,
        ...(await cell(text)),
        command,
      });
      return z.object({ link: z.tuple([z.number(), z.number()]).nullable() }).parse(moved).link;
    };
    expect(await hover("SHOT", false)).toBeNull();
    await expect.poll(() => hover("SHOT", true)).toEqual([0, 3]);
    expect(await hover("SHOT", false)).toBeNull();
    expect(await hover(missing, true)).toBeNull();
    await commandClick("SHOT");
    await expectViewVisible(client, "file-peek-close");
    await choose("file-peek-more-actions", "Reveal in Finder");
    await expect.poll(async () => (await localFileOpens()).at(-1)).toEqual(["-R", notes]);
    await clickView(client, "file-peek-close");

    // Space row: Reveal in Finder opens the folder itself.
    const { environmentId } = await client.snapshot();
    const { coreId } = await client.layoutSnapshot();
    const spaceRow = `sidebar-row-space:${environmentId}:${coreId}:${SPACE}`;
    await choose(spaceRow, "Reveal in Finder", "right");
    await expect.poll(async () => (await localFileOpens()).at(-1)).toEqual([folder]);

    // A folder that went away opens nothing and says so.
    const before = await localFileOpens();
    rmSync(folder, { recursive: true });
    await choose(spaceRow, "Reveal in Finder", "right");
    await expectViewVisible(client, "toast-item-toast-1");
    expect(await localFileOpens()).toEqual(before);
  });

  test("a clicked mail link in a Web surface opens mail, and scripts cannot", async () => {
    test.setTimeout(120_000);
    root = mkdtempSync("/tmp/sigo-n1211-web-");
    chmodSync(root, 0o700);
    const github = fakeGitHub({ ...DEFAULT_GITHUB_USER });
    site = await startAccountSite({ github });
    session = await launchNativeDesktop(root, {
      serviceOrigin: site.service.origin.origin,
      env: desktopLaunchEnvironment({ webOrigin: site.webOrigin, webData: "instance" }),
    });
    const { client } = session;
    await signInNativeDesktop(session, site.service, github);
    await client.webviewOpenTab({ tabId: "page", route: "/", title: "Page" });
    await expect
      .poll(async () => (await client.webviewState()).host.kind, { timeout: 25_000 })
      .toBe("ready");
    await client.clearExternalUrls();

    /** Puts a link at a fixed place on the page and clicks it with the mouse. */
    const clickLink = async (href: string, target: string) => {
      await client.webviewEval(`(() => {
        document.querySelector("#sigo-link")?.remove();
        const link = document.createElement("a");
        link.id = "sigo-link";
        link.href = ${JSON.stringify(href)};
        link.target = ${JSON.stringify(target)};
        link.rel = "noopener noreferrer";
        link.textContent = "link";
        link.addEventListener("click", () => (window.sigoLinkClicks = (window.sigoLinkClicks ?? 0) + 1));
        link.style.cssText = "position:fixed;left:200px;top:200px;width:120px;height:40px;z-index:2147483647;background:red";
        document.body.append(link);
        return true;
      })()`);
      const clicks = async () =>
        z.number().parse(await client.webviewEval("window.sigoLinkClicks ?? 0"));
      const before = await clicks();
      await click("clickWebPage", { x: 260, y: 220 });
      await expect.poll(clicks).toBe(before + 1);
    };

    for (const url of ["javascript:void 0", "file:///etc/passwd", "data:text/html,hi"]) {
      await clickLink(url, "_self");
    }
    // The page asks for mail by itself: no click, so nothing opens.
    await client.webviewEval(`(() => { location.href = "mailto:script@b.c"; return true; })()`);
    await clickLink("mailto:a@b.c", "_blank");
    await clickLink("mailto:self@b.c", "_self");
    await expect.poll(() => client.externalUrls()).toEqual(["mailto:a@b.c", "mailto:self@b.c"]);
  });
});
