import { expect, test, type Page } from "@playwright/test";

import { rows, screen, viewport } from "./web-terminal-page.ts";
import {
  cellPoint,
  observing,
  takeControl,
  useWebTerminals,
  WINDOWS_CHROME,
} from "./web-terminal-program.ts";

// The mouse in the Web terminal (ADR-0096, ADR-0098): what a program that asks for it receives, and
// what selects, copies and opens links here. The rules themselves are tested in crates/sigo-terminal-input.

const { startProgram, openPage } = useWebTerminals("web-pointer");
test.describe.configure({ mode: "default" });
test.setTimeout(90_000);

const CLEAR = "\x1b[2J\x1b[H";
const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());

async function printed(page: Page, program: ReturnType<typeof startProgram>, text: string) {
  program.print(`${text}\r\nPRINTED`);
  await expect.poll(() => screen(page)).toContain("PRINTED");
}

async function moveTo(page: Page, size: string, col: number, row: number) {
  const { x, y } = await cellPoint(page, size, col, row);
  await page.mouse.move(x, y);
}

test("a program that asks for the mouse gets the press, the drag and the wheel", async ({
  browser,
}) => {
  const program = startProgram();
  const page = await openPage(browser, program.address);
  // Button events with motion while pressed, in SGR format.
  await printed(page, program, `${CLEAR}\x1b[?1002h\x1b[?1006h`);
  const box = await viewport(page).boundingBox();
  if (!box) throw new Error("no terminal");
  // The first press also takes control, and is not lost on the way.
  await page.mouse.click(box.x + 40, box.y + 40);
  await expect(observing(page)).toHaveCount(0);
  await program.nextMatching(String.raw`^\x1b\[<0;\d+;\d+M\x1b\[<0;\d+;\d+m$`);

  const size = program.size();
  await moveTo(page, size, 4, 2);
  await page.mouse.down();
  await moveTo(page, size, 6, 3);
  await page.mouse.up();
  await program.expectNew("\x1b[<0;5;3M\x1b[<32;7;4M\x1b[<0;7;4m");

  await page.keyboard.down("Alt");
  await page.mouse.click(...(await point(page, size, 1, 1)), { button: "right" });
  await page.keyboard.up("Alt");
  await program.expectNew("\x1b[<10;2;2M\x1b[<10;2;2m");

  await moveTo(page, size, 9, 5);
  await page.mouse.wheel(0, 100);
  await program.nextMatching(String.raw`^(\x1b\[<65;10;6M)+$`);
  await page.mouse.wheel(0, -100);
  await program.nextMatching(String.raw`^(\x1b\[<64;10;6M)+$`);
});

async function point(page: Page, size: string, col: number, row: number) {
  const { x, y } = await cellPoint(page, size, col, row);
  return [x, y] as const;
}

test("Observing, the wheel only scrolls the history; in control, a full-screen program gets it", async ({
  browser,
}) => {
  const program = startProgram();
  const page = await openPage(browser, program.address);
  const lines = Array.from({ length: 200 }, (_, line) => `line ${line}`).join("\r\n");
  await printed(page, program, `\x1b[?1000h\x1b[?1006h${CLEAR}${lines}`);
  await viewport(page).hover();
  await page.mouse.wheel(0, -600);
  await expect(page.getByRole("button", { name: "Back to latest" })).toBeVisible();
  await expect.poll(() => screen(page)).not.toContain("PRINTED");
  await expect(observing(page)).toBeVisible();
  expect(program.received()).toHaveLength(0);

  // Without mouse reporting, the wheel stands for the arrow keys on the alternate screen.
  await page.getByRole("button", { name: "Back to latest" }).click();
  await printed(page, program, `\x1b[?1000l\x1b[?1049h${CLEAR}`);
  await viewport(page).hover();
  await page.mouse.wheel(0, 100);
  await page.waitForTimeout(300);
  expect(program.received()).toHaveLength(0);
  await takeControl(page);
  await page.mouse.wheel(0, 100);
  await program.nextMatching(String.raw`^(\x1b\[B)+$`);
  await page.mouse.wheel(0, -100);
  await program.nextMatching(String.raw`^(\x1b\[A)+$`);
});

test("dragging, double and triple clicks select characters, words and wrapped lines", async ({
  browser,
}) => {
  const program = startProgram();
  const page = await openPage(browser, program.address);
  await takeControl(page);
  const size = program.size();
  const [cols = 0] = size.split("x").map(Number);
  const long = `${"a".repeat(cols - 3)} wrapped-word end`;
  await printed(page, program, `${CLEAR}你好 world 再见\r\n${long}`);

  // Half of a wide character selects all of it.
  await moveTo(page, size, 2, 0);
  await page.mouse.down();
  await moveTo(page, size, 6, 0);
  await page.mouse.up();
  await page.keyboard.press("Meta+c");
  await expect.poll(() => clipboard(page)).toBe("好 wo");

  // The marks are only pixels, so compare those of the word.
  const from = await cellPoint(page, size, 5, 0);
  const to = await cellPoint(page, size, 9, 0);
  const word = { x: from.x - 4, y: from.y - 4, width: to.x - from.x + 8, height: 8 };
  await page.mouse.click(...(await point(page, size, 0, 5)));
  const plain = await page.screenshot({ clip: word });
  await page.mouse.dblclick(...(await point(page, size, 7, 0)));
  await expect.poll(async () => plain.equals(await page.screenshot({ clip: word }))).toBe(false);
  await page.keyboard.press("Meta+c");
  await expect.poll(() => clipboard(page)).toBe("world");

  // The word starts in the last two columns and goes on in the next row.
  await page.mouse.dblclick(...(await point(page, size, 3, 2)));
  await page.keyboard.press("Meta+c");
  await expect.poll(() => clipboard(page)).toBe("wrapped-word");

  await page.mouse.click(...(await point(page, size, 3, 2)), { clickCount: 3 });
  await page.keyboard.press("Meta+c");
  await expect.poll(() => clipboard(page)).toBe(long);
  expect(program.received()).toHaveLength(0);
});

