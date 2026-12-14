import { randomUUID } from "node:crypto";

import type { SqliteExecutor } from "@sigo/sqlite-store";

import {
  countMemoryNotes,
  type BotCoreMigrationData,
  type BotRuntimeTarget,
  type BotStreamEvent,
  type BotSummary,
  type GetBotResponse,
} from "../contract.ts";
import type { BotStore } from "../infrastructure/bot-store.ts";
import type { BotTaskStore } from "../infrastructure/bot-task-store.ts";
import type { BotServiceState } from "./bot-service-state.ts";
import type { BotServiceOptions } from "./bot-service-types.ts";

export interface MigrationDeps {
  readonly state: BotServiceState;
  readonly options: BotServiceOptions;
  readonly store: BotStore;
  readonly taskStore: BotTaskStore;
  readonly clock: () => number;
  readonly emit: (event: BotStreamEvent) => void;
  readonly nextRev: () => number;
  readonly getBot: (botId: string) => GetBotResponse | undefined;
  readonly buildBrainConfig: (bot: BotSummary) => import("@sigo/bot-tooling").BrainBotConfig;
}

export interface BotMigration {
  exportBotCoreData(botId: string): BotCoreMigrationData | undefined;
  importBotCoreData(
    data: BotCoreMigrationData,
    input: {
      readonly runtime: BotRuntimeTarget;
      readonly sourceEnvironmentName: string;
      readonly targetEnvironmentName?: string | undefined;
      readonly tx?: SqliteExecutor | undefined;
    },
  ): BotSummary;
  finalizeImportedBot(botId: string): Promise<void>;
}

