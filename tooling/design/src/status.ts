import { existsSync } from "node:fs";
import { join } from "node:path";

import { planCanvasSync } from "./canvas-sync.ts";
import { FONTS_DIR, readBundledFaces } from "./render-fonts.ts";

/** One render prerequisite: whether it is there, and what was found (or why not). */
export type Readiness = { available: boolean; detail: string };

export type CanvasStatus =
  | {
      ok: true;
      /** Canvas artifact version recorded by the last publish (`design:sync:record`), or null before the first one. */
      version: string | null;
      changed: string[];
      removed: string[];
      /** Whether a canvas address is known (SIGO_DESIGN_CANVAS_URL or the record). The address itself is never reported. */
      canvasConfigured: boolean;
    }
  | { ok: false; error: string };

export type DesignStatus = {
  canvas: CanvasStatus;
  render: { chromium: Readiness; fonts: Readiness };
};

export type DesignStatusOptions = {
  canvasConfigured: boolean;
  /** Resolves the Chromium executable that design:render launches. */
  resolveChromium: () => Promise<string>;
  fontsDir?: string;
};

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

function canvasStatus(root: string, canvasConfigured: boolean): CanvasStatus {
  try {
    const plan = planCanvasSync(root);
    return {
      ok: true,
      version: plan.record.version,
      changed: plan.changed,
      removed: plan.removed,
      canvasConfigured: canvasConfigured || plan.record.url !== undefined,
    };
  } catch (error) {
    return { ok: false, error: message(error) };
  }
}

async function chromiumReadiness(resolveChromium: () => Promise<string>): Promise<Readiness> {
  try {
    const path = await resolveChromium();
    return existsSync(path)
      ? { available: true, detail: path }
      : { available: false, detail: `Chromium binary not found at ${path}` };
  } catch (error) {
    return { available: false, detail: `Chromium lookup failed: ${message(error)}` };
  }
}

function fontReadiness(dir: string): Readiness {
  try {
    const files = [...new Set(readBundledFaces(dir).map((face) => face.file))];
    const missing = files.filter((file) => !existsSync(join(dir, file)));
    return missing.length === 0
      ? { available: true, detail: `${files.length} bundled font file(s) in tooling/design/fonts` }
      : { available: false, detail: `Missing bundled font file(s): ${missing.join(", ")}` };
  } catch (error) {
    return { available: false, detail: `Bundled fonts.json unreadable: ${message(error)}` };
  }
}

/** Read-only snapshot for `pnpm harness status`: what the canvas still needs from the repo, and whether design:render can run here. */
export async function designStatus(
  root: string,
  options: DesignStatusOptions,
): Promise<DesignStatus> {
  return {
    canvas: canvasStatus(root, options.canvasConfigured),
    render: {
      chromium: await chromiumReadiness(options.resolveChromium),
      fonts: fontReadiness(options.fontsDir ?? FONTS_DIR),
    },
  };
}
