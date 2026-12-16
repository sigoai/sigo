import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page } from "@playwright/test";

import { cleanUp, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";

export async function waitForNativePaste<T extends { keys: string }>(
  app: Awaited<ReturnType<typeof launchDesktop>>,
  page: Page,
  probe: () => Promise<T>,
  previous: T,
): Promise<T> {
  let reading = previous;
  // PTY may deliver in chunks; wait until new bytes end with the full closing marker before parsing the same reading.
  try {
    await expect
      .poll(
        async () => {
          reading = await probe();
          return reading.keys.slice(previous.keys.length);
        },
        { timeout: 15_000 },
      )
      .toMatch(/1b5b3230317e$/u);
  } catch (error) {
    const diag = await Promise.all([
      app
        .evaluate(({ BrowserWindow, Menu }) => ({
          calls: Reflect.get(globalThis, "sigo265ImageClipboardCalls"),
          windowFocused: BrowserWindow.getAllWindows()[0]?.isFocused() ?? null,
          pasteEnabled: Menu.getApplicationMenu()?.getMenuItemById("paste")?.enabled ?? null,
        }))
        .catch(() => null),
      page
        .evaluate(() => ({
          hasFocus: document.hasFocus(),
          activeTag: document.activeElement?.tagName ?? null,
          activeLabel: document.activeElement?.getAttribute("aria-label") ?? null,
          alerts: [...document.querySelectorAll('[role="alert"]')].map((el) =>
            (el.textContent ?? "").trim(),
          ),
        }))
        .catch(() => null),
    ]);
    throw new Error(
      `waitForNativePaste timed out (keys=${reading.keys.slice(previous.keys.length)}, diag=${JSON.stringify(diag)})`,
      { cause: error },
    );
  }
  return reading;
}

export async function withNativeClipboardProbe(
  verify: (
    app: Awaited<ReturnType<typeof launchDesktop>>,
    page: Page,
    probe: Awaited<ReturnType<typeof startCore>>["probe"],
    core: Awaited<ReturnType<typeof startCore>>,
    root: string,
  ) => Promise<void>,
  mode: "bracketed-paste" | "keyboard-events" = "bracketed-paste",
  placement: "pane" | "peek" = "pane",
) {
  const root = mkdtempSync("/tmp/sigo-native-clipboard-");
  const coreRoot = join(root, "core 终端");
  const socket = join(coreRoot, "herdr-core", "default.sock");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    core = await startCore(coreRoot, "native-clipboard-probe", socket, { mode });
    if (placement === "pane") await seedSinglePaneSpace(socket);
    app = await launchDesktop(coreRoot, undefined, { env: { HC_SOCKET: socket } });
    const page = await app.firstWindow();
    await page.getByRole("link", { name: "native-clipboard-probe", exact: true }).click();
    const output = page.getByRole("region", { name: "Terminal screen" }).first();
    if (placement === "pane") {
      await output.click();
      await expect(output).toHaveAttribute("data-terminal-input-active", "true");
    } else {
      await expect(page.locator(".terminal-peek").getByText(/^Observing/u)).toBeVisible();
      await output.focus();
      await expect(output).toBeFocused();
    }
    await expect
      .poll(() =>
        app?.evaluate(({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById("paste")?.enabled),
      )
      .toBe(true);
    await verify(app, page, core.probe, core, root);
  } finally {
    await cleanUp(
      async () => {
        const desktop = app;
        if (!desktop) return;
        await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
        await expect.poll(() => desktop.windows().length).toBe(0);
        await desktop.close();
      },
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
}
