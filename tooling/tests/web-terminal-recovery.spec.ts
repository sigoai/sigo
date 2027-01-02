import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";

import { cleanUp, startCore } from "./core-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { shapeSecureInboxRelay, useRelayProxy } from "./secure-inbox-relay-proxy.ts";
import {
  input,
  observing,
  openTerminal,
  paneGrid,
  paste,
  rows,
  screen,
  takeControl,
  viewport,
  waitingForConnection,
} from "./web-terminal-page.ts";
import { startProgram } from "./web-terminal-program.ts";

// A Web terminal that loses its connection (ADR-0095, SIGO-1277): a real isolated core, a real Host
// daemon, and the local Relay behind a proxy that can break the way between them and the page.

/** The Host daemon's CONTROL_GRACE. */
const GRACE_MS = 10_000;

test.skip(!process.env.SIGO_TEST_HC, "Needs a real isolated herdr-core: set SIGO_TEST_HC.");
test.describe.configure({ mode: "default" });
test.setTimeout(120_000);

type Relay = Awaited<ReturnType<typeof shapeSecureInboxRelay>>;

let root: string;
let core: Awaited<ReturnType<typeof startCore>>;
let linked: LinkedEnvironment;
let contexts: BrowserContext[] = [];
let relays: Relay[] = [];

test.beforeAll(async ({ browser }) => {
  root = mkdtempSync("/tmp/hb-web-recovery-");
  core = await startCore(join(root, "core"), "web-recovery-probe");
  linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
});

test.afterEach(async () => {
  for (const context of contexts.splice(0)) await context.close();
  for (const relay of relays.splice(0)) await relay.close();
});

test.afterAll(async () => {
  await cleanUp(
    () => linked?.dispose(),
    () => core?.stop(),
  );
  rmSync(root, { recursive: true, force: true });
});

async function openBrowser(browser: Browser, delayMs = 0) {
  const relay = await shapeSecureInboxRelay(linked.site.service.relayOrigin, delayMs);
  relays.push(relay);
  const context = await browser.newContext();
  contexts.push(context);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await useRelayProxy(context, linked.site.service.origin, relay);
  return { relay, context };
}

async function openTab(context: BrowserContext, address: string): Promise<Page> {
  const page = await context.newPage();
  if (context.pages().length === 1) await linked.signIn(page);
  await page.goto(linked.remoteHref);
  await openTerminal(page, address);
  return page;
}

/** A page with control of a fresh program that has read `a`. */
async function controlling(browser: Browser, delayMs = 0) {
  const program = startProgram(core, root);
  const { relay, context } = await openBrowser(browser, delayMs);
  const page = await openTab(context, program.address);
  await expect.poll(() => screen(page)).toContain("READY");
  await takeControl(page);
  await page.keyboard.type("a");
  await program.expectNew("a");
  await expect.poll(async () => (await paneGrid(page)) === program.size()).toBe(true);
  return { program, relay, context, page };
}

const status = (page: Page, text: string | RegExp) =>
  page.getByRole("status").filter({ hasText: text });
const retryConnection = (page: Page) =>
  page.getByRole("button", { name: /^(Retry now|Try again)$/ });

