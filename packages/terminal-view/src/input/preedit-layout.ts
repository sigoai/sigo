import type { Preedit } from "./backend.ts";
import { graphemeCells } from "./cell-width.ts";

// Cell layout for preedit strings: place each grapheme starting at the cursor cell (wide chars take 2 cells), wrapping to column 0 of the next line at end-of-line.
// Shared by both the DOM overlay (current renderer) and the external renderer layer (SIGO-185).

export interface PreeditCellLayout {
  readonly text: string;
  readonly col: number;
  readonly row: number;
  readonly width: 1 | 2;
  /** Segment selected by the IME (rendered inverted). */
  readonly selected: boolean;
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function layoutPreedit(
  preedit: Preedit,
  origin: { readonly col: number; readonly row: number; readonly cols: number },
): PreeditCellLayout[] {
  const cells: PreeditCellLayout[] = [];
  let col = origin.col;
  let row = origin.row;
  for (const { segment, index } of segmenter.segment(preedit.text)) {
    const width = graphemeCells(segment);
    if (col + width > origin.cols) {
      col = 0;
      row += 1;
    }
    const selected =
      preedit.selectionStart < preedit.selectionEnd &&
      index >= preedit.selectionStart &&
      index < preedit.selectionEnd;
    cells.push({ text: segment, col, row, width, selected });
    col += width;
  }
  return cells;
}
