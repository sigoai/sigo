import { randomUUID } from "node:crypto";

import {
  computeIntentHash,
  type DecisionCard,
  type DecisionCardStore,
} from "@sigo/decision-protocol";
import { z } from "zod";

import {
  botDecisionCardViewSchema,
  createDefaultBotGuardrails,
  formatDeliveryElapsed,
  formatWorkedDuration,
  guardrailDecisionAnswerSchema,
  projectBotTasksToInbox,
  questionDecisionAnswerSchema,
  truncatePreview,
  type AnswerDecisionCardRequest,
  type AnswerDecisionCardResponse,
  type BotActivityEntry,
  type BotConversationItem,
  type BotDecisionAnswer,
  type BotDecisionCardView,
  type BotDecisionKind,
  type BotDelegatedAnswer,
  type BotDeliveryProof,
  type BotGuardrailRule,
  type BotLivePreviewSpec,
  type BotStreamEvent,
  type BotSummary,
  type BotTask,
  type BotTaskCriterion,
  type BotTaskInboxEntry,
  type BotTaskStatus,
  type CorrectDelegatedAnswerRequest,
  type CorrectDelegatedAnswerResponse,
  type CreateBotTaskRequest,
  type CreateBotTaskResponse,
  type DeliveryDecisionPayload,
  type ErrorDecisionPayload,
  type GuardrailDecisionPayload,
  type QuestionDecisionPayload,
  type ReplyDecisionCardRequest,
  type ReplyDecisionCardResponse,
  type SettingDecisionPayload,
  type SubmitDeliveryProofRequest,
  type SubmitDeliveryProofResponse,
  type UpdateBotPolicyRequest,
  type UpdateBotTaskRequest,
  type UpdateBotTaskResponse,
} from "../contract.ts";
import { evaluateRunInterruption } from "../domain/guardrails.ts";
import type { BotProofStore } from "../infrastructure/bot-proof-store.ts";
import type { BotStore } from "../infrastructure/bot-store.ts";
import type { BotRunRow, BotTaskStore } from "../infrastructure/bot-task-store.ts";
import { captureWorktreeDiff } from "../infrastructure/git-diff-capture.ts";
import { BotServiceError } from "./bot-error.ts";
import type { BotRunPort } from "./bot-run-port.ts";

export interface OpenDecisionCardInput {
  readonly botId: string;
  readonly kind: BotDecisionKind;
  readonly intentKey?: string | undefined;
  readonly payload:
    | QuestionDecisionPayload
    | GuardrailDecisionPayload
    | ErrorDecisionPayload
    | DeliveryDecisionPayload
    | SettingDecisionPayload;
  readonly expiresAt?: number | undefined;
}

export interface RunInterruptionEvent {
  readonly runId: string;
  readonly promptText: string;
  readonly promptKey: string;
  readonly actionCommand?: string | undefined;
}

export interface RunFailureEvent {
  readonly runId: string;
  readonly reason: string;
  readonly detail?: string | undefined;
  readonly logRef?: string | undefined;
}

export interface BotTaskOrchestratorDeps {
  readonly environmentId: string;
  readonly store: BotStore;
  readonly taskStore: BotTaskStore;
  readonly proofStore: BotProofStore;
  readonly decisionStore: DecisionCardStore;
  readonly runPort?: BotRunPort | undefined;
  readonly now: () => number;
  readonly nextRev: () => number;
  readonly emit: (event: BotStreamEvent) => void;
  readonly listBots: () => BotSummary[];
  readonly onFallbackBrainMessage?: (input: {
    readonly botId: string;
    readonly text: string;
    readonly operationId: string;
  }) => Promise<void>;
  readonly beforeDecisionSettled?: (
    card: BotDecisionCardView,
    answer: BotDecisionAnswer,
  ) =>
    | Promise<{ readonly ok: true } | { readonly ok: false; readonly staleReason: string }>
    | { readonly ok: true }
    | { readonly ok: false; readonly staleReason: string };
  readonly onDecisionSettled?: (
    card: BotDecisionCardView,
    answer: BotDecisionAnswer,
  ) => Promise<void> | void;
}

export interface BotTaskOrchestrator {
  listTasks(botId?: string): BotTask[];
  listDecisionCards(botId: string): BotDecisionCardView[];
  listDelegatedAnswers(botId: string): BotDelegatedAnswer[];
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
  listInboxEntries(): BotTaskInboxEntry[];
  createTask(input: CreateBotTaskRequest): Promise<CreateBotTaskResponse>;
  updateTask(input: UpdateBotTaskRequest): Promise<UpdateBotTaskResponse | undefined>;
  startRunForTask(
    taskId: string,
    options?: {
      readonly command?: string | undefined;
      readonly cwd?: string | undefined;
      readonly branch?: string | undefined;
    },
  ): Promise<{ readonly task: BotTask; readonly run: BotRunRow } | undefined>;
  openDecisionCard(input: OpenDecisionCardInput): {
    readonly created: boolean;
    readonly card: BotDecisionCardView;
  };
  answerDecisionCard(
    input: AnswerDecisionCardRequest,
    actorLabel: string,
  ): Promise<AnswerDecisionCardResponse>;
  expireDecisionCard(
    botId: string,
    cardId: string,
    staleReason: string,
  ): BotDecisionCardView | undefined;
  replyToDecisionCard(input: ReplyDecisionCardRequest): Promise<ReplyDecisionCardResponse>;
  correctDelegatedAnswer(
    input: CorrectDelegatedAnswerRequest,
  ): Promise<CorrectDelegatedAnswerResponse | undefined>;
  updatePolicy(input: UpdateBotPolicyRequest): BotSummary | undefined;
  handleRunInterruption(event: RunInterruptionEvent): Promise<void>;
  handleRunFailure(event: RunFailureEvent): Promise<void>;
  handleRunSucceeded(runId: string, summary?: string): Promise<void>;
  checkActiveRunDurations(): Promise<void>;
  recoverPendingDecisions(): void;
}

