// Desktop Keyboard Settings: rebinding Toggle Scratch takes effect immediately in the editor, menu, and terminals.
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { cleanUp, evidenceDir, layoutRpc, startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { nativeKey } from "./desktop-keyboard.ts";
import { createFilesRepoFixture } from "./files-repo-fixture.ts";

test("Desktop Keyboard Settings can rebind Toggle Scratch with immediate effect @desktop", async () => {
  test.skip(
    !process.env.SIGO_TEST_HC || process.env.SIGO_TEST_DESKTOP !== "1",
    "Requires an Electron GUI session and isolated hc.",
  );
  const temp = mkdtempSync("/tmp/sk-scratch-rebind-");
  const root = join(temp, "core");
  const socket = join(root, "herdr-core", "default.sock");
  const apple = process.platform === "darwin";
  const defaultHint = apple ? "⌘J" : "Ctrl+`";
  const reboundHint = apple ? "⌃⇧Y" : "Ctrl+Shift+Y";
  const evidence = evidenceDir("SIGO-610");
  const files = createFilesRepoFixture();
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    core = await startCore(root, "scratch-rebind-probe", socket, { probeCwd: files.nestedDir });
    expect(
      (
        await layoutRpc(socket, "doc.set", {
          version: 0,
          value: {
            spaces: [
              {
                id: "scratch-rebind-space",
                name: "Scratch Rebind",
                folder: files.nestedDir,
                tabs: [
                  {
                    id: "scratch-rebind-tab",
                    name: "Main",
                    root: { id: "main-pane", type: "block", content: { terminal: "t7" } },
                  },
                ],
              },
            ],
          },
        })
      ).result,
    ).toEqual({ version: 1 });

    app = await launchDesktop(root, undefined, { env: { HC_SOCKET: socket } });
    const page = await app.firstWindow();
    const mainPane = page.locator('[data-layout-pane="main-pane"]');
    const mainInput = mainPane.getByRole("textbox", { name: "Terminal input" });
    await expect(mainPane).toBeVisible();
    await expect.poll(async () => (await core!.probe()).grid[0]).toBeGreaterThan(80);

    // Open Keyboard shortcuts settings via Command palette.
    await page.getByRole("button", { name: "Jump to terminal or Space" }).click();
    await page
      .getByRole("dialog", { name: "Command palette" })
      .getByRole("button", { name: "Keyboard shortcuts" })
      .click();

    const settings = page.getByRole("dialog", { name: "Settings" });
    await expect(settings).toBeVisible();
    const search = settings.getByRole("searchbox", { name: "Search shortcuts by name or key" });
    await search.fill("Toggle Scratch");

    const row = settings.getByRole("listitem").filter({ hasText: "Toggle Scratch" });
    await expect(row).toBeVisible();
    await expect(row).toContainText(defaultHint);

    await row.getByRole("button", { name: "Change the Toggle Scratch shortcut" }).click();
    const editor = row.getByRole("region", { name: "Edit the Toggle Scratch shortcut" });
    await expect(editor).toBeVisible();
    await editor.getByLabel("Scope").selectOption("terminal");

    // The key click opened the editor recording; choosing a scope keeps the recorder focused.
    const capture = editor.getByRole("button", { name: "Record combination" });
    await expect(capture).toBeFocused();
    await expect(capture).toHaveAttribute("aria-pressed", "true");
    await nativeKey(app, "Y", ["control", "shift"]);
    await expect(capture).toContainText(reboundHint);
    await expect(editor.getByRole("status")).toContainText("Recorded by character");
    await page.screenshot({ path: join(evidence, "desktop-scratch-rebind.png") });

    await editor.getByRole("button", { name: "Save binding" }).press("Enter");
    await expect(editor).toBeHidden();
    await expect(row).toContainText(reboundHint);

    // Close settings and focus the main terminal pane.
    await settings.getByRole("button", { name: "Close settings" }).click();
    await expect(settings).toBeHidden();
    await mainPane.click();
    await expect(mainInput).toBeFocused();

    // Electron menu label updates immediately to the new binding.
    await expect
      .poll(() =>
        app!.evaluate(
          ({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById("toggle-scratch")?.label,
        ),
      )
      .toBe(`Toggle Scratch  ${reboundHint}`);

    const before = await core.probe();
    const beforeWinches = before.winches ?? 0;
    const scratchSheet = page.locator("[data-scratch-sheet]");

    // Old default (Cmd+J, Ctrl+` off macOS) no longer toggles Scratch.
    await (apple ? nativeKey(app, "J", ["meta"]) : nativeKey(app, "`", ["control"]));
    await expect(scratchSheet).toHaveCount(0);

    // Rebound shortcut (Ctrl+Shift+Y) immediately opens Scratch without resizing the main pane.
    await nativeKey(app, "Y", ["control", "shift"]);
    await expect(scratchSheet).toBeVisible();
    const scratchInput = scratchSheet.getByRole("textbox", { name: "Terminal input" });
    await expect(scratchInput).toBeFocused();

    const whileOpen = await core.probe();
    expect(whileOpen.grid).toEqual(before.grid);
    expect(whileOpen.winches ?? 0).toBe(beforeWinches);

    // Rebound shortcut immediately hides Scratch from inside Scratch's terminal input.
    await nativeKey(app, "Y", ["control", "shift"]);
    await expect(scratchSheet).toBeHidden();
    await expect(mainInput).toBeFocused();

    const afterHide = await core.probe();
    expect(afterHide.grid).toEqual(before.grid);
    expect(afterHide.winches ?? 0).toBe(beforeWinches);
  } finally {
    await cleanUp(
      () => app?.close(),
      () => core?.stop(),
      () => files.cleanup(),
      () => rmSync(temp, { recursive: true, force: true }),
    );
  }
});
