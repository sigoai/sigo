import type { SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";

import {
  type BotConversationItem,
  type BotSummary,
  type BotTurnTerminalStatus,
} from "../contract.ts";
import {
  mapTurnRow,
  parseConversationItemRow,
  type BotTurnRecord,
  type NewConversationItemInput,
} from "./bot-store-rows.ts";

export interface ConversationMethods {
  listItems(botId: string, executor?: SqliteExecutor): BotConversationItem[];
  appendItem(
    botId: string,
    input: NewConversationItemInput,
    options?: {
      readonly preview?: string;
      readonly markRead?: boolean;
      readonly activityAt?: number;
    },
    executor?: SqliteExecutor,
  ): { readonly item: BotConversationItem; readonly bot: BotSummary };
  insertTurn(
    turn: {
      readonly id: string;
      readonly botId: string;
      readonly operationId: string;
      readonly kind: "user" | "system";
      readonly tainted?: boolean | undefined;
      readonly startedAt: number;
    },
    executor?: SqliteExecutor,
  ): BotTurnRecord;
  markTurnTainted(turnId: string, executor?: SqliteExecutor): void;
  getTurnByOperationId(operationId: string, executor?: SqliteExecutor): BotTurnRecord | undefined;
  getRunningTurn(botId: string, executor?: SqliteExecutor): BotTurnRecord | undefined;
  incrementTurnSteering(turnId: string, executor?: SqliteExecutor): void;
  settleTurn(
    turnId: string,
    status: BotTurnTerminalStatus,
    finishedAt: number,
    executor?: SqliteExecutor,
  ): void;
  listRunningTurns(executor?: SqliteExecutor): BotTurnRecord[];
  findItemByTurnAndKind(
    botId: string,
    turnId: string,
    kind: BotConversationItem["kind"],
    executor?: SqliteExecutor,
  ): BotConversationItem | undefined;
  updateDelegatedAnswerInActivityItems(
    botId: string,
    delegatedAnswerId: string,
    correctionText: string,
    executor?: SqliteExecutor,
  ): BotConversationItem | undefined;
}

export function createConversationMethods(
  sqlite: SqliteStore,
  getBot: (botId: string, executor?: SqliteExecutor) => BotSummary | undefined,
): ConversationMethods {
  function execOf(executor?: SqliteExecutor): SqliteExecutor {
    return executor ?? sqlite;
  }

  function listItems(botId: string, executor?: SqliteExecutor): BotConversationItem[] {
    const rows = execOf(executor).all(
      "SELECT payload_json FROM bot_conversation_items WHERE bot_id = ? ORDER BY seq ASC",
      botId,
    );
    return rows.map((raw) => parseConversationItemRow(raw));
  }

  function appendItem(
    botId: string,
    input: NewConversationItemInput,
    options?: {
      readonly preview?: string;
      readonly markRead?: boolean;
      readonly activityAt?: number;
    },
    executor?: SqliteExecutor,
  ): { readonly item: BotConversationItem; readonly bot: BotSummary } {
    const run = (tx: SqliteExecutor) => {
      const seqRow = tx.get(
        "SELECT COALESCE(MAX(seq), 0) AS max_seq FROM bot_conversation_items WHERE bot_id = ?",
        botId,
      );
      const nextSeq = Number(seqRow?.["max_seq"] ?? 0) + 1;
      const item: BotConversationItem = {
        ...input,
        botId,
        seq: nextSeq,
      };
      const turnId = "turnId" in input ? input.turnId : null;
      tx.run(
        `INSERT INTO bot_conversation_items (bot_id, seq, id, kind, turn_id, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        botId,
        nextSeq,
        item.id,
        item.kind,
        turnId,
        JSON.stringify(item),
        item.createdAt,
      );

      const updates: string[] = ["last_message_seq = ?", "updated_at = ?"];
      const params: Array<string | number> = [nextSeq, options?.activityAt ?? item.createdAt];
      if (options?.activityAt !== undefined) {
        updates.push("last_activity_at = ?");
        params.push(options.activityAt);
      }
      if (options?.preview !== undefined) {
        updates.push("last_message_preview = ?");
        params.push(options.preview);
      }
      if (options?.markRead) {
        updates.push("read_seq = MAX(read_seq, ?)");
        params.push(nextSeq);
      }
      params.push(botId);
      tx.run(`UPDATE bot_bots SET ${updates.join(", ")} WHERE id = ?`, ...params);

      const updated = getBot(botId, tx);
      if (!updated) throw new Error(`Bot "${botId}" disappeared during appendItem.`);
      return { item, bot: updated };
    };
    return executor ? run(executor) : sqlite.transaction(run);
  }

  function insertTurn(
    turn: {
      readonly id: string;
      readonly botId: string;
      readonly operationId: string;
      readonly kind: "user" | "system";
      readonly tainted?: boolean | undefined;
      readonly startedAt: number;
    },
    executor?: SqliteExecutor,
  ): BotTurnRecord {
    const ex = execOf(executor);
    ex.run(
      `INSERT INTO bot_turns (id, bot_id, operation_id, kind, status, tainted, started_at, finished_at, steering_count)
       VALUES (?, ?, ?, ?, 'running', ?, ?, NULL, 0)`,
      turn.id,
      turn.botId,
      turn.operationId,
      turn.kind,
      turn.tainted ? 1 : 0,
      turn.startedAt,
    );
    const loaded = getTurnByOperationId(turn.operationId, ex);
    if (!loaded) throw new Error(`Inserted turn "${turn.id}" could not be reloaded.`);
    return loaded;
  }

  function markTurnTainted(turnId: string, executor?: SqliteExecutor): void {
    execOf(executor).run("UPDATE bot_turns SET tainted = 1 WHERE id = ?", turnId);
  }

  function getTurnByOperationId(
    operationId: string,
    executor?: SqliteExecutor,
  ): BotTurnRecord | undefined {
    const row = execOf(executor).get("SELECT * FROM bot_turns WHERE operation_id = ?", operationId);
    return row ? mapTurnRow(row) : undefined;
  }

  function getRunningTurn(botId: string, executor?: SqliteExecutor): BotTurnRecord | undefined {
    const row = execOf(executor).get(
      "SELECT * FROM bot_turns WHERE bot_id = ? AND status = 'running' ORDER BY started_at DESC LIMIT 1",
      botId,
    );
    return row ? mapTurnRow(row) : undefined;
  }

  function listRunningTurns(executor?: SqliteExecutor): BotTurnRecord[] {
    return execOf(executor)
      .all("SELECT * FROM bot_turns WHERE status = 'running' ORDER BY started_at ASC")
      .map((row) => mapTurnRow(row));
  }

  function incrementTurnSteering(turnId: string, executor?: SqliteExecutor): void {
    execOf(executor).run(
      "UPDATE bot_turns SET steering_count = steering_count + 1 WHERE id = ?",
      turnId,
    );
  }

  function settleTurn(
    turnId: string,
    status: BotTurnTerminalStatus,
    finishedAt: number,
    executor?: SqliteExecutor,
  ): void {
    execOf(executor).run(
      "UPDATE bot_turns SET status = ?, finished_at = ? WHERE id = ?",
      status,
      finishedAt,
      turnId,
    );
  }

  function findItemByTurnAndKind(
    botId: string,
    turnId: string,
    kind: BotConversationItem["kind"],
    executor?: SqliteExecutor,
  ): BotConversationItem | undefined {
    const raw = execOf(executor).get(
      "SELECT payload_json FROM bot_conversation_items WHERE bot_id = ? AND turn_id = ? AND kind = ? ORDER BY seq ASC LIMIT 1",
      botId,
      turnId,
      kind,
    );
    if (!raw) return undefined;
    return parseConversationItemRow(raw);
  }

  function updateDelegatedAnswerInActivityItems(
    botId: string,
    delegatedAnswerId: string,
    correctionText: string,
    executor?: SqliteExecutor,
  ): BotConversationItem | undefined {
    const ex = execOf(executor);
    const rows = ex.all(
      "SELECT seq, payload_json FROM bot_conversation_items WHERE bot_id = ? AND kind = 'activity_summary' ORDER BY seq DESC",
      botId,
    );
    for (const raw of rows) {
      const seq = Number(raw["seq"]);
      const parsed = parseConversationItemRow(raw);
      if (parsed.kind !== "activity_summary") continue;
      let changed = false;
      const entries = parsed.entries.map((entry) => {
        if (entry.kind === "delegated_answer" && entry.delegatedAnswerId === delegatedAnswerId) {
          changed = true;
          return {
            ...entry,
            corrected: true,
            correctionText,
          };
        }
        return entry;
      });
      if (!changed) continue;
      const updatedItem: BotConversationItem = { ...parsed, entries };
      ex.run(
        "UPDATE bot_conversation_items SET payload_json = ? WHERE bot_id = ? AND seq = ?",
        JSON.stringify(updatedItem),
        botId,
        seq,
      );
      return updatedItem;
    }
    return undefined;
  }

  return {
    listItems,
    appendItem,
    insertTurn,
    markTurnTainted,
    getTurnByOperationId,
    getRunningTurn,
    incrementTurnSteering,
    settleTurn,
    listRunningTurns,
    findItemByTurnAndKind,
    updateDelegatedAnswerInActivityItems,
  };
}
