import type {
  BotPresenceSnapshotPlaintext,
  BotReadArchivePagePlaintext,
  BotConversationSummary,
  BotReadSnapshotPlaintext,
  GetBotResponse,
} from "../contract.ts";
import { BotConversationError } from "./bot-conversation-protocol.ts";
import type { BotConversationContent } from "./conversation-reducer.ts";

export interface BotSnapshotPresence {
  readonly queuedCount: number;
  readonly quotaExhausted?: boolean | undefined;
  readonly plaintext: BotPresenceSnapshotPlaintext | null;
}

/** Each port instance decrypts and validates data for one Environment without opening a live connection. */
export interface BotSnapshotReaderPort {
  readPresence(): Promise<BotSnapshotPresence | null>;
  readConversation(botId: string): Promise<BotReadSnapshotPlaintext | null>;
  readArchivePage(botId: string, pageId: string): Promise<BotReadArchivePagePlaintext | null>;
}

export async function readBotPresence(
  reader: BotSnapshotReaderPort,
): Promise<BotSnapshotPresence | null> {
  try {
    return await reader.readPresence();
  } catch {
    return null;
  }
}

/** A Bot and the content of its Main conversation, from the computer or from the snapshot it saved. */
export type BotConversationRead =
  | {
      readonly source: "live";
      readonly conversation: GetBotResponse;
      readonly main: BotConversationContent;
      /** What the stream last said of the conversations, for a page that opens before its own stream answers. */
      readonly conversationList?: readonly BotConversationSummary[] | undefined;
    }
  | {
      readonly source: "snapshot";
      readonly conversation: GetBotResponse;
      readonly main: BotConversationContent;
      readonly snapshot: BotReadSnapshotPlaintext;
      readonly presence: BotSnapshotPresence | null;
    };

export async function readBotSnapshot(
  reader: BotSnapshotReaderPort,
  environmentId: string,
  botId: string,
): Promise<BotConversationRead> {
  const [snapshot, presence] = await Promise.all([
    reader.readConversation(botId),
    readBotPresence(reader),
  ]);
  if (!snapshot) throw new BotConversationError("snapshot_unavailable");
  if (snapshot.environmentId !== environmentId || snapshot.bot.id !== botId) {
    throw new BotConversationError("invalid_response");
  }
  return {
    source: "snapshot",
    conversation: snapshot,
    main: { items: snapshot.items, activeTurn: null },
    snapshot,
    presence,
  };
}
