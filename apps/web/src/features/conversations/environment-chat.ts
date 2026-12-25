import { createChatClient, type ChatClient } from "@sigo/conversations/client";

import { createChatDrafts, type ChatDrafts } from "../../ui/index.ts";
import type { EnvironmentClient } from "../environment/environment-api.ts";
import { RemoteAccessRefused } from "../environment/remote-refusal.ts";
import { clearWebEnvironment, webAccess } from "../security/access-scopes.ts";

/** What Chat keeps for one computer connection, in memory only. */
export interface EnvironmentChat {
  readonly client: ChatClient;
  readonly drafts: ChatDrafts;
  /** The computer's name, for a sentence that says it did not reply. */
  readonly computer: () => string;
}

const chats = new WeakMap<EnvironmentClient, EnvironmentChat>();

/** One per connection. Signing out or losing the computer replaces the connection, and ends this with it. */
export function environmentChat(client: EnvironmentClient): EnvironmentChat {
  const existing = chats.get(client);
  if (existing) return existing;
  const { access } = client;
  let name = "The computer";
  client.connection?.environment().then(
    (environment) => (name = environment.name),
    // Without the account's list the sentence does without the name.
    () => undefined,
  );
  const created: EnvironmentChat = {
    client: createChatClient({
      rpc: client.rpc,
      computer: () => name,
      onAccessLost() {
        if (access) void clearWebEnvironment(access, new RemoteAccessRefused("device_revoked"));
      },
    }),
    drafts: createChatDrafts(),
    computer: () => name,
  };
  chats.set(client, created);
  if (access)
    webAccess.track(access, () => {
      created.client.dispose();
      created.drafts.dispose();
    });
  return created;
}
