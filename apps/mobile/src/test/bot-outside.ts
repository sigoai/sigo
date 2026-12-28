import { BOT_CONVERSATION_PROTOCOL_VERSION, type BotSummary } from "@sigo/bots/contract";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";

import { noLocalTasks } from "./no-local-tasks.ts";

/** A live computer with one Outside conversation opened after the first snapshot. */
export function outsideTarget(bot: BotSummary) {
  const rpc = createFakeRpcClient(() => ({
    protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION,
    bot,
    outsideConversations: [
      {
        id: "group",
        title: "Payout export",
        sourceLabel: "#eng (Telegram)",
        lastActivityAt: 2500,
        working: false,
        ended: false,
      },
    ],
  }));
  return { ...noLocalTasks().target, rpc };
}
