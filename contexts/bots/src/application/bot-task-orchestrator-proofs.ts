import { randomUUID } from "node:crypto";

import { computeIntentHash } from "@sigo/decision-protocol";

import {
  formatDeliveryElapsed,
  truncatePreview,
  type BotDecisionCardView,
  type BotDeliveryProof,
  type BotLivePreviewSpec,
  type DeliveryDecisionPayload,
  type SubmitDeliveryProofRequest,
  type SubmitDeliveryProofResponse,
} from "../contract.ts";
import { BotServiceError } from "./bot-error.ts";
import type { CardOperations } from "./bot-task-orchestrator-cards.ts";
import type { OrchestratorState } from "./bot-task-orchestrator-tasks.ts";
import type { BotTaskOrchestratorDeps } from "./bot-task-orchestrator-types.ts";
import { extractTaskIds, toDecisionCardView } from "./bot-task-orchestrator-view.ts";

export interface ProofOperations {
  listDeliveryProofs(botId: string, taskId?: string): BotDeliveryProof[];
  getDeliveryProof(proofId: string): BotDeliveryProof | undefined;
  submitDeliveryProof(input: SubmitDeliveryProofRequest): SubmitDeliveryProofResponse;
  updateProofPreviewState(
    botId: string,
    proofId: string,
    patch: Partial<BotLivePreviewSpec>,
  ):
    | { readonly proof: BotDeliveryProof; readonly card?: BotDecisionCardView | undefined }
    | undefined;
}

