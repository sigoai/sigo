import { mkdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  changedFiles,
  changesSheet,
  filePane,
  filePeek,
  row,
  showRail,
  useWebFiles,
} from "./web-files-page.ts";
import { sidebarOf } from "./web-shell-page.ts";
import { input, observing, panes, terminal } from "./web-space-page.ts";
import { space, splitSpace, writeSpaces } from "./web-spaces.ts";
import { screen } from "./web-terminal-page.ts";
import { cellPoint, MAC_CHROME, WINDOWS_CHROME } from "./web-terminal-program.ts";

// Where the keyboard is after something over the panes leaves, and which keys a program gets under it
// (SIGO-1269), on a real isolated core behind the local Relay. The programs log every byte they get.

const files = useWebFiles("web-keyboard-place");
test.describe.configure({ mode: "default" });
test.setTimeout(120_000);

const agentScript = fileURLToPath(new URL("./web-inbox-agent.py", import.meta.url));
const OBSERVING_PEEK = "Observing. Type to take over.";

const focusedPane = (page: Page) => page.locator('[data-slot="pane"][data-focused="true"]:visible');
const hasKeyboard = (scope: Locator) =>
  scope.evaluate((element) => element.contains(document.activeElement));
const scratch = (page: Page) => page.locator('[data-slot="scratch-sheet"]');
const terminalPeek = (page: Page) => page.locator('[data-slot="terminal-peek"]');
const palette = (page: Page) => page.getByRole("dialog", { name: "Command palette" });
const inboxRow = (page: Page, agent: string) =>
  sidebarOf(page)
    .locator('[data-slot="sidebar-inbox"] [data-slot="inbox-row"]')
    .filter({ hasText: agent });

let agents = 0;
/** An agent at work, which has a row in the Inbox. */
function startAgent() {
  const { runChild } = files.core();
  if (!runChild) throw new Error("The real core starts terminals.");
  const directory = join(files.repo().repoDir, "..", "agents");
  mkdirSync(directory, { recursive: true });
  agents += 1;
  const name = `helper-${agents}`;
  const address = runChild(
    null,
    name,
    ["python3", "-u", agentScript, directory, name],
    files.repo().repoDir,
  );
  const typed = join(directory, `${name}.typed`);
  return { name, address, typed: () => (existsSync(typed) ? readFileSync(typed, "utf8") : "") };
}

async function takePane(page: Page, index = 0) {
  const pane = panes(page).nth(index);
  await expect(observing(pane)).toBeVisible({ timeout: 20_000 });
  await terminal(pane).click();
  await expect(observing(pane)).toHaveCount(0);
  await expect(input(pane)).toBeFocused();
}

/** Opens a terminal without a pane, from the palette. */
async function peekTerminal(page: Page, paletteKey: string, name: string) {
  await page.keyboard.press(paletteKey);
  await palette(page).getByRole("combobox").fill(name);
  await expect(palette(page).getByRole("option", { name }).first()).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(terminalPeek(page).getByText(OBSERVING_PEEK)).toBeVisible({ timeout: 20_000 });
  await expect(input(terminalPeek(page))).toBeFocused();
}

/**
 * Where the keyboard is right as `selector` leaves the page, before the browser can handle another
 * key: a key that comes before the keyboard is back is lost.
 */
async function watchLeaving(page: Page, selector: string) {
  await page.evaluate((what) => {
    const shown = () =>
      [...document.querySelectorAll(what)].some((element) => !element.closest("[hidden]"));
    if (!shown()) throw new Error(`${what} is not on the page.`);
    Reflect.set(window, "__keyboardAfter", "still there");
    const observer = new MutationObserver(() => {
      if (shown()) return;
      observer.disconnect();
      const pane = document.activeElement?.closest('[data-slot="pane"][data-focused="true"]');
      Reflect.set(window, "__keyboardAfter", pane ? "focused pane" : "elsewhere");
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden"],
    });
  }, selector);
  return () => page.evaluate(() => String(Reflect.get(window, "__keyboardAfter")));
}

