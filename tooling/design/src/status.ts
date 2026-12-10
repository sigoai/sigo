import { existsSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { planCanvasSync } from "./canvas-sync.ts";
import { errorMessage } from "./errors.ts";
import { FONTS_DIR, readBundledFaces } from "./render-fonts.ts";
import type { SimulatorDevice } from "./simulator-source.ts";

/** One render prerequisite: whether it is there, and what was found (or why not). */
const readinessSchema = z.object({ available: z.boolean(), detail: z.string() });

/**
 * `design status --json` payload, read by `pnpm harness status` (tooling/harness/probes.mjs validates it with this schema).
 * The canvas address itself is never reported, only whether one is known.
 */
export const designStatusSchema = z.object({
  canvas: z.discriminatedUnion("ok", [
    z.object({
      ok: z.literal(true),
      /** Canvas artifact version recorded by the last publish (`design:sync:record`), or null before the first one. */
      version: z.string().nullable(),
      changed: z.array(z.string()),
      removed: z.array(z.string()),
      /** Whether a canvas address is known (SIGO_DESIGN_CANVAS_URL or the record). */
      canvasConfigured: z.boolean(),
    }),
    z.object({ ok: z.literal(false), error: z.string() }),
  ]),
  render: z.object({
    chromium: readinessSchema,
    fonts: readinessSchema,
    /** iOS simulator for `design:conformance --simulator`; optional for Web conformance, so it carries its own remedy. */
    simulator: readinessSchema.extend({ remedy: z.string().nullable() }),
  }),
});

export type DesignStatus = z.infer<typeof designStatusSchema>;
export type CanvasStatus = DesignStatus["canvas"];
export type Readiness = z.infer<typeof readinessSchema>;
export type SimulatorReadiness = DesignStatus["render"]["simulator"];

export type DesignStatusOptions = {
  canvasConfigured: boolean;
  /** Resolves the Chromium executable that design:render launches. */
  resolveChromium: () => Promise<string>;
  /** Lists the available iOS simulator devices (`xcrun simctl`); rejects when the simulator tools are missing. */
  listSimulators: () => Promise<SimulatorDevice[]>;
  fontsDir?: string;
};

const XCODE_REMEDY =
  "Install Xcode with an iOS simulator runtime (Xcode > Settings > Components), then xcode-select -s /Applications/Xcode.app";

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
    return { ok: false, error: errorMessage(error) };
  }
}

async function chromiumReadiness(resolveChromium: () => Promise<string>): Promise<Readiness> {
  try {
    const path = await resolveChromium();
    return existsSync(path)
      ? { available: true, detail: path }
      : { available: false, detail: `Chromium binary not found at ${path}` };
  } catch (error) {
    return { available: false, detail: `Chromium lookup failed: ${errorMessage(error)}` };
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
    return { available: false, detail: `Bundled fonts.json unreadable: ${errorMessage(error)}` };
  }
}

async function simulatorReadiness(
  listSimulators: () => Promise<SimulatorDevice[]>,
): Promise<SimulatorReadiness> {
  let devices: SimulatorDevice[];
  try {
    devices = await listSimulators();
  } catch (error) {
    return {
      available: false,
      detail: `xcrun simctl unavailable: ${errorMessage(error)}`,
      remedy: XCODE_REMEDY,
    };
  }
  const booted = devices.find((device) => device.state === "Booted");
  if (booted !== undefined) {
    return {
      available: true,
      detail: `iOS simulator ${booted.name} (${booted.udid}) booted`,
      remedy: null,
    };
  }
  const [first] = devices;
  if (first === undefined) {
    return { available: false, detail: "No iOS simulator device available", remedy: XCODE_REMEDY };
  }
  return {
    available: true,
    detail: `${devices.length} iOS simulator(s) available, none booted`,
    remedy: `xcrun simctl boot '${first.name}'`,
  };
}

/** Read-only snapshot for `pnpm harness status`: what the canvas still needs from the repo, and whether design:render can run here. */
export async function designStatus(
  root: string,
  options: DesignStatusOptions,
): Promise<DesignStatus> {
  const [chromium, simulator] = await Promise.all([
    chromiumReadiness(options.resolveChromium),
    simulatorReadiness(options.listSimulators),
  ]);
  return {
    canvas: canvasStatus(root, options.canvasConfigured),
    render: { chromium, fonts: fontReadiness(options.fontsDir ?? FONTS_DIR), simulator },
  };
}
