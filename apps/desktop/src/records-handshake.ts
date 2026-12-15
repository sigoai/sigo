import { DESKTOP_WORKBENCH_HOST, DESKTOP_WORKBENCH_SCHEME } from "@sigo/accounts/contract";
import { parseCollabRoomId, readCollabRoomRoute } from "@sigo/collab/schema";
import { CONVERSATIONS_CHANNEL_PATH } from "@sigo/conversations/contract";
import { EXPLAINER_SYNC_PATH } from "@sigo/explainers/contract";
import { FILES_CHANNEL_PATH } from "@sigo/files/contract";
import { isRelayId, LOCAL_CHANNEL_PATH } from "@sigo/relay/contract";
import { TERMINAL_RECORDS_PATH } from "@sigo/terminals/contract";
import { readWorkspaceSyncRoute } from "@sigo/workspaces/contract";

// Request headers for the data channel loopback handshake (SIGO-289): when Host daemon is not managed
// by Desktop (started from CLI or in dev mode), the page's data channel worker connects directly to
// `/api/terminal/records` on Host daemon's local listener. The Local owner cookie stays in the main
// process and is never exposed to the page: the main process injects the cookie and the Origin
// recognized by Host daemon (same as when forwarding HTTP over loopback) in webRequest for this single
// handshake. Terminal bytes then flow over WebSocket directly to the worker without passing through
// the main process. Electron-free so unit tests call it directly.

const WORKBENCH_ORIGIN = `${DESKTOP_WORKBENCH_SCHEME}://${DESKTOP_WORKBENCH_HOST}`;
const ALLOWED_STREAM_PATHS: ReadonlySet<string> = new Set([
  LOCAL_CHANNEL_PATH,
  TERMINAL_RECORDS_PATH,
  FILES_CHANNEL_PATH,
  CONVERSATIONS_CHANNEL_PATH,
]);

/** Whether a loopback socket path is one of Host daemon's stream channels (terminal records, Files, Chat). */
export function isStreamChannelPath(pathname: string): boolean {
  return ALLOWED_STREAM_PATHS.has(pathname);
}

/** Current Local owner session cookie (`name=value`) for the window and the origin of its Host daemon. */
export interface RecordsOwner {
  cookie: string;
  origin: URL;
}

/**
 * Handshake from the workbench to the current Host daemon data channel: returns headers with cookie
 * and Origin injected; returns undefined for any other request so the caller cancels it.
 * Only accepts literal `ws://<loopback-host:port>/api/terminal/records` without query or credentials.
 */
export function recordsHandshakeHeaders(
  request: { url: string; requestHeaders: Readonly<Record<string, string>> },
  owner: RecordsOwner,
): Record<string, string> | undefined {
  const url = URL.parse(request.url);
  if (
    !url ||
    url.protocol !== "ws:" ||
    url.host !== owner.origin.host ||
    !ALLOWED_STREAM_PATHS.has(url.pathname) ||
    url.search ||
    url.username ||
    url.password
  )
    return undefined;
  const headers: Record<string, string> = {};
  let origin: string | undefined;
  for (const [name, value] of Object.entries(request.requestHeaders)) {
    const lower = name.toLowerCase();
    if (lower === "origin") origin = value;
    else if (lower !== "cookie") headers[name] = value;
  }
  if (origin !== WORKBENCH_ORIGIN) return undefined;
  return { ...headers, Origin: owner.origin.origin, Cookie: owner.cookie };
}

/**
 * Relay browser socket from the workbench to the active Service's discovered Relay origin (ADR-0040). A Relay served
 * on loopback (local development and tests) falls inside the loopback guard, so this one socket shape is passed
 * through unchanged: no cookie or Origin is injected, and Relay admits it by the Account token in its subprotocol.
 * Other loopback requests are checked independently.
 */
export function isRelaySocket(requestUrl: string, relay: URL | undefined): boolean {
  const url = URL.parse(requestUrl);
  if (!url || !relay || url.protocol !== "ws:" || relay.protocol !== "http:") return false;
  if (url.host !== relay.host || url.search || url.username || url.password) return false;
  const [, version, collection, id, role, extra] = url.pathname.split("/");
  return (
    version === "v2" &&
    role === "client" &&
    collection === "environments" &&
    isRelayId(id) &&
    extra === undefined
  );
}

/** Workspace and Explainer sockets to the configured loopback Service pass through with their Account credentials. */
export function isAccountServiceSocket(url: URL, service: URL | undefined): boolean {
  if (
    url.protocol !== "ws:" ||
    service?.protocol !== "http:" ||
    url.host !== service.host ||
    url.username ||
    url.password
  )
    return false;
  if (
    !url.search &&
    (url.pathname === EXPLAINER_SYNC_PATH || readWorkspaceSyncRoute(url.pathname)?.mode === "ws")
  )
    return true;

  const room = readCollabRoomRoute(url.pathname);
  return (
    room?.mode === "ws" &&
    parseCollabRoomId(room.roomId) !== null &&
    url.searchParams.size === 1 &&
    Boolean(url.searchParams.get("client"))
  );
}
