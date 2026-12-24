import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Browser, type CDPSession, type Page } from "@playwright/test";

import { cleanUp, startCore } from "./core-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { shapeSecureInboxRelay, useRelayProxy } from "./secure-inbox-relay-proxy.ts";
import { canvas, openTerminal, screen, viewport } from "./web-terminal-page.ts";

// Typing in the Web workbench (ADR-0098): a real isolated core, the local Relay, the page from
// `pnpm build:test`, and a program that logs every byte it reads. Chromium's own composition events
// come through CDP; a real input method still needs a person.

/** Logs input to `argv[1]` and the terminal size to `.size`, and prints what a test adds to `.print`. */
const PROGRAM = `
import os, select, sys, tty
log = sys.argv[1]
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
        if data: os.write(1, data)
    if select.select([0], [], [], 0.02)[0]:
        with open(log, "ab") as out: out.write(os.read(0, 65536))
`;
const MAC_CHROME =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36";

test.skip(!process.env.SIGO_TEST_HC, "Needs a real isolated herdr-core: set SIGO_TEST_HC.");
test.describe.configure({ mode: "default" });
test.setTimeout(90_000);

let root: string;
let core: Awaited<ReturnType<typeof startCore>>;
let linked: LinkedEnvironment;
let pages: Page[] = [];

test.beforeAll(async ({ browser }) => {
  root = mkdtempSync("/tmp/hb-web-input-");
  core = await startCore(join(root, "core"), "web-input-probe");
  linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
});

test.afterEach(async () => {
  for (const page of pages.splice(0)) await page.context().close();
});

test.afterAll(async () => {
  await cleanUp(
    () => linked?.dispose(),
    () => core?.stop(),
  );
  rmSync(root, { recursive: true, force: true });
});

let programs = 0;

/** Starts the logging program in its own terminal. */
function startProgram() {
  if (!core.runChild) throw new Error("The real core starts terminals.");
  programs += 1;
  const log = join(root, `input-${programs}`);
  const address = core.runChild(null, `input-${programs}`, ["python3", "-c", PROGRAM, log]);
  const read = (path: string) => (existsSync(path) ? readFileSync(path) : Buffer.alloc(0));
  let seen = 0;
  return {
    address,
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
  };
}

async function openPage(
  browser: Browser,
  address: string,
  prepare?: (page: Page) => Promise<void>,
  userAgent = MAC_CHROME,
): Promise<Page> {
  const context = await browser.newContext({ userAgent });
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const page = await context.newPage();
  pages.push(page);
  await prepare?.(page);
  await linked.signIn(page);
  await page.goto(linked.remoteHref);
  await openTerminal(page, address);
  await expect.poll(() => screen(page)).toMatch(/READY|ZSH/);
  return page;
}

const observing = (page: Page) => page.getByRole("status").filter({ hasText: "Observing" });
const input = (page: Page) => page.getByRole("textbox", { name: "Terminal input" });

async function takeControl(page: Page) {
  await viewport(page).click();
  await expect(observing(page)).toHaveCount(0);
}

/**
 * The grid that the page draws, when less than one cell of its pane is left over. The caret's size in
 * CSS is rounded, so it cannot tell alone how many cells fit.
 */
async function paneGrid(page: Page): Promise<string> {
  const [pane, cells, caret] = await Promise.all([
    viewport(page).evaluate(({ clientWidth, clientHeight }) => ({ clientWidth, clientHeight })),
    canvas(page).evaluate((element: HTMLCanvasElement) => ({
      width: element.width,
      height: element.height,
    })),
    input(page).evaluate((element) => {
      const { width, height } = element.getBoundingClientRect();
      return { width, height };
    }),
  ]);
  const left = [pane.clientWidth - cells.width, pane.clientHeight - cells.height] as const;
  if (left[0] < 0 || left[1] < 0 || left[0] > caret.width + 1 || left[1] > caret.height + 1)
    return `the screen leaves ${left.join("x")} px`;
  return `${Math.round(cells.width / caret.width)}x${Math.round(cells.height / caret.height)}`;
}

