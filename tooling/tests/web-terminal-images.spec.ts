import { readFileSync } from "node:fs";

import { expect, test, type Page } from "@playwright/test";

import { multiChunkPng, pastedPath, pasteImage } from "./clipboard-image-fixture.ts";
import { withClipboardMachine } from "./clipboard-machine-fixture.ts";
import { startLinkedEnvironment } from "./linked-environment.ts";
import { storedText } from "./stored-text.ts";
import {
  input,
  observing,
  openTerminal,
  paste,
  screen,
  takeControl,
  viewport,
} from "./web-terminal-page.ts";
import { useWebTerminals } from "./web-terminal-program.ts";

// Images that go from the browser to a program (ADR-0027, ADR-0098, SIGO-1279): a real isolated core,
// a real Host daemon and the local Relay, behind a proxy that makes uploads slow or cuts them off.
// The clipboard and the drag are DOM events here; a real one from Finder or Explorer needs a person.

const terminals = useWebTerminals("web-images");
test.describe.configure({ mode: "default" });
test.setTimeout(120_000);

const image = multiChunkPng();
/** About 20 chunks, so it takes several round trips. */
const large = multiChunkPng(160_000);
/** About 3 MB: it takes several seconds where a round trip takes 0.3 s. */
const huge = multiChunkPng(750_000);
/** The core quotes the path for a shell. */
const QUOTED = /'([^']+)'/u;

const status = (page: Page, text: string) => page.getByRole("status").filter({ hasText: text });
const waiting = (page: Page) =>
  page.getByRole("status").filter({ hasText: /Reconnecting|Computer offline/ });
const uploading = (page: Page) => status(page, "Uploading image");
const notice = (page: Page) =>
  viewport(page).locator("xpath=..").getByRole("alert").filter({ visible: true });

/** Drops files on the terminal, as Chromium reports a drag from the desktop. */
async function drop(page: Page, files: { name: string; type: string; bytes: Buffer }[]) {
  return viewport(page).evaluate(
    (host, list) => {
      const dataTransfer = new DataTransfer();
      for (const { name, type, data } of list)
        dataTransfer.items.add(
          new File([Uint8Array.from(atob(data), (char) => char.charCodeAt(0))], name, { type }),
        );
      return ["dragenter", "dragover", "drop"].map(
        (kind) =>
          !host.dispatchEvent(
            new DragEvent(kind, { bubbles: true, cancelable: true, dataTransfer }),
          ),
      );
    },
    files.map(({ name, type, bytes }) => ({ name, type, data: bytes.toString("base64") })),
  );
}

function landed(text: string): Buffer {
  const path = QUOTED.exec(text)?.[1];
  if (!path) throw new Error(`No pasted path in ${JSON.stringify(text)}`);
  return readFileSync(path);
}

async function open(browser: Parameters<typeof terminals.openPage>[0], delayMs?: number) {
  const program = terminals.startProgram();
  program.print("\x1b[?2004h");
  const relay = delayMs === undefined ? undefined : await terminals.shapeRelay(delayMs);
  const page = await terminals.openPage(browser, program.address, undefined, relay);
  return { program, page, relay };
}

test("a pasted image takes control and reaches the program whole, and leaves nothing in the browser", async ({
  browser,
}) => {
  const { program, page } = await open(browser);
  await expect(observing(page)).toBeVisible();
  await input(page).focus();
  await pasteImage(input(page), image);
  // The text next to the image on the clipboard is not pasted.
  const text = await program.nextMatching(String.raw`^\x1b\[200~'[^']+'\x1b\[201~$`);
  expect(landed(text)).toEqual(image);
  await expect(observing(page)).toHaveCount(0);
  await expect(uploading(page)).toHaveCount(0);
  await expect(notice(page)).toHaveCount(0);
  await page.keyboard.type("x");
  await program.expectNew("x");

  const stored = await storedText(page);
  expect(stored).not.toContain("sigosigosigo");
  expect(stored).not.toContain(image.toString("base64").slice(100, 160));
});

test("dropped images arrive in order, and another file is refused and never opened", async ({
  browser,
}) => {
  const { program, page } = await open(browser);
  const url = page.url();
  const png = (name: string, bytes: Buffer) => ({ name, type: "image/png", bytes });
  expect(await drop(page, [png("a.png", image), png("b.png", large)])).toEqual([true, true, true]);
  const text = await program.nextMatching(
    String.raw`^\x1b\[200~'[^']+'\x1b\[201~ \x1b\[200~'[^']+'\x1b\[201~ $`,
  );
  const [first = "", second = ""] = text.split("\x1b[201~ ");
  expect(landed(`${first}\x1b[201~`)).toEqual(image);
  expect(landed(`${second}\x1b[201~`)).toEqual(large);
  await expect(input(page)).toBeFocused();

  await drop(page, [{ name: "a.pdf", type: "application/pdf", bytes: Buffer.from("%PDF") }]);
  await expect(notice(page)).toContainText("Only images can be added");
  await page.getByRole("button", { name: "Dismiss" }).click();
  await expect(notice(page)).toHaveCount(0);
  await drop(page, [png("big.png", Buffer.alloc(8 * 1024 * 1024 + 1))]);
  await expect(notice(page)).toContainText("Images must be 8 MiB or smaller");
  await drop(page, [png("broken.png", Buffer.from("not a PNG"))]);
  await expect(notice(page)).toContainText("Use a PNG, JPEG, GIF or WebP image");
  await page.keyboard.type("x");
  await program.expectNew("x");
  expect(page.url()).toBe(url);
});

