import { DESKTOP_PROTOCOL } from "@sigo/accounts/contract";
import { readRelayOrigin } from "@sigo/relay/contract";

// Deep links for Workspace invitations (ADR-0052, SIGO-583): `sh.sigo.desktop:/join/<token>` (or `sh.sigo.desktop://join/<token>`)
// opens the same `/join/<token>` page inside the Desktop workbench window.

const JOIN_TOKEN_PATTERN = /^[A-Za-z0-9_-]{1,256}$/;

export interface WorkspaceJoinDeepLink {
  readonly token: string;
  readonly service?: string;
}

/**
 * Parses a Desktop Workspace join deep link (`sh.sigo.desktop:/join/<token>[?service=<origin>]`),
 * returning undefined for unrelated or malformed URLs.
 */
export function parseWorkspaceJoinDeepLink(raw: string): WorkspaceJoinDeepLink | undefined {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== `${DESKTOP_PROTOCOL}:`) return undefined;

  let rawToken: string | undefined;
  if (parsed.host === "join") {
    const match = /^\/([^/]+)\/?$/.exec(parsed.pathname);
    rawToken = match?.[1];
  } else if (parsed.host === "") {
    const match = /^\/join\/([^/]+)\/?$/.exec(parsed.pathname);
    rawToken = match?.[1];
  }
  if (!rawToken) return undefined;

  let token: string;
  try {
    token = decodeURIComponent(rawToken);
  } catch {
    return undefined;
  }
  if (!JOIN_TOKEN_PATTERN.test(token)) return undefined;

  const serviceParam = parsed.searchParams.get("service");
  const service = serviceParam ? readRelayOrigin(serviceParam)?.origin : undefined;
  return { token, ...(service && { service }) };
}

/** Builds the `sigo-local://workbench/join/<token>` URL for the Desktop window to load. */
export function workspaceJoinWorkbenchUrl(
  workbenchOrigin: string,
  link: WorkspaceJoinDeepLink,
): string {
  const url = new URL(`/join/${encodeURIComponent(link.token)}`, workbenchOrigin);
  if (link.service) url.searchParams.set("service", link.service);
  return url.href;
}

/** Routes a Desktop deep link to the join flow or the Account sign-in handler. */
export function routeDesktopDeepLink(
  raw: string,
  workbenchOrigin: string,
  handlers: { openJoin(url: string): void; handleAccount(url: string): void },
): void {
  const join = parseWorkspaceJoinDeepLink(raw);
  if (join) {
    handlers.openJoin(workspaceJoinWorkbenchUrl(workbenchOrigin, join));
    return;
  }
  handlers.handleAccount(raw);
}
