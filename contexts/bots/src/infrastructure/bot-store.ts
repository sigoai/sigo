import type {
  BotNormalizedMessage,
  BotRecoverySeed,
  BotRecoverySeedPort,
  BotToolResult,
  CompactionMirrorPort,
  CompactionMirrorRecord,
  ConstraintLedgerEntry,
  ToolIdempotencyPort,
  ToolIdempotencyRecord,
} from "@sigo/bot-tooling";
import type { SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";
import { z } from "zod";

import {
  botAgentDriverSchema,
  botAvatarToneSchema,
  botConversationItemSchema,
  botPresetIdSchema,
  botRuntimeTargetSchema,
  botStatusSchema,
  createDefaultBotGuardrails,
  isBotUnread,
  type BotAvatar,
  type BotConversationItem,
  type BotPresetId,
  type BotRuntimeTarget,
  type BotStatus,
  type BotSummary,
  type BotAgentDriver,
  BOT_TURN_TERMINAL_STATUSES,
  botReplyText,
  type BotReplyPart,
  type BotTurnTerminalStatus,
} from "../contract.ts";
import type { BotFileStore } from "./bot-file-store.ts";
import { parsePersistedAutonomyLevel, parsePersistedGuardrails } from "./bot-task-store.ts";

const botRowSchema = z.object({
  id: z.string(),
  environment_id: z.string(),
  name: z.string(),
  preset: botPresetIdSchema,
  avatar_seed: z.number().int(),
  avatar_tone: botAvatarToneSchema,
  responsibility: z.string(),
  runtime: botRuntimeTargetSchema,
  agent_driver: botAgentDriverSchema,
  status: botStatusSchema,
  created_at: z.number().int(),
  updated_at: z.number().int(),
  last_activity_at: z.number().int(),
  last_message_preview: z.string(),
  last_message_seq: z.number().int(),
  read_seq: z.number().int(),
  needs_you_count: z.number().int(),
  in_progress_count: z.number().int(),
  paused_at: z.number().int().nullable(),
  soul_updated_at: z.number().int(),
  soul_updated_by: z.enum(["user", "bot"]),
  memory_updated_at: z.number().int(),
  memory_updated_by: z.enum(["user", "bot"]),
  memory_note_count: z.number().int(),
  autonomy_level: z.string().optional(),
  guardrails_json: z.string().optional(),
});

const itemRowSchema = z.object({
  payload_json: z.string(),
});

const turnRowSchema = z.object({
  id: z.string(),
  bot_id: z.string(),
  operation_id: z.string(),
  kind: z.enum(["user", "system"]),
  status: z.enum(["running", ...BOT_TURN_TERMINAL_STATUSES]),
  tainted: z.number().int(),
  started_at: z.number().int(),
  finished_at: z.number().int().nullable(),
  steering_count: z.number().int(),
});

const toolResultSchema = z.object({
  text: z.string(),
  isError: z.boolean().optional(),
  tainted: z.boolean().optional(),
  details: z.record(z.string(), z.unknown()).optional(),
  control: z
    .object({
      terminate: z.boolean().optional(),
      handoff: z.string().optional(),
    })
    .optional(),
});

function parseToolResult(raw: unknown): BotToolResult {
  const parsed = toolResultSchema.parse(raw);
  return {
    text: parsed.text,
    ...(parsed.isError !== undefined && { isError: parsed.isError }),
    ...(parsed.tainted !== undefined && { tainted: parsed.tainted }),
    ...(parsed.details !== undefined && { details: parsed.details }),
    ...(parsed.control !== undefined && {
      control: {
        ...(parsed.control.terminate !== undefined && { terminate: parsed.control.terminate }),
        ...(parsed.control.handoff !== undefined && { handoff: parsed.control.handoff }),
      },
    }),
  };
}

const idempotencyRowSchema = z.object({
  bot_id: z.string(),
  pi_tool_call_id: z.string(),
  tool_name: z.string(),
  status: z.enum(["committed", "parked", "in_flight", "uncertain"]),
  result_json: z.string().nullable(),
  task_id: z.string().nullable(),
  signal_key: z.string().nullable(),
  updated_at: z.number().int(),
});

const constraintEntrySchema: z.ZodType<ConstraintLedgerEntry> = z.object({
  id: z.string(),
  text: z.string(),
  sourceQuote: z.string(),
  recordedAt: z.number().int(),
  verified: z.literal(true),
});

const compactionMirrorRowSchema = z.object({
  bot_id: z.string(),
  compaction_epoch: z.number().int(),
  summary: z.string(),
  constraints_json: z.string(),
  compacted_through_seq: z.number().int().nullable(),
  updated_at: z.number().int(),
});

export interface BotTurnRecord {
  readonly id: string;
  readonly botId: string;
  readonly operationId: string;
  readonly kind: "user" | "system";
  readonly status: "running" | BotTurnTerminalStatus;
  readonly tainted: boolean;
  readonly startedAt: number;
  readonly finishedAt: number | null;
  readonly steeringCount: number;
}

export interface InsertBotInput {
  readonly id: string;
  readonly environmentId: string;
  readonly name: string;
  readonly preset: BotPresetId;
  readonly avatar: BotAvatar;
  readonly responsibility: string;
  readonly runtime: BotRuntimeTarget;
  readonly agentDriver: BotAgentDriver;
  readonly status: BotStatus;
  readonly now: number;
  readonly memoryNoteCount: number;
}

export type NewConversationItemInput =
  | {
      readonly kind: "user_message";
      readonly id: string;
      readonly turnId: string;
      readonly text: string;
      readonly steered?: boolean;
      readonly replyToCardId?: string;
      readonly replyToTaskNumber?: number;
      readonly replyToTitle?: string;
      readonly createdAt: number;
    }
  | {
      readonly kind: "assistant_message";
      readonly id: string;
      readonly turnId: string;
      readonly parts: readonly BotReplyPart[];
      readonly durationMs?: number;
      readonly createdAt: number;
    }
  | {
      readonly kind: "activity_summary";
      readonly id: string;
      readonly turnId: string;
      readonly label: string;
      readonly durationMs: number;
      readonly entries: Extract<BotConversationItem, { kind: "activity_summary" }>["entries"];
      readonly createdAt: number;
    }
  | {
      readonly kind: "system_notice";
      readonly id: string;
      readonly code: Extract<BotConversationItem, { kind: "system_notice" }>["code"];
      readonly text: string;
      readonly createdAt: number;
    }
  | {
      readonly kind: "decision_card";
      readonly id: string;
      readonly cardId: string;
      readonly taskId?: string;
      readonly taskNumber?: number;
      readonly createdAt: number;
    };

function mapBotRow(raw: unknown): BotSummary {
  const row = botRowSchema.parse(raw);
  const unread = isBotUnread({ lastMessageSeq: row.last_message_seq, readSeq: row.read_seq });
  return {
    id: row.id,
    environmentId: row.environment_id,
    name: row.name,
    preset: row.preset,
    avatar: { seed: row.avatar_seed, tone: row.avatar_tone },
    responsibility: row.responsibility,
    runtime: row.runtime,
    agentDriver: row.agent_driver,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastActivityAt: row.last_activity_at,
    lastMessagePreview: row.last_message_preview,
    lastMessageSeq: row.last_message_seq,
    readSeq: row.read_seq,
    unread,
    needsYouCount: row.needs_you_count,
    inProgressCount: row.in_progress_count,
    pausedAt: row.paused_at,
    soulUpdatedAt: row.soul_updated_at,
    soulUpdatedBy: row.soul_updated_by,
    memoryUpdatedAt: row.memory_updated_at,
    memoryUpdatedBy: row.memory_updated_by,
    memoryNoteCount: row.memory_note_count,
    autonomyLevel: parsePersistedAutonomyLevel(row.autonomy_level),
    guardrails: parsePersistedGuardrails(row.guardrails_json ?? "[]"),
  };
}

function mapTurnRow(raw: unknown): BotTurnRecord {
  const row = turnRowSchema.parse(raw);
  return {
    id: row.id,
    botId: row.bot_id,
    operationId: row.operation_id,
    kind: row.kind,
    status: row.status,
    tainted: row.tainted !== 0,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    steeringCount: row.steering_count,
  };
}

/** Authoritative SQLite repository for `@sigo/bots` in `bots.sqlite`. */
export interface BotStore {
  readonly sqlite: SqliteStore;
  readonly toolIdempotency: ToolIdempotencyPort;
  readonly compactionMirror: CompactionMirrorPort;
  readonly recoverySeed: BotRecoverySeedPort;

  listBots(executor?: SqliteExecutor): BotSummary[];
  getBot(botId: string, executor?: SqliteExecutor): BotSummary | undefined;
  getNextTaskNumber(botId: string, executor?: SqliteExecutor): number;
  insertBot(input: InsertBotInput, executor?: SqliteExecutor): BotSummary;
  deleteBot(botId: string, executor?: SqliteExecutor): boolean;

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
  /** Every turn still `running` in `bots.sqlite`, oldest first (restart reconciliation). */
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

/** Construct a `BotStore` backed by the shared `bots.sqlite` connection and `BotFileStore`. */
export function createBotStore(sqlite: SqliteStore, files: BotFileStore): BotStore {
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

  function listItems(botId: string, executor?: SqliteExecutor): BotConversationItem[] {
    const rows = execOf(executor).all(
      "SELECT payload_json FROM bot_conversation_items WHERE bot_id = ? ORDER BY seq ASC",
      botId,
    );
    return rows.map((raw) => {
      const row = itemRowSchema.parse(raw);
      return botConversationItemSchema.parse(JSON.parse(row.payload_json));
    });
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
    const row = itemRowSchema.parse(raw);
    return botConversationItemSchema.parse(JSON.parse(row.payload_json));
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
      const row = itemRowSchema.parse(raw);
      const parsed = botConversationItemSchema.parse(JSON.parse(row.payload_json));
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

  const toolIdempotency: ToolIdempotencyPort = {
    get(botId: string, piToolCallId: string): ToolIdempotencyRecord | undefined {
      const raw = sqlite.get(
        "SELECT * FROM bot_tool_idempotency WHERE bot_id = ? AND pi_tool_call_id = ?",
        botId,
        piToolCallId,
      );
      if (!raw) return undefined;
      const row = idempotencyRowSchema.parse(raw);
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
          const row = idempotencyRowSchema.parse(raw);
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

  const compactionMirror: CompactionMirrorPort = {
    getLatest(botId: string): CompactionMirrorRecord | undefined {
      const raw = sqlite.get("SELECT * FROM bot_compaction_mirror WHERE bot_id = ?", botId);
      if (!raw) return undefined;
      const row = compactionMirrorRowSchema.parse(raw);
      const constraints = z.array(constraintEntrySchema).parse(JSON.parse(row.constraints_json));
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

  const recoverySeed: BotRecoverySeedPort = {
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

  return {
    sqlite,
    toolIdempotency,
    compactionMirror,
    recoverySeed,
    listBots,
    getBot,
    getNextTaskNumber,
    insertBot,
    deleteBot,
    listItems,
    appendItem,
    markRead,
    setStatus,
    renameBot,
    recordDocumentSaved,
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
