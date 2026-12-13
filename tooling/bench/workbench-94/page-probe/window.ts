// Window placement and focus emulation for the 94-pane desktop benchmark.
import type { ElectronApplication, Page } from "@playwright/test";

import type { ConnectedDisplayInfo } from "../report.ts";

/** Position and resize the Electron BrowserWindow onto the specified display at `windowPt` dimensions. */
export async function placeWindowOnDisplay(
  app: ElectronApplication,
  display: ConnectedDisplayInfo,
  windowPt: { readonly width: number; readonly height: number },
  options: { readonly stealFocus?: boolean } = {},
): Promise<void> {
  const stealFocus = options.stealFocus ?? false;
  await app.evaluate(
    ({ BrowserWindow, screen }, target) => {
      const win = BrowserWindow.getAllWindows()[0];
      if (!win) throw new Error("No Electron BrowserWindow found.");
      const matched =
        screen
          .getAllDisplays()
          .find(
            (d) =>
              Math.abs(d.bounds.x - target.display.x) <= 4 &&
              Math.abs(d.bounds.y - target.display.y) <= 4,
          ) ?? screen.getPrimaryDisplay();
      const area = matched.workArea;
      const x = area.x + Math.max(0, Math.floor((area.width - target.width) / 2));
      const y = area.y + Math.max(0, Math.floor((area.height - target.height) / 2));
      win.setBounds({ x, y, width: target.width, height: target.height });
      if (target.stealFocus) {
        win.show();
        win.focus();
      } else {
        win.showInactive();
      }
    },
    { display, width: windowPt.width, height: windowPt.height, stealFocus },
  );
}

/** Keep `document.hasFocus()` true inside Chromium without stealing macOS OS-level frontmost window focus. */
export async function enableFocusEmulation(page: Page): Promise<() => Promise<void>> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  return async () => {
    await cdp.detach().catch(() => {
      // Ignore if page already closed.
    });
  };
}
