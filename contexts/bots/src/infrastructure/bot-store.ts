import type {
  BotRecoverySeedPort,
  CompactionMirrorPort,
  ToolIdempotencyPort,
} from "@sigo/bot-tooling";
import type { SqliteStore } from "@sigo/sqlite-store";

import type { BotFileStore } from "./bot-file-store.ts";
import { createBotRowMethods, type BotRowMethods } from "./bot-store-bots.ts";
import { createConversationMethods, type ConversationMethods } from "./bot-store-conversation.ts";
import {
  createCompactionMirrorPort,
  createRecoverySeedPort,
  createToolIdempotencyPort,
} from "./bot-store-ports.ts";
export type { BotTurnRecord, InsertBotInput, NewConversationItemInput } from "./bot-store-rows.ts";

/** Authoritative SQLite repository for `@sigo/bots` in `bots.sqlite`. */
export interface BotStore extends BotRowMethods, ConversationMethods {
  readonly sqlite: SqliteStore;
  readonly toolIdempotency: ToolIdempotencyPort;
  readonly compactionMirror: CompactionMirrorPort;
  readonly recoverySeed: BotRecoverySeedPort;
}

/** Construct a `BotStore` backed by the shared `bots.sqlite` connection and `BotFileStore`. */
export function createBotStore(sqlite: SqliteStore, files: BotFileStore): BotStore {
  const botRows = createBotRowMethods(sqlite);
  const conversation = createConversationMethods(sqlite, (botId, executor) =>
    botRows.getBot(botId, executor),
  );
  const toolIdempotency = createToolIdempotencyPort(sqlite);
  const compactionMirror = createCompactionMirrorPort(sqlite);
  const recoverySeed = createRecoverySeedPort(
    files,
    (botId) => botRows.getBot(botId),
    (botId) => conversation.listItems(botId),
    compactionMirror,
  );

  return {
    sqlite,
    toolIdempotency,
    compactionMirror,
    recoverySeed,
    ...botRows,
    ...conversation,
  };
}