async function paste(page: Page, text: string) {
  await page.evaluate((value) => navigator.clipboard.writeText(value), text);
  await page.keyboard.press("Meta+V");
}

test("a click, a key and a paste take control, and the program gets the pane's size", async ({
  browser,
}) => {
  const [clicked, typed, pasted] = [startProgram(), startProgram(), startProgram()];
  const page = await openPage(browser, clicked.address);
  const before = clicked.size();

  // Reading does not take control: scrolling, hovering, and composing.
  await viewport(page).hover();
  await page.mouse.wheel(0, -200);
  await input(page).focus();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.imeSetComposition", { text: "ni", selectionStart: 2, selectionEnd: 2 });
  await cdp.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
  await page.waitForTimeout(300);
  await expect(observing(page)).toBeVisible();
  expect(clicked.size()).toBe(before);
  expect(clicked.received().length).toBe(0);

  await takeControl(page);
  const fillsPane = (program: typeof clicked, shown: Page) =>
    expect.poll(async () => (await paneGrid(shown)) === program.size()).toBe(true);
  await expect.poll(clicked.size).not.toBe(before);
  await fillsPane(clicked, page);
  const grid = clicked.size();
  await page.keyboard.type("a");
  await clicked.expectNew("a");
  await page.setViewportSize({ width: 900, height: 500 });
  await expect.poll(clicked.size).not.toBe(grid);
  await fillsPane(clicked, page);

  const second = await openPage(browser, typed.address);
  await input(second).focus();
  await expect(observing(second)).toBeVisible();
  await second.keyboard.type("hello");
  await typed.expectNew("hello");
  await fillsPane(typed, second);

  const third = await openPage(browser, pasted.address);
  await input(third).focus();
  await paste(third, "one\ntwo\n");
  await pasted.expectNew("one\rtwo\r");
  await fillsPane(pasted, third);
});

test("after another device types, this page observes and names it", async ({ browser }) => {
  const program = startProgram();
  const first = await openPage(browser, program.address);
  await takeControl(first);
  const second = await openPage(browser, program.address);
  await input(second).focus();
  await second.keyboard.type("b");
  await program.expectNew("b");
  await expect(first.getByText(/ just typed$/)).toBeVisible();
  await expect(observing(first)).toBeVisible();
  await expect(observing(second)).toHaveCount(0);
  await expect(first.getByText(/ has control$/)).toBeVisible({ timeout: 15_000 });
  // Typing takes control back.
  await input(first).focus();
  await first.keyboard.type("a");
  await program.expectNew("a");
  await expect(observing(first)).toHaveCount(0);
});

