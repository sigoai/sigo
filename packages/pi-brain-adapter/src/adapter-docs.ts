// Durable documents owned by the Pi brain adapter.
import {
  type ConversationDocToken,
  defineDoc,
  type SessionDocToken,
} from "@earendil-works/pi-durable";

/** Session-scoped document tracking `botId -> conversationId` and compaction epochs in `pi-engine.sqlite`. */
export const SigoBotRegistryDoc: SessionDocToken<{
  bots: Record<string, { conversationId: number; compactionEpoch: number }>;
}> = defineDoc<{
  bots: Record<string, { conversationId: number; compactionEpoch: number }>;
}>({
  kind: "sigo.bot-registry",
  version: 1,
  scope: "session",
  initial: () => ({ bots: {} }),
  checkpointWhen: () => true,
});

/** Conversation-scoped document holding rendered prompt sections and taint flag in `pi-engine.sqlite`. */
export const SigoBotMetaDoc: ConversationDocToken<{
  botId: string;
  sections: Array<{ key: string; content: string }>;
  tainted: boolean;
}> = defineDoc<{
  botId: string;
  sections: Array<{ key: string; content: string }>;
  tainted: boolean;
}>({
  kind: "sigo.bot-meta",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "current",
  initial: () => ({ botId: "", sections: [], tainted: false }),
  checkpointWhen: () => true,
});

/** Session-scoped index of currently parked tool tasks so `inspectBot` works seamlessly across engine reopen. */
export const SigoParkedToolsDoc: SessionDocToken<{
  parked: Record<
    string,
    {
      botId: string;
      taskId: string;
      callId: string;
      toolName: string;
      signalKey: string;
      until?: number;
    }
  >;
}> = defineDoc<{
  parked: Record<
    string,
    {
      botId: string;
      taskId: string;
      callId: string;
      toolName: string;
      signalKey: string;
      until?: number;
    }
  >;
}>({
  kind: "sigo.parked-tools",
  version: 1,
  scope: "session",
  initial: () => ({ parked: {} }),
  checkpointWhen: () => true,
});
