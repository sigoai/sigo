import { terminalPaneNodes, type LayoutSnapshot } from "@sigo/layout/contract";
import type { TerminalReference } from "@sigo/terminals/contract";
import { z } from "zod";

import { computerLink } from "./computer-links.ts";

// Where a terminal is shown. The address of a page names a tab; which pane of it has the focus is in
// the history state, so a reload and the back button show the same terminal of a split.

const focusedPaneSchema = z.object({
  id: z.string().min(1),
  /** Undefined for a pane without a terminal, such as a file. */
  terminalId: z.string().min(1).optional(),
});
export type FocusedPane = z.infer<typeof focusedPaneSchema>;

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** The focused pane of the tab that the address names. */
    focusedPane?: FocusedPane | undefined;
  }
}

/** The browser gives history state back after a reload, so it is read as external input. */
export function readFocusedPane(state: unknown): FocusedPane | undefined {
  return z.object({ focusedPane: focusedPaneSchema }).safeParse(state).data?.focusedPane;
}

export interface TerminalPlace {
  readonly space: string;
  readonly layoutTab: string;
  readonly pane: FocusedPane;
}

/** The first tab with a pane of this terminal; undefined where no Space shows it. */
export function terminalPlace(
  layout: LayoutSnapshot | null | undefined,
  terminalId: string,
): TerminalPlace | undefined {
  for (const space of layout?.spaces ?? [])
    for (const tab of space.tabs)
      for (const { id, content } of terminalPaneNodes(tab.root))
        if (content.terminal === terminalId)
          return { space: space.id, layoutTab: tab.id, pane: { id, terminalId } };
  return undefined;
}

/** Leads from the address of a terminal to its tab, in the same history entry. */
export function terminalPlaceLink(
  { environmentId, coreId }: TerminalReference,
  { space, layoutTab, pane }: TerminalPlace,
  /** The shell chose the address (`restore-location.ts`). */
  restored: boolean | undefined,
) {
  return {
    ...computerLink(environmentId, { core: coreId, space, layoutTab }),
    state: { focusedPane: pane, restored },
    replace: true,
  };
}
