interface BrowserTerminalReference {
  readonly environmentId: string;
  readonly coreId: string;
  readonly terminalId: string;
}

export const COMPUTER_BROWSER_ROUTE = "/computers/$environmentId";
export const TERMINAL_BROWSER_ROUTE = "/computers/$environmentId/terminals/$coreId/$terminalId";

export function computerBrowserPath(environmentId: string): string {
  return COMPUTER_BROWSER_ROUTE.replace("$environmentId", () => encodeURIComponent(environmentId));
}

export function terminalBrowserPath(reference: BrowserTerminalReference): string {
  return TERMINAL_BROWSER_ROUTE.replace("$environmentId", () =>
    encodeURIComponent(reference.environmentId),
  )
    .replace("$coreId", () => encodeURIComponent(reference.coreId))
    .replace("$terminalId", () => encodeURIComponent(reference.terminalId));
}

export function spaceBrowserSearch(
  coreId: string,
  spaceId: string,
): { core: string; space: string } {
  return { core: coreId, space: spaceId };
}
