import { COMPUTER_BROWSER_ROUTE, TERMINAL_BROWSER_ROUTE } from "@sigo/environment/contract";
import type { TerminalReference } from "@sigo/terminals/contract";
import { z } from "zod";

// The router reads `?space=42` as a number and `?space=true` as a boolean; both are ids here.
// A number too large to be exact has lost digits, so it is no id.
const placeId = z
  .preprocess(
    (value) => (Number.isSafeInteger(value) || typeof value === "boolean" ? String(value) : value),
    z.string().min(1).max(256),
  )
  .optional()
  .catch(undefined);

/**
 * What a computer page shows: a Space (`?core=&space=`), and which of its tabs (`&layoutTab=`).
 * Without a Space it shows the whole computer. `tab` belongs to the Workspaces view.
 */
export const spaceSearchSchema = z.object({ core: placeId, space: placeId, layoutTab: placeId });

/** Route link for a computer (`/computers/$environmentId`); a tab counts only with its core and Space. */
export function computerLink(
  environmentId: string,
  place: {
    core?: string | undefined;
    space?: string | undefined;
    layoutTab?: string | undefined;
  } = {},
) {
  const { core, space, layoutTab } = place;
  return {
    to: COMPUTER_BROWSER_ROUTE,
    params: { environmentId },
    search: {
      ...(core && { core }),
      ...(space && { space }),
      ...(core && space && layoutTab && { layoutTab }),
    },
  };
}

/** Route link for a terminal bookmark (`/computers/$environmentId/terminals/$coreId/$terminalId`). */
export function terminalRouteLink(reference: TerminalReference) {
  return {
    to: TERMINAL_BROWSER_ROUTE,
    params: {
      environmentId: reference.environmentId,
      coreId: reference.coreId,
      terminalId: reference.terminalId,
    },
    search: {},
  };
}
