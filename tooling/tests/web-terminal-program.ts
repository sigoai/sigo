import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Browser, type Page } from "@playwright/test";

import { cleanUp, startCore } from "./core-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import {
  shapeSecureInboxRelay,
  useRelayProxy as routeThroughRelay,
} from "./secure-inbox-relay-proxy.ts";
import { canvas, openTerminal, screen } from "./web-terminal-page.ts";

// A program that logs every byte it reads, for specs of the Web terminal's input and mouse.

/** Logs input to `argv[1]` and the terminal size to `.size`, counts size changes in `.winches`, and prints what a test adds to `.print`. */
const PROGRAM = `
import os, select, signal, sys, tty
log = sys.argv[1]
def resized(*_):
    with open(log + ".winches", "a") as out: out.write("w")
signal.signal(signal.SIGWINCH, resized)
tty.setraw(0)
os.write(1, b"READY ")
size = None
printed = 0
while True:
    current = os.get_terminal_size(0)
    if current != size:
        size = current
        with open(log + ".size", "w") as out: out.write(f"{size.columns}x{size.lines}")
    if os.path.exists(log + ".print"):
        with open(log + ".print", "rb") as source:
            source.seek(printed)
            data = source.read()
        printed += len(data)
        while data: data = data[os.write(1, data):]
    if select.select([0], [], [], 0.02)[0]:
        with open(log, "ab") as out: out.write(os.read(0, 65536))
`;

export const MAC_CHROME =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36";
export const WINDOWS_CHROME =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36";

let programs = 0;

/** Starts the logging program in its own terminal. Its files are in `root`. */
export function startProgram(
  core: Awaited<ReturnType<typeof startCore>>,
  root: string,
  cwd?: string,
) {
  if (!core.runChild) throw new Error("The real core starts terminals.");
  programs += 1;
  const log = join(root, `input-${programs}`);
  const address = core.runChild(null, `input-${programs}`, ["python3", "-c", PROGRAM, log], cwd);
  const read = (path: string) => (existsSync(path) ? readFileSync(path) : Buffer.alloc(0));
  let seen = 0;
  return {
    address,
    /** How often its terminal changed size. */
    winches: () => read(`${log}.winches`).length,
    size: () => read(`${log}.size`).toString(),
    received: () => read(log),
    print: (text: string) => appendFileSync(`${log}.print`, text),
    /** The bytes since the last call must become exactly `expected`. */
    async expectNew(expected: string) {
      const bytes = () => read(log).subarray(seen).toString("latin1");
      const wanted = Buffer.from(expected).toString("latin1");
      await expect.poll(bytes).toBe(wanted);
      seen += wanted.length;
    },
    /** The bytes since the last call, once they match a regular expression. */
    async nextMatching(pattern: string): Promise<string> {
      const bytes = () => read(log).subarray(seen).toString("latin1");
      let found = "";
      // One gesture can arrive in pieces, so nothing more may have come since the last look.
      const settled = () => {
        const before = found;
        found = bytes();
        return found === before ? found : "";
      };
      await expect.poll(settled, { intervals: [200] }).toMatch(new RegExp(pattern));
      seen += found.length;
      return found;
    },
  };
}

/** The middle of a cell, in page coordinates. The program's size must be the page's. */
export async function cellPoint(page: Page, size: string, col: number, row: number) {
  const [cols = 0] = size.split("x").map(Number);
  const box = await canvas(page).boundingBox();
  const lines = await canvas(page).evaluate(async (element) => {
    const host = Reflect.get(window, "sigoTerminalScreen") as {
      screenText(canvas: Element): Promise<string | undefined>;
    };
    return (await host.screenText(element))?.split("\n").length;
  });
  if (!box || !lines) throw new Error("The terminal is not drawn.");
  return {
    x: box.x + ((col + 0.5) * box.width) / cols,
    y: box.y + ((row + 0.5) * box.height) / lines,
  };
}

type Relay = Awaited<ReturnType<typeof shapeSecureInboxRelay>>;

/** Prepares a real isolated core and the local Relay for one spec file. */
export function useWebTerminals(name: string) {
  let root: string;
  let core: Awaited<ReturnType<typeof startCore>>;
  let linked: LinkedEnvironment;
  const pages: Page[] = [];
  const relays: Relay[] = [];
  test.skip(!process.env.SIGO_TEST_HC, "Needs a real isolated herdr-core: set SIGO_TEST_HC.");
  test.beforeAll(async ({ browser }) => {
    root = mkdtempSync(`/tmp/hb-${name}-`);
    core = await startCore(join(root, "core"), `${name}-probe`);
    linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
  });
  test.afterEach(async () => {
    for (const page of pages.splice(0)) await page.context().close();
    for (const relay of relays.splice(0)) await relay.close();
  });
  test.afterAll(async () => {
    await cleanUp(
      () => linked?.dispose(),
      () => core?.stop(),
    );
    rmSync(root, { recursive: true, force: true });
  });
  return {
    startProgram: () => startProgram(core, root),
    /** A way to the computer that takes `delayMs` in each direction and can break. */
    async shapeRelay(delayMs: number): Promise<Relay> {
      const relay = await shapeSecureInboxRelay(linked.site.service.relayOrigin, delayMs);
      relays.push(relay);
      return relay;
    },
    /** Signs in and opens a terminal, Observing. */
    async openPage(
      browser: Browser,
      address: string,
      userAgent = MAC_CHROME,
      relay?: Relay,
      prepare?: (page: Page) => Promise<void>,
    ): Promise<Page> {
      const context = await browser.newContext({ userAgent });
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      if (relay) await routeThroughRelay(context, linked.site.service.origin, relay);
      const page = await context.newPage();
      pages.push(page);
      await prepare?.(page);
      await linked.signIn(page);
      await page.goto(linked.remoteHref);
      await openTerminal(page, address);
      await expect.poll(() => screen(page)).toMatch(/\S/);
      return page;
    },
  };
}
