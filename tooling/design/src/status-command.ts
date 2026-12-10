import { resolve } from "node:path";
import process from "node:process";

import { chromium } from "@playwright/test";

import { listIosSimulators } from "./simulator-source.ts";
import { designStatus } from "./status.ts";

export const STATUS_USAGE = "status [--json] [--root dir]";

/** `design status`: canvas sync and render readiness, read by `pnpm harness status`. Never prints the canvas address. */
export async function runStatusCommand(
  args: string[],
  defaultRoot: string,
  fail: (message: string) => never,
): Promise<void> {
  let root = defaultRoot;
  let json = false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === undefined || arg === "--") continue;
    if (arg === "--json") json = true;
    else if (arg === "--root") {
      const value = args[index + 1];
      if (!value || value.startsWith("--")) fail("--root is missing a value");
      root = resolve(value);
      index += 1;
    } else fail(`Unknown argument ${arg}. Usage: ${STATUS_USAGE}`);
  }
  const status = await designStatus(root, {
    canvasConfigured: Boolean(process.env.SIGO_DESIGN_CANVAS_URL),
    resolveChromium: () => Promise.resolve(chromium.executablePath()),
    listSimulators: listIosSimulators,
  });
  if (json) {
    console.log(JSON.stringify(status));
    return;
  }
  const { canvas, render } = status;
  if (canvas.ok) {
    console.log(
      `Canvas: ${canvas.changed.length + canvas.removed.length} board file(s) pending publish, base version ${canvas.version ?? "(none yet)"}${canvas.canvasConfigured ? "" : " (SIGO_DESIGN_CANVAS_URL unset)"}`,
    );
  } else {
    console.log(`Canvas: sync record unreadable: ${canvas.error}`);
  }
  console.log(
    `Render browser: ${render.chromium.available ? "ok" : "missing"} (${render.chromium.detail})`,
  );
  console.log(
    `Render fonts: ${render.fonts.available ? "ok" : "missing"} (${render.fonts.detail})`,
  );
  const { simulator } = render;
  console.log(
    `iOS simulator: ${simulator.available ? "ok" : "missing"} (${simulator.detail})${simulator.remedy === null ? "" : `; remedy: ${simulator.remedy}`}`,
  );
}