test("the keyboard is back in the terminal when what lay over it leaves the page", async ({
  browser,
}) => {
  const { repoDir } = files.repo();
  const [placed, loose, agent] = [
    files.startProgram(repoDir),
    files.startProgram(repoDir),
    startAgent(),
  ];
  await writeSpaces(files.core().socketPath, [
    space("work", placed.address),
    space("agent", agent.address),
  ]);
  const page = await files.openSpace(browser, "work", { userAgent: MAC_CHROME });
  await takePane(page);
  let typed = "";
  /** Types a letter at once, which the program under it gets. */
  async function typeOn(letter: string) {
    await page.keyboard.type(letter);
    typed += letter;
    await expect.poll(placed.received).toBe(typed);
  }

  for (const [key, letter] of [
    ["Meta+k", "a"],
    ["Escape", "b"],
  ] as const) {
    await page.keyboard.press("Meta+k");
    await expect(palette(page).getByRole("combobox")).toBeFocused();
    const after = await watchLeaving(page, "[data-command-palette]");
    await page.keyboard.press(key);
    await expect.poll(after, `the palette closed with ${key}`).toBe("focused pane");
    await typeOn(letter);
  }

  await page.keyboard.press("Meta+j");
  await expect(input(scratch(page))).toBeFocused({ timeout: 20_000 });
  const afterScratch = await watchLeaving(page, '[data-slot="scratch-sheet"]');
  await page.keyboard.press("Meta+j");
  await expect.poll(afterScratch, "Scratch").toBe("focused pane");
  await typeOn("c");

  await peekTerminal(page, "Meta+k", loose.name);
  const afterPeek = await watchLeaving(page, '[data-slot="terminal-peek"]');
  await page.keyboard.press("Escape");
  await expect.poll(afterPeek, "the terminal peek").toBe("focused pane");
  await typeOn("d");

  await showRail(page, "Files");
  await row(page, "README.md").click();
  await expect(filePeek(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(filePeek(page)).toHaveCount(0);
  expect(loose.received()).toBe("");

  // The question before a close.
  await sidebarOf(page).locator('[data-slot="space-row"][data-space-id="agent"]').click();
  await takePane(page);
  await page.keyboard.press("Meta+Alt+x");
  await expect(page.getByRole("alertdialog")).toBeVisible();
  const afterQuestion = await watchLeaving(page, "[role=alertdialog]");
  await page.keyboard.press("Escape");
  await expect.poll(afterQuestion, "the question before a close").toBe("focused pane");
  await page.keyboard.type("e");
  await expect.poll(agent.typed).toBe("e");
});

test("a file that becomes a pane has the keyboard, and not the terminal it came from", async ({
  browser,
}) => {
  const { repoDir } = files.repo();
  const program = files.startPrinter(repoDir);
  await writeSpaces(files.core().socketPath, [space("work", program.address)]);
  const page = await files.openSpace(browser, "work");
  await expect(observing(page)).toBeVisible({ timeout: 20_000 });
  program.print(`\x1b[2J\x1b[H${repoDir}/README.md\r\nPRINTED`);
  await expect.poll(() => screen(page)).toContain("PRINTED");
  await terminal(page).focus();
  const { x, y } = await cellPoint(page, program.size(), 3, 0);
  await page.keyboard.down("Meta");
  await page.mouse.click(x, y);
  await page.keyboard.up("Meta");
  await expect(filePeek(page).getByRole("heading").first()).toHaveText("README.md");
  await filePeek(page).getByRole("button", { name: "Open as pane" }).click();
  await expect(filePane(page)).toBeVisible({ timeout: 15_000 });
  await expect(filePeek(page)).toHaveCount(0);
  await expect(focusedPane(page).locator('[data-slot="file-pane"]')).toBeVisible();
  await expect.poll(() => hasKeyboard(focusedPane(page))).toBe(true);
  await page.keyboard.type("zz");
  await page.waitForTimeout(700);
  expect(program.received()).toHaveLength(0);
  await expect(observing(page)).toBeVisible();
});

test("a changed file that becomes a pane has the keyboard", async ({ browser }) => {
  const { repoDir } = files.repo();
  writeFileSync(join(repoDir, "README.md"), "# Changed\n");
  const program = files.startProgram(repoDir);
  await writeSpaces(files.core().socketPath, [space("work", program.address)]);
  const page = await files.openSpace(browser, "work");
  await takePane(page);
  await showRail(page, "Changes");
  await changedFiles(page).filter({ hasText: "README.md" }).first().click();
  await expect(changesSheet(page).locator('[data-slot="changes-current"]')).toHaveText("README.md");
  await changesSheet(page).getByRole("button", { name: "Open as pane" }).click();
  await expect(filePane(page)).toBeVisible({ timeout: 15_000 });
  await expect(changesSheet(page)).toHaveCount(0);
  await expect(focusedPane(page).locator('[data-slot="file-pane"]')).toBeVisible();
  await expect.poll(() => hasKeyboard(focusedPane(page))).toBe(true);
  await page.keyboard.type("zz");
  await page.waitForTimeout(700);
  expect(program.received()).toBe("");
});

test("an agent opened from the Inbox comes out from under a file peek, with the keyboard", async ({
  browser,
}) => {
  const [first, second] = [startAgent(), startAgent()];
  await writeSpaces(files.core().socketPath, [splitSpace("work", first.address, second.address)]);
  const page = await files.openSpace(browser, "work");
  await expect(inboxRow(page, second.name)).toBeVisible({ timeout: 20_000 });
  await takePane(page);
  await showRail(page, "Files");
  // The other pane, and then the one that is in front already.
  for (const [agent, letter] of [
    [second, "b"],
    [second, "c"],
    [first, "a"],
  ] as const) {
    await row(page, "README.md").click();
    await expect(filePeek(page)).toBeVisible();
    await inboxRow(page, agent.name).click();
    await expect(filePeek(page)).toHaveCount(0);
    await expect(input(focusedPane(page))).toBeFocused();
    const before = agent.typed();
    await page.keyboard.type(letter);
    await expect.poll(agent.typed).toBe(before + letter);
  }
  expect([first.typed(), second.typed()]).toEqual(["a", "bc"]);
});

test("a file opened from a Scratch that is as high as the panes lies on top", async ({
  browser,
}) => {
  const program = files.startProgram(files.repo().repoDir);
  await writeSpaces(files.core().socketPath, [space("work", program.address)]);
  const page = await files.openSpace(browser, "work", { userAgent: MAC_CHROME });
  await takePane(page);
  await showRail(page, "Files");
  await terminal(panes(page).first()).click();
  await page.keyboard.press("Meta+j");
  await expect(input(scratch(page))).toBeFocused({ timeout: 20_000 });
  await scratch(page).getByRole("button", { name: "Make larger" }).click();
  await row(page, "README.md").click();
  await expect(filePeek(page)).toBeVisible();
  // The heading and its buttons are what a person needs to see and to press.
  const onTop = () =>
    filePeek(page)
      .getByRole("button", { name: "Open as pane" })
      .evaluate((button) => {
        const { x, y, width, height } = button.getBoundingClientRect();
        const found = document.elementFromPoint(x + width / 2, y + height / 2);
        return found
          ?.closest("[data-slot$=peek], [data-slot=scratch-sheet]")
          ?.getAttribute("data-slot");
      });
  await expect.poll(onTop).toBe("file-peek");
  await expect(scratch(page).getByRole("button", { name: "Make larger" })).toBeVisible();
});

test("on Windows, keys for tabs and panes reach no program in a peek or in Scratch", async ({
  browser,
}) => {
  const { repoDir } = files.repo();
  const [placed, loose] = [files.startProgram(repoDir), files.startProgram(repoDir)];
  await writeSpaces(files.core().socketPath, [space("work", placed.address)]);
  const page = await files.openSpace(browser, "work", { userAgent: WINDOWS_CHROME });
  await takePane(page);
  const blocked = ["Control+Shift+ArrowRight", "Control+Shift+Digit2", "Control+Shift+Backspace"];

  await peekTerminal(page, "Control+Shift+K", loose.name);
  await page.waitForTimeout(500);
  const sizes = loose.sizes();
  for (const key of blocked) await page.keyboard.press(key);
  await page.waitForTimeout(700);
  expect(loose.received()).toBe("");
  expect(loose.sizes()).toEqual(sizes);
  await expect(terminalPeek(page).getByText(OBSERVING_PEEK)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(terminalPeek(page)).toHaveCount(0);

  await page.keyboard.press("Control+Backquote");
  await expect(input(scratch(page))).toBeFocused({ timeout: 20_000 });
  const typed = join(repoDir, "typed.txt");
  await page.keyboard.type(`cat > ${typed}\n`);
  await expect.poll(() => existsSync(typed), { timeout: 20_000 }).toBe(true);
  for (const key of blocked) await page.keyboard.press(key);
  await page.keyboard.type("end\n");
  await page.keyboard.press("Control+d");
  await expect.poll(() => readFileSync(typed, "utf8")).toContain("end\n");
  expect(readFileSync(typed, "utf8")).toBe("end\n");
  await expect(panes(page)).toHaveCount(1);
  expect(placed.received()).toBe("");
});
