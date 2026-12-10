import { resolve } from "node:path";
import process from "node:process";

import type { Locator, Page } from "@playwright/test";

import {
  DESIGN_SHOTS_ENV,
  writeDesignShot,
  type DesignShotRecord,
} from "../design/src/design-shots.ts";

/**
 * Records the implementation screenshot of one design board state for `pnpm design:conformance`, from a Playwright case
 * (`e2e:` fixtures) or a workbench capture (`manual:verify-web|verify-desktop`). A no-op unless `SIGO_DESIGN_SHOTS` names the
 * shot store, so it can sit in ordinary specs. Screenshot the element closest to the board's frame; conformance crops both
 * images to their content box. Use the board's axis names and values (docs/design/manifest.json) and its theme. Pass `mask`
 * for anything secret or random on screen (tokens, ids): the store is uploaded as a CI artifact.
 */
export async function recordDesignShot(
  target: Page | Locator,
  shot: DesignShotRecord,
  { mask = [] }: { mask?: Locator[] } = {},
): Promise<void> {
  const dir = process.env[DESIGN_SHOTS_ENV];
  if (!dir) return;
  const png = await target.screenshot({ animations: "disabled", caret: "hide", mask });
  writeDesignShot(resolve(dir), shot, png);
}
