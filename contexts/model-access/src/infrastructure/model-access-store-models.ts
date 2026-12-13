import type { SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";

import type { ModelSlotConfig, ModelSlotTarget } from "../contract.ts";
import {
  botModelRowSchema,
  mapBotModelRow,
  routineOverrideOf,
  type UpsertBotModelStoreInput,
} from "./model-access-store-helpers.ts";

export interface BotModelMethods {
  getBotModel(botId: string, executor?: SqliteExecutor): ModelSlotConfig | undefined;
  getRoutineModelOverride(botId: string, executor?: SqliteExecutor): ModelSlotTarget | undefined;
  listBotModels(executor?: SqliteExecutor): ModelSlotConfig[];
  upsertBotModel(input: UpsertBotModelStoreInput, executor?: SqliteExecutor): ModelSlotConfig;
  deleteBotModel(botId: string, executor?: SqliteExecutor): boolean;
}

export function createBotModelMethods(sqlite: SqliteStore): BotModelMethods {
  function execOf(executor?: SqliteExecutor): SqliteExecutor {
    return executor ?? sqlite;
  }

  return {
    getBotModel(botId, executor) {
      const row = execOf(executor).get("SELECT * FROM model_bot_models WHERE bot_id = ?", botId);
      return row ? mapBotModelRow(row) : undefined;
    },

    getRoutineModelOverride(botId, executor) {
      const row = execOf(executor).get("SELECT * FROM model_bot_models WHERE bot_id = ?", botId);
      return row ? routineOverrideOf(botModelRowSchema.parse(row)) : undefined;
    },

    listBotModels(executor) {
      return execOf(executor)
        .all("SELECT * FROM model_bot_models ORDER BY bot_id ASC")
        .map((row) => mapBotModelRow(row));
    },

    upsertBotModel(input, executor) {
      const exec = execOf(executor);
      exec.run(
        `INSERT INTO model_bot_models (bot_id, brain_json, routine_cheap_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(bot_id) DO UPDATE SET
           brain_json = excluded.brain_json,
           routine_cheap_json = excluded.routine_cheap_json,
           updated_at = excluded.updated_at`,
        input.botId,
        JSON.stringify(input.brain),
        input.routineCheap === undefined ? null : JSON.stringify(input.routineCheap),
        input.now,
      );
      const row = exec.get("SELECT * FROM model_bot_models WHERE bot_id = ?", input.botId);
      if (!row) throw new Error(`Failed to persist the Bot model for "${input.botId}".`);
      return mapBotModelRow(row);
    },

    deleteBotModel(botId, executor) {
      return (
        execOf(executor).run("DELETE FROM model_bot_models WHERE bot_id = ?", botId).changes > 0
      );
    },
  };
}
