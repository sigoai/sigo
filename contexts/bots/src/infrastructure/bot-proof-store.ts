import { randomUUID } from "node:crypto";

import type { SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";
import { z } from "zod";

import {
  botLivePreviewSpecSchema,
  botProofFileChangeSchema,
  botProofMediaSchema,
  botTaskCriterionSchema,
  formatDeliveryElapsed,
  type BotDeliveryProof,
  type BotLivePreviewSpec,
  type BotProofFileChange,
  type BotProofMedia,
  type BotTaskCriterion,
  type BotTerminalRef,
} from "../contract.ts";

const proofRowSchema = z.object({
  id: z.string(),
  bot_id: z.string(),
  task_id: z.string(),
  task_number: z.number().int(),
  run_id: z.string().nullable(),
  card_id: z.string().nullable(),
  title: z.string(),
  elapsed_ms: z.number().int(),
  additions: z.number().int(),
  deletions: z.number().int(),
  summary_json: z.string(),
  criteria_json: z.string(),
  checks_json: z.string(),
  media_json: z.string(),
  preview_json: z.string(),
  files_json: z.string(),
  total_files: z.number().int(),
  pr_url: z.string().nullable(),
  pr_label: z.string().nullable(),
  terminal_core_id: z.string().nullable(),
  terminal_address: z.string().nullable(),
  terminal_space_id: z.string().nullable(),
  created_at: z.number().int(),
  updated_at: z.number().int(),
});

export interface InsertDeliveryProofInput {
  readonly id?: string | undefined;
  readonly botId: string;
  readonly taskId: string;
  readonly taskNumber: number;
  readonly runId?: string | undefined;
  readonly cardId?: string | undefined;
  readonly title: string;
  readonly elapsedMs: number;
  readonly additions: number;
  readonly deletions: number;
  readonly summary: readonly string[];
  readonly criteria: readonly BotTaskCriterion[];
  readonly checks: readonly string[];
  readonly media: readonly BotProofMedia[];
  readonly preview: BotLivePreviewSpec;
  readonly files: readonly BotProofFileChange[];
  readonly totalFiles: number;
  readonly prUrl?: string | undefined;
  readonly prLabel?: string | undefined;
  readonly terminalRef?: BotTerminalRef | undefined;
  readonly now: number;
}

export interface BotProofStore {
  insertProof(input: InsertDeliveryProofInput, executor?: SqliteExecutor): BotDeliveryProof;
  getProof(proofId: string, executor?: SqliteExecutor): BotDeliveryProof | undefined;
  listProofs(botId: string, taskId?: string, executor?: SqliteExecutor): BotDeliveryProof[];
  attachCardId(
    proofId: string,
    cardId: string,
    updatedAt: number,
    executor?: SqliteExecutor,
  ): BotDeliveryProof | undefined;
  updatePreview(
    proofId: string,
    preview: BotLivePreviewSpec,
    updatedAt: number,
    executor?: SqliteExecutor,
  ): BotDeliveryProof | undefined;
}

/** Authoritative SQLite repository for `bot_delivery_proofs` inside `bots.sqlite`. */
export function createBotProofStore(sqlite: SqliteStore, environmentId: string): BotProofStore {
  function execOf(executor?: SqliteExecutor): SqliteExecutor {
    return executor ?? sqlite;
  }

  function mapRow(raw: unknown): BotDeliveryProof {
    const row = proofRowSchema.parse(raw);
    const summary = z.array(z.string()).parse(JSON.parse(row.summary_json));
    const criteria = z.array(botTaskCriterionSchema).parse(JSON.parse(row.criteria_json));
    const checks = z.array(z.string()).parse(JSON.parse(row.checks_json));
    const media = z.array(botProofMediaSchema).parse(JSON.parse(row.media_json));
    const preview = botLivePreviewSpecSchema.parse(JSON.parse(row.preview_json));
    const files = z.array(botProofFileChangeSchema).parse(JSON.parse(row.files_json));
    const terminalRef: BotTerminalRef | undefined =
      row.terminal_core_id && row.terminal_address
        ? {
            environmentId,
            coreId: row.terminal_core_id,
            address: row.terminal_address,
            ...(row.terminal_space_id !== null && { spaceId: row.terminal_space_id }),
          }
        : undefined;

    return {
      id: row.id,
      botId: row.bot_id,
      taskId: row.task_id,
      taskNumber: row.task_number,
      ...(row.run_id !== null && { runId: row.run_id }),
      ...(row.card_id !== null && { cardId: row.card_id }),
      title: row.title,
      elapsedMs: row.elapsed_ms,
      elapsedLabel: formatDeliveryElapsed(row.elapsed_ms),
      additions: row.additions,
      deletions: row.deletions,
      summary,
      criteria,
      checks,
      media,
      preview,
      files,
      totalFiles: row.total_files,
      ...(row.pr_url !== null && { prUrl: row.pr_url }),
      ...(row.pr_label !== null && { prLabel: row.pr_label }),
      ...(terminalRef !== undefined && { terminalRef }),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  function insertProof(
    input: InsertDeliveryProofInput,
    executor?: SqliteExecutor,
  ): BotDeliveryProof {
    const ex = execOf(executor);
    const id = input.id ?? `proof_${randomUUID().slice(0, 12)}`;
    ex.run(
      `INSERT INTO bot_delivery_proofs (
        id, bot_id, task_id, task_number, run_id, card_id, title, elapsed_ms,
        additions, deletions, summary_json, criteria_json, checks_json, media_json,
        preview_json, files_json, total_files, pr_url, pr_label,
        terminal_core_id, terminal_address, terminal_space_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      input.botId,
      input.taskId,
      input.taskNumber,
      input.runId ?? null,
      input.cardId ?? null,
      input.title,
      input.elapsedMs,
      input.additions,
      input.deletions,
      JSON.stringify(input.summary),
      JSON.stringify(input.criteria),
      JSON.stringify(input.checks),
      JSON.stringify(input.media),
      JSON.stringify(input.preview),
      JSON.stringify(input.files),
      input.totalFiles,
      input.prUrl ?? null,
      input.prLabel ?? null,
      input.terminalRef?.coreId ?? null,
      input.terminalRef?.address ?? null,
      input.terminalRef?.spaceId ?? null,
      input.now,
      input.now,
    );
    const created = getProof(id, ex);
    if (!created) throw new Error(`Inserted delivery proof "${id}" could not be reloaded.`);
    return created;
  }

  function getProof(proofId: string, executor?: SqliteExecutor): BotDeliveryProof | undefined {
    const row = execOf(executor).get("SELECT * FROM bot_delivery_proofs WHERE id = ?", proofId);
    return row ? mapRow(row) : undefined;
  }

  function listProofs(
    botId: string,
    taskId?: string,
    executor?: SqliteExecutor,
  ): BotDeliveryProof[] {
    const ex = execOf(executor);
    const rows =
      taskId !== undefined
        ? ex.all(
            "SELECT * FROM bot_delivery_proofs WHERE bot_id = ? AND task_id = ? ORDER BY created_at DESC, rowid DESC",
            botId,
            taskId,
          )
        : ex.all(
            "SELECT * FROM bot_delivery_proofs WHERE bot_id = ? ORDER BY created_at DESC, rowid DESC",
            botId,
          );
    return rows.map((row) => mapRow(row));
  }

  function attachCardId(
    proofId: string,
    cardId: string,
    updatedAt: number,
    executor?: SqliteExecutor,
  ): BotDeliveryProof | undefined {
    const ex = execOf(executor);
    const res = ex.run(
      "UPDATE bot_delivery_proofs SET card_id = ?, updated_at = ? WHERE id = ?",
      cardId,
      updatedAt,
      proofId,
    );
    if (res.changes === 0) return undefined;
    return getProof(proofId, ex);
  }

  function updatePreview(
    proofId: string,
    preview: BotLivePreviewSpec,
    updatedAt: number,
    executor?: SqliteExecutor,
  ): BotDeliveryProof | undefined {
    const ex = execOf(executor);
    const res = ex.run(
      "UPDATE bot_delivery_proofs SET preview_json = ?, updated_at = ? WHERE id = ?",
      JSON.stringify(preview),
      updatedAt,
      proofId,
    );
    if (res.changes === 0) return undefined;
    return getProof(proofId, ex);
  }

  return {
    insertProof,
    getProof,
    listProofs,
    attachCardId,
    updatePreview,
  };
}
