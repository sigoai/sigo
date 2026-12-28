import { execFileSync } from "node:child_process";

import { expect } from "@playwright/test";
import { z } from "zod";

import type { NativeDesktopClient } from "./desktop-native-fixture.ts";

// Drives NSH views of the automation app the way a person does: mouse events go through the
// window by `testID`, and a context menu choice goes through the open NSMenu.

const openMenuSchema = z.object({
  items: z
    .array(z.object({ title: z.string(), enabled: z.boolean(), separator: z.boolean() }))
    .nullable(),
});

async function acted(client: NativeDesktopClient, method: string, params: Record<string, unknown>) {
  return Object.values((await client.call(method, params)) as Record<string, unknown>)[0];
}

/** Clicks the view with `testId` once it is on screen: its center, or `at`. */
export async function clickView(
  client: NativeDesktopClient,
  testId: string,
  button: "left" | "right" = "left",
  /** From the top left corner of the view; its center without it. */
  at?: readonly [x: number, y: number],
) {
  await expect
    .poll(() => acted(client, "test.window.clickElement", { testId, button, ...(at && { at }) }), {
      message: `click ${testId}`,
      timeout: 15_000,
    })
    .toBe(true);
}

/** Presses the icon of a Place, which shows its list and the page it was left on. */
export async function openPlace(
  client: NativeDesktopClient,
  place: "bots" | "terminals" | "workspaces",
) {
  await clickView(client, `navigation-${place}`);
  await expectViewVisible(client, `sidebar-list-${place}`);
}

/** Clicks the number of `line` (from 1) in the text of a file that is scrolled to its top. */
export async function clickFileLine(client: NativeDesktopClient, testId: string, line: number) {
  await clickView(client, testId, "left", [20, 8 + (line - 0.5) * 20]);
}

export async function expectViewVisible(client: NativeDesktopClient, testId: string) {
  await expect
    .poll(() => acted(client, "test.ui.visibleIds", {}), {
      message: `${testId} is visible`,
      timeout: 15_000,
    })
    .toContain(testId);
}

/** Waits for a message at the edge of the window and returns its title and description. */
export async function messageText(client: NativeDesktopClient): Promise<string> {
  let text = "";
  await expect
    .poll(
      async () => {
        const ids = (await acted(client, "test.ui.visibleIds", {})) as readonly string[];
        const testId = ids.findLast((id) => id.startsWith("toast-item-"));
        text = testId ? String(await acted(client, "test.window.elementText", { testId })) : "";
        return text;
      },
      { message: "a message is visible", timeout: 15_000 },
    )
    .not.toBe("");
  return text;
}

/** Clicks a text input, then commits `text` to it. A new dialog ignores a click in its first frames. */
export async function typeInto(client: NativeDesktopClient, testId: string, text: string) {
  await expect(async () => {
    await clickView(client, testId);
    // Focus follows the click through the app, not within the event.
    await expect
      .poll(() => acted(client, "test.ui.insertText", { testId, text }), { timeout: 3_000 })
      .toBe(true);
  }, `type into ${testId}`).toPass({ timeout: 20_000 });
}

async function menuRows(client: NativeDesktopClient): Promise<string[]> {
  const { items } = openMenuSchema.parse(await client.call("test.ui.openMenu"));
  return (items ?? []).map((item) =>
    item.separator ? "---" : `${item.title}${item.enabled ? "" : " (off)"}`,
  );
}

/**
 * Clicks `testId` and returns the rows of the native menu it opens: `---` for a separator,
 * ` (off)` after a disabled row. It clicks again when nothing opened, because a dialog ignores a
 * click in its first frames.
 */
export async function openMenuFrom(
  client: NativeDesktopClient,
  testId: string,
  button: "left" | "right" = "left",
): Promise<string[]> {
  let rows: string[] = [];
  await expect(async () => {
    await clickView(client, testId, button);
    await expect
      .poll(async () => (rows = await menuRows(client)).length, { timeout: 3_000 })
      .toBeGreaterThan(0);
  }, `a native menu opens from ${testId}`).toPass({ timeout: 20_000 });
  return rows;
}

/**
 * Chooses an enabled row of the open native menu, named after the submenus on the way to it, and
 * waits until the menu is closed.
 */
export async function chooseMenuItem(client: NativeDesktopClient, ...path: string[]) {
  expect(
    await acted(client, "test.ui.chooseMenuItem", { path }),
    `choose ${path.join(" > ")}`,
  ).toBe(true);
  await expect.poll(() => menuRows(client)).toEqual([]);
}

const pasteboard = () => execFileSync("pbpaste", { encoding: "utf8" });
const setPasteboard = (text: string) => execFileSync("pbcopy", { input: text });

/** Runs `copy`, expects `text` on the macOS clipboard, and puts back what was there. */
export async function expectCopied(copy: () => Promise<unknown>, text: string) {
  const before = pasteboard();
  try {
    await copy();
    await expect.poll(pasteboard).toBe(text);
  } finally {
    setPasteboard(before);
  }
}

/**
 * Runs `Copy terminal ID` and expects `terminalId` on the clipboard. An automation app writes
 * terminal text to a clipboard of its own, not to the one of the Mac.
 */
export async function expectTerminalIdCopied(client: NativeDesktopClient, terminalId: string) {
  await client.layoutDispatchIntent({ type: "copyTerminalId" });
  expect(await client.call("test.clipboard.get")).toMatchObject({
    current: { kind: "text", text: terminalId },
  });
}
