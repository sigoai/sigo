import { parseCollabRoomId, readCollabRoomRoute } from "@sigo/collab/schema";
import { EXPLAINER_SYNC_PATH } from "@sigo/explainers/contract";
import { isRelayId } from "@sigo/relay/contract";
import { readWorkspaceSyncRoute } from "@sigo/workspaces/contract";
import type { Session } from "electron";

// The renderer reaches Host daemon over its Secure channel port, never over loopback (ADR-0083). The only
// loopback WebSockets it may open go to a configured Relay or Account Service served on loopback, which
// happens in development and tests. No runtime Electron import, so unit tests load it directly.

const LOOPBACK_SOCKETS = ["ws://127.0.0.1:*/*"];

export interface LoopbackSocketGuardOptions {
  /** Web contents of the open workbench window, or undefined when there is none. */
  contentsId(): number | undefined;
  /** Discovered Relay origin of the active Service; undefined when local-only or discovery failed. */
  relay(): Promise<URL | undefined>;
  /** Active Account Service for direct Workspace sync. */
  service(): URL | undefined;
}

/** Cancels every loopback WebSocket except those to the configured Relay and Account Service. */
export class LoopbackSocketGuard {
  readonly #options: LoopbackSocketGuardOptions;

  constructor(options: LoopbackSocketGuardOptions) {
    this.#options = options;
  }

  install(session: Session): void {
    session.webRequest.onBeforeSendHeaders({ urls: LOOPBACK_SOCKETS }, (details, callback) => {
      this.#allows(details).then(
        (allowed) => callback(allowed ? {} : { cancel: true }),
        () => callback({ cancel: true }),
      );
    });
  }

  async #allows(details: {
    readonly url: string;
    readonly webContentsId?: number;
  }): Promise<boolean> {
    const contents = this.#options.contentsId();
    if (contents === undefined || details.webContentsId !== contents) return false;
    if (isAccountServiceSocket(new URL(details.url), this.#options.service())) return true;
    return isRelaySocket(details.url, await this.#options.relay());
  }
}

/**
 * Relay browser socket from the workbench to the active Service's discovered Relay origin (ADR-0040). A Relay served
 * on loopback (local development and tests) falls inside the loopback guard, so this one socket shape is passed
 * through unchanged. Relay admits it by the Account token in its subprotocol.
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
