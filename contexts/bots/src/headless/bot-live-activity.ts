import { useShallow, useStore } from "@sigo/state/react";

import { botTurnConversation, type BotConversationStore } from "../client.ts";
import type { BotActivityEntry } from "../contract.ts";

export function useBotLiveActivity(
  conversation: BotConversationStore,
  turnId: string,
): {
  readonly visible: boolean;
  /** The words of the reply come now. */
  readonly writing: boolean;
  readonly label: string;
  readonly entries: readonly BotActivityEntry[];
} {
  const parts = useStore(
    conversation.store,
    useShallow(({ live, online }) => {
      const running = online ? botTurnConversation(live, turnId) : undefined;
      const turn = running?.activeTurn;
      if (!turn) return [];
      const latest = running.items.at(-1);
      if (latest?.kind === "activity_summary" && latest.turnId === turnId) {
        return [];
      }
      return turn.parts.filter((part) => part.kind !== "text");
    }),
  );
  const status = parts.find((part) => part.kind === "status");
  const label =
    status?.status === "tool" && status.toolName
      ? `${status.toolName}\u2026`
      : status?.status === "writing"
        ? "Writing\u2026"
        : "Thinking\u2026";
  return {
    visible: status !== undefined,
    writing: status?.status === "writing",
    label,
    entries: parts.flatMap((part) => (part.kind === "activity" ? part.entries : [])),
  };
}
