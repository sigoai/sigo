import { COMPUTER_BROWSER_ROUTE, TERMINAL_BROWSER_ROUTE } from "@sigo/environment/contract";
import type { TerminalReference } from "@sigo/terminals/contract";
import { z } from "zod";

const placeId = z.string().min(1).max(256).optional().catch(undefined);

/** The Space that a computer page shows (`?core=&space=`); without it the page shows the whole computer. */
export const spaceSearchSchema = z.object({ core: placeId, space: placeId });

/** Route link for a computer (`/computers/$environmentId`). */
export function computerLink(
  environmentId: string,
  space?: { core?: string | undefined; space?: string | undefined },
) {
  return {
    to: COMPUTER_BROWSER_ROUTE,
    params: { environmentId },
    search: {
      ...(space?.core && { core: space.core }),
      ...(space?.space && { space: space.space }),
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
