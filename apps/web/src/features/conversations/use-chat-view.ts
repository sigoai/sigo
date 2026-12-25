import { chatAgent } from "@sigo/conversations/contract";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useState } from "react";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import { SIGNED_OUT_PALETTE_ACCOUNT, type PaletteAccount } from "../preferences/palette-account.ts";
import { webSnapshotAccount } from "../security/access-scopes.ts";
import { readChatView, recordChatView } from "./chat-view-choices.ts";

export type TerminalViewKind = "terminal" | "chat";

/** Whose view choices apply: the account signed in to the connection's Service. */
function accountOf({ target }: EnvironmentClient): PaletteAccount {
  const origin = target.via === "relay" ? target.service.origin : "";
  return { origin, accountId: webSnapshotAccount(origin) ?? SIGNED_OUT_PALETTE_ACCOUNT };
}

/** The next time this terminal opens, it shows its Chat. */
export function openAsChat(client: EnvironmentClient, reference: TerminalReference): void {
  recordChatView(accountOf(client), reference, true);
}

/** Terminal or Chat, as the person chose for this terminal on this browser. */
export function useChatView(
  client: EnvironmentClient,
  reference: TerminalReference,
  /** The agent the terminal reports; null for none, undefined until the Inbox has arrived. */
  app: string | null | undefined,
): {
  readonly view: TerminalViewKind;
  /** There is something to switch to. */
  readonly available: boolean;
  readonly setView: (view: TerminalViewKind) => void;
} {
  const [account] = useState(() => accountOf(client));
  const [chat, setChat] = useState(() => readChatView(account, reference));
  // After a reload Chat opens without waiting for the Inbox to name the agent.
  const available = app === undefined ? chat : chatAgent(app) !== undefined;
  return {
    view: chat && available ? "chat" : "terminal",
    available,
    setView(view) {
      setChat(view === "chat");
      recordChatView(account, reference, view === "chat");
    },
  };
}
