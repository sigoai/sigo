import { INFO } from "@sigo/terminal-engine/layout";
import type { ScreenUpdate } from "@sigo/terminal-engine/parser";

// End-to-end tests read the drawn text here, because a canvas has none. Test builds only.

const enabled = import.meta.env.VITE_SIGO_TEST_HOOKS === "1";
const drawn = new WeakMap<HTMLCanvasElement, string[]>();

/** Keep the text of the rows given to the renderer of this canvas. */
export function recordDrawnRows(canvas: HTMLCanvasElement, update: ScreenUpdate): void {
  if (enabled) void record(canvas, update);
}

let packed: Promise<typeof import("@sigo/terminal-engine/parser")> | undefined;

async function record(canvas: HTMLCanvasElement, { info, rows, cells, extras }: ScreenUpdate) {
  packed ??= import("@sigo/terminal-engine/parser");
  const { packedLines } = await packed;
  const lines = drawn.get(canvas) ?? [];
  lines.length = info[INFO.rows] ?? 0;
  const text = packedLines(cells, extras, info[INFO.cols] ?? 0, rows.length);
  for (const [at, row] of rows.entries()) lines[row] = text[at] ?? "";
  drawn.set(canvas, lines);
}

if (enabled)
  Reflect.set(window, "sigoTerminalScreen", {
    screenText: async (canvas: HTMLCanvasElement) => drawn.get(canvas)?.join("\n"),
  });
