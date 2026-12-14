import type {
  BotNormalizedMessage,
  BotRecoverySeed,
  BotRecoverySeedPort,
  CompactionMirrorPort,
  CompactionMirrorRecord,
  ToolIdempotencyPort,
  ToolIdempotencyRecord,
} from "@sigo/bot-tooling";
import type { SqliteStore } from "@sigo/sqlite-store";

import { botReplyText, type BotConversationItem, type BotSummary } from "../contract.ts";
import type { BotFileStore } from "./bot-file-store.ts";
import {
  parseCompactionMirrorRow,
  parseConstraintEntries,
  parseIdempotencyRow,
  parseToolResult,
} from "./bot-store-rows.ts";

export function createToolIdempotencyPort(sqlite: SqliteStore): ToolIdempotencyPort {
  return {
    get(botId: string, piToolCallId: string): ToolIdempotencyRecord | undefined {
      const raw = sqlite.get(
        "SELECT * FROM bot_tool_idempotency WHERE bot_id = ? AND pi_tool_call_id = ?",
        botId,
        piToolCallId,
      );
      if (!raw) return undefined;
      const row = parseIdempotencyRow(raw);
      const parsedResult =
        row.result_json !== null ? parseToolResult(JSON.parse(row.result_json)) : undefined;
      return {
        botId: row.bot_id,
        piToolCallId: row.pi_tool_call_id,
        toolName: row.tool_name,
        status: row.status,
        ...(parsedResult !== undefined && { result: parsedResult }),
        ...(row.task_id !== null && { taskId: row.task_id }),
        ...(row.signal_key !== null && { signalKey: row.signal_key }),
        updatedAt: row.updated_at,
      };
    },
    recordInFlight(record: ToolIdempotencyRecord): void {
      sqlite.run(
        `INSERT INTO bot_tool_idempotency (bot_id, pi_tool_call_id, tool_name, status, result_json, task_id, signal_key, updated_at)
         VALUES (?, ?, ?, 'in_flight', NULL, ?, ?, ?)
         ON CONFLICT (bot_id, pi_tool_call_id) DO UPDATE SET
           status = 'in_flight',
           task_id = COALESCE(excluded.task_id, bot_tool_idempotency.task_id),
           signal_key = COALESCE(excluded.signal_key, bot_tool_idempotency.signal_key),
           updated_at = excluded.updated_at`,
        record.botId,
        record.piToolCallId,
        record.toolName,
        record.taskId ?? null,
        record.signalKey ?? null,
        record.updatedAt,
      );
    },
    markInFlightUncertain(botId: string, updatedAt: number): readonly ToolIdempotencyRecord[] {
      return sqlite.transaction((tx) => {
        const rawRows = tx.all(
          "SELECT * FROM bot_tool_idempotency WHERE bot_id = ? AND status = 'in_flight' ORDER BY updated_at ASC",
          botId,
        );
        const rows: ToolIdempotencyRecord[] = [];
        for (const raw of rawRows) {
          const row = parseIdempotencyRow(raw);
          rows.push({
            botId: row.bot_id,
            piToolCallId: row.pi_tool_call_id,
            toolName: row.tool_name,
            status: "uncertain",
            ...(row.task_id !== null && { taskId: row.task_id }),
            ...(row.signal_key !== null && { signalKey: row.signal_key }),
            updatedAt,
          });
        }
        if (rows.length > 0) {
          tx.run(
            "UPDATE bot_tool_idempotency SET status = 'uncertain', updated_at = ? WHERE bot_id = ? AND status = 'in_flight'",
            updatedAt,
            botId,
          );
        }
        return rows;
      });
    },
    recordCommitted(record: ToolIdempotencyRecord): void {
      sqlite.run(
        `INSERT INTO bot_tool_idempotency (bot_id, pi_tool_call_id, tool_name, status, result_json, task_id, signal_key, updated_at)
         VALUES (?, ?, ?, 'committed', ?, ?, ?, ?)
         ON CONFLICT (bot_id, pi_tool_call_id) DO UPDATE SET
           status = 'committed',
           result_json = excluded.result_json,
           task_id = COALESCE(excluded.task_id, bot_tool_idempotency.task_id),
           signal_key = COALESCE(excluded.signal_key, bot_tool_idempotency.signal_key),
           updated_at = excluded.updated_at`,
        record.botId,
        record.piToolCallId,
        record.toolName,
        record.result ? JSON.stringify(record.result) : null,
        record.taskId ?? null,
        record.signalKey ?? null,
        record.updatedAt,
      );
    },
    recordParked(record: ToolIdempotencyRecord): void {
      sqlite.run(
        `INSERT INTO bot_tool_idempotency (bot_id, pi_tool_call_id, tool_name, status, result_json, task_id, signal_key, updated_at)
         VALUES (?, ?, ?, 'parked', NULL, ?, ?, ?)
         ON CONFLICT (bot_id, pi_tool_call_id) DO UPDATE SET
           status = 'parked',
           task_id = excluded.task_id,
           signal_key = excluded.signal_key,
           updated_at = excluded.updated_at`,
        record.botId,
        record.piToolCallId,
        record.toolName,
        record.taskId ?? null,
        record.signalKey ?? null,
        record.updatedAt,
      );
    },
  };
}

