import { useState } from "react";

import type { OpenTaskView } from "./use-task-view.ts";

interface FindState {
  readonly viewId: string;
  readonly text: string;
  readonly opened: boolean;
  readonly descriptions: boolean;
  /** The text on its way to the address. Until it arrives, an older one there is no news. */
  readonly written: string | null;
}

export type TaskFind = ReturnType<typeof useTaskFind>;

/**
 * The text of `Find in view` (Design Decision 0281). The field and the list follow it at once, and the address keeps it
 * for a reload, a link and the way back from a Task. It is never part of the View.
 */
export function useTaskFind(view: OpenTaskView) {
  const { link } = view;
  const viewId = view.addressId;
  const address = link?.findText;
  const initial = (): FindState => ({
    viewId,
    text: address ?? "",
    opened: false,
    descriptions: link?.findScope?.descriptions ?? false,
    written: null,
  });
  const [state, setState] = useState(initial);
  if (state.viewId !== viewId) setState(initial());
  else if (address !== undefined && state.written === address)
    setState({ ...state, written: null });
  else if (address !== undefined && state.written === null && state.text !== address)
    setState(initial());

  const scope = (descriptions: boolean) => ({ ...link?.findScope, descriptions });

  function change(typed: string, opened: boolean) {
    // An address holds neither a pasted tab nor half of an emoji that the length limit cut.
    const text = typed.replaceAll(/[\p{Cc}\p{Cs}]/gu, " ");
    const descriptions = text.trim() !== "" && state.descriptions;
    setState((current) => ({
      ...current,
      text,
      opened,
      descriptions,
      written: link && text !== address ? text : null,
    }));
    link?.keepFindText(viewId, text, scope(descriptions));
  }

  return {
    text: state.text,
    open: state.opened || state.text !== "",
    /** Whether there is a word to look for. */
    active: state.text.trim() !== "",
    descriptions: state.descriptions,
    show: () => setState((current) => ({ ...current, opened: true })),
    setText: (text: string) => change(text, true),
    close: () => change("", false),
    showDescriptions() {
      setState((current) => ({ ...current, descriptions: true }));
      link?.keepFindText(viewId, state.text, scope(true));
    },
  };
}
