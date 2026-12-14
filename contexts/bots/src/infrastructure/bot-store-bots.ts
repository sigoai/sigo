import type { SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";

import { createDefaultBotGuardrails, type BotStatus, type BotSummary } from "../contract.ts";
import { mapBotRow, type InsertBotInput } from "./bot-store-rows.ts";

export interface BotRowMethods {
  listBots(executor?: SqliteExecutor): BotSummary[];
  getBot(botId: string, executor?: SqliteExecutor): BotSummary | undefined;
  getNextTaskNumber(botId: string, executor?: SqliteExecutor): number;
  insertBot(input: InsertBotInput, executor?: SqliteExecutor): BotSummary;
  deleteBot(botId: string, executor?: SqliteExecutor): boolean;
  markRead(botId: string, readSeq: number, executor?: SqliteExecutor): BotSummary | undefined;
  setStatus(
    botId: string,
    status: BotStatus,
    now: number,
    executor?: SqliteExecutor,
  ): BotSummary | undefined;
  renameBot(
    botId: string,
    name: string,
    now: number,
    executor?: SqliteExecutor,
  ): BotSummary | undefined;
  recordDocumentSaved(
    botId: string,
    kind: "soul" | "memory",
    updatedBy: "user" | "bot",
    now: number,
    memoryNoteCount?: number,
    executor?: SqliteExecutor,
  ): BotSummary | undefined;
}

export function createBotRowMethods(sqlite: SqliteStore): BotRowMethods {
  function execOf(executor?: SqliteExecutor): SqliteExecutor {
    return executor ?? sqlite;
  }

  function listBots(executor?: SqliteExecutor): BotSummary[] {
    const rows = execOf(executor).all(
      "SELECT * FROM bot_bots ORDER BY last_activity_at DESC, created_at DESC",
    );
    return rows.map((row) => mapBotRow(row));
  }

  function getBot(botId: string, executor?: SqliteExecutor): BotSummary | undefined {
    const row = execOf(executor).get("SELECT * FROM bot_bots WHERE id = ?", botId);
    return row ? mapBotRow(row) : undefined;
  }

  function getNextTaskNumber(botId: string, executor?: SqliteExecutor): number {
    const row = execOf(executor).get("SELECT next_task_number FROM bot_bots WHERE id = ?", botId);
    return Math.max(1, Number(row?.["next_task_number"] ?? 1));
  }

  function insertBot(input: InsertBotInput, executor?: SqliteExecutor): BotSummary {
    const ex = execOf(executor);
    ex.run(
      `INSERT INTO bot_bots (
        id, environment_id, name, preset, avatar_seed, avatar_tone,
        responsibility, runtime, agent_driver, status,
        created_at, updated_at, last_activity_at, last_message_preview,
        last_message_seq, read_seq, needs_you_count, in_progress_count,
        paused_at, soul_updated_at, soul_updated_by,
        memory_updated_at, memory_updated_by, memory_note_count,
        autonomy_level, guardrails_json, next_task_number
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 0, 0, 0, 0, NULL, ?, 'user', ?, 'user', ?, 'routine_questions', ?, 1)`,
      input.id,
      input.environmentId,
      input.name,
      input.preset,
      input.avatar.seed,
      input.avatar.tone,
      input.responsibility,
      input.runtime,
      input.agentDriver,
      input.status,
      input.now,
      input.now,
      input.now,
      input.now,
      input.now,
      input.memoryNoteCount,
      JSON.stringify(createDefaultBotGuardrails()),
    );
    const created = getBot(input.id, ex);
    if (!created) throw new Error(`Inserted bot "${input.id}" could not be reloaded.`);
    return created;
  }

  function deleteBot(botId: string, executor?: SqliteExecutor): boolean {
    const res = execOf(executor).run("DELETE FROM bot_bots WHERE id = ?", botId);
    return res.changes > 0;
  }

  function markRead(
    botId: string,
    readSeq: number,
    executor?: SqliteExecutor,
  ): BotSummary | undefined {
    const ex = execOf(executor);
    const current = getBot(botId, ex);
    if (!current) return undefined;
    const bounded = Math.min(Math.max(0, readSeq), current.lastMessageSeq);
    if (bounded > current.readSeq) {
      ex.run("UPDATE bot_bots SET read_seq = ? WHERE id = ?", bounded, botId);
    }
    return getBot(botId, ex);
  }

  function setStatus(
    botId: string,
    status: BotStatus,
    now: number,
    executor?: SqliteExecutor,
  ): BotSummary | undefined {
    const ex = execOf(executor);
    const pausedAt = status === "paused" ? now : null;
    const res = ex.run(
      "UPDATE bot_bots SET status = ?, paused_at = ?, updated_at = ? WHERE id = ?",
      status,
      pausedAt,
      now,
      botId,
    );
    if (res.changes === 0) return undefined;
    return getBot(botId, ex);
  }

  function renameBot(
    botId: string,
    name: string,
    now: number,
    executor?: SqliteExecutor,
  ): BotSummary | undefined {
    const ex = execOf(executor);
    const res = ex.run(
      "UPDATE bot_bots SET name = ?, updated_at = ? WHERE id = ?",
      name,
      now,
      botId,
    );
    if (res.changes === 0) return undefined;
    return getBot(botId, ex);
  }

  function recordDocumentSaved(
    botId: string,
    kind: "soul" | "memory",
    updatedBy: "user" | "bot",
    now: number,
    memoryNoteCount?: number,
    executor?: SqliteExecutor,
  ): BotSummary | undefined {
    const ex = execOf(executor);
    if (kind === "soul") {
      const res = ex.run(
        "UPDATE bot_bots SET soul_updated_at = ?, soul_updated_by = ?, updated_at = ? WHERE id = ?",
        now,
        updatedBy,
        now,
        botId,
      );
      if (res.changes === 0) return undefined;
    } else {
      const res = ex.run(
        "UPDATE bot_bots SET memory_updated_at = ?, memory_updated_by = ?, memory_note_count = COALESCE(?, memory_note_count), updated_at = ? WHERE id = ?",
        now,
        updatedBy,
        memoryNoteCount ?? null,
        now,
        botId,
      );
      if (res.changes === 0) return undefined;
    }
    return getBot(botId, ex);
  }

  return {
    listBots,
    getBot,
    getNextTaskNumber,
    insertBot,
    deleteBot,
    markRead,
    setStatus,
    renameBot,
    recordDocumentSaved,
  };
}