test("keys and chords give the bytes Desktop gives", async ({ browser }) => {
  const program = startProgram();
  const page = await openPage(browser, program.address);
  await takeControl(page);
  const press = async (keys: Record<string, string>) => {
    for (const [key, bytes] of Object.entries(keys)) {
      await page.keyboard.press(key);
      await program.expectNew(bytes);
    }
  };
  await press({
    a: "a",
    A: "A",
    Space: " ",
    Enter: "\r",
    Backspace: "\x7f",
    Tab: "\t",
    "Shift+Tab": "\x1b[Z",
    Escape: "\x1b",
    ArrowUp: "\x1b[A",
    Home: "\x1b[H",
    PageDown: "\x1b[6~",
    F1: "\x1bOP",
    F5: "\x1b[15~",
    "Control+c": "\x03",
    "Control+v": "\x16",
    "Alt+b": "\x1bb",
    // Line editing shortcuts of the macOS defaults.
    "Alt+ArrowLeft": "\x1bb",
    "Alt+ArrowRight": "\x1bf",
    "Meta+ArrowLeft": "\x01",
    "Meta+Backspace": "\x15",
    // The number pad without Num Lock.
    Numpad1: "\x1b[F",
  });
  // Its characters are typed as text, as on Desktop.
  const cdp = await page.context().newCDPSession(page);
  const one = { key: "1", code: "Numpad1", windowsVirtualKeyCode: 97, isKeypad: true };
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", text: "1", ...one });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...one });
  // A layout that has another letter on the key: text as typed, chords by position.
  const azerty = { key: "a", code: "KeyQ", windowsVirtualKeyCode: 65 };
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", text: "a", ...azerty });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...azerty });
  await program.expectNew("1a");
  await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", modifiers: 2, ...azerty });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...azerty });
  await program.expectNew("\x11");
  program.print("\x1b[?1hAPP");
  await expect.poll(() => screen(page)).toContain("APP");
  await press({ ArrowUp: "\x1bOA", Home: "\x1bOH" });
  program.print("\x1b[?1l\x1b[>1uKITTY");
  await expect.poll(() => screen(page)).toContain("KITTY");
  await press({
    a: "a",
    "Control+a": "\x1b[97;5u",
    Escape: "\x1b[27u",
    "Shift+Enter": "\x1b[13;2u",
    "Alt+b": "\x1b[98;3u",
    "Meta+ArrowLeft": "\x1b[1;9D",
  });
  // The keyboard is not trapped: Shift+Escape leaves, Enter comes back.
  await page.keyboard.press("Shift+Escape");
  await expect(viewport(page)).toBeFocused();
  await page.keyboard.type("zz");
  await page.keyboard.press("Enter");
  await expect(input(page)).toBeFocused();
  await page.keyboard.type("b");
  await program.expectNew("b");
});

test("large and hostile pastes arrive whole and stay a paste", async ({ browser }) => {
  const program = startProgram();
  const page = await openPage(browser, program.address);
  await takeControl(page);
  program.print("\x1b[?2004hBRACKETED");
  await expect.poll(() => screen(page)).toContain("BRACKETED");
  await paste(page, "line 1\r\n\u7b2c\u4e8c\u884c\n");
  await program.expectNew("\x1b[200~line 1\r\u7b2c\u4e8c\u884c\r\x1b[201~");
  await paste(page, "a\x1b[20\x1b[201~1~\x03evil\x7f");
  await program.expectNew("\x1b[200~a [20 [201~1~ evil \x1b[201~");

  // More than the channel queues at once, with typing behind it.
  const start = program.received().length;
  const line = `${"0123456789".repeat(12)}\u6d4b\u8bd5\n`;
  const large = line.repeat(Math.ceil((9 * 1024 * 1024) / Buffer.byteLength(line)));
  await paste(page, large);
  await page.keyboard.type("z");
  const expected = Buffer.from(`\x1b[200~${large.replaceAll("\n", "\r")}\x1b[201~z`);
  await expect
    .poll(() => program.received().length - start, { timeout: 60_000 })
    .toBe(expected.length);
  expect(program.received().subarray(start).equals(expected)).toBe(true);
});

/** One composition as Chromium runs it for an input method. */
async function compose(cdp: CDPSession, ...steps: string[]) {
  for (const text of steps)
    await cdp.send("Input.imeSetComposition", {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    });
}

