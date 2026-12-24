import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Browser, type Page } from "@playwright/test";

import { cleanUp, startCore } from "./core-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { decodePng } from "./png-pixels.ts";
import { shapeSecureInboxRelay, useRelayProxy } from "./secure-inbox-relay-proxy.ts";

// A live terminal in the Web workbench (ADR-0098): a real isolated core, the local Relay, and the page
// from `pnpm build:test`. The page only observes, so the probe must see no byte and no resize.

const BURST_LINES = 200_000;
/** Prints numbered lines once `argv[1]` exists, then waits, so the final screen is known exactly. */
const BURST = `
import os, sys, time
print("READY", flush=True)
while not os.path.exists(sys.argv[1]): time.sleep(0.02)
for start in range(0, ${BURST_LINES}, 500):
    sys.stdout.write("".join(f"burst {line:06d}\\n" for line in range(start, start + 500)))
print("BURST-DONE", flush=True)
time.sleep(3600)
`;

test.skip(!process.env.SIGO_TEST_HC, "Needs a real isolated herdr-core: set SIGO_TEST_HC.");
test.describe.configure({ mode: "default" });
test.setTimeout(90_000);

let root: string;
let core: Awaited<ReturnType<typeof startCore>>;
let linked: LinkedEnvironment;
let pages: Page[] = [];

test.beforeAll(async ({ browser }) => {
  root = mkdtempSync("/tmp/hb-web-terminal-");
  core = await startCore(join(root, "core"), "web-terminal-probe", undefined, {
    mode: "history-keys",
  });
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

async function openComputer(browser: Browser, prepare?: (page: Page) => Promise<void>) {
  const page = await (await browser.newContext()).newPage();
  pages.push(page);
  await prepare?.(page);
  await linked.signIn(page);
  await page.goto(linked.remoteHref);
  return page;
}

async function openTerminal(page: Page, address = "t7") {
  await page.getByRole("list", { name: "Terminals" }).getByRole("link", { name: address }).click();
  await expect(page.getByRole("status").filter({ hasText: "Observing" })).toBeVisible({
    timeout: 20_000,
  });
}

const viewport = (page: Page) => page.getByRole("region", { name: "Terminal screen" });
const canvas = (page: Page) => viewport(page).locator("canvas");

/** The text the renderer of the page's canvas has drawn, one string per row. */
async function rows(page: Page): Promise<string[]> {
  const text = await canvas(page)
    .evaluate(async (element) => {
      const host = Reflect.get(window, "sigoTerminalScreen") as
        | { screenText(canvas: Element): Promise<string | undefined> }
        | undefined;
      if (!host) throw new Error("Rebuild with `pnpm build:test`: the page has no screen hook.");
      return host.screenText(element);
    })
    .catch((error: unknown) => {
      if (String(error).includes("build:test")) throw error;
      return undefined;
    });
  return text?.split("\n") ?? [];
}

const screen = async (page: Page) => (await rows(page)).join("\n");

/** Everything the origin stored, with bytes read as Latin-1 so terminal output stays searchable. */
async function storedText(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const found: string[] = [document.cookie];
    const latin1 = new TextDecoder("latin1");
    const add = (value: unknown, depth = 0): void => {
      if (depth > 12) throw new Error("A stored value is too deep to check.");
      if (value instanceof ArrayBuffer) found.push(latin1.decode(value));
      else if (ArrayBuffer.isView(value))
        found.push(latin1.decode(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)));
      else if (value instanceof Map || value instanceof Set)
        for (const item of value) add(item, depth + 1);
      else if (typeof value === "object" && value !== null)
        for (const [key, item] of Object.entries(value)) {
          found.push(key);
          add(item, depth + 1);
        }
      else found.push(String(value));
    };
    for (const storage of [localStorage, sessionStorage])
      add(Object.fromEntries(Object.entries(storage)));
    for (const { name } of await indexedDB.databases()) {
      if (!name) continue;
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(name);
        request.addEventListener("success", () => resolve(request.result));
        request.addEventListener("error", () => reject(request.error));
      });
      for (const store of database.objectStoreNames) {
        const all = await new Promise<unknown[]>((resolve, reject) => {
          const request = database.transaction(store).objectStore(store).getAll();
          request.addEventListener("success", () => resolve(request.result));
          request.addEventListener("error", () => reject(request.error));
        });
        found.push(`${name}/${store}`);
        add(all);
      }
      database.close();
    }
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) {
        const response = await cache.match(request);
        if (response) add(await response.arrayBuffer());
      }
    }
    const files = async (directory: FileSystemDirectoryHandle): Promise<void> => {
      for await (const handle of (
        directory as unknown as { values(): AsyncIterable<FileSystemHandle> }
      ).values()) {
        found.push(handle.name);
        if (handle.kind === "directory") await files(handle as FileSystemDirectoryHandle);
        else add(await (await (handle as FileSystemFileHandle).getFile()).arrayBuffer());
      }
    };
    await files(await navigator.storage.getDirectory());
    return found.join("\n");
  });
}

