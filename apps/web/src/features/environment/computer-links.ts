import {
  COMPUTER_BROWSER_ROUTE,
  SPACE_BROWSER_ROUTE,
  TERMINAL_BROWSER_ROUTE,
} from "@sigo/environment/contract";
import type { TerminalReference } from "@sigo/terminals/contract";
import { z } from "zod";

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => !/[\p{Cc}\p{Cs}]/u.test(value));
const segment = id.refine((value) => value !== "." && value !== "..");

export const spaceParamsSchema = z.object({
  environmentId: segment,
  coreId: segment,
  spaceId: segment,
});
export const spaceSearchSchema = z.object({ tab: id.optional().catch(undefined) });

export function computerLink(environmentId: string) {
  return { to: COMPUTER_BROWSER_ROUTE, params: { environmentId }, search: {} };
}

export function spaceLink(environmentId: string, coreId: string, spaceId: string, tab?: string) {
  return {
    to: SPACE_BROWSER_ROUTE,
    params: { environmentId, coreId, spaceId },
    search: { ...(tab && { tab }) },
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
