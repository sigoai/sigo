import { readEnvironmentPreviewPath } from "@sigo/cloud-environments/contract";
import { isRelayId } from "@sigo/relay/contract";

// The Host daemon uses the existing `companion` route on Relay v1.
export type Route =
  | { role: "browser" | "companion" | "companion-standby"; id: string }
  | { role: "tunnel"; id: string; tunnelId: string };

export function matchRoute(url: URL): Route | undefined {
  const [, version, collection, id, role, tunnelId, extra] = url.pathname.split("/");
  if (version !== "v1" || collection !== "environments" || !isRelayId(id) || extra !== undefined)
    return;
  if (
    (role === "browser" || role === "companion" || role === "companion-standby") &&
    tunnelId === undefined
  )
    return { role, id };
  if (role === "tunnel" && isRelayId(tunnelId)) return { role, id, tunnelId };
}

/** Paths served by the Relay role (ADR-0040): the Environment WebSockets and the Live Preview proxy. */
export function isRelayPath(url: URL): boolean {
  return matchRoute(url) !== undefined || readEnvironmentPreviewPath(url.pathname) !== undefined;
}