test("composed text is drawn at the cursor and typed once, when it is committed", async ({
  browser,
}) => {
  const program = startProgram();
  const page = await openPage(browser, program.address);
  await takeControl(page);
  const cdp = await page.context().newCDPSession(page);
  const commit = (text: string) => cdp.send("Input.insertText", { text });

  // The input method opens its window at the textarea: on the cell after "READY ".
  const position = () =>
    Promise.all([input(page).boundingBox(), canvas(page).boundingBox()]).then(([caret, cells]) =>
      caret && cells
        ? {
            column: Math.round((caret.x - cells.x) / caret.width),
            row: Math.round((caret.y - cells.y) / caret.height),
          }
        : undefined,
    );
  await expect.poll(position).toEqual({ column: 6, row: 0 });
  const plain = await canvas(page).screenshot();
  await compose(cdp, "n", "ni", "ni h", "ni hao");
  await expect
    .poll(async () => (await canvas(page).screenshot()).equals(plain), "the composed text is drawn")
    .toBe(false);
  await test.info().attach("preedit.png", {
    body: await canvas(page).screenshot(),
    contentType: "image/png",
  });
  await page.waitForTimeout(200);
  expect(program.received().length).toBe(0);
  await commit("\u4f60\u597d");
  await program.expectNew("\u4f60\u597d");
  await expect.poll(async () => (await canvas(page).screenshot()).equals(plain)).toBe(true);

  // Backspace inside the composition, another candidate, then Escape.
  await compose(cdp, "ce", "ceshi", "cesh", "ceshi");
  await commit("\u6d4b\u8bd5");
  await program.expectNew("\u6d4b\u8bd5");
  await compose(cdp, "ce", "ceshi", "");
  await page.keyboard.type("x");
  await program.expectNew("x");

  // Chinese punctuation replaces the text of a plain key, without a composition.
  await cdp.send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: ".",
    code: "Period",
    windowsVirtualKeyCode: 190,
    text: "\u3002",
  });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: ".", code: "Period" });
  await program.expectNew("\u3002");

  // Leaving in the middle of a composition types nothing.
  await compose(cdp, "ni");
  await page.getByRole("heading", { level: 1 }).click();
  await page.waitForTimeout(300);
  expect(program.received().toString()).not.toContain("ni");
});

test("a commit around a lost connection never gains a leading space", async ({ browser }) => {
  const relay = await shapeSecureInboxRelay(linked.site.service.relayOrigin, 0);
  try {
    const program = startProgram();
    const page = await openPage(browser, program.address, (opened) =>
      useRelayProxy(opened, linked.site.service.origin, relay),
    );
    await takeControl(page);
    const cdp = await page.context().newCDPSession(page);
    const status = page.getByRole("status").filter({ hasText: "Connecting" });
    const space = async () => {
      // How a Pinyin input method takes the space that chooses a candidate.
      const key = { key: "Process", code: "Space", windowsVirtualKeyCode: 229 };
      await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key });
      await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
    };
    const write = async (steps: string[], text: string) => {
      await compose(cdp, ...steps);
      await space();
      await cdp.send("Input.insertText", { text });
    };
    // Committed while disconnected, while the terminal opens again, and while control is taken: some
    // commits are dropped, but none gains a character.
    relay.drop();
    await expect(status).toBeVisible({ timeout: 30_000 });
    await write(["ni", "ni hao"], "\u4f60\u597d");
    // Composed while disconnected, committed after the page is back.
    await compose(cdp, "ce", "ce shi");
    relay.restore();
    await expect(async () => {
      await space();
      await cdp.send("Input.insertText", { text: "\u6d4b\u8bd5" });
      expect(await status.count()).toBe(0);
      await compose(cdp, "ce", "ce shi");
    }).toPass({ intervals: [50], timeout: 40_000 });
    await cdp.send("Input.insertText", { text: "\u6d4b\u8bd5" });
    await write(["wan", "wan cheng"], "\u5b8c\u6210");
    await expect.poll(() => program.received().toString()).toMatch(/\u5b8c\u6210$/);
    expect(program.received().toString()).toMatch(/^(?:\u6d4b\u8bd5)+\u5b8c\u6210$/);
  } finally {
    await relay.close();
  }
});