test("outside macOS Ctrl+Shift+C copies the selection, and Ctrl+C goes to the program", async ({
  browser,
}) => {
  const program = startProgram();
  const page = await openPage(browser, program.address, WINDOWS_CHROME);
  await takeControl(page);
  await printed(page, program, `${CLEAR}copy this`);
  await page.mouse.dblclick(...(await point(page, program.size(), 6, 0)));
  await page.keyboard.press("Control+Shift+C");
  await expect.poll(() => clipboard(page)).toBe("this");
  await page.keyboard.press("Control+c");
  await program.expectNew("\x03");
});

test("a program copies while it is used, and its stored output does not copy again", async ({
  browser,
}) => {
  const program = startProgram();
  const page = await openPage(browser, program.address);
  const osc52 = (text: string) => `\x1b]52;c;${Buffer.from(text).toString("base64")}\x07`;
  await takeControl(page);
  await page.keyboard.type("y");
  await program.expectNew("y");
  await printed(page, program, osc52("from the program"));
  await expect.poll(() => clipboard(page)).toBe("from the program");

  await page.evaluate(() => navigator.clipboard.writeText("mine"));
  await page.reload();
  await expect.poll(() => screen(page)).toContain("PRINTED");
  await takeControl(page);
  await page.waitForTimeout(500);
  expect(await clipboard(page)).toBe("mine");
});

test("Command-click opens a web link without taking control, and no other kind of link", async ({
  browser,
}) => {
  const program = startProgram();
  const page = await openPage(browser, program.address);
  await page
    .context()
    .route("https://docs.example/**", (route) => route.fulfill({ body: "opened" }));
  const link = (url: string, text: string) => `\x1b]8;;${url}\x1b\\${text}\x1b]8;;\x1b\\`;
  await printed(
    page,
    program,
    `${CLEAR}${link("https://docs.example/a", "docs")}\r\nhttps://docs.example/b\r\n${link("javascript:alert(1)", "script")}\r\n${link("file:///etc/passwd", "file")}`,
  );
  await expect.poll(() => program.size()).toMatch(/^\d+x\d+$/);
  const spot = (row: number) => point(page, program.size(), 1, row);

  await page.keyboard.down("Meta");
  for (const [row, path] of [
    [0, "a"],
    [1, "b"],
  ] as const) {
    const opened = page.context().waitForEvent("page");
    await page.mouse.click(...(await spot(row)));
    const target = await opened;
    await expect(target).toHaveURL(`https://docs.example/${path}`);
    expect(await target.evaluate(() => window.opener)).toBeNull();
    await target.close();
  }
  const before = page.context().pages().length;
  await page.mouse.click(...(await spot(2)));
  await page.mouse.click(...(await spot(3)));
  await page.keyboard.up("Meta");
  await page.waitForTimeout(500);
  expect(page.context().pages()).toHaveLength(before);
  await expect(observing(page)).toBeVisible();
  // Without the key, the click takes control and opens nothing.
  await page.mouse.click(...(await spot(0)));
  await expect(observing(page)).toHaveCount(0);
  expect(page.context().pages()).toHaveLength(before);
});

test("reading history keeps its place while old lines are dropped", async ({ browser }) => {
  const program = startProgram();
  const page = await openPage(browser, program.address);
  const block = (from: number, count: number) =>
    Array.from({ length: count }, (_, at) => `row ${from + at}`).join("\r\n");
  // More than the browser keeps, so every new line drops an old one. The reader is in the middle of
  // several thousand lines, and fewer than half of them are replaced.
  program.print(`${CLEAR}${block(0, 14_000)}\r\nFULL`);
  await expect.poll(() => screen(page), { timeout: 30_000 }).toContain("FULL");
  await viewport(page).evaluate((element) =>
    element.scrollTo({ top: Math.round(element.scrollHeight / 2) }),
  );
  await expect.poll(() => screen(page)).not.toContain("FULL");
  await page.waitForTimeout(300);
  const before = await rows(page);
  program.print(`\r\n${block(20_000, 1500)}\r\nMORE`);
  await page.waitForTimeout(2000);
  expect(await rows(page)).toEqual(before);
  await page.getByRole("button", { name: "Back to latest" }).click();
  await expect.poll(() => screen(page)).toContain("MORE");
});
