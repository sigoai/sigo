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
    /** A terminal that no pane shows, in a peek over the Space of the address. */
    peekedTerminal?: string | undefined;
  }
}

/** The browser gives history state back after a reload, so it is read as external input. */
export function readFocusedPane(state: unknown): FocusedPane | undefined {
  return z.object({ focusedPane: focusedPaneSchema }).safeParse(state).data?.focusedPane;
}

export function readPeekedTerminal(state: unknown): string | undefined {
  return z.object({ peekedTerminal: z.string().min(1) }).safeParse(state).data?.peekedTerminal;
}

/** The Space of each core that this page showed last, by environment and core. */
const lastSpaces = new Map<string, string>();
const coreKey = (environmentId: string, coreId: string) => JSON.stringify([environmentId, coreId]);

export function markSpaceShown(environmentId: string, coreId: string, spaceId: string): void {
  lastSpaces.set(coreKey(environmentId, coreId), spaceId);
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

/**
 * Leads from the address of a terminal to where it shows, in the same history entry: to its tab, or
 * to a peek over the last Space of its core. Undefined for a core without Spaces.
 */
export function terminalPlaceLink(
  { environmentId, coreId, terminalId }: TerminalReference,
  layout: LayoutSnapshot | null | undefined,
  /** The shell chose the address (`restore-location.ts`). */
  restored: boolean | undefined,
) {
  const place = terminalPlace(layout, terminalId);
  if (place) {
    const { space, layoutTab, pane } = place;
    return {
      ...computerLink(environmentId, { core: coreId, space, layoutTab }),
      state: { focusedPane: pane, restored },
      replace: true,
    };
  }
  const spaces = layout?.spaces ?? [];
  const last = lastSpaces.get(coreKey(environmentId, coreId));
  const under = spaces.find(({ id }) => id === last) ?? spaces[0];
  if (!under) return undefined;
  return {
    ...computerLink(environmentId, { core: coreId, space: under.id }),
    state: { peekedTerminal: terminalId, restored },
    replace: true,
  };
}
