import { createConversationsClient, type ConversationsClient } from "@sigo/conversations/client";
import {
  CONVERSATIONS_CHANNEL_PATH,
  MAX_CONVERSATIONS_MESSAGE_BYTES,
} from "@sigo/conversations/contract";

import { environmentKey, type EnvironmentClient } from "../environment/environment-api.ts";
import { RemoteAccessRefused } from "../environment/remote-access.ts";
import { openEnvironmentStreamTransport } from "../environment/stream-channel-transports.ts";
import { clearWebEnvironment, webAccess } from "../security/access-scopes.ts";

const clients = new Map<string, ConversationsClient>();

/** Shared Chat channel client for a target computer (one channel per client x Environment). */
export function getConversationsClient(envClient: EnvironmentClient): ConversationsClient {
  const key = environmentKey(envClient.target);
  const existing = clients.get(key);
  if (existing) return existing;
  const created = createConversationsClient({
    connect: (events) =>
      openEnvironmentStreamTransport(
        envClient,
        CONVERSATIONS_CHANNEL_PATH,
        MAX_CONVERSATIONS_MESSAGE_BYTES,
        "metadata",
        events,
      ),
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
