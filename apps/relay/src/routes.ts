import { readEnvironmentPreviewPath } from "@sigo/cloud-environments/contract";
import { isRelayId } from "@sigo/relay/contract";

export type Route = { role: "client" | "host" | "data"; id: string };

export function matchRoute(url: URL): Route | undefined {
  const [, version, collection, id, role, extra] = url.pathname.split("/");
  if (
    version === "v2" &&
    collection === "environments" &&
    isRelayId(id) &&
    extra === undefined &&
    (role === "client" || role === "host" || role === "data")
  )
    return { role, id };
}

/** Paths served by the Relay role (ADR-0040): the Environment WebSockets and the Live Preview proxy. */
export function isRelayPath(url: URL): boolean {
  return matchRoute(url) !== undefined || readEnvironmentPreviewPath(url.pathname) !== undefined;
}
