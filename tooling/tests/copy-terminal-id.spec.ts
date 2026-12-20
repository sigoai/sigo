import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { machineProbeName, withClipboardMachine } from "./clipboard-machine-fixture.ts";
import { layoutRpc, seedSinglePaneSpace } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { nativeKey } from "./desktop-keyboard.ts";
import { localTakes, startLocalEnvironment } from "./local-environment.ts";
import {
  capture,
  openObserving,
  peekFixture,
  requireDesktopPeek,
} from "./terminal-peek-fixture.ts";

const hc = process.env.SIGO_TEST_HC;
test.skip(!hc, "Requires an isolated real hc");
test.use({ deviceScaleFactor: 2 });

test.describe("copy terminal ID on Web", () => {
  // The Linux default is available in Chromium. macOS Chromium reserves Command+Period for Stop.
  test.use({
    userAgent:
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36",
  });

  test("copies from the pane, Peek, and palette without writing or resizing a PTY", async ({
    page,
  }) => {
    await verifyCopy(page);
  });

  test("rebinds and removes Copy terminal ID in Keyboard shortcuts", async ({ page }) => {
    await peekFixture(page, "grid", async () => {
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
      const trigger = page.getByRole("button", { name: "Jump to terminal or Space" });
      const palette = page.getByRole("dialog", { name: "Command palette" });
      const settings = page.getByRole("dialog", { name: "Settings" });
      const paneMenu = page
        .locator('[data-layout-pane="parent-pane"]')
        .getByRole("button", { name: "Pane menu" });
      async function openEditor() {
        await trigger.press("Enter");
        await palette.getByRole("button", { name: "Keyboard shortcuts" }).press("Enter");
        await settings
          .getByRole("searchbox", { name: "Search shortcuts by name or key" })
          .fill("Copy terminal ID");
        await settings
          .getByRole("button", { name: "Change the Copy terminal ID shortcut" })
          .click();
      }
      await openEditor();
      const editor = settings.getByRole("region", { name: "Edit the Copy terminal ID shortcut" });
      const record = editor.getByRole("button", { name: "Record combination" });
      // The editor opens recording with the recorder focused.
      await expect(record).toBeFocused();
      await page.keyboard.press("Control+Shift+y");
      await editor.getByRole("button", { name: "Save binding" }).click();
      await expect(settings.getByRole("status")).toContainText("Binding saved.");
      await settings.getByRole("button", { name: "Close settings" }).click();
      await page.evaluate(() => navigator.clipboard.writeText("before copy"));
      await paneMenu.focus();
      await page.keyboard.press("Control+Shift+y");
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("t7");

      await openEditor();
      await editor.getByRole("button", { name: "Other options" }).click();
      await page.getByRole("menuitem", { name: "Remove binding" }).click();
      await expect(
        settings.getByRole("listitem").filter({ hasText: "Copy terminal ID" }),
      ).toContainText("Unbound");
      await settings.getByRole("button", { name: "Close settings" }).click();
      await paneMenu.click();
      await expect(page.getByRole("menuitem", { name: /^Copy terminal ID/ })).not.toContainText(
        "Ctrl+Shift",
      );
    });
  });
});

test("copies a Remote machine terminal ID that the local hc accepts", async ({ page }) => {
  test.setTimeout(60_000);
  if (!hc) return;
  await withClipboardMachine(hc, async ({ root, source, destination }) => {
    await seedSinglePaneSpace(destination.socketPath);
    const local = await startLocalEnvironment({ root, coreSocket: source.socketPath });
    try {
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
      await page.emulateMedia({ colorScheme: "dark" });
      await local.signIn(page);
      await page.goto(local.href);
      await page.getByRole("link", { name: machineProbeName, exact: true }).click();
      const pane = page.locator('[data-layout-pane="probe-pane"]:visible');
      await pane.getByRole("button", { name: "Pane menu" }).click();
      const copy = page.getByRole("menuitem", { name: /^Copy terminal ID/ });
      await expect(copy.getByTitle("target/t7", { exact: true })).toBeVisible();
      await capture(page, test.info(), "remote-pane-menu");
      await recordDesignShot(page, {
        board: "DeskPaneName",
        state: { state: "menuRemote" },
        theme: "dark",
      });
      await copy.click();
      const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
      await expect.poll(clipboard).toBe("target/t7");
      expect(source.get?.(await clipboard())).toMatchObject({ state: "live" });
      await page.evaluate(() => navigator.clipboard.writeText("before copy"));
      await page.getByRole("button", { name: "Jump to terminal or Space" }).click();
      const palette = page.getByRole("dialog", { name: "Command palette" });
      await palette.getByPlaceholder("Search or run a command").fill("Copy terminal ID");
      const action = palette.getByRole("option", { name: /^Copy terminal ID/ });
      await expect(action).toContainText("target/t7");
      await action.click();
      await expect.poll(clipboard).toBe("target/t7");
    } finally {
      await local.dispose();
    }
  });
});