for (const backend of ["webgpu", "webgl2"] as const)
  test(`shows history and new output with ${backend}, without touching the program`, async ({
    browser,
  }) => {
    const before = await core.probe();
    const page = await openComputer(browser, async (opened) => {
      if (backend === "webgl2")
        await opened.addInitScript(() => Reflect.deleteProperty(Navigator.prototype, "gpu"));
    });
    if (backend === "webgpu") {
      const adapter = await page.evaluate(async () => {
        const { gpu } = navigator as unknown as {
          gpu?: { requestAdapter: () => Promise<unknown> };
        };
        return Boolean(await gpu?.requestAdapter());
      });
      test.skip(!adapter, "This browser has no WebGPU adapter.");
    }
    await openTerminal(page);
    await expect.poll(() => screen(page)).toContain(`KEYS[${before.keys}]`);
    // A canvas gives out only the kind of context it was drawn with.
    const drawnWith = await canvas(page).evaluate((element) =>
      (element as HTMLCanvasElement).getContext("webgl2") ? "webgl2" : "webgpu",
    );
    expect(drawnWith).toBe(backend);
    const image = decodePng(await canvas(page).screenshot());
    const colors = new Set<string>();
    for (let x = 0; x < 120; x += 1)
      for (let y = 0; y < 24; y += 1) colors.add(String(image.at(x, y)));
    expect(colors.size, "KEYS[] has ink on the canvas").toBeGreaterThan(8);

    // Existing history, then the way back to the live end.
    await viewport(page).evaluate((element) => element.scrollTo({ top: 0 }));
    await expect.poll(() => rows(page).then(([first]) => first)).toBe("HISTORY-000");
    await expect(page.getByText("Earliest available output")).toBeVisible();
    await page.getByRole("button", { name: "Back to latest" }).click();
    await expect.poll(() => screen(page)).toContain("KEYS[");
    await expect(page.getByRole("button", { name: "Back to latest" })).toHaveCount(0);

    // Typing in the page reaches nobody while it only observes.
    await viewport(page).click();
    await page.keyboard.type("zz");
    expect(await core.probe()).toMatchObject({ keys: before.keys, grid: before.grid });
    // Another client types, and its echo arrives here.
    core.update("a");
    await expect.poll(() => screen(page)).toContain(`KEYS[${before.keys}61]`);
    const after = await core.probe();
    expect(after).toMatchObject({ grid: before.grid, keys: `${before.keys}61` });
    expect(after.winches).toBe(before.winches);

    const stored = await storedText(page);
    expect(stored.length).toBeGreaterThan(0);
    for (const output of ["HISTORY-", "KEYS["]) expect(stored).not.toContain(output);
  });

