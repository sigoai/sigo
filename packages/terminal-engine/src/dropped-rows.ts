// Counts the history rows that Ghostty drops to stay inside its limit, with a tracked reference.
import type { VtExports } from "./vt-wasm.ts";

// From include/ghostty/vt/{point,terminal}.h at the pinned commit.
const DATA = { activeScreen: 6, scrollbackRows: 15 } as const;
/** History and screen together, from the oldest row. */
const SCREEN = 2;
/** GhosttyPoint: the tag, padding, then the column and the row. */
const POINT = { bytes: 24, value: 8, row: 4 } as const;
/** The point, then what Ghostty writes. It clears its output before it reads the point. */
const SLOT_BYTES = POINT.bytes + 8;

/** How many of the oldest history rows of the shown screen are gone after `change`. */
export function droppedRows(x: VtExports, terminal: number, change: () => void): number {
  const slot = x.ghostty_wasm_alloc(SLOT_BYTES);
  if (slot === 0) throw new Error("Insufficient wasm memory.");
  const out = slot + POINT.bytes;
  // The memory can grow with every call.
  const view = () => new DataView(x.memory.buffer);
  const read = (data: number) => {
    view().setUint32(out, 0, true);
    x.ghostty_terminal_get(terminal, data, out);
    return view().getUint32(out, true);
  };
  try {
    new Uint8Array(x.memory.buffer, slot, SLOT_BYTES).fill(0);
    const rows = read(DATA.scrollbackRows);
    const screen = read(DATA.activeScreen);
    // The newest history row: nothing but dropping older rows moves it.
    view().setUint32(slot, SCREEN, true);
    view().setUint32(slot + POINT.value + POINT.row, rows - 1, true);
    const tracked = rows > 0 && x.ghostty_terminal_grid_ref_track(terminal, slot, out) === 0;
    const reference = view().getUint32(out, true);
    change();
    if (!tracked) return 0;
    try {
      if (x.ghostty_tracked_grid_ref_point(reference, SCREEN, out) !== 0) return rows;
      const row = view().getUint32(out + POINT.row, true);
      // Clearing the history moves the reference to the first row that is left.
      const cleared =
        row === 0 && read(DATA.activeScreen) === screen && read(DATA.scrollbackRows) === 0;
      return cleared ? rows : rows - 1 - row;
    } finally {
      x.ghostty_tracked_grid_ref_free(reference);
    }
  } finally {
    x.ghostty_wasm_free(slot, SLOT_BYTES);
  }
}