test("copies a finished Peek and reports a denied clipboard write", async ({ page }) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await peekFixture(
    page,
    "grid",
    async ({ root }) => {
      const peek = page.getByRole("dialog", { name: "finish-copy peek" });
      await openObserving(page.getByRole("link", { name: /finish-copy/ }), peek);
      writeFileSync(join(root, "finish-copy"), "");
      await expect(peek.getByText(/Finished .*exit code 7/)).toBeVisible();
      const menu = peek.getByRole("button", { name: "More actions" });
      const copy = page.getByRole("menuitem", { name: /^Copy terminal ID/ });
      await menu.click();
      await copy.click();
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("t9");
      await page.evaluate(() => {
        Object.defineProperty(navigator.clipboard, "writeText", {
          value: () => Promise.reject(new DOMException("Denied in the test", "NotAllowedError")),
        });
      });
      await menu.click();
      await copy.click();
      await expect(page.getByText("Could not copy terminal ID.")).toBeVisible();
    },
    {
      beforeEnvironment(root, runChild) {
        runChild("t7", "finish-copy", [
          "/bin/sh",
          "-c",
          "printf '\\033]7501;state=working\\033\\\\'; while [ ! -f \"$1\" ]; do sleep 0.1; done; exit 7",
          "sh",
          join(root, "finish-copy"),
        ]);
      },
    },
  );
});

test("copies from retained terminal panes while the Computer is offline", async ({ page }) => {
  test.setTimeout(45_000);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await peekFixture(page, "grid", async ({ stopHostDaemon }) => {
    if (!stopHostDaemon) throw new Error("Missing isolated Host daemon");
    const pane = page.locator('[data-layout-pane="parent-pane"]');
    const menu = pane.getByRole("button", { name: "Pane menu" });
    const sidebar = page.getByRole("complementary", { name: "Sidebar" });
    const newSpace = sidebar.getByRole("button", { name: "New Space on this computer" });
    await expect(menu).toBeVisible();
    await expect(newSpace).toBeEnabled();
    await stopHostDaemon();
    await expect(newSpace).toBeDisabled({ timeout: 15_000 });
    await expect(sidebar.getByText("Offline", { exact: true })).toBeAttached();
    await menu.click();
    await page.getByRole("menuitem", { name: /^Copy terminal ID/ }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("t7");
  });
});

test("shows an unavailable command when the focused pane contains no terminal", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await peekFixture(page, "grid", async ({ socketPath }) => {
    const reply = await layoutRpc(socketPath, "doc.set", {
      version: 1,
      value: {
        spaces: [
          {
            id: "peek-space",
            name: "Peek Space",
            tabs: [
              { id: "peek-tab", name: "Empty", root: { id: "empty-pane", type: "block" } },
              {
                id: "file-tab",
                name: "File",
                root: {
                  id: "file-pane",
                  type: "block",
                  content: { file: { path: "/tmp/readme.txt" } },
                },
              },
            ],
          },
        ],
      },
    });
    expect(reply.result).toEqual({ version: 2 });
    for (const name of ["Empty", "File"]) {
      await page.getByRole("tab", { name }).click();
      await page
        .getByRole("button", { name: name === "File" ? "Pane actions" : "Pane menu" })
        .click();
      await expect(page.getByRole("menuitem", { name: /^Copy terminal ID/ })).toHaveCount(0);
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Jump to terminal or Space" }).click();
      const palette = page.getByRole("dialog", { name: "Command palette" });
      await palette.getByPlaceholder("Search or run a command").fill("Copy terminal ID");
      const action = palette.getByRole("option", { name: /^Copy terminal ID/ });
      await expect(action).toHaveAttribute("aria-disabled", "true");
      await expect(action).toContainText("No focused terminal pane or open Peek");
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
    }
  });
});

