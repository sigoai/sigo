import { expect, type Locator, type Page } from "@playwright/test";

import { writeDesignShot } from "../design/src/design-shots.ts";
import { recordDesignShot } from "./design-shot.ts";
import { projectViewport, type ProjectPlatform } from "./project-acceptance-fixture.ts";

export async function captureProjectDesign(
  target: Page | Locator,
  platform: ProjectPlatform,
  board: string,
  state: Record<string, string>,
  widths?: readonly ("wide" | "narrow")[],
  { includeTaskToast = false } = {},
) {
  if (!process.env.SIGO_DESIGN_SHOTS) return;
  const page = "page" in target ? target.page() : target;
  if (!includeTaskToast) {
    await expect(page.locator('[data-slot="task-toast"]')).toHaveCount(0, { timeout: 9_000 });
  }
  const viewport = page.viewportSize() ?? projectViewport;
  const cdp = platform === "desktop" ? await page.context().newCDPSession(page) : undefined;
  try {
    for (const width of widths ?? [undefined]) {
      const size =
        width === undefined
          ? viewport
          : { ...projectViewport, width: width === "wide" ? 1440 : 1100 };
      if (width) await page.setViewportSize(size);
      await cdp?.send("Emulation.setDeviceMetricsOverride", {
        ...size,
        mobile: false,
        deviceScaleFactor: 2,
      });
      for (const theme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: theme });
        await expect(page.locator("html")).toHaveClass(
          theme === "dark" ? /(?:^| )dark(?: |$)/ : /^(?!.*\bdark\b)/,
        );
        const shot = { board, state: { ...state, platform, ...(width && { width }) }, theme };
        if (cdp) {
          const clip = "page" in target ? await target.boundingBox() : { x: 0, y: 0, ...size };
          if (!clip) throw new Error("The design target must be visible.");
          const dpr = await page.evaluate(() => devicePixelRatio);
          const { data } = await cdp.send("Page.captureScreenshot", {
            format: "png",
            clip: { ...clip, scale: 2 / dpr },
            captureBeyondViewport: true,
          });
          writeDesignShot(process.env.SIGO_DESIGN_SHOTS, shot, Buffer.from(data, "base64"));
        } else {
          await recordDesignShot(target, shot);
        }
      }
    }
  } finally {
    await cdp?.send("Emulation.clearDeviceMetricsOverride");
    await cdp?.detach();
    if (widths || cdp) await page.setViewportSize(viewport);
    await page.emulateMedia({ colorScheme: "light" });
  }
}