export function createCompactionMirrorPort(sqlite: SqliteStore): CompactionMirrorPort {
  return {
    getLatest(botId: string): CompactionMirrorRecord | undefined {
      const raw = sqlite.get("SELECT * FROM bot_compaction_mirror WHERE bot_id = ?", botId);
      if (!raw) return undefined;
      const row = parseCompactionMirrorRow(raw);
      const constraints = parseConstraintEntries(JSON.parse(row.constraints_json));
      return {
        botId: row.bot_id,
        compactionEpoch: row.compaction_epoch,
        summary: row.summary,
        constraints,
        ...(row.compacted_through_seq !== null && {
          compactedThroughSeq: row.compacted_through_seq,
        }),
        updatedAt: row.updated_at,
      };
    },
    save(record: CompactionMirrorRecord): void {
      sqlite.run(
        `INSERT INTO bot_compaction_mirror (bot_id, compaction_epoch, summary, constraints_json, compacted_through_seq, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (bot_id) DO UPDATE SET
           compaction_epoch = excluded.compaction_epoch,
           summary = excluded.summary,
           constraints_json = excluded.constraints_json,
           compacted_through_seq = excluded.compacted_through_seq,
           updated_at = excluded.updated_at`,
        record.botId,
        record.compactionEpoch,
        record.summary,
        JSON.stringify(record.constraints),
        record.compactedThroughSeq ?? null,
        record.updatedAt,
      );
    },
  };
}

export function createRecoverySeedPort(
  files: BotFileStore,
  getBot: (botId: string) => BotSummary | undefined,
  listItems: (botId: string) => BotConversationItem[],
  compactionMirror: CompactionMirrorPort,
): BotRecoverySeedPort {
  return {
    loadSeed(botId: string): BotRecoverySeed | undefined {
      const bot = getBot(botId);
      if (!bot) return undefined;
      const mirror = compactionMirror.getLatest(botId);
      const afterSeq = mirror?.compactedThroughSeq ?? 0;
      const items = listItems(botId).filter((item) => item.seq > afterSeq);
      const recentMessages: BotNormalizedMessage[] = [];
      for (const item of items) {
        if (item.kind === "user_message") {
          recentMessages.push({
            seq: item.seq,
            role: "user",
            text: item.text,
            createdAt: item.createdAt,
          });
        } else if (item.kind === "assistant_message") {
          recentMessages.push({
            seq: item.seq,
            role: "assistant",
            text: botReplyText(item.parts),
            createdAt: item.createdAt,
          });
        }
      }
      const soul = files.readDocument(botId, "soul");
      const memory = files.readDocument(botId, "memory");
      return {
        botId,
        ...(soul !== undefined && { soul }),
        ...(memory !== undefined && { memory }),
        ...(mirror !== undefined && { compactionMirror: mirror }),
        recentMessages,
      };
    },
  };
}
