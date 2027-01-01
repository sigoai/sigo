import { BotsService, type DaemonRpcClient } from "@sigo/daemon-protocol";

import type { BotConversationItem, WaitingMessageChange, WaitingMessages } from "../contract.ts";
import { decodeBotConversationItem, decodeWaitingMessages } from "./bots-codec.ts";

export interface ChangedWaitingMessages {
  /** `false` when the Bot has one of them by now, and nothing was changed. */
  readonly applied: boolean;
  /** The items that changed. */
  readonly items: readonly BotConversationItem[];
  /** What waits in the conversation now. */
  readonly waits: readonly WaitingMessages[];
}

/** Changes messages that no model has yet, all of them or none. */
export async function changeWaitingMessages(
  rpc: DaemonRpcClient,
  target: { readonly botId: string; readonly conversationId: string },
  change: WaitingMessageChange,
  signal?: AbortSignal,
): Promise<ChangedWaitingMessages> {
  const reply = await rpc.unary(
    BotsService.method.changeWaitingMessages,
    {
      botId: target.botId,
      conversationId: target.conversationId,
      itemIds: [...change.itemIds],
      change: encodeWaitingChange(change),
    },
    signal && { signal },
  );
  return {
    applied: reply.applied,
    items: reply.items.map(decodeBotConversationItem),
    waits: reply.waits.map(decodeWaitingMessages),
  };
}

function encodeWaitingChange(change: WaitingMessageChange) {
  switch (change.kind) {
    case "start_edit":
      return { case: "startEdit", value: {} } as const;
    case "end_edit":
      return { case: "endEdit", value: {} } as const;
    case "edit":
      return { case: "edit", value: { text: change.text } } as const;
    case "cancel":
      return { case: "cancel", value: {} } as const;
    case "undo_cancel":
      return { case: "undoCancel", value: {} } as const;
    case "still_wanted":
      return { case: "stillWanted", value: {} } as const;
  }
}
