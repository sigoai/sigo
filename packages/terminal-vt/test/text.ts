// Text read from the engine ("scrollback + screen"), soft-wrapped into logical lines with trailing empty lines stripped to match core's `terminal.read`.
import { CELL_WORDS, EXTRA_WORDS, INFO } from "../src/layout.ts";
import { packedLines, type VtTerminal } from "../src/vt.ts";

export function engineText(vt: VtTerminal): string {
  const frame = vt.capture(true);
  const cols = frame.cols;
  const rows = frame.rows;
  const screenCells = frame.cells.slice();
  const screenExtras = frame.extras.slice();
  const scrollback = frame.info[INFO.scrollback] ?? 0;
  const history = vt.history(0, scrollback);
  const total = history.rows + rows;
  const cells = new Uint32Array(total * cols * CELL_WORDS);
  const extras = new Uint32Array(total * EXTRA_WORDS);
  cells.set(history.cells);
  extras.set(history.extras);
  cells.set(screenCells, history.rows * cols * CELL_WORDS);
  extras.set(screenExtras, history.rows * EXTRA_WORDS);
  const lines = packedLines(cells, extras, cols, total, { unwrap: true });
  while (lines.length > 0 && lines.at(-1) === "") lines.pop();
  return lines.join("\n");
}
