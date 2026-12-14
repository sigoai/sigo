// Positions the Electron window on the display matching the requested refresh rate.
import type { ElectronApplication } from "@playwright/test";

/** Position the Electron window on the display matching targetHz and resize it to 1200x800 pt. */
export async function positionWindowByHz(app: ElectronApplication, targetHz: number) {
  return app.evaluate(({ BrowserWindow, screen }, hz) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (!win) throw new Error("没有 Electron 窗口");
    const display =
      screen
        .getAllDisplays()
        .find((d) =>
          hz <= 65
            ? d.displayFrequency >= 55 && d.displayFrequency <= 65
            : d.displayFrequency >= 115,
        ) ?? screen.getPrimaryDisplay();
    const { x, y, width, height } = display.workArea;
    win.setBounds({
      x: x + Math.max(0, Math.floor((width - 1200) / 2)),
      y: y + Math.max(0, Math.floor((height - 800) / 2)),
      width: 1200,
      height: 800,
    });
    return {
      label: display.label,
      frequency: display.displayFrequency,
      scale: display.scaleFactor,
    };
  }, targetHz);
}
