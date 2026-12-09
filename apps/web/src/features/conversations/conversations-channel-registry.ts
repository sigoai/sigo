import { createConversationsClient, type ConversationsClient } from "@sigo/conversations/client";
import {
  CONVERSATIONS_CHANNEL_PATH,
  CONVERSATIONS_CHANNEL_PROTOCOL,
  MAX_CONVERSATIONS_MESSAGE_BYTES,
} from "@sigo/conversations/contract";

import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import { requestDesktopStreamLink } from "../desktop/stream-channel-link.ts";
import { environmentKey, type EnvironmentClient } from "../environment/environment-api.ts";
import { RemoteAccessRefused } from "../environment/remote-access.ts";
import {
  openLocalStreamTransport,
  openRelayStreamTransport,
  type StreamChannelRoute,
} from "../environment/stream-channel-transports.ts";
import { clearWebEnvironment, webAccess } from "../security/access-scopes.ts";

// One multiplexed Chat channel per (client, Environment) across loopback WebSocket, Desktop hosted MessagePort,
// and the Relay end-to-end encrypted streaming tunnel (ADR-0012, SIGO-490), the same transports as Files.

const CONVERSATIONS_ROUTE: StreamChannelRoute = {
  path: CONVERSATIONS_CHANNEL_PATH,
  protocol: CONVERSATIONS_CHANNEL_PROTOCOL,
  maxMessageBytes: MAX_CONVERSATIONS_MESSAGE_BYTES,
  label: "Chat",
};

const clients = new Map<string, ConversationsClient>();

/** Shared Chat channel client for a target computer (one channel per client x Environment). */
export function getConversationsClient(
  envClient: EnvironmentClient,
  desktop?: DesktopWorkbench,
): ConversationsClient {
  const key = environmentKey(envClient.target);
  const existing = clients.get(key);
  if (existing) return existing;
  const created = createConversationsClient({
    connect: (events) =>
      envClient.target.via === "local"
        ? openLocalStreamTransport(
            CONVERSATIONS_ROUTE,
            events,
            desktop && requestDesktopStreamLink(desktop, "conversations"),
          )
        : openRelayStreamTransport(envClient, CONVERSATIONS_ROUTE, events),
    onEnd: (reason) => {
      if (reason === "access_revoked" && envClient.access) {
        void clearWebEnvironment(envClient.access, new RemoteAccessRefused("device_revoked"));
      }
    },
  });
  clients.set(key, created);
  if (envClient.access?.signal.aborted) created.dispose();
  else if (envClient.access) {
    webAccess.track(envClient.access, () => disposeConversationsClient(envClient));
  }
  return created;
}

/** Dispose and remove a cached Chat channel client (sign-out or test teardown). */
export function disposeConversationsClient(envClient: EnvironmentClient): void {
  const key = environmentKey(envClient.target);
  const existing = clients.get(key);
  if (!existing) return;
  clients.delete(key);
  existing.dispose();
}
