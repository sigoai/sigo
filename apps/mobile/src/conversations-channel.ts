import { createConversationsClient, type ConversationsClient } from "@sigo/conversations/client";

import type { EnvironmentConnection } from "./environment/connection.ts";
import { openObserveTransport } from "./observe-transport.ts";
import { clearMobileEnvironment } from "./security/access-scopes.ts";

// Chat on the phone (ADR-0012, SIGO-496): one multiplexed Chat channel per computer connection, through the Relay
// end-to-end encrypted tunnel with the same observe proof as the terminal data channel. Frames are message-framed.

const clients = new Map<EnvironmentConnection, ConversationsClient>();

/** The Chat channel client for a computer connection; it connects while a conversation is watched. */
export function conversationsClientFor(environment: EnvironmentConnection): ConversationsClient {
  const existing = clients.get(environment);
  if (existing) return existing;
  const created = createConversationsClient({
    connect: (events) => openObserveTransport(environment, "conversations", events),
    onEnd: (reason) => {
      if (reason === "access_revoked" && environment.access)
        void clearMobileEnvironment(environment.access);
    },
  });
  clients.set(environment, created);
  return created;
}

/** Close every Chat channel (sign-out). */
export function forgetConversationsClients(): void {
  for (const client of clients.values()) client.dispose();
  clients.clear();
}