const taskIdsPayloadSchema = z.object({
  taskId: z.string().optional(),
  taskNumber: z.number().optional(),
});

function extractTaskIds(payload: unknown): { taskId?: string; taskNumber?: number } {
  const parsed = taskIdsPayloadSchema.safeParse(payload);
  if (!parsed.success) return {};
  return {
    ...(parsed.data.taskId !== undefined && { taskId: parsed.data.taskId }),
    ...(parsed.data.taskNumber !== undefined && { taskNumber: parsed.data.taskNumber }),
  };
}

/** Convert an underlying `@sigo/decision-protocol` record to a typed `BotDecisionCardView`. */
export function toDecisionCardView(
  card: DecisionCard,
  staleReasons?: ReadonlyMap<string, string>,
): BotDecisionCardView {
  const { taskId, taskNumber } = extractTaskIds(card.payload);
  const staleReason =
    staleReasons?.get(card.id) ??
    (card.status === "expired"
      ? "Expired · premise is no longer active"
      : card.status === "superseded"
        ? (card.supersededBy ?? "Stale request · superseded by a newer update")
        : undefined);
  return botDecisionCardViewSchema.parse({
    id: card.id,
    botId: card.scopeId,
    ...(taskId !== undefined && { taskId }),
    ...(taskNumber !== undefined && { taskNumber }),
    kind: card.kind,
    status: card.status,
    version: card.version,
    payload: card.payload,
    ...(card.answer !== undefined && { answer: card.answer }),
    ...(card.answeredBy !== undefined && { answeredBy: card.answeredBy }),
    ...(staleReason !== undefined && { staleReason }),
    createdAt: card.createdAt,
    updatedAt: card.updatedAt,
    ...(card.expiresAt !== undefined && { expiresAt: card.expiresAt }),
    ...(card.settledAt !== undefined && { settledAt: card.settledAt }),
  });
}

function answerToTerminalText(card: BotDecisionCardView, answer: BotDecisionAnswer): string | null {
  if (card.kind === "question") {
    const parsed = questionDecisionAnswerSchema.safeParse(answer);
    if (!parsed.success) return null;
    return parsed.data.kind === "option" ? parsed.data.optionKey : parsed.data.text;
  }
  if (card.kind === "guardrail") {
    const parsed = guardrailDecisionAnswerSchema.safeParse(answer);
    if (!parsed.success) return null;
    if (parsed.data.decision === "approve") return "y";
    return parsed.data.note ? `n\n${parsed.data.note}` : "n";
  }
  return null;
}

function defaultDecisionTitle(card: BotDecisionCardView): string {
  return card.payload.title;
}

/** Merge incoming policy guardrails ensuring the 3 defaults always stay nonDelegable. */
function normalizeGuardrails(incoming: readonly BotGuardrailRule[]): readonly BotGuardrailRule[] {
  const defaults = createDefaultBotGuardrails();
  const byId = new Map<string, BotGuardrailRule>();
  for (const rule of defaults) byId.set(rule.id, rule);
  for (const rule of incoming) {
    byId.set(rule.id, { ...rule, nonDelegable: true });
  }
  return [...byId.values()];
}

