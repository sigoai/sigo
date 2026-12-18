// Links the renderer requests to open (Cmd/Ctrl + click in a Terminal, SIGO-148). New windows are
// never opened; web and mailto links are handed off to the system browser. Pure function, unit-tested;
// Electron wiring lives in main.ts.

const EXTERNAL_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

/** Returns the normalized URL if it can be opened in the system browser; returns undefined for unsupported protocols or invalid URLs. */
export function externalLinkTarget(url: string): string | undefined {
  if (!URL.canParse(url)) return undefined;
  const parsed = new URL(url);
  return EXTERNAL_PROTOCOLS.has(parsed.protocol) ? parsed.href : undefined;
}
