import { createStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { useState } from "react";

export type ActiveRowPickerKind = "status" | "priority" | "assignee" | "dueDate" | "labels";

export interface ActiveTaskRow {
  /** Occurrence of the row that shortcuts act on; a label grouping can show one Task several times. */
  readonly occurrence: string;
  readonly taskId: string;
}

interface RowState {
  readonly selected: string | null;
  readonly picker: { readonly occurrence: string; readonly kind: ActiveRowPickerKind } | null;
  /** The active result of `Find in view` is in the page. A long list draws only the rows near the window. */
  readonly resultDrawn: boolean;
}

/**
 * The active row and the picker open on it. The pointer and the keyboard move the active row all the time, so it lives
 * in a store of its own list: only the row that loses it and the row that gains it render.
 */
export function useTaskListRowState(initial: string | null = null) {
  const [rowState] = useState(() => {
    const store = createStore<RowState>(() => ({
      selected: initial,
      picker: null,
      resultDrawn: false,
    }));
    const select = (occurrence: string) => {
      if (store.getState().selected !== occurrence) store.setState({ selected: occurrence });
    };
    // Keyboard navigation scrolls rows under a resting pointer; they must not take over until the pointer moves.
    let pointerRests = initial !== null;
    return {
      store,
      /** The ref of the active result. */
      resultRef(this: void, element: HTMLElement | null) {
        if (!element) return undefined;
        store.setState({ resultDrawn: true });
        return () => store.setState({ resultDrawn: false });
      },
      selected: () => store.getState().selected,
      select,
      selectFromKeyboard(this: void, occurrence: string) {
        pointerRests = true;
        select(occurrence);
      },
      pointerMoved(this: void, occurrence: string) {
        pointerRests = false;
        select(occurrence);
      },
      /** Makes the first result active again. A pointer that rests on a row does not take it. */
      reset(this: void) {
        pointerRests = true;
        store.setState({ selected: null });
      },
      /** The pointer is over another row, because it moved there or the list scrolled. */
      pointerEntered(this: void, occurrence: string) {
        if (!pointerRests) select(occurrence);
      },
      openPicker: (occurrence: string, kind: ActiveRowPickerKind) => {
        store.setState({ picker: { occurrence, kind } });
      },
      closePicker: () => {
        if (store.getState().picker) store.setState({ picker: null });
      },
    };
  });
  return rowState;
}

export type TaskListRowState = ReturnType<typeof useTaskListRowState>;

/** Whether `occurrence` is the active row; `resolveActive` takes the first row before any was selected. */
export function useIsActiveTaskRow(
  { store }: TaskListRowState,
  resolveActive: (selected: string | null) => ActiveTaskRow | null,
  occurrence: string,
): boolean {
  return useStore(store, ({ selected }) => resolveActive(selected)?.occurrence === occurrence);
}

export function useTaskRowPicker(
  { store }: TaskListRowState,
  occurrence: string,
): ActiveRowPickerKind | null {
  return useStore(store, ({ picker }) => (picker?.occurrence === occurrence ? picker.kind : null));
}
