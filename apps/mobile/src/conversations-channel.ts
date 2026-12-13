import { createConversationsClient, type ConversationsClient } from "@sigo/conversations/client";

import type { EnvironmentConnection } from "./environment/connection.ts";
import { openObserveTransport } from "./observe-transport.ts";
import { clearMobileEnvironment } from "./security/access-scopes.ts";

// Chat uses a message-framed stream on the Computer's Secure channel.

const clients = new WeakMap<EnvironmentConnection, ConversationsClient>();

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
  const signal = environment.access?.signal;
  if (signal?.aborted) created.dispose();
  else signal?.addEventListener("abort", () => created.dispose(), { once: true });
  clients.set(environment, created);
  return created;
}