export function createProofOperations(
  deps: BotTaskOrchestratorDeps,
  state: OrchestratorState,
  getCards: () => CardOperations,
): ProofOperations {
  function listDeliveryProofs(botId: string, taskId?: string): BotDeliveryProof[] {
    return deps.proofStore.listProofs(botId, taskId);
  }

  function getDeliveryProof(proofId: string): BotDeliveryProof | undefined {
    return deps.proofStore.getProof(proofId);
  }

  function submitDeliveryProof(input: SubmitDeliveryProofRequest): SubmitDeliveryProofResponse {
    const bot = deps.store.getBot(input.botId);
    if (!bot) throw new BotServiceError("bot_not_found", `Bot "${input.botId}" not found.`);
    const task = deps.taskStore.getTask(input.taskId);
    if (!task || task.botId !== input.botId) {
      throw new BotServiceError(
        "task_not_found",
        `Task "${input.taskId}" not found for Bot "${input.botId}".`,
      );
    }

    const timestamp = deps.now();
    const elapsedMs = input.elapsedMs ?? Math.max(1_000, timestamp - task.createdAt);
    const files = input.files ?? [];
    const computedAdd = files.reduce((sum, file) => sum + file.add, 0);
    const computedDel = files.reduce((sum, file) => sum + file.del, 0);
    const additions = input.additions ?? computedAdd;
    const deletions = input.deletions ?? computedDel;
    const totalFiles = input.totalFiles ?? files.length;
    const criteria = input.criteria ?? task.acceptanceCriteria;
    const checks = input.checks ?? [];
    const media = input.media ?? [];
    const preview: BotLivePreviewSpec = input.preview ?? {
      state: "unavailable",
      note: "No runnable web service configured for this task",
    };
    const terminalRef = input.terminalRef ?? task.activeTerminal;
    const title = input.title ?? task.title;
    const prUrl = input.prUrl ?? task.prUrl;
    const prLabel = input.prLabel ?? task.prLabel;

    // Supersede any earlier pending Delivery card for the same task ("new commits since, awaiting next delivery").
    const pendingCards = deps.decisionStore.list({ scopeId: input.botId, status: "pending" });
    for (const pending of pendingCards) {
      if (pending.kind !== "delivery") continue;
      const ids = extractTaskIds(pending.payload);
      if (ids.taskId !== task.id) continue;
      getCards().expireDecisionCard(
        input.botId,
        pending.id,
        "Stale request · new commits since, awaiting next delivery",
      );
    }

    const proofId = `proof_${randomUUID().slice(0, 12)}`;
    const cardFiles: NonNullable<DeliveryDecisionPayload["files"]>[number][] = [];
    for (const file of files.slice(0, 20)) {
      const entry: {
        path: string;
        add: number;
        del: number;
        status: "modified" | "added" | "deleted" | "renamed" | "binary" | "oversized";
        binary?: boolean;
        oversized?: boolean;
      } = {
        path: file.path,
        add: file.add,
        del: file.del,
        status: file.status,
      };
      if (file.binary !== undefined) entry.binary = file.binary;
      if (file.oversized !== undefined) entry.oversized = file.oversized;
      cardFiles.push(entry);
    }
    const payload: DeliveryDecisionPayload = {
      proofId,
      taskId: task.id,
      taskNumber: task.number,
      ...(input.runId !== undefined && { runId: input.runId }),
      title,
      elapsedLabel: formatDeliveryElapsed(elapsedMs),
      additions,
      deletions,
      summary: input.summary,
      criteria,
      checks,
      ...(media.length > 0 && { media }),
      previewState: preview.state,
      ...(preview.title !== undefined && { previewTitle: preview.title }),
      ...(preview.note !== undefined && { previewNote: preview.note }),
      ...(cardFiles.length > 0 && { files: cardFiles }),
      totalFiles,
      ...(prUrl !== undefined && { prUrl }),
      ...(prLabel !== undefined && { prLabel }),
      ...(terminalRef !== undefined && { terminalRef }),
    };

    const intentHash = computeIntentHash({
      kind: "delivery",
      intentKey: `${task.id}:delivery:${proofId}`,
    });

    const txRes = deps.store.sqlite.transaction((tx) => {
      const insertedProof = deps.proofStore.insertProof(
        {
          id: proofId,
          botId: input.botId,
          taskId: task.id,
          taskNumber: task.number,
          ...(input.runId !== undefined && { runId: input.runId }),
          title,
          elapsedMs,
          additions,
          deletions,
          summary: input.summary,
          criteria,
          checks,
          media,
          preview,
          files,
          totalFiles,
          ...(prUrl !== undefined && { prUrl }),
          ...(prLabel !== undefined && { prLabel }),
          ...(terminalRef !== undefined && { terminalRef }),
          now: timestamp,
        },
        tx,
      );

      const createdCard = deps.decisionStore.create(
        {
          scopeId: input.botId,
          kind: "delivery",
          intentHash,
          payload,
          now: timestamp,
        },
        tx,
      );

      const linkedProof =
        deps.proofStore.attachCardId(insertedProof.id, createdCard.card.id, timestamp, tx) ??
        insertedProof;

      const updatedTask = deps.taskStore.updateTask(
        task.id,
        {
          status: "needs_you",
          waitingReason: null,
          acceptanceCriteria: criteria,
          ...(prUrl !== undefined && { prUrl }),
          ...(prLabel !== undefined && { prLabel }),
          updatedAt: timestamp,
        },
        tx,
      );
      if (!updatedTask) throw new Error(`Task "${task.id}" missing during delivery proof commit.`);

      const view = toDecisionCardView(createdCard.card, state.staleReasons);
      const appended = deps.store.appendItem(
        input.botId,
        {
          kind: "decision_card",
          id: `item_${randomUUID().slice(0, 12)}`,
          cardId: view.id,
          taskId: task.id,
          taskNumber: task.number,
          createdAt: timestamp,
        },
        {
          preview: truncatePreview(`To review #${task.number}: ${title}`),
          activityAt: timestamp,
        },
        tx,
      );
      deps.taskStore.syncBotTaskCounts(input.botId, tx);
      const updatedBot = deps.store.getBot(input.botId, tx);
      if (!updatedBot) throw new Error(`Bot "${input.botId}" missing after delivery proof commit.`);

      return {
        proof: linkedProof,
        card: view,
        item: appended.item,
        task: updatedTask,
        bot: updatedBot,
      };
    });

    deps.emit({
      kind: "conversation_item",
      revision: deps.nextRev(),
      botId: input.botId,
      item: txRes.item,
    });
    deps.emit({
      kind: "proof_updated",
      revision: deps.nextRev(),
      botId: input.botId,
      proof: txRes.proof,
      bot: txRes.bot,
    });
    deps.emit({
      kind: "decision_card_updated",
      revision: deps.nextRev(),
      botId: input.botId,
      card: txRes.card,
      bot: txRes.bot,
    });
    deps.emit({
      kind: "task_updated",
      revision: deps.nextRev(),
      botId: input.botId,
      task: txRes.task,
      bot: txRes.bot,
    });
    deps.emit({
      kind: "bots_updated",
      revision: deps.nextRev(),
      bots: deps.listBots(),
    });

    return {
      proof: txRes.proof,
      card: txRes.card,
      task: txRes.task,
      bot: txRes.bot,
    };
  }

  function updateProofPreviewState(
    botId: string,
    proofId: string,
    patch: Partial<BotLivePreviewSpec>,
  ):
    | { readonly proof: BotDeliveryProof; readonly card?: BotDecisionCardView | undefined }
    | undefined {
    const existing = deps.proofStore.getProof(proofId);
    if (!existing || existing.botId !== botId) return undefined;
    const timestamp = deps.now();
    const nextPreview: BotLivePreviewSpec = {
      ...existing.preview,
      ...patch,
    };

    const txRes = deps.store.sqlite.transaction((tx) => {
      const updatedProof = deps.proofStore.updatePreview(proofId, nextPreview, timestamp, tx);
      if (!updatedProof) return undefined;

      let updatedCardView: BotDecisionCardView | undefined;
      if (updatedProof.cardId) {
        const card = deps.decisionStore.get(updatedProof.cardId, tx);
        if (card && card.kind === "delivery" && card.status === "pending") {
          const currentPayload = toDecisionCardView(card, state.staleReasons);
          if (currentPayload.kind === "delivery") {
            const nextPayload: DeliveryDecisionPayload = {
              ...currentPayload.payload,
              previewState: nextPreview.state,
              ...(nextPreview.title !== undefined && { previewTitle: nextPreview.title }),
              ...(nextPreview.note !== undefined && { previewNote: nextPreview.note }),
            };
            tx.run(
              "UPDATE bot_decision_cards SET payload_json = ?, updated_at = ? WHERE id = ?",
              JSON.stringify(nextPayload),
              timestamp,
              card.id,
            );
            const reloaded = deps.decisionStore.get(card.id, tx);
            if (reloaded) {
              updatedCardView = toDecisionCardView(reloaded, state.staleReasons);
            }
          }
        }
      }
      const bot = deps.store.getBot(botId, tx);
      return bot ? { proof: updatedProof, card: updatedCardView, bot } : undefined;
    });

    if (!txRes) return undefined;
    deps.emit({
      kind: "proof_updated",
      revision: deps.nextRev(),
      botId,
      proof: txRes.proof,
      bot: txRes.bot,
    });
    if (txRes.card) {
      deps.emit({
        kind: "decision_card_updated",
        revision: deps.nextRev(),
        botId,
        card: txRes.card,
        bot: txRes.bot,
      });
    }
    return {
      proof: txRes.proof,
      ...(txRes.card !== undefined && { card: txRes.card }),
    };
  }

  return {
    listDeliveryProofs,
    getDeliveryProof,
    submitDeliveryProof,
    updateProofPreviewState,
  };
}
