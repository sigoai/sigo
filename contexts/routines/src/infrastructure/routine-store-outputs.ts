import type { SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";

import type { RoutineOutputRecord, RoutineProposalAction } from "../contract.ts";
import {
  mapOutputRow,
  mapProposalRow,
  type RoutineProposalRecord,
} from "./routine-store-records.ts";

export interface OutputMethods {
  recordOutput(input: RoutineOutputRecord, executor?: SqliteExecutor): RoutineOutputRecord;

  listRecentOutputs(
    routineId: string,
    limit?: number,
    executor?: SqliteExecutor,
  ): RoutineOutputRecord[];

  isBotMuted(botId: string, executor?: SqliteExecutor): boolean;

  setBotMuted(botId: string, muted: boolean, now: number, executor?: SqliteExecutor): boolean;

  insertProposal(
    input: {
      readonly id: string;
      readonly botId: string;
      readonly cardId: string | null;
      readonly action: RoutineProposalAction;
      readonly targetRoutineId: string | null;
      readonly expectedVersion: number | null;
      readonly proposalJson: string;
      readonly now: number;
    },
    executor?: SqliteExecutor,
  ): RoutineProposalRecord;

  attachProposalCardId(proposalId: string, cardId: string, executor?: SqliteExecutor): void;

  getProposalById(proposalId: string, executor?: SqliteExecutor): RoutineProposalRecord | undefined;

  getProposalByCardId(cardId: string, executor?: SqliteExecutor): RoutineProposalRecord | undefined;

  listPendingProposalsForRoutine(
    routineId: string,
    executor?: SqliteExecutor,
  ): RoutineProposalRecord[];

  settleProposal(
    proposalId: string,
    status: "applied" | "rejected" | "stale",
    now: number,
    staleReason?: string,
    executor?: SqliteExecutor,
  ): void;
}

export function createOutputMethods(sqlite: SqliteStore): OutputMethods {
  function ex(executor?: SqliteExecutor): SqliteExecutor {
    return executor ?? sqlite;
  }

  function recordOutput(
    input: RoutineOutputRecord,
    executor?: SqliteExecutor,
  ): RoutineOutputRecord {
    const db = ex(executor);
    db.run(
      `INSERT INTO routine_outputs (
        id, routine_id, bot_id, turn_id, trigger_kind, trigger_summary,
        output_text, model_slot, tainted, push_suppressed_reason, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.id,
      input.routineId,
      input.botId,
      input.turnId,
      input.triggerKind,
      input.triggerSummary,
      input.outputText,
      input.modelSlot,
      input.tainted ? 1 : 0,
      input.pushSuppressedReason,
      input.createdAt,
    );
    return input;
  }

  function listRecentOutputs(
    routineId: string,
    limit = 3,
    executor?: SqliteExecutor,
  ): RoutineOutputRecord[] {
    const rows = ex(executor).all(
      `SELECT * FROM routine_outputs
       WHERE routine_id = ?
       ORDER BY created_at DESC
       LIMIT ?`,
      routineId,
      limit,
    );
    return rows.map((raw) => mapOutputRow(raw));
  }

  function isBotMuted(botId: string, executor?: SqliteExecutor): boolean {
    const row = ex(executor).get(
      "SELECT notifications_muted FROM routine_bot_preferences WHERE bot_id = ?",
      botId,
    );
    return Number(row?.["notifications_muted"] ?? 0) !== 0;
  }

  function setBotMuted(
    botId: string,
    muted: boolean,
    now: number,
    executor?: SqliteExecutor,
  ): boolean {
    ex(executor).run(
      `INSERT INTO routine_bot_preferences (bot_id, notifications_muted, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT (bot_id) DO UPDATE SET
         notifications_muted = excluded.notifications_muted,
         updated_at = excluded.updated_at`,
      botId,
      muted ? 1 : 0,
      now,
    );
    return muted;
  }

  function insertProposal(
    input: {
      readonly id: string;
      readonly botId: string;
      readonly cardId: string | null;
      readonly action: RoutineProposalAction;
      readonly targetRoutineId: string | null;
      readonly expectedVersion: number | null;
      readonly proposalJson: string;
      readonly now: number;
    },
    executor?: SqliteExecutor,
  ): RoutineProposalRecord {
    const db = ex(executor);
    db.run(
      `INSERT INTO routine_proposals (
        id, bot_id, card_id, action, target_routine_id, expected_version,
        proposal_json, status, stale_reason, created_at, settled_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', NULL, ?, NULL)`,
      input.id,
      input.botId,
      input.cardId,
      input.action,
      input.targetRoutineId,
      input.expectedVersion,
      input.proposalJson,
      input.now,
    );
    const loaded = getProposalById(input.id, db);
    if (!loaded) throw new Error(`Inserted proposal "${input.id}" could not be reloaded.`);
    return loaded;
  }

  function attachProposalCardId(
    proposalId: string,
    cardId: string,
    executor?: SqliteExecutor,
  ): void {
    ex(executor).run("UPDATE routine_proposals SET card_id = ? WHERE id = ?", cardId, proposalId);
  }

  function getProposalById(
    proposalId: string,
    executor?: SqliteExecutor,
  ): RoutineProposalRecord | undefined {
    const raw = ex(executor).get("SELECT * FROM routine_proposals WHERE id = ?", proposalId);
    return raw ? mapProposalRow(raw) : undefined;
  }

  function getProposalByCardId(
    cardId: string,
    executor?: SqliteExecutor,
  ): RoutineProposalRecord | undefined {
    const raw = ex(executor).get("SELECT * FROM routine_proposals WHERE card_id = ?", cardId);
    return raw ? mapProposalRow(raw) : undefined;
  }

  function listPendingProposalsForRoutine(
    routineId: string,
    executor?: SqliteExecutor,
  ): RoutineProposalRecord[] {
    const rows = ex(executor).all(
      `SELECT * FROM routine_proposals
       WHERE target_routine_id = ? AND status = 'pending'`,
      routineId,
    );
    return rows.map((raw) => mapProposalRow(raw));
  }

  function settleProposal(
    proposalId: string,
    status: "applied" | "rejected" | "stale",
    now: number,
    staleReason?: string,
    executor?: SqliteExecutor,
  ): void {
    ex(executor).run(
      `UPDATE routine_proposals
       SET status = ?, stale_reason = ?, settled_at = ?
       WHERE id = ?`,
      status,
      staleReason ?? null,
      now,
      proposalId,
    );
  }

  return {
    recordOutput,
    listRecentOutputs,
    isBotMuted,
    setBotMuted,
    insertProposal,
    attachProposalCardId,
    getProposalById,
    getProposalByCardId,
    listPendingProposalsForRoutine,
    settleProposal,
  };
}