/** Every text the title row of the terminal shows from now on. */
async function recordTitle(page: Page): Promise<() => Promise<string>> {
  await page.evaluate(() => {
    const title = document.querySelector('[data-slot="terminal-page"] h1')?.parentElement;
    if (!title) throw new Error("The page shows no terminal.");
    const seen: string[] = [];
    Reflect.set(window, "sigoTitles", seen);
    new MutationObserver(() => seen.push(title.textContent ?? "")).observe(title, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });
  return () => page.evaluate(() => (Reflect.get(window, "sigoTitles") as string[]).join("\n"));
}

for (const { seconds, retained } of [
  { seconds: 3, retained: false },
  { seconds: 8, retained: false },
  { seconds: 3, retained: true },
])
  test(`${seconds} s without a connection keep control${retained ? " while Relay keeps the old one" : ""}, with no resize and no extra byte`, async ({
    browser,
  }) => {
    const { program, relay, page } = await controlling(browser);
    const { size, winches } = { size: program.size(), winches: program.winches() };
    const titles = await recordTitle(page);
    relay.drop(retained);
    await delay(1_000);
    await page.keyboard.type("lost");
    await expect(status(page, "Typed while disconnected, not sent")).toBeVisible();
    await delay(seconds * 1_000 - 1_000);
    relay.restore();
    await expect(async () => {
      const now = await titles();
      expect(now).toContain("Restoring control");
      await expect(waitingForConnection(page)).toHaveCount(0, { timeout: 100 });
      await expect(status(page, "Restoring control")).toHaveCount(0, { timeout: 100 });
    }).toPass({ timeout: 15_000 });
    await expect(observing(page)).toHaveCount(0);

    // The first key after the return arrives, and nothing before it.
    await page.keyboard.type("z");
    await program.expectNew("z");
    // Past the grace: control that was not really kept would end now.
    await delay(GRACE_MS + 1_000);
    expect(program.received().toString()).toBe("az");
    expect(program.size()).toBe(size);
    expect(program.winches()).toBe(winches);
    // Its own old connection is nobody else.
    expect(await titles()).not.toMatch(/has control|just typed/);
  });

test("after 15 s without a connection control returns, with the size the pane has now", async ({
  browser,
}) => {
  const { program, relay, page } = await controlling(browser);
  const size = program.size();
  relay.drop();
  await expect(waitingForConnection(page)).toBeVisible({ timeout: 10_000 });
  await page.setViewportSize({ width: 900, height: 500 });
  await delay(15_000);
  // The grace is over: the computer gave the size back to what it was before the page took control.
  expect(program.size()).not.toBe(size);
  relay.restore();
  await retryConnection(page).click();
  await expect(waitingForConnection(page)).toHaveCount(0, { timeout: 15_000 });
  await expect(observing(page)).toHaveCount(0);
  await expect.poll(async () => (await paneGrid(page)) === program.size()).toBe(true);
  await page.keyboard.type("z");
  await program.expectNew("z");
});

test("a page that lost its connection keeps Observing when another device took over", async ({
  browser,
}) => {
  const { program, relay, page } = await controlling(browser);
  relay.drop();
  const other = await openBrowser(browser);
  const second = await openTab(other.context, program.address);
  await takeControl(second);
  await second.keyboard.type("b");
  await program.expectNew("b");
  await expect.poll(async () => (await paneGrid(second)) === program.size()).toBe(true);
  const { size, winches } = { size: program.size(), winches: program.winches() };
  relay.restore();
  await expect(observing(page)).toBeVisible({ timeout: 40_000 });
  await expect(page.getByText(/ has control$/)).toBeVisible();
  await delay(2_000);
  expect(program.size()).toBe(size);
  expect(program.winches()).toBe(winches);
  await expect(observing(second)).toHaveCount(0);
  await second.keyboard.type("c");
  await program.expectNew("c");
});

test("two tabs of one browser tell which of them has control", async ({ browser }) => {
  const { program, context, page } = await controlling(browser);
  const second = await openTab(context, program.address);
  await expect(second.getByText("Another tab of this browser has control")).toBeVisible();
  await takeControl(second);
  await second.keyboard.type("b");
  await program.expectNew("b");
  await expect(observing(page)).toBeVisible();
  await expect(page.getByText("Another tab of this browser just typed")).toBeVisible();
  await expect(second.getByText(/Another tab/)).toHaveCount(0);
});

test("the wait between tries grows, the page says so, and Retry now does not wait", async ({
  browser,
}) => {
  const { program, relay, page } = await controlling(browser);
  relay.drop();
  await expect(waitingForConnection(page)).toBeVisible({ timeout: 10_000 });
  const retry = retryConnection(page);
  await expect(retry).toBeVisible();
  // After 25 s the page waits 8 s or longer between tries.
  await delay(25_000);
  relay.restore();
  const restored = Date.now();
  await retry.click();
  await expect(waitingForConnection(page)).toHaveCount(0, { timeout: 5_000 });
  expect(Date.now() - restored).toBeLessThan(5_000);
  await expect(retry).toHaveCount(0);
  await page.keyboard.type("z");
  await program.expectNew("z");
});

const LINES = 600;
const line = (number: number) => `line ${String(number).padStart(5, "0")}`;
const lines = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => `${line(from + index)}\r\n`).join("");

