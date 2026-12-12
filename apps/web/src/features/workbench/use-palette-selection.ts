import { advanceQuickSwitch, paletteSelection, type PaletteResult } from "@sigo/commands";
import { useRef, useState, type PointerEvent } from "react";

// Selected row of the Command palette (ADR-0065, SIGO-742, SIGO-748): until the user moves (pointer or move keys), the
// default row follows the results; a row the user moved to stays selected by id while late results reorder, and if it
// leaves, nothing is selected. Quick switch presses step past the pick once the rows are there.

/** cmdk value matching no row: the empty palette has nothing selected until the user moves (ADR-0065). */
export const NO_SELECTION = "palette:none";

/** Keys with which the user moves the selection; only these (or the pointer) may select a row in the empty palette. */
const SELECTION_KEYS = new Set(["ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]);

export function usePaletteSelection({
  generation,
  searchKey,
  results,
  fallback,
}: {
  /** Opening of the palette: a pick never survives close and reopen. */
  generation: number;
  /** Query and Scope: a pick belongs to one of them. */
  searchKey: string;
  results: readonly PaletteResult[];
  /** Row selected until the user moves; `NO_SELECTION` for none. */
  fallback: string;
}) {
  // Row the user moved to (by id) for the current query and Scope; `steps` counts quick switch presses since then.
  const [picked, setPicked] = useState({ key: "", id: "", steps: 0 });
  // Whether the user moved the selection since the query last changed; cmdk's own auto-selection is ignored when empty.
  const moved = useRef(false);
  // Last pointer position over the list: rows sliding under a still pointer (late results) must not select themselves.
  const pointer = useRef("");
  const pickKey = JSON.stringify([generation, searchKey]);
  const userPick = picked.key === pickKey ? picked.id : "";
  const steps = picked.key === pickKey ? picked.steps : 0;
  const base =
    paletteSelection(
      results.map(({ id }) => id),
      { picked: userPick, fallback },
    ) ?? NO_SELECTION;
  const selected =
    steps > 0
      ? (advanceQuickSwitch(
          results.map(({ id, item }) => ({ id, available: !item.accessories?.unavailable })),
          base,
          steps,
        ) ?? base)
      : base;
  const selectedResult = results.find(({ id }) => id === selected);

  return {
    selected,
    selectedResult,
    /** cmdk's own selection change; only a user move counts as a pick. */
    onValueChange: (id: string) => {
      if (!moved.current) return;
      setPicked({ key: pickKey, id, steps: 0 });
    },
    onPointerMoveCapture: (event: PointerEvent<HTMLDivElement>) => {
      const at = `${String(event.clientX)},${String(event.clientY)}`;
      if (at === pointer.current) {
        // The browser replays a pointer move when the list shifts under a still pointer; that is no pick.
        event.stopPropagation();
        return;
      }
      pointer.current = at;
      moved.current = true;
      // Pointing at the row that is already selected pins it too; cmdk reports no change for it.
      const row = event.target instanceof Element ? event.target.closest("[cmdk-item]") : null;
      const id = row?.getAttribute("data-value");
      // After quick switch presses the selection moved past the pick, so the pointer re-pins it.
      if (id && (id !== userPick || steps > 0)) setPicked({ key: pickKey, id, steps: 0 });
    },
    /** A move key pins the selection even where cmdk cannot move (one row, list edge). */
    onKey: (key: string) => {
      if (!SELECTION_KEYS.has(key)) return;
      moved.current = true;
      if (selectedResult && (!userPick || steps > 0))
        setPicked({ key: pickKey, id: selectedResult.id, steps: 0 });
    },
    /** A new query starts without a user move. */
    onQueryChange: () => {
      moved.current = false;
    },
    /** One quick switch press: the next Space once the rows are there. */
    advance: () => {
      setPicked((last) =>
        last.key === pickKey
          ? { ...last, steps: last.steps + 1 }
          : { key: pickKey, id: "", steps: 1 },
      );
    },
  };
}