test("a paste with control bytes stays text in zsh", async ({ browser }) => {
  if (!core.runChild) throw new Error("The real core starts terminals.");
  const address = core.runChild(null, "zsh", ["env", "PS1=ZSH> ", "zsh", "-f", "-i"]);
  const page = await openPage(browser, address);
  await takeControl(page);
  for (const byte of ["\x03", "\x1c", "\x1a", "\x15", "\x04", "\x1b[201~"]) {
    await paste(page, `safe text ${byte} echo PWN$((40+2))\n`);
    await expect.poll(() => screen(page)).toContain("echo PWN$((40+2))");
    await page.waitForTimeout(200);
    expect(await screen(page)).not.toContain("PWN42");
    // The next command proves that the shell reads keys again.
    await page.keyboard.press("Control+u");
    await page.keyboard.press("Control+c");
    await page.keyboard.type("clear; echo NEXT$((1+1))\n");
    await expect.poll(() => screen(page)).toContain("NEXT2");
  }
});

test("Option is Alt also on the keys that hold a dead key", async ({ browser }) => {
  const program = startProgram();
  const page = await openPage(browser, program.address);
  await takeControl(page);
  const cdp = await page.context().newCDPSession(page);
  for (const [code, letter] of [
    ["KeyE", "e"],
    ["KeyU", "u"],
    ["KeyI", "i"],
    ["KeyN", "n"],
    ["Backquote", "`"],
  ] as const) {
    // Chrome on macOS reports 229: the system starts to compose the accent.
    const key = { key: "Dead", code, windowsVirtualKeyCode: 229, modifiers: 1 };
    await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key });
    await compose(cdp, "\u00b4");
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
    await program.expectNew(`\x1b${letter}`);
    await page.waitForTimeout(50);
    await page.keyboard.type("x");
    await program.expectNew("x");
  }
});

test("outside macOS Ctrl+V and Ctrl+Shift+V paste", async ({ browser }) => {
  const program = startProgram();
  const page = await openPage(
    browser,
    program.address,
    undefined,
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36",
  );
  await takeControl(page);
  await page.evaluate(() => {
    const state = { prevented: [] as boolean[] };
    Object.assign(globalThis, { sigoKeys: state });
    addEventListener("keydown", (event) => {
      if (/^[cv]$/i.test(event.key)) state.prevented.push(event.defaultPrevented);
    });
  });
  // The browser owns these keys and pastes; automation does not run its menu commands.
  await page.keyboard.press("Control+v");
  await page.keyboard.press("Control+Shift+V");
  await page.keyboard.press("Control+Shift+C");
  expect(
    await page.evaluate(
      () => (globalThis as unknown as { sigoKeys: { prevented: boolean[] } }).sigoKeys.prevented,
    ),
  ).toEqual([false, false, false]);
});

test("losing control in the middle of a paste ends it, and typing works again", async ({
  browser,
}) => {
  // A slow way to the computer: the paste is still going out when the other page takes over.
  const relay = await shapeSecureInboxRelay(linked.site.service.relayOrigin, 100);
  try {
    const program = startProgram();
    const first = await openPage(browser, program.address, (opened) =>
      useRelayProxy(opened, linked.site.service.origin, relay),
    );
    await takeControl(first);
    program.print("\x1b[?2004hBRACKETED");
    await expect.poll(() => screen(first)).toContain("BRACKETED");
    const second = await openPage(browser, program.address);
    const full = "0123456789".repeat(1_500_000);
    await paste(first, full);
    await expect.poll(() => program.received().length).toBeGreaterThan(0);
    await takeControl(second);
    await expect(observing(first)).toBeVisible({ timeout: 15_000 });
    await expect(first.getByText("Your last input was cut off")).toBeVisible();
    const received = () => program.received().toString("latin1");
    expect(received().startsWith("\x1b[200~0123")).toBe(true);
    expect(received().length).toBeLessThan(full.length);
    expect(received()).not.toContain("\x1b[201~");
    await input(first).focus();
    await first.keyboard.type("z");
    await expect.poll(() => received().slice(-7)).toBe("\x1b[201~z");
    await expect(first.getByText("Your last input was cut off")).toHaveCount(0);
  } finally {
    await relay.close();
  }
});