export function createBotMigration(deps: MigrationDeps): BotMigration {
  const { options, store, taskStore, clock, emit, nextRev } = deps;

  function exportBotCoreData(botId: string): BotCoreMigrationData | undefined {
    const detail = deps.getBot(botId);
    if (!detail) return undefined;
    const soul = options.files.readDocument(botId, "soul") ?? "";
    const memory = options.files.readDocument(botId, "memory") ?? "";
    return {
      bot: detail.bot,
      nextTaskNumber: store.getNextTaskNumber(botId),
      soul,
      memory,
      items: detail.items,
      tasks: detail.tasks,
      decisionCards: detail.decisionCards,
      delegatedAnswers: detail.delegatedAnswers,
      proofs: detail.proofs,
    };
  }

  function importBotCoreData(
    data: BotCoreMigrationData,
    input: {
      readonly runtime: BotRuntimeTarget;
      readonly sourceEnvironmentName: string;
      readonly targetEnvironmentName?: string | undefined;
      readonly tx?: SqliteExecutor | undefined;
    },
  ): BotSummary {
    const timestamp = clock();
    const botId = data.bot.id;
    const destLabel =
      input.targetEnvironmentName ??
      (input.runtime === "cloud"
        ? "cloud environment"
        : options.environmentName || "this computer");

    options.files.writeDocument(botId, "soul", data.soul);
    options.files.writeDocument(botId, "memory", data.memory);

    const runInsert = (ex: SqliteExecutor): BotSummary => {
      // Remove any existing row with the same Bot ID cleanly before inserting migrated state.
      ex.run("DELETE FROM bot_bots WHERE id = ?", botId);
      ex.run("DELETE FROM bot_decision_cards WHERE scope_id = ?", botId);

      ex.run(
        `INSERT INTO bot_bots (
          id, environment_id, name, preset, avatar_seed, avatar_tone,
          responsibility, runtime, agent_driver, status,
          created_at, updated_at, last_activity_at, last_message_preview,
          last_message_seq, read_seq, needs_you_count, in_progress_count,
          paused_at, soul_updated_at, soul_updated_by,
          memory_updated_at, memory_updated_by, memory_note_count,
          autonomy_level, guardrails_json, next_task_number
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        botId,
        options.environmentId,
        data.bot.name,
        data.bot.preset,
        data.bot.avatar.seed,
        data.bot.avatar.tone,
        data.bot.responsibility,
        input.runtime,
        data.bot.agentDriver,
        data.bot.status === "quota_exhausted" ? "active" : data.bot.status,
        data.bot.createdAt,
        timestamp,
        Math.max(data.bot.lastActivityAt, timestamp),
        data.bot.lastMessagePreview,
        data.bot.lastMessageSeq,
        data.bot.readSeq,
        data.bot.needsYouCount,
        data.bot.inProgressCount,
        data.bot.pausedAt,
        data.bot.soulUpdatedAt,
        data.bot.soulUpdatedBy,
        data.bot.memoryUpdatedAt,
        data.bot.memoryUpdatedBy,
        countMemoryNotes(data.memory),
        data.bot.autonomyLevel,
        JSON.stringify(data.bot.guardrails),
        data.nextTaskNumber,
      );

      for (const item of data.items) {
        const turnId = "turnId" in item ? item.turnId : null;
        ex.run(
          `INSERT INTO bot_conversation_items (bot_id, seq, id, kind, turn_id, payload_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          botId,
          item.seq,
          item.id,
          item.kind,
          turnId,
          JSON.stringify(item),
          item.createdAt,
        );
      }

      for (const task of data.tasks) {
        ex.run(
          `INSERT INTO bot_tasks (
            id, bot_id, number, title, source, acceptance_criteria_json,
            status, waiting_reason, attempt_count, retry_count, max_retries,
            active_core_id, active_terminal_address, active_space_id,
            pr_url, pr_label, read, created_at, updated_at, completed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?, ?, ?, ?)`,
          task.id,
          botId,
          task.number,
          task.title,
          task.source,
          JSON.stringify(task.acceptanceCriteria),
          task.status,
          task.waitingReason ?? null,
          task.attemptCount,
          task.retryCount,
          task.maxRetries,
          task.prUrl ?? null,
          task.prLabel ?? null,
          task.read ? 1 : 0,
          task.createdAt,
          task.updatedAt,
          task.completedAt ?? null,
        );
      }

      for (const card of data.decisionCards) {
        ex.run(
          `INSERT INTO bot_decision_cards (
            id, scope_id, kind, intent_hash, status, version,
            payload_json, answer_json, answered_by, superseded_by,
            created_at, updated_at, expires_at, settled_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
          card.id,
          botId,
          card.kind,
          `migrated:${card.id}`,
          card.status,
          card.version,
          JSON.stringify(card.payload),
          card.answer !== undefined ? JSON.stringify(card.answer) : null,
          card.answeredBy ?? null,
          card.createdAt,
          card.updatedAt,
          card.expiresAt ?? null,
          card.settledAt ?? null,
        );
      }

      for (const delegated of data.delegatedAnswers) {
        ex.run(
          `INSERT INTO bot_delegated_answers (
            id, bot_id, task_id, task_number, run_id, question, answer, policy_reason,
            corrected, correction_text, corrected_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          delegated.id,
          botId,
          delegated.taskId,
          delegated.taskNumber,
          delegated.runId ?? null,
          delegated.question,
          delegated.answer,
          delegated.policyReason,
          delegated.corrected ? 1 : 0,
          delegated.correctionText ?? null,
          delegated.correctedAt ?? null,
          delegated.createdAt,
        );
      }

      for (const proof of data.proofs) {
        ex.run(
          `INSERT INTO bot_delivery_proofs (
            id, bot_id, task_id, task_number, run_id, card_id, title, elapsed_ms,
            additions, deletions, summary_json, criteria_json, checks_json, media_json,
            preview_json, files_json, total_files, pr_url, pr_label,
            terminal_core_id, terminal_address, terminal_space_id, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`,
          proof.id,
          botId,
          proof.taskId,
          proof.taskNumber,
          proof.runId ?? null,
          proof.cardId ?? null,
          proof.title,
          proof.elapsedMs,
          proof.additions,
          proof.deletions,
          JSON.stringify(proof.summary),
          JSON.stringify(proof.criteria),
          JSON.stringify(proof.checks),
          JSON.stringify(proof.media),
          JSON.stringify(proof.preview),
          JSON.stringify(proof.files),
          proof.totalFiles,
          proof.prUrl ?? null,
          proof.prLabel ?? null,
          proof.createdAt,
          proof.updatedAt,
        );
      }

      const migrationLine = `Migrated from ${input.sourceEnvironmentName} to ${destLabel}`;
      const migratedTurnId = `turn_mig_${randomUUID().slice(0, 10)}`;
      store.appendItem(
        botId,
        {
          kind: "activity_summary",
          id: `item_${randomUUID().slice(0, 12)}`,
          turnId: migratedTurnId,
          label: migrationLine,
          durationMs: 0,
          entries: [
            {
              kind: "migration_receipt",
              id: `mig_${randomUUID().slice(0, 12)}`,
              summary: migrationLine,
              sourceEnvironmentName: input.sourceEnvironmentName,
              targetEnvironmentName: destLabel,
              createdAt: timestamp,
            },
          ],
          createdAt: timestamp,
        },
        { preview: migrationLine, activityAt: timestamp },
        ex,
      );

      taskStore.syncBotTaskCounts(botId, ex);
      const imported = store.getBot(botId, ex);
      if (!imported) throw new Error(`Imported bot "${botId}" could not be reloaded.`);
      return imported;
    };

    return input.tx ? runInsert(input.tx) : store.sqlite.transaction(runInsert);
  }

  async function finalizeImportedBot(botId: string): Promise<void> {
    const bot = store.getBot(botId);
    if (!bot) return;
    await options.engine.ensureBotSession(botId, deps.buildBrainConfig(bot)).catch(() => {
      // Destination environment may not have the configured CLI/model ready yet; sendMessage validates before running turns.
    });
    emit({
      kind: "bots_updated",
      revision: nextRev(),
      bots: store.listBots(),
    });
  }

  return { exportBotCoreData, importBotCoreData, finalizeImportedBot };
}
