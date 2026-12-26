import { createChatClient, type ChatClient } from "@sigo/conversations/client";

import type { EnvironmentConnection } from "./environment/connection.ts";
import { accountInboxesStore } from "./inbox/account-inboxes-store.ts";
import { clearMobileEnvironment } from "./security/access-scopes.ts";

const clients = new WeakMap<EnvironmentConnection, ChatClient>();

/** The computer's name; without one, `fallback`, which suits the start of a sentence. */
export function computerName(
  environment: EnvironmentConnection,
  fallback = "The computer",
): string {
  const id = environment.access?.scope.environmentId;
  const inbox = accountInboxesStore.getState().find(({ computer }) => computer.id === id);
  return inbox?.computer.name ?? fallback;
}

/** The Chat views of a computer connection; one connects while somebody watches it. */
export function chatClientFor(environment: EnvironmentConnection): ChatClient {
  const existing = clients.get(environment);
  if (existing) return existing;
  const created = createChatClient({
    rpc: environment.rpc,
    computer: () => computerName(environment),
    onAccessLost: () => {
      if (environment.access) void clearMobileEnvironment(environment.access);
    },
  });
  const signal = environment.access?.signal;
  if (signal?.aborted) created.dispose();
  else signal?.addEventListener("abort", () => created.dispose(), { once: true });
  clients.set(environment, created);
  return created;
}
