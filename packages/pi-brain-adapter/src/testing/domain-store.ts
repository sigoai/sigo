// Shared dual-SQLite domain fixture for Pi brain adapter tests.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  type BotNormalizedMessage,
  type BotRecoverySeed,
  type BotRecoverySeedPort,
  type BotToolResult,
  type CompactionMirrorPort,
  type CompactionMirrorRecord,
  createEngineOutboxMigrationSet,
  createEngineOutboxStore,
  type ToolIdempotencyPort,
  type ToolIdempotencyRecord,
} from "@sigo/bot-tooling";
import {
  createDecisionCardMigrationSet,
  createDecisionCardStore,
  createDecisionKindRegistry,
  defineDecisionKind,
} from "@sigo/decision-protocol";
import {
  type NamespaceMigrationSet,
  openNodeSqliteStore,
  runNamespaceMigrations,
  type SqliteStore,
} from "@sigo/sqlite-store";
import { z } from "zod";

export const tempDirs: string[] = [];

export function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "sigo-pi-brain-"));
  tempDirs.push(dir);
  return dir;
}

/** Remove every temporary directory created by {@link createTempDir}. */
export function cleanupTempDirs(): void {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Minimal domain store in `bots.sqlite` exercising the exact dual-SQLite boundary:
 * bots.sqlite owns messages, decision cards, outbox, tool idempotency, and compaction mirror;
 * pi-engine.sqlite owns only disposable Pi execution state.
 */
export interface BotDomainStore {
  readonly sqlite: SqliteStore;
  readonly cards: ReturnType<typeof createDecisionCardStore>;
  readonly outbox: ReturnType<typeof createEngineOutboxStore>;
  readonly idempotency: ToolIdempotencyPort;
  readonly compactionMirror: CompactionMirrorPort;
  readonly recoverySeed: BotRecoverySeedPort;
  readonly souls: Map<string, string>;
  readonly memories: Map<string, string>;
  appendMessage(botId: string, role: "user" | "assistant", text: string): number;
}

export function openBotsDomainStore(dbPath: string): BotDomainStore {
  const sqlite = openNodeSqliteStore(dbPath);
  const decisionMig = createDecisionCardMigrationSet({
    namespace: "bots-decisions",
    prefix: "botd_",
    version: 1,
  });
  const outboxMig = createEngineOutboxMigrationSet({
    namespace: "bots-outbox",
    prefix: "boto_",
    version: 1,
  });
  const domainMig: NamespaceMigrationSet = {
    namespace: "bots-domain",
    prefix: "bot_",
    migrations: [
      {
        version: 1,
        name: "create_domain_tables",
        sql: `
          CREATE TABLE bot_tool_idempotency (
            bot_id TEXT NOT NULL,
            pi_tool_call_id TEXT NOT NULL,
            tool_name TEXT NOT NULL,
            status TEXT NOT NULL,
            result_json TEXT,
            task_id TEXT,
            signal_key TEXT,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (bot_id, pi_tool_call_id)
          );
          CREATE TABLE bot_compaction_mirror (
            bot_id TEXT PRIMARY KEY,
            compaction_epoch INTEGER NOT NULL,
            summary TEXT NOT NULL,
            constraints_json TEXT NOT NULL,
            compacted_through_seq INTEGER,
            updated_at INTEGER NOT NULL
          );
          CREATE TABLE bot_messages (
            bot_id TEXT NOT NULL,
            seq INTEGER NOT NULL,
            role TEXT NOT NULL,
            text TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            PRIMARY KEY (bot_id, seq)
          );
        `,
      },
    ],
  };

  runNamespaceMigrations(sqlite, [domainMig, decisionMig, outboxMig]);

  const kindRegistry = createDecisionKindRegistry();
  kindRegistry.register(
    defineDecisionKind({
      kind: "guardrail",
      payloadSchema: z.object({ action: z.string() }),
      answerSchema: z.object({ approved: z.boolean(), note: z.string().optional() }),
    }),
  );

  const cards = createDecisionCardStore({
    store: sqlite,
    tablePrefix: "botd_",
    registry: kindRegistry,
  });
  const outbox = createEngineOutboxStore({ store: sqlite, tablePrefix: "boto_" });

  const idempotency: ToolIdempotencyPort = {
    get(botId: string, piToolCallId: string): ToolIdempotencyRecord | undefined {
      const row = sqlite.get(
        "SELECT * FROM bot_tool_idempotency WHERE bot_id = ? AND pi_tool_call_id = ?",
        botId,
        piToolCallId,
      );
      if (!row) return undefined;
      const resultJson = typeof row["result_json"] === "string" ? row["result_json"] : null;
      return {
        botId: String(row["bot_id"]),
        piToolCallId: String(row["pi_tool_call_id"]),
        toolName: String(row["tool_name"]),
        status:
          row["status"] === "parked" ||
          row["status"] === "in_flight" ||
          row["status"] === "uncertain"
            ? row["status"]
            : "committed",
        ...(resultJson !== null && { result: JSON.parse(resultJson) as BotToolResult }),
        ...(typeof row["task_id"] === "string" && { taskId: row["task_id"] }),
        ...(typeof row["signal_key"] === "string" && { signalKey: row["signal_key"] }),
        updatedAt: Number(row["updated_at"]),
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
      const row = sqlite.get("SELECT * FROM bot_compaction_mirror WHERE bot_id = ?", botId);
      if (!row) return undefined;
      return {
        botId: String(row["bot_id"]),
        compactionEpoch: Number(row["compaction_epoch"]),
        summary: String(row["summary"]),
        constraints: JSON.parse(
          String(row["constraints_json"]),
        ) as CompactionMirrorRecord["constraints"],
        ...(typeof row["compacted_through_seq"] === "number" && {
          compactedThroughSeq: row["compacted_through_seq"],
        }),
        updatedAt: Number(row["updated_at"]),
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

  const souls = new Map<string, string>();
  const memories = new Map<string, string>();

  function appendMessage(botId: string, role: "user" | "assistant", text: string): number {
    const row = sqlite.get(
      "SELECT COALESCE(MAX(seq), 0) AS max_seq FROM bot_messages WHERE bot_id = ?",
      botId,
    );
    const nextSeq = Number(row?.["max_seq"] ?? 0) + 1;
    sqlite.run(
      "INSERT INTO bot_messages (bot_id, seq, role, text, created_at) VALUES (?, ?, ?, ?, ?)",
      botId,
      nextSeq,
      role,
      text,
      Date.now(),
    );
    return nextSeq;
  }

  const recoverySeed: BotRecoverySeedPort = {
    loadSeed(botId: string): BotRecoverySeed | undefined {
      const mirror = compactionMirror.getLatest(botId);
      const afterSeq = mirror?.compactedThroughSeq ?? 0;
      const rows = sqlite.all(
        "SELECT seq, role, text, created_at FROM bot_messages WHERE bot_id = ? AND seq > ? ORDER BY seq ASC",
        botId,
        afterSeq,
      );
      const recentMessages: BotNormalizedMessage[] = rows.map((row) => ({
        seq: Number(row["seq"]),
        role: row["role"] === "assistant" ? "assistant" : "user",
        text: String(row["text"]),
        createdAt: Number(row["created_at"]),
      }));
      const soul = souls.get(botId);
      const memory = memories.get(botId);
      if (!mirror && recentMessages.length === 0 && !soul && !memory) return undefined;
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
    cards,
    outbox,
    idempotency,
    compactionMirror,
    recoverySeed,
    souls,
    memories,
    appendMessage,
  };
}

export function closeQuietly(sqlite: SqliteStore): void {
  sqlite.close();
}
