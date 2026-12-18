import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page } from "@playwright/test";

import { cleanUp, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";

/**
 * Record the native menu command round trip in the main process: the command sent to the renderer, the snapshots it
 * publishes, the outcome it reports, and clipboard reads, so a dropped menu paste names the step that dropped it.
 */
export async function traceNativeMenuCommands(app: Awaited<ReturnType<typeof launchDesktop>>) {
  await app.evaluate(({ BrowserWindow, ipcMain }) => {
    if (Reflect.get(globalThis, "nativeMenuTrace")) return;
    const trace: unknown[] = [];
    Reflect.set(globalThis, "nativeMenuTrace", trace);
    const started = Date.now();
    const log = (entry: Record<string, unknown>) =>
      trace.push({ t: Date.now() - started, ...entry });
    const contents = BrowserWindow.getAllWindows()[0]?.webContents;
    if (contents) {
      const send = contents.send.bind(contents);
      contents.send = (channel: string, ...args: unknown[]) => {
        if (channel === "workbench-shortcut-command") log({ sent: args[0] });
        send(channel, ...args);
      };
    }
    const handlers: unknown = Reflect.get(ipcMain, "_invokeHandlers");
    if (!(handlers instanceof Map)) return log({ error: "ipcMain invoke handlers unavailable" });
    for (const channel of [
      "workbench-shortcut-snapshot",
      "workbench-shortcut-result",
      "workbench-clipboard-read",
    ]) {
      const handler: unknown = handlers.get(channel);
      if (typeof handler !== "function") continue;
      handlers.set(channel, async (event: unknown, raw: unknown) => {
        const summary =
          channel === "workbench-shortcut-snapshot" && raw && typeof raw === "object"
            ? {
                generation: Reflect.get(raw, "generation"),
                scope: Reflect.get(raw, "scope"),
                paste: (Reflect.get(raw, "available") as unknown[] | undefined)?.includes("paste"),
              }
            : raw;
        try {
          const result: unknown = await handler(event, raw);
          log({ channel, raw: summary });
          return result;
        } catch (error) {
          log({ channel, raw: summary, error: String(error) });
          throw error;
        }
      });
    }
  });
}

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
          trace: Reflect.get(globalThis, "nativeMenuTrace"),
          windowFocused: BrowserWindow.getAllWindows()[0]?.isFocused() ?? null,
          pasteEnabled: Menu.getApplicationMenu()?.getMenuItemById("paste")?.enabled ?? null,
        }))
        .catch(() => null),
      page
        .evaluate(() => ({
          drift: Reflect.get(window, "tmpShortcutDrift"),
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