test("copies the focused pane and the Peek ID in native Electron @desktop", async () => {
  requireDesktopPeek();
  await verifyCopy(undefined);
});

async function verifyCopy(browserPage: Page | undefined) {
  await peekFixture(
    browserPage,
    "grid",
    async ({ page, desktop, parentProbe, probe, helper, peek }) => {
      await page.emulateMedia({ colorScheme: "dark" });
      if (!desktop) await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
      const readClipboard = () =>
        desktop
          ? desktop.evaluate(({ clipboard }) => clipboard.readText())
          : page.evaluate(() => navigator.clipboard.readText());
      async function seedClipboard() {
        if (desktop) await desktop.evaluate(({ clipboard }) => clipboard.writeText("before copy"));
        else await page.evaluate(() => navigator.clipboard.writeText("before copy"));
      }
      const pressCopy = () =>
        desktop
          ? nativeKey(desktop, ".", process.platform === "darwin" ? ["meta"] : ["control", "shift"])
          : page.keyboard.press("Control+Shift+Period");
      const pane = page.locator('[data-layout-pane="parent-pane"]');
      await pane.getByRole("button", { name: "Pane menu" }).click();
      const paneItem = page.getByRole("menuitem", { name: /^Copy terminal ID/ });
      await expect(paneItem.getByText("t7", { exact: true })).toBeVisible();
      await capture(page, test.info(), "pane-menu");
      await recordDesignShot(page, {
        board: "DeskPaneName",
        state: { state: "menu" },
        theme: "dark",
      });
      await seedClipboard();
      await paneItem.click();
      await expect.poll(readClipboard).toBe("t7");
      await expect(page.getByText("Terminal ID copied")).toBeVisible();
      await recordDesignShot(page, {
        board: "DeskPaneName",
        state: { state: "copied" },
        theme: "dark",
      });

      const screen = pane.getByRole("region", { name: "Terminal screen" });
      await screen.click();
      const input = pane.getByRole("textbox", { name: "Terminal input" });
      await expect(input).toBeFocused();
      await seedClipboard();
      const paneBefore = await parentProbe();
      await pressCopy();
      await expect.poll(readClipboard).toBe("t7");
      await expect(input).toBeFocused();
      expect(await parentProbe()).toEqual(paneBefore);
      expect(paneBefore.keys).toBe("");

      const peekBefore = await probe();
      await openObserving(helper, peek);
      const peekInput = peek.getByRole("textbox", { name: "Terminal input" });
      const takes = await localTakes(page);
      await pressCopy();
      await expect.poll(readClipboard).toBe("t8");
      await expect(peekInput).toBeFocused();
      await peek.getByRole("button", { name: "More actions" }).click();
      const peekItem = page.getByRole("menuitem", { name: /^Copy terminal ID/ });
      await expect(peekItem.getByText("t8", { exact: true })).toBeVisible();
      await capture(page, test.info(), "peek-menu");
      await recordDesignShot(page, {
        board: "TerminalPeek",
        state: { peek: "menu" },
        theme: "dark",
      });
      await seedClipboard();
      await peekItem.click();
      await expect.poll(readClipboard).toBe("t8");

      await page.getByRole("button", { name: "Jump to terminal or Space" }).click();
      const palette = page.getByRole("dialog", { name: "Command palette" });
      await palette.getByPlaceholder("Search or run a command").fill("Copy terminal ID");
      const action = palette.getByRole("option", { name: /^Copy terminal ID/ });
      await expect(action.getByText("t8", { exact: true })).toBeVisible();
      await capture(page, test.info(), "palette");
      await recordDesignShot(page, {
        board: "DeskPalette",
        state: { view: "pane-commands" },
        theme: "dark",
      });
      await seedClipboard();
      await action.click();
      await expect.poll(readClipboard).toBe("t8");
      await expect(peek.getByText("Observing · type to take control")).toBeVisible();
      expect(await localTakes(page)).toEqual(takes);
      expect(await probe()).toEqual(peekBefore);
      await test.info().attach("pty-probes.json", {
        body: JSON.stringify(
          { paneBefore, paneAfter: await parentProbe(), peekBefore, peekAfter: await probe() },
          null,
          2,
        ),
        contentType: "application/json",
      });
    },
    { native: browserPage === undefined },
  );
}
