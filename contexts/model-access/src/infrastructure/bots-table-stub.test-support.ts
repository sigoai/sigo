import type { NamespaceMigrationSet } from "@sigo/sqlite-store";

/**
 * Stand-in for the bots namespace's `bot_bots` table, which Host daemon migrates before
 * model-access and which the Bot model migration reads (ADR-0057).
 */
export const BOTS_TABLE_STUB: NamespaceMigrationSet = {
  namespace: "bots",
  prefix: "bot_",
  migrations: [
    { version: 1, name: "bots_stub", sql: "CREATE TABLE bot_bots (id TEXT PRIMARY KEY)" },
  ],
};