test("a burst of output keeps the page responsive and ends on the right lines", async ({
  browser,
}) => {
  if (!core.runChild) throw new Error("The real core starts terminals.");
  const start = join(root, "burst-start");
  const address = core.runChild(null, "burst", ["python3", "-c", BURST, start]);
  const page = await openComputer(browser);
  await openTerminal(page, address);
  await expect.poll(() => screen(page)).toContain("READY");

  await page.evaluate(() => {
    const frames = { longest: 0, count: 0, last: performance.now(), running: true };
    Reflect.set(window, "__frames", frames);
    const step = (now: number) => {
      frames.longest = Math.max(frames.longest, now - frames.last);
      frames.last = now;
      frames.count += 1;
      if (frames.running) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
  writeFileSync(start, "");
  expect(existsSync(start)).toBe(true);
  await expect.poll(() => screen(page), { timeout: 60_000 }).toContain("BURST-DONE");
  const frames = await page.evaluate(() => {
    const value = Reflect.get(window, "__frames") as { longest: number; count: number };
    Object.assign(value, { running: false });
    return value;
  });
  test.info().annotations.push({ type: "frames", description: JSON.stringify(frames) });
  // Frames kept coming. The bound is a hang guard for shared machines, not a performance budget.
  expect(frames.longest).toBeLessThan(1000);

  const line = (number: number) => `burst ${String(number).padStart(6, "0")}`;
  const shown = (await rows(page)).filter((row) => row !== "");
  expect(shown.at(-1)).toBe("BURST-DONE");
  const numbered = shown.slice(0, -1);
  expect(numbered.length).toBeGreaterThan(5);
  expect(numbered).toEqual(numbered.map((_, index) => line(BURST_LINES - numbered.length + index)));

  // The oldest kept lines are consecutive too: nothing was skipped while screens were coalesced.
  await viewport(page).evaluate((element) => element.scrollTo({ top: 0 }));
  await expect(page.getByText("Earlier output exceeded retention limit")).toBeVisible();
  const oldest = await rows(page);
  const first = Number(oldest[0]?.slice("burst ".length));
  expect(oldest).toEqual(oldest.map((_, index) => line(first + index)));
});

test("a page that was hidden pauses with a reason and continues when shown", async ({
  browser,
}) => {
  const relay = await shapeSecureInboxRelay(linked.site.service.relayOrigin, 0);
  try {
    const page = await openComputer(browser, (opened) =>
      useRelayProxy(opened, linked.site.service.origin, relay),
    );
    await openTerminal(page);
    const { keys } = await core.probe();
    await expect.poll(() => screen(page)).toContain(`KEYS[${keys}]`);
    const setHidden = (hidden: boolean) =>
      page.evaluate((value) => {
        Object.defineProperty(document, "hidden", { configurable: true, get: () => value });
        document.dispatchEvent(new Event("visibilitychange"));
      }, hidden);
    await setHidden(true);
    relay.drop();
    await expect(page.getByRole("status").filter({ hasText: "Paused" })).toBeVisible();
    core.update("b");
    relay.restore();

    await setHidden(false);
    await expect(page.getByRole("status").filter({ hasText: "Observing" })).toBeVisible({
      timeout: 40_000,
    });
    await expect.poll(() => screen(page)).toContain(`KEYS[${keys}62]`);
  } finally {
    await relay.close();
  }
});

test("a browser without WebGPU and WebGL2 names the browsers that work", async ({ browser }) => {
  const page = await openComputer(browser, async (opened) => {
    await opened.addInitScript(() => {
      Reflect.deleteProperty(Navigator.prototype, "gpu");
      for (const prototype of [HTMLCanvasElement.prototype, OffscreenCanvas.prototype]) {
        const getContext = prototype.getContext as (...args: unknown[]) => unknown;
        Reflect.set(prototype, "getContext", function (this: unknown, ...args: unknown[]) {
          return args[0] === "webgl2" ? null : getContext.apply(this, args);
        });
      }
    });
  });
  await page.getByRole("list", { name: "Terminals" }).getByRole("link", { name: "t7" }).click();
  const notice = page.getByRole("alert");
  await expect(notice).toContainText("This browser cannot show terminals", { timeout: 20_000 });
  await expect(notice).toContainText("Chrome or Edge");
});
