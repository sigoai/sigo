import {
  createConversationsClient,
  type ConversationsClient,
  type ConversationsTransport,
  type ConversationsTransportEvents,
} from "@sigo/conversations/client";

import type { EnvironmentConnection } from "./environment/connection.ts";
import { clearMobileEnvironment } from "./security/access-scopes.ts";
import { openObserveTunnel } from "./terminal-channel.ts";

// Chat on the phone (ADR-0012, SIGO-496): one multiplexed Chat channel per computer connection, through the Relay
// end-to-end encrypted tunnel with the same observe proof as the terminal data channel. Frames are message-framed.

const clients = new Map<EnvironmentConnection, ConversationsClient>();

/** The Chat channel client for a computer connection; it connects while a conversation is watched. */
export function conversationsClientFor(environment: EnvironmentConnection): ConversationsClient {
  const existing = clients.get(environment);
  if (existing) return existing;
  const created = createConversationsClient({
    connect: (events) => openConversationsTransport(environment, events),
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

async function openConversationsTransport(
  environment: EnvironmentConnection,
  events: ConversationsTransportEvents,
): Promise<ConversationsTransport> {
  const controller = new AbortController();
  const tunnel = await openObserveTunnel(environment, controller.signal, "conversations");
  let closed = false;
  const finish = (): void => {
    if (closed) return;
    closed = true;
    controller.abort();
    tunnel.close();
    events.close();
  };
  events.open();
  void (async () => {
    try {
      for await (const message of tunnel.body) {
        if (closed) return;
        events.message(message);
      }
    } catch {
      // Tunnel closed or interrupted: the client reconnects while a conversation is watched.
    } finally {
      finish();
    }
  })();
  let sending = Promise.resolve();
  return {
    send(bytes) {
      if (closed) return;
      sending = sending.then(() => (closed ? undefined : tunnel.send(bytes))).catch(finish);
    },
    close: finish,
  };
}
