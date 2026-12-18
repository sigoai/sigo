import { TERMINAL_BROWSER_ROUTE } from "@sigo/environment/contract";
import { terminalReferenceSchema, type TerminalReference } from "@sigo/terminals/contract";
import { z } from "zod";

// Path params and share links for the terminal bookmark entry `/computers/$environmentId/terminals/$coreId/$terminalId` (ADR-0011).
// Returns from workbench, Inbox, command palette, and settings pass these route params to the router's `Link` / `navigate`;
// `service` is preserved automatically by the root route's retainSearchParams. The final segment is the terminal address (e.g. `t7`) with no extension; desktop protocol falls back to the SPA shell.

export const TERMINAL_ROUTE = TERMINAL_BROWSER_ROUTE;

/** Path params: core id and terminal address, sharing validation constraints with `TerminalReference`. */
export const terminalParamsSchema = z.object({
  coreId: terminalReferenceSchema.shape.coreId,
  terminalId: terminalReferenceSchema.shape.terminalId,
});
export type TerminalParams = z.infer<typeof terminalParamsSchema>;

/** Shareable terminal URL. The destination workbench resolves the terminal to its pane or a Peek. */
export function terminalLink(reference: TerminalReference) {
  return {
    to: TERMINAL_ROUTE,
    params: {
      environmentId: reference.environmentId,
      coreId: reference.coreId,
      terminalId: reference.terminalId,
    },
    search: {},
  };
}

/** Restore route params into a TerminalReference; returns undefined if invalid. */
export function terminalFromParams(params: {
  environmentId?: string | undefined;
  coreId?: string | undefined;
  terminalId?: string | undefined;
}): TerminalReference | undefined {
  const parsed = terminalReferenceSchema.safeParse({
    environmentId: params.environmentId,
    coreId: params.coreId,
    terminalId: params.terminalId,
  });
  return parsed.success ? parsed.data : undefined;
}
