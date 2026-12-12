import { setTimeout as delay } from "node:timers/promises";

import type { BrowserWindow, Rectangle } from "electron";

import { MAX_UPDATE_FRAME_BYTES, updateTabSchema, type UpdateWindow } from "./update-handoff.ts";

export async function captureUpdateWindow(
  view: BrowserWindow,
  isWorkbench: (url: string) => boolean,
): Promise<UpdateWindow | undefined> {
  if (view.isDestroyed()) return;
  const url = view.webContents.getURL();
  if (!isWorkbench(url)) return;
  const bounds = view.getNormalBounds();
  const maximized = view.isMaximized();
  const fullScreen = view.isFullScreen();
  const capture = Promise.all([
    // The selected tab is stored in browser history state rather than in the Workbench URL.
    view.webContents.executeJavaScript("window.history.state?.tabId").catch(() => undefined),
    view.isVisible() && !view.isMinimized() ? view.capturePage().catch(() => undefined) : undefined,
  ]);
  const result = await Promise.race([capture, delay(750, undefined, { ref: false })]);
  if (view.isDestroyed() || view.webContents.getURL() !== url) return;
  const [rawTab, image] = result ?? [];
  const tab = updateTabSchema.safeParse(rawTab);
  let frame: string | undefined;
  if (image && !image.isEmpty()) {
    const { width, height } = image.getSize();
    const scale = Math.min(1, 1920 / width, 1440 / height);
    const png = (scale < 1 ? image.resize({ width: Math.floor(width * scale) }) : image).toPNG();
    if (png.byteLength <= MAX_UPDATE_FRAME_BYTES) frame = png.toString("base64");
  }
  return {
    url,
    bounds,
    maximized,
    fullScreen,
    ...(tab.success && { tab: tab.data }),
    ...(frame && { frame }),
  };
}

/** Keep the old placement on its display, or bring it on-screen when that display is gone. */
export function fitRestoredWindow(bounds: Rectangle, workArea: Rectangle): Rectangle {
  const width = Math.min(bounds.width, workArea.width);
  const height = Math.min(bounds.height, workArea.height);
  return {
    width,
    height,
    x: Math.max(workArea.x, Math.min(bounds.x, workArea.x + workArea.width - width)),
    y: Math.max(workArea.y, Math.min(bounds.y, workArea.y + workArea.height - height)),
  };
}
