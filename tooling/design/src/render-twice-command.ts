import { relative, resolve } from "node:path";
import process from "node:process";

import { HostFontError } from "./render-shots.ts";
import { RenderSelectionError, parseRenderArgs, selectRenderTargets } from "./render-targets.ts";
import { renderTwice } from "./render-twice.ts";

const USAGE =
  "Usage: render-twice [board...] [--state axis=value]... [--theme theme] [--out dir] [--root dir]. Renders each selected state twice and fails on any pixel difference; without boards, every board.";

/** Default directory for the two images of each differing state, relative to the root. */
const DEFAULT_OUT = ".scratch/design-render-twice";

/**
 * `pnpm design:render:twice`: exit 0 when every selected state renders identically twice, 1 when any differs (or the
 * selection is invalid, or text fell back to a host font), listing `<board>/<file>: N pixel(s) differ`.
 */
export async function runRenderTwice(repoRoot: string, args: string[]): Promise<void> {
  let root = repoRoot;
  try {
    const { out, root: rootArg, ...selection } = parseRenderArgs(args, USAGE, { allowRoot: true });
    if (rootArg !== undefined) root = resolve(rootArg);
    const targets = selectRenderTargets(root, selection);
    const outDir = resolve(root, out ?? DEFAULT_OUT);
    const result = await renderTwice(root, targets, { out: outDir });
    if (result.differences.length === 0) {
      console.log(`Rendered ${result.rendered} state(s) twice: all identical.`);
      return;
    }
    console.error(
      `Rendered ${result.rendered} state(s) twice: ${result.differences.length} differ (both images in ${relative(root, outDir) || "."}):`,
    );
    for (const { target, pixels, total } of result.differences) {
      console.error(
        `  ${target.board.name}/${target.shot.file}: ${pixels} pixel(s) differ (${((pixels / total) * 100).toFixed(3)}%)`,
      );
    }
    process.exit(1);
  } catch (error) {
    if (error instanceof RenderSelectionError || error instanceof HostFontError) {
      console.error(error.message);
      process.exit(1);
    }
    throw error;
  }
}
