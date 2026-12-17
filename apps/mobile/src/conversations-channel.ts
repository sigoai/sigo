import { createConversationsClient, type ConversationsClient } from "@sigo/conversations/client";

import type { RpcEnvironmentConnection } from "./environment/connection.ts";
import { clearMobileEnvironment } from "./security/access-scopes.ts";

const clients = new WeakMap<RpcEnvironmentConnection, ConversationsClient>();

/** The Chat channel client for a computer connection; it connects while a conversation is watched. */
export function conversationsClientFor(environment: RpcEnvironmentConnection): ConversationsClient {
  const existing = clients.get(environment);
  if (existing) return existing;
  const created = createConversationsClient({
    rpc: environment.rpc,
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
