import { expect, type Locator, type Page } from "@playwright/test";

import { recordDesignShot } from "./design-shot.ts";
import { projectViewport, type ProjectPlatform } from "./project-acceptance-fixture.ts";

export async function captureProjectDesign(
  target: Page | Locator,
  platform: ProjectPlatform,
  board: string,
  state: Record<string, string>,
  widths?: readonly ("wide" | "narrow" | "small")[],
  { includeTaskToast = false } = {},
) {
  if (!process.env.SIGO_DESIGN_SHOTS) return;
  const page = "page" in target ? target.page() : target;
  if (!includeTaskToast) {
    await expect(page.locator('[data-slot="task-toast"]')).toHaveCount(0, { timeout: 9_000 });
  }
  const viewport = page.viewportSize() ?? projectViewport;
  try {
    for (const width of widths ?? [undefined]) {
      const size =
        width === undefined
          ? viewport
          : { ...projectViewport, width: { wide: 1440, narrow: 1100, small: 720 }[width] };
      if (width) await page.setViewportSize(size);
      for (const theme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: theme });
        await expect(page.locator("html")).toHaveClass(
          theme === "dark" ? /(?:^| )dark(?: |$)/ : /^(?!.*\bdark\b)/,
        );
        const axes = board === "DeskProjectHome" ? state : { ...state, platform };
        const shot = { board, state: { ...axes, ...(width && { width }) }, theme };
        await recordDesignShot(target, shot);
      }
    }
  } finally {
    if (widths) await page.setViewportSize(viewport);
    await page.emulateMedia({ colorScheme: "light" });
  }
}
