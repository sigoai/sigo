import { pageOriginOr } from "../account/page-location.ts";

// Temporary (SIGO-1288). One build serves staging and production, so the page's own address decides.
// SIGO-1289 opens the workbench: it deletes this folder and every use of its two functions.

const CLOSED_AT = "https://sigo.sh";

/** The Web workbench is closed on this site: no way into Spaces and terminals may show. */
export function webWorkbenchClosed(): boolean {
  return pageOriginOr("") === CLOSED_AT;
}

/**
 * This address names a Space or a terminal while the workbench is closed, so the page connects to no
 * computer. The computer's own address still connects: a browser is approved there, for Bots and settings.
 */
export function atClosedWorkbench(
  params: { readonly terminalId?: string | undefined; readonly botId?: string | undefined },
  search: { readonly core?: string | undefined; readonly space?: string | undefined },
  /** An Explainer or a Workspace is over the computer. */
  covered: boolean,
): boolean {
  if (!webWorkbenchClosed() || covered || params.botId) return false;
  return Boolean(params.terminalId || search.core || search.space);
}
