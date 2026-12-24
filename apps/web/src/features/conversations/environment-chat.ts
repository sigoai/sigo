import { createConversationsClient, type ConversationsClient } from "@sigo/conversations/client";

import { createChatDrafts, type ChatDrafts } from "../../ui/index.ts";
import type { EnvironmentClient } from "../environment/environment-api.ts";
import { RemoteAccessRefused } from "../environment/remote-refusal.ts";
import { clearWebEnvironment, webAccess } from "../security/access-scopes.ts";

/** What Chat keeps for one computer connection, in memory only. */
export interface EnvironmentChat {
  /** Connects while a conversation is watched. */
  readonly conversations: ConversationsClient;
  readonly drafts: ChatDrafts;
}

const chats = new WeakMap<EnvironmentClient, EnvironmentChat>();

/** One per connection. Signing out or losing the computer replaces the connection, and ends this with it. */
export function environmentChat(client: EnvironmentClient): EnvironmentChat {
  const existing = chats.get(client);
  if (existing) return existing;
  const { access } = client;
  const conversations = createConversationsClient({
    rpc: client.rpc,
    onEnd: (reason) => {
      if (reason === "access_revoked" && access)
        void clearWebEnvironment(access, new RemoteAccessRefused("device_revoked"));
    },
  });
  const created = { conversations, drafts: createChatDrafts() };
  chats.set(client, created);
  if (access)
    webAccess.track(access, () => {
      conversations.dispose();
      created.drafts.dispose();
    });
  return created;
}