test("typing goes on while an image uploads, in order and without a gap", async ({ browser }) => {
  const { program, page } = await open(browser, 150);
  await takeControl(page);
  await pasteImage(input(page), huge);
  await expect(uploading(page)).toBeVisible();
  let typed = "";
  for (const key of "the quick brown fox 0123456789") {
    await page.keyboard.type(key);
    typed += key;
  }
  await paste(page, "pasted text");
  // Everything typed is there before the image is, so nothing waited for it.
  await program.expectNew(`${typed}\x1b[200~pasted text\x1b[201~`);
  await expect(uploading(page)).toBeVisible();
  await expect(uploading(page)).toHaveCount(0, { timeout: 60_000 });
  const text = await program.nextMatching(String.raw`^\x1b\[200~'[^']+'\x1b\[201~$`);
  expect(landed(text)).toEqual(huge);
  await page.keyboard.type("z");
  await program.expectNew("z");
});

test("Cancel ends an upload, and typing goes on", async ({ browser }) => {
  const { program, page } = await open(browser, 150);
  await takeControl(page);
  await pasteImage(input(page), huge);
  await uploading(page).locator("xpath=..").getByRole("button", { name: "Cancel" }).click();
  await expect(uploading(page)).toHaveCount(0);
  await input(page).focus();
  await page.keyboard.type("after");
  await program.expectNew("after");
  await page.waitForTimeout(1_500);
  await program.expectNew("");
  await expect(notice(page)).toHaveCount(0);
});

test("a lost connection ends the upload with the next step, and nothing is sent again", async ({
  browser,
}) => {
  const { program, page, relay } = await open(browser, 150);
  await takeControl(page);
  await pasteImage(input(page), huge);
  await expect(uploading(page)).toBeVisible();
  await page.waitForTimeout(500);
  relay?.drop();
  await expect(notice(page)).toContainText("Paste the image again");
  await expect(uploading(page)).toHaveCount(0);
  await expect(waiting(page)).toBeVisible();
  relay?.restore();
  await expect(waiting(page)).toHaveCount(0, { timeout: 20_000 });
  await expect(observing(page)).toHaveCount(0);
  await page.keyboard.type("k");
  await program.expectNew("k");
  await page.waitForTimeout(1_500);
  await program.expectNew("");

  await pasteImage(input(page), image);
  const text = await program.nextMatching(String.raw`^\x1b\[200~'[^']+'\x1b\[201~$`);
  expect(landed(text)).toEqual(image);
  await expect(notice(page)).toHaveCount(0);
});

test("another device that takes control ends the upload with the next step", async ({
  browser,
}) => {
  const { program, page } = await open(browser, 150);
  await takeControl(page);
  await pasteImage(input(page), huge);
  await expect(uploading(page)).toBeVisible();
  const other = await page.context().newPage();
  await other.goto(page.url().replace(/\/terminals\/[^?]*/u, ""));
  await openTerminal(other, program.address);
  await takeControl(other);
  await expect(notice(page)).toContainText("Take control, then paste the image again");
  await expect(uploading(page)).toHaveCount(0);
  await other.keyboard.type("o");
  await program.expectNew("o");
  await other.waitForTimeout(1_500);
  await program.expectNew("");
});

test("an image reaches a program on a Remote machine", async ({ browser }) => {
  const hc = process.env.SIGO_TEST_HC;
  if (!hc) throw new Error("The file is skipped without a core.");
  await withClipboardMachine(hc, async ({ root, source, destination, targetFiles }) => {
    const linked = await startLinkedEnvironment({ browser, root, coreSocket: source.socketPath });
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await linked.signIn(page);
      await page.goto(linked.remoteHref);
      await openTerminal(page, "target · t7");
      await expect.poll(() => screen(page)).toMatch(/\S/);
      await takeControl(page);
      const before = await destination.probe();
      const host = await source.probe();
      await pasteImage(input(page), image);
      await expect
        .poll(async () => (await destination.probe()).keys.length)
        .toBeGreaterThan(before.keys.length);
      const path = pastedPath(before.keys, (await destination.probe()).keys);
      expect(path.startsWith(targetFiles)).toBe(true);
      expect(readFileSync(path)).toEqual(image);
      expect((await source.probe()).keys).toBe(host.keys);
    } finally {
      await context.close();
      await linked.dispose();
    }
  });
});
