import { mkdtempSync, rmSync } from "node:fs";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { CREATE_TASK_MUTATION } from "../../contexts/tasks/src/contract.ts";
import { cleanUp } from "./core-fixture.ts";
import {
  skipWithoutDesktop,
  startDesktopWorkspace,
  type Stops,
} from "./desktop-native-workspace-fixture.ts";

// Command+F finds in what is in front (Design Decision 0281): in the terminal, or in the Task list of the page. Presses
// real NSEvents, because the terminal, the page and the window compete for the same key.

const KEY = {
  find: { text: "f", keyCode: 3, command: true },
  escape: { text: "\u001b", keyCode: 53 },
  z: { text: "z", keyCode: 6 },
  q: { text: "q", keyCode: 12 },
} as const;
const MENU_ITEM = ["View", "Find in view  \u2318F"] as const;

test.describe("native Desktop Find in view @desktop-native", () => {
  let root: string | undefined;
  const stops: Stops = [];

  test.afterEach(async () => {
    await cleanUp(...stops.splice(0));
    if (root) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  test("the key searches the terminal with the keyboard, and opens Find in view over a Task list", async () => {
    skipWithoutDesktop();
    root = mkdtempSync("/tmp/sigo-find-");
    const { desktop, mutate } = await startDesktopWorkspace(root, stops);
    const { client } = desktop;
    for (const title of ["Checkout retry", "Refund report"])
      await mutate(CREATE_TASK_MUTATION, { id: crypto.randomUUID(), title });
    const pane = (await client.layoutSnapshot()).focusedPaneId ?? "";

    const press = (key: (typeof KEY)[keyof typeof KEY], holder: string) =>
      expect
        .poll(() =>
          client.call("test.window.keyDown", {
            windowPaneId: pane,
            expectedPaneId: holder,
            ...key,
          }),
        )
        .toEqual({ firstResponderPaneId: holder });
    const terminalSearch = () =>
      client.call("test.window.elementLabel", { testId: `terminal-search-${pane}` });
    /** The field of the list: its text, and whether it has the keyboard. */
    const field = () =>
      client.webviewEval(`(() => {
        const input = document.querySelector('input[aria-label="Find in view"]');
        return input && { text: input.value, focused: document.activeElement === input };
      })()`);
    const shows = (text: string) =>
      client.webviewEval(`document.body.innerText.includes(${JSON.stringify(text)})`);
    const menuItem = (choose = false) => client.applicationMenuItem(MENU_ITEM, choose);

    // The terminal has the keyboard, and there is no list to look in.
    await client.call("test.window.clickTerminal", { paneId: pane });
    await press(KEY.find, pane);
    await expect.poll(terminalSearch).toEqual({ label: "Find in terminal" });
    expect(await menuItem()).toBe(false);
    await press(KEY.escape, "textInput");
    await expect.poll(terminalSearch).toEqual({ label: null });

    await client.webviewOpenTab({ tabId: "tasks", route: "/payments/tasks", title: "Tasks" });
    await expect
      .poll(async () => (await client.webviewState()).host.kind, { timeout: 25_000 })
      .toBe("ready");
    await expect.poll(() => shows("Checkout retry"), { timeout: 25_000 }).toBe(true);
    await expect.poll(() => menuItem()).toBe(true);
    // Updates is a View of the same page, and has no list to look in.
    await client.webviewOpenTab({
      tabId: "tasks",
      route: "/payments/tasks?view=updates",
      title: "Updates",
    });
    await expect.poll(() => menuItem()).toBe(false);
    await client.webviewOpenTab({ tabId: "tasks", route: "/payments/tasks", title: "Tasks" });
    await expect.poll(() => menuItem()).toBe(true);

    // The page has the keyboard.
    await expect
      .poll(async () => (await client.webviewFocus({ target: "webview" })).focused)
      .toBe(true);
    await press(KEY.find, "webview");
    await expect.poll(field).toEqual({ text: "", focused: true });
    await press(KEY.escape, "webview");
    await expect.poll(field).toBeNull();

    // The sidebar has it: the page gets it with the field, so the next letter goes into the field.
    const environmentId = (await client.daemonHello()).daemon?.environmentId ?? "";
    await client.call("test.window.clickElement", {
      testId: `sidebar-row-computer:${environmentId}`,
    });
    await press(KEY.find, "shell");
    await expect.poll(field).toEqual({ text: "", focused: true });
    await press(KEY.z, "webview");
    await press(KEY.q, "webview");
    await expect.poll(field).toEqual({ text: "zq", focused: true });
    expect(await terminalSearch()).toEqual({ label: null });

    // Nothing matches: the search of everything is the palette of the window, with the same words.
    await expect.poll(() => shows("Search all Workspaces")).toBe(true);
    await client.webviewEval(`(() => {
      const button = [...document.querySelectorAll("button")].find((item) =>
        item.textContent?.includes("Search all Workspaces"));
      button?.click();
      return Boolean(button);
    })()`);
    await expect
      .poll(async () =>
        z
          .object({ palette: z.object({ open: z.boolean() }), paletteQuery: z.string() })
          .parse(await client.call("shortcuts.snapshot")),
      )
      .toEqual({ palette: { open: true }, paletteQuery: "zq" });
    const path = test.info().outputPath("search-everywhere.png");
    await client.windowScreenshot({ path });
    await test.info().attach("search-everywhere", { path, contentType: "image/png" });
    // The first Escape of the palette clears it, the second one closes it.
    await press(KEY.escape, "textInput");
    await press(KEY.escape, "textInput");
    await expect
      .poll(async () =>
        z
          .object({ palette: z.object({ open: z.boolean() }) })
          .parse(await client.call("shortcuts.snapshot")),
      )
      .toEqual({ palette: { open: false } });
    await expect.poll(field).toMatchObject({ text: "zq" });

    // The menu opens it too.
    await client.webviewFocus({ target: "webview" });
    await menuItem(true);
    await expect.poll(field).toEqual({ text: "zq", focused: true });
  });
});