export function createBotTaskOrchestrator(deps: BotTaskOrchestratorDeps): BotTaskOrchestrator {
  const staleReasons = new Map<string, string>();
  const runRetryHistory = new Map<string, string[]>();

  function emitBotAndTask(botId: string, task: BotTask): BotSummary {
    const bot = deps.store.getBot(botId);
    if (!bot) throw new Error(`Bot "${botId}" missing after task update.`);
    deps.emit({
      kind: "task_updated",
      revision: deps.nextRev(),
      botId,
      task,
      bot,
    });
    deps.emit({
      kind: "bots_updated",
      revision: deps.nextRev(),
      bots: deps.listBots(),
    });
    return bot;
  }

  function appendActivityEntry(
    botId: string,
    turnId: string,
    entry: BotActivityEntry,
    durationMs: number,
  ): { readonly item: BotConversationItem; readonly bot: BotSummary } {
    const timestamp = deps.now();
    const res = deps.store.appendItem(
      botId,
      {
        kind: "activity_summary",
        id: `item_${randomUUID().slice(0, 12)}`,
        turnId,
        label: formatWorkedDuration(durationMs),
        durationMs,
        entries: [entry],
        createdAt: timestamp,
      },
      { activityAt: timestamp },
    );
    deps.emit({
      kind: "conversation_item",
      revision: deps.nextRev(),
      botId,
      item: res.item,
    });
    deps.emit({
      kind: "bots_updated",
      revision: deps.nextRev(),
      bots: deps.listBots(),
    });
    return res;
  }

  function listTasks(botId?: string): BotTask[] {
    return deps.taskStore.listTasks(botId);
  }

  function listDecisionCards(botId: string): BotDecisionCardView[] {
    return deps.decisionStore
      .list({ scopeId: botId })
      .map((card) => toDecisionCardView(card, staleReasons));
  }

  function listDelegatedAnswers(botId: string): BotDelegatedAnswer[] {
    return deps.taskStore.listDelegatedAnswers(botId);
  }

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
      expireDecisionCard(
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

      const view = toDecisionCardView(createdCard.card, staleReasons);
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
          const currentPayload = toDecisionCardView(card, staleReasons);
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
              updatedCardView = toDecisionCardView(reloaded, staleReasons);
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

  function listInboxEntries(): BotTaskInboxEntry[] {
    const bots = deps.listBots();
    const tasks = deps.taskStore.listTasks();
    const pendingCards = deps.decisionStore
      .list({ status: "pending" })
      .map((card) => toDecisionCardView(card, staleReasons));
    return projectBotTasksToInbox(bots, tasks, pendingCards);
  }

  async function startRunForTask(
    taskId: string,
    options?: {
      readonly command?: string | undefined;
      readonly cwd?: string | undefined;
      readonly branch?: string | undefined;
    },
  ): Promise<{ readonly task: BotTask; readonly run: BotRunRow } | undefined> {
    if (!deps.runPort) return undefined;
    const task = deps.taskStore.getTask(taskId);
    if (!task) return undefined;
    const bot = deps.store.getBot(task.botId);
    if (!bot) return undefined;

    const attempt = task.attemptCount + 1;
    const runId = `run_${randomUUID().slice(0, 12)}`;
    const startedAt = deps.now();
    const spawned = await deps.runPort.spawnRun({
      botId: bot.id,
      taskId: task.id,
      taskNumber: task.number,
      runId,
      title: task.title,
      agentDriver: bot.agentDriver,
      ...(options?.command !== undefined && { command: options.command }),
      ...(options?.cwd !== undefined && { cwd: options.cwd }),
      ...(options?.branch !== undefined && { branch: options.branch }),
    });

    const terminalRef = {
      environmentId: deps.environmentId,
      coreId: spawned.coreId,
      address: spawned.terminalAddress,
      ...(spawned.spaceId !== undefined && { spaceId: spawned.spaceId }),
    };

    const { updatedTask, run } = deps.store.sqlite.transaction((tx) => {
      const inserted = deps.taskStore.insertRun(
        {
          id: runId,
          taskId: task.id,
          botId: bot.id,
          attempt,
          coreId: spawned.coreId,
          terminalAddress: spawned.terminalAddress,
          ...(spawned.spaceId !== undefined && { spaceId: spawned.spaceId }),
          ...(spawned.worktreePath !== undefined && { worktreePath: spawned.worktreePath }),
          ...(spawned.branch !== undefined && { branch: spawned.branch }),
          command: spawned.command,
          startedAt,
        },
        tx,
      );
      const nextTask = deps.taskStore.updateTask(
        task.id,
        {
          status: "in_progress",
          waitingReason: null,
          activeTerminal: terminalRef,
          attemptCount: attempt,
          updatedAt: startedAt,
        },
        tx,
      );
      if (!nextTask) throw new Error(`Task "${task.id}" disappeared while attaching terminal.`);
      return { updatedTask: nextTask, run: inserted };
    });

    emitBotAndTask(bot.id, updatedTask);
    return { task: updatedTask, run };
  }

  async function createTask(input: CreateBotTaskRequest): Promise<CreateBotTaskResponse> {
    const bot = deps.store.getBot(input.botId);
    if (!bot) throw new Error(`Bot "${input.botId}" not found.`);
    const timestamp = deps.now();
    const criteria: BotTaskCriterion[] = (input.acceptanceCriteria ?? []).map((text, index) => ({
      id: `ac_${index + 1}`,
      text,
      status: "pending",
    }));

    let task = deps.taskStore.createTask({
      botId: input.botId,
      title: input.title,
      source: input.source ?? "conversation",
      acceptanceCriteria: criteria,
      status: input.startSession === false ? "planned" : "in_progress",
      now: timestamp,
    });

    if (input.startSession !== false && deps.runPort) {
      try {
        const started = await startRunForTask(task.id, {
          ...(input.command !== undefined && { command: input.command }),
          ...(input.cwd !== undefined && { cwd: input.cwd }),
        });
        if (started) {
          task = started.task;
        }
      } catch {
        // Keep the created task even if no core is connected yet (e.g. local core offline in tests).
      }
    }

    const updatedBot = emitBotAndTask(input.botId, task);
    return { bot: updatedBot, task };
  }

  function invalidateTaskPendingCards(botId: string, taskId: string, staleReason: string): void {
    const pending = deps.decisionStore.list({ scopeId: botId, status: "pending" });
    for (const card of pending) {
      const ids = extractTaskIds(card.payload);
      if (ids.taskId !== taskId) continue;
      expireDecisionCard(botId, card.id, staleReason);
    }
  }

  async function updateTask(
    input: UpdateBotTaskRequest,
  ): Promise<UpdateBotTaskResponse | undefined> {
    const existing = deps.taskStore.getTask(input.taskId);
    if (!existing || existing.botId !== input.botId) return undefined;
    const timestamp = deps.now();

    if (input.action === "mark_read") {
      const updated = deps.taskStore.updateTask(input.taskId, { read: true, updatedAt: timestamp });
      if (!updated) return undefined;
      const bot = emitBotAndTask(input.botId, updated);
      return { bot, task: updated };
    }

    if (input.action === "cancel") {
      if (existing.activeTerminal && deps.runPort) {
        await deps.runPort.stopRun(existing.activeTerminal).catch(() => undefined);
      }
      const updated = deps.store.sqlite.transaction((tx) => {
        for (const run of deps.taskStore.listRunsForTask(existing.id, tx)) {
          if (run.status === "running" || run.status === "blocked") {
            deps.taskStore.updateRun(
              run.id,
              { status: "canceled", finishedAt: timestamp, exitSummary: "Canceled by user" },
              tx,
            );
          }
        }
        return deps.taskStore.updateTask(
          existing.id,
          {
            status: "canceled",
            waitingReason: null,
            completedAt: timestamp,
            updatedAt: timestamp,
          },
          tx,
        );
      });
      if (!updated) return undefined;
      invalidateTaskPendingCards(
        input.botId,
        existing.id,
        `Expired · task #${existing.number} was canceled by you`,
      );
      const bot = emitBotAndTask(input.botId, updated);
      return { bot, task: updated };
    }

    const nextStatus: BotTaskStatus = input.status ?? existing.status;
    const updated = deps.taskStore.updateTask(input.taskId, {
      status: nextStatus,
      ...(input.criteria !== undefined && { acceptanceCriteria: input.criteria }),
      ...(nextStatus === "done" && { completedAt: timestamp, read: false }),
      updatedAt: timestamp,
    });
    if (!updated) return undefined;
    const bot = emitBotAndTask(input.botId, updated);
    return { bot, task: updated };
  }

  function openDecisionCard(input: OpenDecisionCardInput): {
    readonly created: boolean;
    readonly card: BotDecisionCardView;
  } {
    const timestamp = deps.now();
    const intentHash = computeIntentHash({
      kind: input.kind,
      intentKey: input.intentKey ?? input.payload,
    });

    const { created, card, item, updatedTask } = deps.store.sqlite.transaction((tx) => {
      const createdRes = deps.decisionStore.create(
        {
          scopeId: input.botId,
          kind: input.kind,
          intentHash,
          payload: input.payload,
          ...(input.expiresAt !== undefined && { expiresAt: input.expiresAt }),
          now: timestamp,
        },
        tx,
      );
      const view = toDecisionCardView(createdRes.card, staleReasons);
      let appendedItem: BotConversationItem | undefined;
      let taskAfter: BotTask | undefined;
      if (createdRes.created) {
        const ids = extractTaskIds(input.payload);
        if (ids.taskId) {
          taskAfter = deps.taskStore.updateTask(
            ids.taskId,
            { status: "needs_you", waitingReason: null, updatedAt: timestamp },
            tx,
          );
        }
        const appended = deps.store.appendItem(
          input.botId,
          {
            kind: "decision_card",
            id: `item_${randomUUID().slice(0, 12)}`,
            cardId: view.id,
            ...(ids.taskId !== undefined && { taskId: ids.taskId }),
            ...(ids.taskNumber !== undefined && { taskNumber: ids.taskNumber }),
            createdAt: timestamp,
          },
          {
            preview: truncatePreview(`${view.kind}: ${defaultDecisionTitle(view)}`),
            activityAt: timestamp,
          },
          tx,
        );
        appendedItem = appended.item;
        deps.taskStore.syncBotTaskCounts(input.botId, tx);
      }
      return {
        created: createdRes.created,
        card: view,
        item: appendedItem,
        updatedTask: taskAfter,
      };
    });

    const bot = deps.store.getBot(input.botId);
    if (bot) {
      if (item) {
        deps.emit({
          kind: "conversation_item",
          revision: deps.nextRev(),
          botId: input.botId,
          item,
        });
      }
      deps.emit({
        kind: "decision_card_updated",
        revision: deps.nextRev(),
        botId: input.botId,
        card,
        bot,
      });
      if (updatedTask) {
        deps.emit({
          kind: "task_updated",
          revision: deps.nextRev(),
          botId: input.botId,
          task: updatedTask,
          bot,
        });
      }
      deps.emit({
        kind: "bots_updated",
        revision: deps.nextRev(),
        bots: deps.listBots(),
      });
    }

    return { created, card };
  }

  function expireDecisionCard(
    botId: string,
    cardId: string,
    staleReason: string,
  ): BotDecisionCardView | undefined {
    const existing = deps.decisionStore.get(cardId);
    if (!existing || existing.scopeId !== botId || existing.status !== "pending") return undefined;
    const timestamp = deps.now();
    staleReasons.set(cardId, staleReason);
    const settled = deps.store.sqlite.transaction((tx) => {
      const res = deps.decisionStore.supersede(
        {
          id: cardId,
          expectedVersion: existing.version,
          supersededBy: staleReason,
          now: timestamp,
        },
        tx,
      );
      deps.taskStore.syncBotTaskCounts(botId, tx);
      return res;
    });
    if (!settled.ok) return undefined;
    const view = toDecisionCardView(settled.card, staleReasons);
    const bot = deps.store.getBot(botId);
    if (bot) {
      deps.emit({
        kind: "decision_card_updated",
        revision: deps.nextRev(),
        botId,
        card: view,
        bot,
      });
      deps.emit({
        kind: "bots_updated",
        revision: deps.nextRev(),
        bots: deps.listBots(),
      });
    }
    return view;
  }

  async function answerDecisionCard(
    input: AnswerDecisionCardRequest,
    actorLabel: string,
  ): Promise<AnswerDecisionCardResponse> {
    const timestamp = deps.now();
    const answeredBy = input.deviceLabel?.trim() || actorLabel;

    if (deps.beforeDecisionSettled) {
      const preflight = deps.decisionStore.get(input.cardId);
      if (
        preflight &&
        preflight.scopeId === input.botId &&
        preflight.status === "pending" &&
        preflight.version === input.expectedVersion
      ) {
        const preflightView = toDecisionCardView(preflight, staleReasons);
        const check = await deps.beforeDecisionSettled(preflightView, input.answer);
        if (!check.ok) {
          const staleCard = expireDecisionCard(input.botId, input.cardId, check.staleReason);
          return {
            ok: false,
            reason: "conflict",
            detail: check.staleReason,
            ...(staleCard !== undefined && { card: staleCard }),
          };
        }
      }
    }

    const txResult = deps.store.sqlite.transaction((tx) => {
      const existing = deps.decisionStore.get(input.cardId, tx);
      if (!existing || existing.scopeId !== input.botId) {
        return { ok: false as const, reason: "not_found" as const };
      }

      const settled = deps.decisionStore.answer(
        {
          id: input.cardId,
          expectedVersion: input.expectedVersion,
          answer: input.answer,
          answeredBy,
          now: timestamp,
        },
        tx,
      );

      if (!settled.ok) {
        const currentView = settled.current
          ? toDecisionCardView(settled.current, staleReasons)
          : undefined;
        return {
          ok: false as const,
          reason: settled.reason === "unknown_kind" ? ("invalid_answer" as const) : settled.reason,
          ...(settled.detail !== undefined && { detail: settled.detail }),
          ...(currentView !== undefined && { card: currentView }),
        };
      }

      const view = toDecisionCardView(settled.card, staleReasons);
      let updatedTask: BotTask | undefined;
      if (view.taskId) {
        if (view.kind === "error" && view.answer?.decision === "cancel_task") {
          updatedTask = deps.taskStore.updateTask(
            view.taskId,
            { status: "canceled", completedAt: timestamp, updatedAt: timestamp },
            tx,
          );
        } else if (view.kind === "guardrail" && view.answer?.decision === "reject") {
          updatedTask = deps.taskStore.updateTask(
            view.taskId,
            { status: "in_progress", updatedAt: timestamp },
            tx,
          );
        } else if (view.kind === "delivery" && view.answer?.decision === "approve_merge") {
          updatedTask = deps.taskStore.updateTask(
            view.taskId,
            { status: "done", read: true, completedAt: timestamp, updatedAt: timestamp },
            tx,
          );
        } else {
          updatedTask = deps.taskStore.updateTask(
            view.taskId,
            { status: "in_progress", waitingReason: null, updatedAt: timestamp },
            tx,
          );
        }
      }

      deps.taskStore.syncBotTaskCounts(input.botId, tx);
      let changeFeedbackItem: BotConversationItem | undefined;
      if (view.kind === "delivery" && view.answer?.decision === "request_changes") {
        const turnId = `turn_${randomUUID().slice(0, 12)}`;
        const appended = deps.store.appendItem(
          input.botId,
          {
            kind: "user_message",
            id: `item_${randomUUID().slice(0, 12)}`,
            turnId,
            text: view.answer.note,
            replyToCardId: view.id,
            ...(view.taskNumber !== undefined && { replyToTaskNumber: view.taskNumber }),
            replyToTitle: defaultDecisionTitle(view),
            createdAt: timestamp,
          },
          {
            preview: truncatePreview(view.answer.note),
            markRead: true,
            activityAt: timestamp,
          },
          tx,
        );
        changeFeedbackItem = appended.item;
      }
      const bot = deps.store.getBot(input.botId, tx);
      if (!bot) return { ok: false as const, reason: "not_found" as const };
      return { ok: true as const, card: view, bot, task: updatedTask, changeFeedbackItem };
    });

    if (!txResult.ok) {
      // If card expired during answer check, broadcast the expired state to connected devices.
      if (txResult.reason === "expired" && txResult.card) {
        const bot = deps.store.getBot(input.botId);
        if (bot) {
          deps.emit({
            kind: "decision_card_updated",
            revision: deps.nextRev(),
            botId: input.botId,
            card: txResult.card,
            bot,
          });
          deps.emit({
            kind: "bots_updated",
            revision: deps.nextRev(),
            bots: deps.listBots(),
          });
        }
      }
      return txResult;
    }

    const { card, bot, task, changeFeedbackItem } = txResult;

    if (changeFeedbackItem) {
      deps.emit({
        kind: "conversation_item",
        revision: deps.nextRev(),
        botId: input.botId,
        item: changeFeedbackItem,
      });
    }

    // Broadcast settlement immediately so every other connected device collapses the card via CAS.
    deps.emit({
      kind: "decision_card_updated",
      revision: deps.nextRev(),
      botId: input.botId,
      card,
      bot,
    });
    if (task) {
      deps.emit({
        kind: "task_updated",
        revision: deps.nextRev(),
        botId: input.botId,
        task,
        bot,
      });
    }
    deps.emit({
      kind: "bots_updated",
      revision: deps.nextRev(),
      bots: deps.listBots(),
    });

    // Route the settled decision back to the task's active Run (best-effort post-commit side effect).
    if (card.kind === "delivery" && card.answer?.decision === "request_changes") {
      const terminal = card.payload.terminalRef ?? task?.activeTerminal;
      const prefix =
        card.taskNumber !== undefined
          ? `Changes requested on #${card.taskNumber}: `
          : "Changes requested: ";
      const feedbackLine = `${prefix}${card.answer.note}`;
      let deliveredToRun = false;
      if (terminal && deps.runPort) {
        const sent = await deps.runPort
          .sendRunInput({ terminal, text: feedbackLine, pressEnter: true })
          .catch(() => ({ sent: false }));
        deliveredToRun = sent.sent;
      }
      if (!deliveredToRun && task && deps.runPort) {
        const started = await startRunForTask(task.id).catch(() => undefined);
        if (started?.task.activeTerminal) {
          const sent = await deps.runPort
            .sendRunInput({
              terminal: started.task.activeTerminal,
              text: feedbackLine,
              pressEnter: true,
            })
            .catch(() => ({ sent: false }));
          deliveredToRun = sent.sent;
        }
      }
      if (!deliveredToRun && deps.onFallbackBrainMessage) {
        await deps.onFallbackBrainMessage({
          botId: input.botId,
          text: feedbackLine,
          operationId: `req_changes_${card.id}_${card.version}`,
        });
      }
    } else if (deps.runPort) {
      const terminal =
        (card.kind === "question" ||
        card.kind === "guardrail" ||
        card.kind === "error" ||
        card.kind === "delivery"
          ? card.payload.terminalRef
          : undefined) ?? task?.activeTerminal;

      if (card.kind === "error" && card.answer?.decision === "cancel_task") {
        if (terminal) {
          await deps.runPort.stopRun(terminal).catch(() => undefined);
        }
      } else if (card.kind === "error" && card.answer?.decision === "retry_direction" && task) {
        // Start a fresh attempt Run with the user's new direction.
        await startRunForTask(task.id).catch(() => undefined);
      } else if (terminal) {
        const text = answerToTerminalText(card, input.answer);
        if (text !== null) {
          await deps.runPort
            .sendRunInput({ terminal, text, pressEnter: true })
            .catch(() => undefined);
          if ("runId" in card.payload && card.payload.runId) {
            deps.taskStore.updateRun(card.payload.runId, { status: "running" });
          }
        }
      }
    }

    if (deps.onDecisionSettled) {
      await deps.onDecisionSettled(card, input.answer);
    }

    return {
      ok: true,
      card,
      bot,
      ...(task !== undefined && { task }),
    };
  }

  async function replyToDecisionCard(
    input: ReplyDecisionCardRequest,
  ): Promise<ReplyDecisionCardResponse> {
    const existing = deps.decisionStore.get(input.cardId);
    if (!existing || existing.scopeId !== input.botId) {
      throw new Error(`Decision card "${input.cardId}" not found.`);
    }
    const cardView = toDecisionCardView(existing, staleReasons);
    const task = cardView.taskId ? deps.taskStore.getTask(cardView.taskId) : undefined;
    const timestamp = deps.now();
    const turnId = `turn_${randomUUID().slice(0, 12)}`;

    const { item, bot } = deps.store.appendItem(
      input.botId,
      {
        kind: "user_message",
        id: `item_${randomUUID().slice(0, 12)}`,
        turnId,
        text: input.text,
        replyToCardId: cardView.id,
        ...(cardView.taskNumber !== undefined && { replyToTaskNumber: cardView.taskNumber }),
        replyToTitle: defaultDecisionTitle(cardView),
        createdAt: timestamp,
      },
      {
        preview: truncatePreview(input.text),
        markRead: true,
        activityAt: timestamp,
      },
    );

    deps.emit({
      kind: "conversation_item",
      revision: deps.nextRev(),
      botId: input.botId,
      item,
    });
    deps.emit({
      kind: "bots_updated",
      revision: deps.nextRev(),
      bots: deps.listBots(),
    });

    const terminal =
      (cardView.kind === "question" ||
      cardView.kind === "guardrail" ||
      cardView.kind === "error" ||
      cardView.kind === "delivery"
        ? cardView.payload.terminalRef
        : undefined) ?? task?.activeTerminal;

    let routedToTerminal = false;
    if (terminal && deps.runPort) {
      const delivered = await deps.runPort
        .sendRunInput({ terminal, text: input.text, pressEnter: true })
        .catch(() => ({ sent: false }));
      routedToTerminal = delivered.sent;
    }

    if (!routedToTerminal && deps.onFallbackBrainMessage) {
      await deps.onFallbackBrainMessage({
        botId: input.botId,
        text: `[Reply to ${cardView.taskNumber ? `#${cardView.taskNumber} ` : ""}${defaultDecisionTitle(cardView)}]: ${input.text}`,
        operationId: input.operationId,
      });
    }

    return { bot, userItem: item, routedToTerminal };
  }

  async function correctDelegatedAnswer(
    input: CorrectDelegatedAnswerRequest,
  ): Promise<CorrectDelegatedAnswerResponse | undefined> {
    const existing = deps.taskStore.getDelegatedAnswer(input.delegatedAnswerId);
    if (!existing || existing.botId !== input.botId) return undefined;
    const timestamp = deps.now();

    const { updated, updatedItem, bot } = deps.store.sqlite.transaction((tx) => {
      const next = deps.taskStore.correctDelegatedAnswer(
        input.delegatedAnswerId,
        input.correction,
        timestamp,
        tx,
      );
      if (!next) return { updated: undefined, updatedItem: undefined, bot: undefined };
      const patchedItem = deps.store.updateDelegatedAnswerInActivityItems(
        input.botId,
        input.delegatedAnswerId,
        input.correction,
        tx,
      );
      const currentBot = deps.store.getBot(input.botId, tx);
      return { updated: next, updatedItem: patchedItem, bot: currentBot };
    });

    if (!updated || !bot) return undefined;

    const task = deps.taskStore.getTask(updated.taskId);
    let routedToTerminal = false;
    if (task?.activeTerminal && deps.runPort) {
      const delivered = await deps.runPort
        .sendRunInput({
          terminal: task.activeTerminal,
          text: input.correction,
          pressEnter: true,
        })
        .catch(() => ({ sent: false }));
      routedToTerminal = delivered.sent;
    }

    deps.emit({
      kind: "delegated_answer_updated",
      revision: deps.nextRev(),
      botId: input.botId,
      delegatedAnswer: updated,
      ...(updatedItem !== undefined && { updatedItem }),
      bot,
    });
    deps.emit({
      kind: "bots_updated",
      revision: deps.nextRev(),
      bots: deps.listBots(),
    });

    return { bot, delegatedAnswer: updated, routedToTerminal };
  }

  function updatePolicy(input: UpdateBotPolicyRequest): BotSummary | undefined {
    const existing = deps.store.getBot(input.botId);
    if (!existing) return undefined;
    const timestamp = deps.now();
    const nextGuardrails =
      input.guardrails !== undefined ? normalizeGuardrails(input.guardrails) : undefined;
    deps.taskStore.updateBotPolicy(input.botId, {
      ...(input.autonomyLevel !== undefined && { autonomyLevel: input.autonomyLevel }),
      ...(nextGuardrails !== undefined && { guardrails: nextGuardrails }),
      now: timestamp,
    });
    const updated = deps.store.getBot(input.botId);
    if (!updated) return undefined;
    deps.emit({
      kind: "bots_updated",
      revision: deps.nextRev(),
      bots: deps.listBots(),
    });
    return updated;
  }

  async function handleRunInterruption(event: RunInterruptionEvent): Promise<void> {
    const run = deps.taskStore.getRun(event.runId);
    if (
      !run ||
      run.status === "succeeded" ||
      run.status === "failed" ||
      run.status === "canceled"
    ) {
      return;
    }
    if (run.lastPromptKey === event.promptKey) return;

    const task = deps.taskStore.getTask(run.taskId);
    const bot = deps.store.getBot(run.botId);
    if (!task || !bot) return;

    const now = deps.now();
    const runElapsedMs = Math.max(0, now - run.startedAt);
    deps.taskStore.updateRun(run.id, { status: "blocked", lastPromptKey: event.promptKey });

    const terminalRef = {
      environmentId: deps.environmentId,
      coreId: run.coreId,
      address: run.terminalAddress,
      ...(run.spaceId !== undefined && { spaceId: run.spaceId }),
    };

    const decision = evaluateRunInterruption({
      autonomyLevel: bot.autonomyLevel,
      guardrails: bot.guardrails,
      promptText: event.promptText,
      runElapsedMs,
      ...(event.actionCommand !== undefined && { actionCommand: event.actionCommand }),
    });

    if (decision.action === "delegate") {
      if (deps.runPort) {
        await deps.runPort
          .sendRunInput({ terminal: terminalRef, text: decision.answer, pressEnter: true })
          .catch(() => undefined);
      }
      deps.taskStore.updateRun(run.id, { status: "running" });

      const delegated = deps.taskStore.insertDelegatedAnswer({
        botId: bot.id,
        taskId: task.id,
        taskNumber: task.number,
        runId: run.id,
        question: event.promptText,
        answer: decision.answer,
        policyReason: decision.policyReason,
        createdAt: now,
      });

      appendActivityEntry(
        bot.id,
        `run_${run.id}`,
        {
          kind: "delegated_answer",
          id: `act_${randomUUID().slice(0, 12)}`,
          delegatedAnswerId: delegated.id,
          taskId: task.id,
          taskNumber: task.number,
          question: delegated.question,
          answer: delegated.answer,
          policyReason: delegated.policyReason,
          createdAt: now,
        },
        Math.max(1000, runElapsedMs),
      );

      const latestBot = deps.store.getBot(bot.id);
      if (latestBot) {
        deps.emit({
          kind: "delegated_answer_updated",
          revision: deps.nextRev(),
          botId: bot.id,
          delegatedAnswer: delegated,
          bot: latestBot,
        });
      }
      return;
    }

    if (decision.action === "guardrail") {
      openDecisionCard({
        botId: bot.id,
        kind: "guardrail",
        intentKey: `${run.id}:${event.promptKey}:${decision.ruleId}`,
        payload: {
          taskId: task.id,
          taskNumber: task.number,
          title: task.title,
          ruleId: decision.ruleId,
          ruleLabel: decision.ruleLabel,
          actionCommand: decision.actionCommand,
          detail: decision.detail,
          terminalRef,
          runId: run.id,
        },
      });
      return;
    }

    openDecisionCard({
      botId: bot.id,
      kind: "question",
      intentKey: `${run.id}:${event.promptKey}:question`,
      payload: {
        taskId: task.id,
        taskNumber: task.number,
        title: task.title,
        prompt: decision.prompt,
        options: decision.options,
        allowFreeText: true,
        terminalRef,
        runId: run.id,
      },
    });
  }

  async function handleRunFailure(event: RunFailureEvent): Promise<void> {
    const run = deps.taskStore.getRun(event.runId);
    if (
      !run ||
      run.status === "succeeded" ||
      run.status === "failed" ||
      run.status === "canceled"
    ) {
      return;
    }
    const task = deps.taskStore.getTask(run.taskId);
    const bot = deps.store.getBot(run.botId);
    if (!task || !bot) return;

    const now = deps.now();
    deps.taskStore.updateRun(run.id, {
      status: "failed",
      finishedAt: now,
      exitSummary: event.reason,
    });

    const history = runRetryHistory.get(task.id) ?? [];
    history.push(
      event.detail
        ? `Attempt ${run.attempt}: ${event.reason} (${event.detail})`
        : `Attempt ${run.attempt}: ${event.reason}`,
    );
    runRetryHistory.set(task.id, history);

    // Retry automatically before escalating to an Error DecisionCard.
    if (task.retryCount < task.maxRetries) {
      const nextRetry = task.retryCount + 1;
      const updated = deps.taskStore.updateTask(task.id, {
        retryCount: nextRetry,
        status: "in_progress",
        updatedAt: now,
      });
      if (updated) {
        emitBotAndTask(bot.id, updated);
      }
      appendActivityEntry(
        bot.id,
        `retry_${run.id}`,
        {
          kind: "task_event",
          id: `act_${randomUUID().slice(0, 12)}`,
          taskId: task.id,
          taskNumber: task.number,
          summary: `Attempt ${run.attempt} failed (${event.reason}); retrying (${nextRetry}/${task.maxRetries})`,
          createdAt: now,
        },
        Math.max(1000, now - run.startedAt),
      );
      if (deps.runPort) {
        await startRunForTask(task.id, {
          ...(run.command !== undefined && { command: run.command }),
          ...(run.worktreePath !== undefined && { cwd: run.worktreePath }),
          ...(run.branch !== undefined && { branch: run.branch }),
        }).catch(() => undefined);
      }
      return;
    }

    const terminalRef = {
      environmentId: deps.environmentId,
      coreId: run.coreId,
      address: run.terminalAddress,
      ...(run.spaceId !== undefined && { spaceId: run.spaceId }),
    };

    openDecisionCard({
      botId: bot.id,
      kind: "error",
      intentKey: `${task.id}:error:${run.attempt}`,
      payload: {
        taskId: task.id,
        taskNumber: task.number,
        title: task.title,
        summary: event.detail ? `${event.reason}: ${event.detail}` : event.reason,
        meta: `Stopped after ${task.retryCount} ${task.retryCount === 1 ? "retry" : "retries"}`,
        tried: history.slice(-5),
        ...(event.logRef !== undefined && { logRef: event.logRef }),
        terminalRef,
        runId: run.id,
      },
    });
  }

  async function handleRunSucceeded(runId: string, summary?: string): Promise<void> {
    const run = deps.taskStore.getRun(runId);
    if (!run || run.status === "succeeded" || run.status === "canceled") return;
    const task = deps.taskStore.getTask(run.taskId);
    if (!task) return;

    const now = deps.now();
    // Capture read-only git changes when the run operated inside a git worktree with uncommitted edits.
    const capturedDiff = run.worktreePath
      ? await captureWorktreeDiff(run.worktreePath).catch(() => undefined)
      : undefined;

    if (capturedDiff && !capturedDiff.unavailable && capturedDiff.totalFiles > 0) {
      deps.taskStore.updateRun(run.id, {
        status: "succeeded",
        finishedAt: now,
        ...(summary !== undefined && { exitSummary: summary }),
      });
      const terminalRef = {
        environmentId: deps.environmentId,
        coreId: run.coreId,
        address: run.terminalAddress,
        ...(run.spaceId !== undefined && { spaceId: run.spaceId }),
      };
      submitDeliveryProof({
        botId: task.botId,
        taskId: task.id,
        runId: run.id,
        title: task.title,
        elapsedMs: Math.max(1_000, now - task.createdAt),
        summary: [
          summary?.trim() || `Completed work on ${task.title}`,
          `Changed ${capturedDiff.totalFiles} ${capturedDiff.totalFiles === 1 ? "file" : "files"} (+${capturedDiff.additions} −${capturedDiff.deletions})`,
        ],
        criteria: task.acceptanceCriteria,
        checks: ["Changes captured"],
        media: [],
        preview: {
          state: "unavailable",
          note: "No live preview server detected for this task",
        },
        files: capturedDiff.files,
        additions: capturedDiff.additions,
        deletions: capturedDiff.deletions,
        totalFiles: capturedDiff.totalFiles,
        terminalRef,
      });
      return;
    }

    const updated = deps.store.sqlite.transaction((tx) => {
      deps.taskStore.updateRun(
        run.id,
        {
          status: "succeeded",
          finishedAt: now,
          ...(summary !== undefined && { exitSummary: summary }),
        },
        tx,
      );
      return deps.taskStore.updateTask(
        task.id,
        {
          status: "done",
          waitingReason: null,
          read: false,
          completedAt: now,
          updatedAt: now,
        },
        tx,
      );
    });
    if (updated) {
      emitBotAndTask(task.botId, updated);
    }
  }

  async function checkActiveRunDurations(): Promise<void> {
    const activeRuns = deps.taskStore.listActiveRuns();
    const now = deps.now();
    for (const run of activeRuns) {
      if (run.status !== "running") continue;
      const bot = deps.store.getBot(run.botId);
      if (!bot) continue;
      const durationRule = bot.guardrails.find(
        (rule) => rule.id === "max_run_duration" && rule.enabled,
      );
      if (!durationRule) continue;
      const limitMs = durationRule.maxDurationMs;
      if (limitMs === undefined) continue;
      if (now - run.startedAt >= limitMs) {
        await handleRunInterruption({
          runId: run.id,
          promptText: "Single-session duration limit reached. Continue?",
          promptKey: `max_run_duration:${Math.floor((now - run.startedAt) / limitMs)}`,
        });
      }
    }
  }

  function recoverPendingDecisions(): void {
    const now = deps.now();
    deps.decisionStore.recoverPending(now, {
      onExpired(card) {
        staleReasons.set(card.id, "Expired · deadline passed");
        deps.taskStore.syncBotTaskCounts(card.scopeId);
      },
      onPending(card) {
        deps.taskStore.syncBotTaskCounts(card.scopeId);
      },
    });
  }

  return {
    listTasks,
    listDecisionCards,
    listDelegatedAnswers,
    listDeliveryProofs,
    getDeliveryProof,
    submitDeliveryProof,
    updateProofPreviewState,
    listInboxEntries,
    createTask,
    updateTask,
    startRunForTask,
    openDecisionCard,
    answerDecisionCard,
    expireDecisionCard,
    replyToDecisionCard,
    correctDelegatedAnswer,
    updatePolicy,
    handleRunInterruption,
    handleRunFailure,
    handleRunSucceeded,
    checkActiveRunDurations,
    recoverPendingDecisions,
  };
}