/** The numbered lines of the whole output, from the oldest kept one. It ends at the latest one. */
async function allLines(page: Page): Promise<string[]> {
  const seen: string[] = [];
  await viewport(page).evaluate((element) => element.scrollTo({ top: 0 }));
  for (;;) {
    await page.waitForTimeout(150);
    const shown = (await rows(page)).filter((row) => row.startsWith("line "));
    const overlap = seen.lastIndexOf(shown[0] ?? "");
    if (overlap >= 0) seen.splice(overlap);
    seen.push(...shown);
    const more = await viewport(page).evaluate((element) => {
      const { scrollTop, clientHeight } = element;
      element.scrollTo({ top: scrollTop + clientHeight / 2 });
      return element.scrollTop > scrollTop;
    });
    if (!more) return seen;
  }
}

for (const part of ["Host daemon", "core"] as const)
  test(`a restart of the ${part} loses and repeats no output`, async ({ browser }) => {
    const { program, page } = await controlling(browser);
    program.print(`\r\n${lines(0, LINES)}`);
    await expect.poll(() => screen(page)).toContain(line(LINES - 1));
    const restart =
      part === "core" ? Promise.resolve(core.disconnect?.()) : linked.restartHostDaemon();
    program.print(lines(LINES, LINES * 2));
    await restart;
    program.print(lines(LINES * 2, LINES * 2 + 5));
    await expect.poll(() => screen(page), { timeout: 40_000 }).toContain(line(LINES * 2 + 4));
    expect(await allLines(page)).toEqual(
      Array.from({ length: LINES * 2 + 5 }, (_, index) => line(index)),
    );
    await input(page).focus();
    await page.keyboard.type("z");
    await program.expectNew("z");
  });

test("a page that closes in the middle of a paste leaves the program outside it", async ({
  browser,
}) => {
  const { program, context, page } = await controlling(browser, 100);
  program.print("\x1b[?2004hBRACKETED");
  await expect.poll(() => screen(page)).toContain("BRACKETED");
  await paste(page, "0123456789".repeat(1_500_000));
  await expect.poll(() => program.received().length).toBeGreaterThan(100);
  await context.close();
  contexts = contexts.filter((other) => other !== context);
  const received = () => program.received().toString("latin1");
  expect(received()).not.toContain("\x1b[201~");
  await expect.poll(() => received().slice(-6), { timeout: GRACE_MS + 10_000 }).toBe("\x1b[201~");
  expect(received().split("\x1b[201~")).toHaveLength(2);
});

test("a click in the pane that has control brings its size back", async ({ browser }) => {
  const { context } = await openBrowser(browser);
  const page = await openTab(context, "t7");
  await takeControl(page);
  await expect
    .poll(async () => (await core.probe()).grid.join("x") === (await paneGrid(page)))
    .toBe(true);
  // Another program attaches to the core directly, past the Host daemon.
  const other = core.direct?.(71, 21);
  try {
    await expect.poll(async () => (await core.probe()).grid.join("x")).toBe("71x21");
    await delay(500);
    await viewport(page).click();
    await expect
      .poll(async () => (await core.probe()).grid.join("x") === (await paneGrid(page)))
      .toBe(true);
  } finally {
    other?.kill();
  }
});

test("a tab that was hidden for five minutes continues when it is shown @long", async ({
  browser,
}) => {
  test.setTimeout(480_000);
  const { program, page } = await controlling(browser);
  const setHidden = (hidden: boolean) =>
    page.evaluate((value) => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => value });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
  await setHidden(true);
  await delay(2 * 60_000);
  program.print(`\r\n${lines(0, LINES)}`);
  await delay(3 * 60_000 + 10_000);
  await expect(status(page, "Paused while this page is hidden")).toBeVisible();
  program.print(lines(LINES, LINES + 5));
  await setHidden(false);
  await expect.poll(() => screen(page), { timeout: 30_000 }).toContain(line(LINES + 4));
  await expect(status(page, "Paused")).toHaveCount(0);
  expect(await allLines(page)).toEqual(
    Array.from({ length: LINES + 5 }, (_, index) => line(index)),
  );
  await input(page).focus();
  await page.keyboard.type("z");
  await program.expectNew("z");
  await expect.poll(async () => (await paneGrid(page)) === program.size()).toBe(true);
});
