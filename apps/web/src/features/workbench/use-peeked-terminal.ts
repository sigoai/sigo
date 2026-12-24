import { useLocation, useRouter } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef } from "react";

import { readPeekedTerminal } from "../environment/terminal-place.ts";
import { usePeek } from "../peek/peek-slot.tsx";
import type { CoreLayout } from "./core-layout.ts";
import { focusFrontPane } from "./front-pane-focus.ts";

/**
 * Keeps the peek of a terminal and the history entry the same, so a reload and the back button show
 * it again, and opening any other place leaves it. Returns the terminal that shows in the peek.
 */
export function usePeekedTerminal(
  layout: CoreLayout,
  { environmentId, coreId }: { readonly environmentId: string; readonly coreId: string },
  /** What the panes under it show. */
  place: string,
): string | undefined {
  const { history } = useRouter();
  const peek = usePeek();
  const wanted = useLocation({ select: ({ state }) => readPeekedTerminal(state) });
  /** Another entry of the history is another place, also when it shows the same panes. */
  const entry = useLocation({ select: ({ state }) => state.__TSR_index });
  const shown = peek.target?.kind === "terminal" ? peek.target.reference.terminalId : undefined;
  const open = useEffectEvent((terminalId: string) => {
    peek.open({ kind: "terminal", reference: { environmentId, coreId, terminalId } });
  });
  const focusAfterwards = useRef(false);
  const entryBefore = useRef(entry);
  /** The person opened another place, and the keyboard goes there. */
  const leave = useEffectEvent(() => {
    const moved = entryBefore.current !== entry;
    // A file that was opened over a terminal's peek also leaves its entry, and stays.
    if (peek.target?.kind === "terminal") {
      peek.close();
      focusAfterwards.current = true;
    } else if (peek.target && moved) {
      // Not inside this effect, where React cannot close it at once.
      queueMicrotask(() => peek.closeThen(focusFrontPane));
    }
  });
  useEffect(() => {
    if (wanted) open(wanted);
    else leave();
    entryBefore.current = entry;
    // `place` changes also when another device closes the tab under it, and `PeekHost` lets go then.
  }, [wanted, entry, environmentId, coreId, place]);

  const last = useRef<string>(undefined);
  useEffect(() => {
    layout.peek(shown);
    const closed = shown === undefined && last.current !== undefined;
    const closedHere = closed && last.current === wanted;
    last.current = shown;
    if (closedHere) {
      const { href, state } = history.location;
      history.replace(href, { ...state, peekedTerminal: undefined });
    }
    if (!closed) return;
    // The row that opened it is not where the person worked.
    if (closedHere || focusAfterwards.current) focusFrontPane();
    focusAfterwards.current = false;
  }, [layout, history, shown, wanted]);
  useEffect(() => () => layout.peek(undefined), [layout]);
  return shown;
}
