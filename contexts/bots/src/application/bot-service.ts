import { randomBytes, randomUUID } from "node:crypto";

import {
  createEngineOutboxDispatcher,
  createEngineOutboxStore,
  wrapUntrustedContent,
  type BrainBotConfig,
  type BrainEnginePort,
  type BrainStreamEvent,
  type BrainModelRef,
  type BrainPromptSection,
  type BrainSubmissionHandle,
  type BrainSubmissionRequest,
  type CompactionMirrorRecord,
} from "@sigo/bot-tooling";
import {
  createDecisionCardStore,
  type DecisionCardStore,
  type DecisionKindRegistry,
} from "@sigo/decision-protocol";
import type { SqliteExecutor } from "@sigo/sqlite-store";

import {
  BOTS_TABLE_PREFIX,
  buildInitialMemoryMarkdown,
  buildInitialSoulMarkdown,
  buildOpeningAssistantMessage,
  countMemoryNotes,
  formatBotCreatedNotice,
  formatWorkedDuration,
  truncatePreview,
  type ActiveBotTurn,
  type AnswerDecisionCardRequest,
  type AnswerDecisionCardResponse,
  type BotActivityEntry,
  type BotConversationItem,
  type BotCoreMigrationData,
  type BotDecisionAnswer,
  type BotDecisionCardView,
  type BotDelegatedAnswer,
  type BotDeliveryProof,
  type BotDocument,
  type BotDocumentKind,
  type BotModelReadiness,
  type BotTurnTerminalStatus,
  type BotReplyPart,
  botReplyText,
  isTurnErrorCard,
  type BotLivePreviewSpec,
  type BotRuntimeTarget,
  type BotStreamEvent,
  type BotSummary,
  type BotTask,
  type BotTaskInboxEntry,
  type CorrectDelegatedAnswerRequest,
  type CorrectDelegatedAnswerResponse,
  type CreateBotRequest,
  type CreateBotResponse,
  type CreateBotTaskRequest,
  type CreateBotTaskResponse,
  type GetBotResponse,
  type ReplyDecisionCardRequest,
  type ReplyDecisionCardResponse,
  type SaveBotDocumentResponse,
  type SendBotMessageRequest,
  type SendBotMessageResponse,
  type StopBotTurnRequest,
  type StopBotTurnResponse,
  type SubmitDeliveryProofRequest,
  type SubmitDeliveryProofResponse,
  type UpdateBotPolicyRequest,
  type UpdateBotRequest,
  type UpdateBotTaskRequest,
  type UpdateBotTaskResponse,
} from "../contract.ts";
import { createBotDecisionKindRegistry } from "../domain/guardrails.ts";
import type { BotFileStore } from "../infrastructure/bot-file-store.ts";
import { createBotProofStore, type BotProofStore } from "../infrastructure/bot-proof-store.ts";
import type { BotStore } from "../infrastructure/bot-store.ts";
import {
  createBotTaskStore,
  type BotRunRow,
  type BotTaskStore,
} from "../infrastructure/bot-task-store.ts";
import { BotModelNotReadyError, BotServiceError, type BotServiceErrorCode } from "./bot-error.ts";
import type { BotRunPort } from "./bot-run-port.ts";
import {
  createBotTaskOrchestrator,
  type OpenDecisionCardInput,
  type RunFailureEvent,
  type RunInterruptionEvent,
} from "./bot-task-orchestrator.ts";
import { BOT_CORE_TOOL_PACK_NAME } from "./bot-tools.ts";
import {
  defaultTurnFailureDescription,
  engineFailureReason,
  interruptedRoutineTurnCardPayload,
  interruptedTurnCardPayload,
  isBenignUnansweredReason,
  modelFailureCardPayload,
  thrownFailure,
  type BotTurnFailureDescription,
  type BotTurnFailureInput,
  type BotTurnSettledRecord,
  type BotTurnStartedRecord,
} from "./bot-turn-failure.ts";

export { BotModelNotReadyError, BotServiceError, type BotServiceErrorCode };

const CLOSE_SETTLEMENT_GRACE_MS = 1_000;
const RETRY_OPERATION_PREFIX = "retry_";
export type {
  BotTurnFailureDescription,
  BotTurnFailureInput,
  BotTurnSettledRecord,
  BotTurnStartedRecord,
};

export interface PreprocessedUserMessage {
  readonly content: string;
  /** Optional redacted display text persisted into `BotConversation` instead of raw input (e.g., webhook token scrubbing). */
  readonly displayText?: string | undefined;
  readonly tainted?: boolean | undefined;
  readonly taintSource?: string | undefined;
}

export interface ExecuteSystemTurnRequest {
  readonly botId: string;
  readonly operationId: string;
  readonly promptText: string;
  readonly activitySummary?: string | undefined;
  readonly modelSlot?: "brain" | "routineCheap" | undefined;
  readonly promptSectionsOverride?: readonly BrainPromptSection[] | undefined;
  readonly tainted?: boolean | undefined;
  readonly taintSource?: string | undefined;
}

export interface ExecuteSystemTurnResponse {
  readonly executed: boolean;
  readonly turnId?: string | undefined;
  readonly outputText?: string | undefined;
  readonly reason?: string | undefined;
}

export interface BotServiceOptions {
  readonly environmentId: string;
  readonly environmentName: string;
  readonly store: BotStore;
  readonly files: BotFileStore;
  readonly engine: BrainEnginePort;
  readonly model: BrainModelRef;
  readonly toolPackNames?: readonly string[];
  readonly decisionRegistry?: DecisionKindRegistry;
  readonly runPort?: BotRunPort;
  /** Optional extra system prompt sections contributed by sibling contexts via Host daemon (e.g., SkillCatalog). */
  readonly getPromptSections?: (bot: BotSummary) => readonly BrainPromptSection[];
  /** Optional lifecycle hook invoked after a Bot is created (e.g., bind preset OfficialSkill). */
  readonly onBotCreated?: (bot: BotSummary) => Promise<void> | void;
  /** Optional lifecycle hook invoked after a Bot is deleted (e.g., clean up skill bindings). */
  readonly onBotDeleted?: (botId: string) => Promise<void> | void;
  /** Optional pre-settlement validation hook (e.g., optimistic CAS for Routine proposals on SettingsCard). */
  readonly beforeDecisionSettled?: (
    card: BotDecisionCardView,
    answer: BotDecisionAnswer,
  ) =>
    | Promise<{ readonly ok: true } | { readonly ok: false; readonly staleReason: string }>
    | { readonly ok: true }
    | { readonly ok: false; readonly staleReason: string };
  /** Optional hook invoked after a DecisionCard settles (e.g., deliver Pi ToolPark wake signal). */
  readonly onDecisionSettled?: (
    card: BotDecisionCardView,
    answer: BotDecisionAnswer,
  ) => Promise<void> | void;
  /** Optional hook transforming a user message before brain submission (e.g., `/` slash skill expansion). */
  readonly preprocessUserMessage?: (input: {
    readonly bot: BotSummary;
    readonly text: string;
    readonly turnId: string;
  }) => PreprocessedUserMessage | undefined;
  /** Describe why a Bot turn failed, in plain words, for its `Error` card (ADR-0057). */
  readonly describeTurnFailure?: (
    input: BotTurnFailureInput,
  ) => BotTurnFailureDescription | undefined;
  /** Called once for every Bot turn as it starts, before its model is resolved (turn log). */
  readonly onTurnStarted?: (record: BotTurnStartedRecord) => void;
  /** Called once for every Bot turn that leaves `running` (structured turn log). */
  readonly onTurnSettled?: (record: BotTurnSettledRecord) => void;
  /** Model readiness of a Bot, computed by Host daemon from Model access (ADR-0057). */
  readonly modelReadiness?: (botId: string) => BotModelReadiness;
  /**
   * Optional pre-turn check before a Bot or Routine turn executes (for example re-probing a
   * migrated `unverified` credential on first use or re-checking an `out_of_credit` key).
   */
  readonly prepareModelForTurn?: (input: {
    readonly botId: string;
    readonly modelSlot: "brain" | "routineCheap";
  }) => Promise<void>;
  /**
   * Run host runtime discovery again before a send is refused for a Bot model that is not
   * `Ready`, so an agent installed or signed in outside Sigo is noticed by that send (ADR-0057).
   */
  readonly refreshModelReadiness?: () => Promise<void>;
  readonly onRecoveryFailure?: (
    botId: string,
    phase: "read" | "abort" | "outbox",
    error: unknown,
  ) => void;
  readonly now?: () => number;
}

interface ActiveTurnTracker {
  readonly turnId: string;
  startedAt: number;
  readonly parts: Map<string, BotReplyPart>;
  generationOwnerId: string | undefined;
  started: boolean;
  readonly bufferedEvents: BrainStreamEvent[];
  readonly activated: Promise<void>;
  activate(): void;
  readonly openingActivities: BotActivityEntry[];
  readonly partAttempts: Map<string, number>;
  finished: BotTurnTerminalStatus | undefined;
  stop: Promise<StopBotTurnResponse> | undefined;
  stoppedPartial: string | undefined;
  readonly tools: Map<string, Extract<BotReplyPart, { kind: "activity" }>>;
  readonly openToolParts: Set<string>;
  readonly activeTools: Map<string, string>;
  phase: "thinking" | "writing";
  readonly handles: Map<BrainSubmissionHandle, Promise<void>>;
  readonly admissions: Set<Promise<BrainSubmissionHandle>>;
  readonly settledAnswerIds: Set<string>;
}

interface TrackedSubmission {
  readonly turnId: string;
  tracker: ActiveTurnTracker;
}

export interface BotService {
  readonly environmentId: string;
  readonly environmentName: string;
  /** Extensible `@sigo/decision-protocol` registry for Stage 4+ contexts (Delivery, SettingsCard). */
  readonly decisionRegistry: DecisionKindRegistry;
  /** Shared `bot_decision_cards` store backed by `bots.sqlite`. */
  readonly decisionStore: DecisionCardStore;
  /** Authoritative `bot_tasks`, `bot_runs`, and `bot_delegated_answers` store. */
  readonly taskStore: BotTaskStore;
  /** Authoritative `bot_delivery_proofs` store. */
  readonly proofStore: BotProofStore;
  /** Wait for startup reconciliation before publishing conversation snapshots. */
  ready(): Promise<void>;
  getRevision(): number;
  listBots(): BotSummary[];
  getBot(botId: string): GetBotResponse | undefined;
  /**
   * Recompute Model readiness of the given Bots (all Bots when omitted) and stream
   * `model_readiness_updated` for each one whose readiness changed.
   */
  publishModelReadiness(botIds?: readonly string[]): void;
  createBot(input: CreateBotRequest): Promise<CreateBotResponse>;
  sendMessage(input: SendBotMessageRequest): Promise<SendBotMessageResponse>;
  stopTurn(input: StopBotTurnRequest): Promise<StopBotTurnResponse>;
  markRead(botId: string, readSeq: number): BotSummary | undefined;
  updateBot(input: UpdateBotRequest): BotSummary | undefined;
  getDocument(botId: string, kind: BotDocumentKind): BotDocument | undefined;
  saveDocument(
    botId: string,
    kind: BotDocumentKind,
    content: string,
  ): Promise<SaveBotDocumentResponse | undefined>;
  deleteBot(botId: string): Promise<boolean>;
  /** Called by `createBotCoreToolPack` when a Bot updates `MEMORY.md` during a turn. */
  handleMemoryUpdated(
    botId: string,
    receipt: Extract<BotActivityEntry, { kind: "memory_receipt" }>,
  ): Promise<void>;
  /** Record a collapsed activity receipt (e.g., `skill_receipt`) on the active turn and refresh prompts. */
  recordActivityEntry(botId: string, entry: BotActivityEntry): Promise<void>;
  /** Persist `tainted = 1` on the Bot's active turn in `bots.sqlite`. */
  markTurnTainted(botId: string): void;
  /** Return the currently running turn ID for taint/version provenance. */
  getActiveTurnId(botId: string): string | undefined;
  /** Execute a system/routine-triggered turn using optional narrow prompt sections and model slot, appending outputs into the single BotConversation. */
  executeSystemTurn(input: ExecuteSystemTurnRequest): Promise<ExecuteSystemTurnResponse>;
  /** Returns true when this Bot currently has an in-flight turn. */
  isBotBusy(botId: string): boolean;
  /** Returns the latest mirrored rolling compaction summary and verified ConstraintLedger for this Bot. */
  getCompactionMirror(botId: string): CompactionMirrorRecord | undefined;
  /** Refresh a Bot's brain prompt sections (e.g., after Skills or catalog changes). */
  refreshBotPrompt(botId: string): Promise<void>;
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
    actorLabel?: string,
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
  subscribe(listener: (event: BotStreamEvent) => void): () => void;
  listActiveRunningTasks(botId: string): BotTask[];
  interruptActiveTasksForMigration(botId: string): Promise<{
    readonly interruptedTaskIds: readonly string[];
    readonly preservedPendingAcceptanceCount: number;
  }>;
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
  waitForTurnIdle(botId?: string): Promise<void>;
  close(): Promise<void>;
}

/** Construct the authoritative `@sigo/bots` application service. */
export function createBotService(options: BotServiceOptions): BotService {
  const clock = options.now ?? (() => Date.now());
  const toolPackNames = options.toolPackNames ?? [BOT_CORE_TOOL_PACK_NAME];
  const decisionRegistry = options.decisionRegistry ?? createBotDecisionKindRegistry();
  const decisionStore = createDecisionCardStore({
    store: options.store.sqlite,
    tablePrefix: BOTS_TABLE_PREFIX,
    registry: decisionRegistry,
    now: clock,
  });
  const taskStore = createBotTaskStore(options.store.sqlite, options.environmentId);
  const proofStore = createBotProofStore(options.store.sqlite, options.environmentId);
  let revision = 0;
  const listeners = new Set<(event: BotStreamEvent) => void>();
  const activeTurns = new Map<string, ActiveTurnTracker>();
  const turnTrackers = new Map<string, Set<ActiveTurnTracker>>();
  const subscriptions = new Map<string, Promise<() => Promise<void>>>();
  const trackedSubmissions = new WeakMap<BrainSubmissionHandle, TrackedSubmission>();
  const pendingSettlements = new Set<Promise<void>>();
  const recoveryBlocked = new Set<string>();
  let closed = false;

  function nextRev(): number {
    revision += 1;
    return revision;
  }

  function emit(event: BotStreamEvent): void {
    for (const listener of listeners) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber exceptions so one failing stream does not disrupt other observers.
      }
    }
  }

  const orchestrator = createBotTaskOrchestrator({
    environmentId: options.environmentId,
    store: options.store,
    taskStore,
    proofStore,
    decisionStore,
    ...(options.runPort !== undefined && { runPort: options.runPort }),
    now: clock,
    nextRev,
    emit,
    listBots: () => options.store.listBots(),
    ...(options.beforeDecisionSettled !== undefined && {
      beforeDecisionSettled: options.beforeDecisionSettled,
    }),
    ...(options.onDecisionSettled !== undefined && {
      onDecisionSettled: options.onDecisionSettled,
    }),
    onFallbackBrainMessage: async ({ botId, text, operationId }) => {
      const bot = options.store.getBot(botId);
      if (!bot || bot.status !== "active" || recoveryBlocked.has(botId)) return;
      await options.onBotCreated?.(bot);
      await options.engine.ensureBotSession(botId, buildBrainConfig(bot));
      const timestamp = clock();
      const turnId = `turn_${randomUUID().slice(0, 12)}`;
      startTurnMeta({ botId, turnId, kind: "system", modelSlot: "brain", startedAt: timestamp });
      const tracker = await ensureTracker(botId, turnId, timestamp);
      await submitTracked(turnId, tracker, {
        botId,
        operationId,
        content: text,
        whenBusy: "steer",
        metadata: { turnId, steered: false },
      });
    },
  });
  orchestrator.recoverPendingDecisions();

  /** Start time and kind of every turn this service started, for the turn log. */
  const turnMeta = new Map<
    string,
    {
      readonly kind: "user" | "system";
      readonly modelSlot: "brain" | "routineCheap";
      readonly startedAt: number;
    }
  >();

  /** Remember a started turn for its settlement record and report it to the turn log. */
  function startTurnMeta(record: BotTurnStartedRecord & { readonly startedAt: number }): void {
    const { startedAt, ...started } = record;
    turnMeta.set(record.turnId, { kind: record.kind, modelSlot: record.modelSlot, startedAt });
    try {
      options.onTurnStarted?.(started);
    } catch {
      // The turn log is best-effort; a failing sink must not break the turn.
    }
  }

  function recordTurnSettled(
    botId: string,
    turnId: string,
    status: BotTurnTerminalStatus,
    finishedAt: number,
    failure?: BotTurnFailureDescription,
  ): void {
    const meta = turnMeta.get(turnId);
    turnMeta.delete(turnId);
    try {
      options.onTurnSettled?.({
        botId,
        turnId,
        kind: meta?.kind ?? "user",
        modelSlot: meta?.modelSlot ?? "brain",
        status,
        startedAt: meta?.startedAt ?? finishedAt,
        finishedAt,
        ...(failure !== undefined && { failure }),
      });
    } catch {
      // The turn log is best-effort; a failing sink must not break turn settlement.
    }
  }

  function emitTurnFinished(
    botId: string,
    turnId: string,
    status: BotTurnTerminalStatus,
    tracker?: ActiveTurnTracker,
  ): void {
    const bot = options.store.getBot(botId);
    if (!bot || closed) return;
    if (tracker) {
      if (tracker.finished || activeTurns.get(botId) !== tracker) return;
      tracker.finished = status;
      completeOpenToolParts(botId, tracker);
    }
    const streamStatus =
      status === "aborted" ? "stopped" : status === "unanswered" ? "done" : status;
    emit({
      kind: "turn_finished",
      revision: nextRev(),
      botId,
      turnId: tracker?.turnId ?? turnId,
      status: streamStatus,
      bot,
    });
  }

  function finishTurnWithoutAnswer(
    botId: string,
    turnId: string,
    status: "aborted" | "unanswered",
    finishedAt: number,
    tracker: ActiveTurnTracker,
  ): void {
    options.store.settleTurn(turnId, status, finishedAt);
    if (tracker.handles.size === 1 && !tracker.finished && activeTurns.get(botId) === tracker) {
      persistTerminalActivity(botId, tracker, finishedAt);
      emitTurnFinished(botId, turnId, status, tracker);
    }
    recordTurnSettled(botId, turnId, status, finishedAt);
  }

  function persistStoppedReply(
    botId: string,
    tracker: ActiveTurnTracker,
    finishedAt: number,
    submissionTurnId: string,
  ): void {
    const { turnId } = tracker;
    const textParts = [...tracker.parts.values()].filter((part) => part.kind === "text");
    if (tracker.stoppedPartial !== undefined) {
      const last = textParts.at(-1);
      const part = { kind: "text", id: last?.id ?? "reply", text: tracker.stoppedPartial } as const;
      if (last) textParts[textParts.length - 1] = part;
      else textParts.push(part);
    }
    const parts = textParts.filter((part) => part.text.length > 0);
    const preview = botReplyText(parts);
    const items = options.store.sqlite.transaction((tx) => {
      const items: BotConversationItem[] = [
        appendActivitySummary(botId, tracker, finishedAt, tx).item,
      ];
      if (parts.length > 0) {
        items.push(
          options.store.appendItem(
            botId,
            {
              kind: "assistant_message",
              id: `item_${randomUUID().slice(0, 12)}`,
              turnId,
              parts,
              durationMs: Math.max(0, finishedAt - tracker.startedAt),
              createdAt: finishedAt,
            },
            { preview: truncatePreview(preview), activityAt: finishedAt },
            tx,
          ).item,
        );
      }
      items.push(
        options.store.appendItem(
          botId,
          {
            kind: "system_notice",
            id: `item_${randomUUID().slice(0, 12)}`,
            code: "stopped",
            text: "Stopped",
            createdAt: finishedAt,
          },
          { activityAt: finishedAt },
          tx,
        ).item,
      );
      options.store.settleTurn(submissionTurnId, "aborted", finishedAt, tx);
      return items;
    });
    for (const part of parts) completeReplyPart(botId, tracker, part);
    for (const item of items) {
      emit({ kind: "conversation_item", revision: nextRev(), botId, item });
    }
    emitTurnFinished(botId, turnId, "aborted", tracker);
    emit({ kind: "bots_updated", revision: nextRev(), bots: listBots() });
  }

  async function stopTurn({ botId, turnId }: StopBotTurnRequest): Promise<StopBotTurnResponse> {
    const tracker = activeTurns.get(botId);
    if (!tracker) {
      return options.store.getRunningTurn(botId)?.id === turnId
        ? { status: "failed", reason: "starting" }
        : { status: "noop" };
    }
    if (tracker.turnId !== turnId || tracker.finished) return { status: "noop" };
    if (tracker.stop) return tracker.stop;
    if (tracker.handles.size === 0 && tracker.admissions.size === 0) {
      return { status: "failed", reason: "starting" };
    }

    let timedOut = false;
    let issued = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<StopBotTurnResponse>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true;
        if (!issued) tracker.stop = undefined;
        resolve({ status: "failed", reason: "still_working" });
      }, 10_000);
    });
    const command = Promise.resolve().then(async (): Promise<StopBotTurnResponse> => {
      await Promise.allSettled(tracker.admissions);
      const handles = [...tracker.handles];
      if (timedOut) return { status: "failed", reason: "still_working" };
      if (handles.length === 0 || activeTurns.get(botId) !== tracker || tracker.finished) {
        return { status: "failed", reason: "finished" };
      }
      issued = true;
      const results = await Promise.allSettled(handles.map(async ([handle]) => handle.abort()));
      if (results.every((result) => result.status === "rejected")) {
        return { status: "failed", reason: "unavailable" };
      }
      await Promise.allSettled(handles.map(([, settled]) => settled));
      return tracker.finished === "aborted"
        ? { status: "stopped" }
        : { status: "failed", reason: "finished" };
    });
    const stop = Promise.race([command, deadline]);
    tracker.stop = stop;
    const releaseStop = () => {
      clearTimeout(timer);
      if (tracker.stop === stop) tracker.stop = undefined;
    };
    void command.then(releaseStop, releaseStop);
    return stop;
  }

  async function waitForStop(botId: string): Promise<void> {
    const tracker = activeTurns.get(botId);
    if (!tracker?.stop) return;
    await tracker.stop;
    const current = activeTurns.get(botId);
    if (current?.stop && !current.finished) {
      throw new BotServiceError("bot_stop_pending", "The previous Stop is still pending.");
    }
  }

  function userItemOfTurn(botId: string, turnId: string) {
    const item = options.store.findItemByTurnAndKind(botId, turnId, "user_message");
    return item?.kind === "user_message" ? item : undefined;
  }

  function retryUserItem(card: BotDecisionCardView | undefined) {
    if (card?.kind !== "error" || !card.payload.retryItemId) return undefined;
    const item = options.store
      .listItems(card.botId)
      .find((candidate) => candidate.id === card.payload.retryItemId);
    return item?.kind === "user_message" ? item : undefined;
  }

  /**
   * End a turn whose Bot model could not answer (ADR-0057): settle it `failed` and open an `Error`
   * card with the cause and Retry. The error never becomes an assistant message.
   */
  function failTurn(
    failure: BotTurnFailureInput & {
      /** Item Retry sends again when it differs from the turn's own user message (a retried turn). */
      readonly retryItem?: BotConversationItem | undefined;
    },
    tracker?: ActiveTurnTracker,
  ): void {
    const { retryItem, ...input } = failure;
    const finishedAt = clock();
    const description =
      options.describeTurnFailure?.(input) ?? defaultTurnFailureDescription(input);
    const finishesLiveTurn =
      tracker &&
      tracker.handles.size === 1 &&
      !tracker.finished &&
      activeTurns.get(input.botId) === tracker;
    options.store.settleTurn(input.turnId, "failed", finishedAt);
    if (finishesLiveTurn) persistTerminalActivity(input.botId, tracker, finishedAt);
    const meta = turnMeta.get(input.turnId);
    // A Routine turn's prompt is not stored, so its card has no Retry.
    const userItem =
      meta?.kind === "system"
        ? undefined
        : (retryItem ?? userItemOfTurn(input.botId, input.turnId));
    // A reached coding plan limit shows as `Limit reached` readiness with its reset time, not as a card.
    const opensCard = description.failureCode !== "limit_reached";
    if (opensCard && options.store.getBot(input.botId) && !closed) {
      orchestrator.openDecisionCard({
        botId: input.botId,
        kind: "error",
        intentKey: `turn_failed:${input.turnId}`,
        payload: modelFailureCardPayload({ turnId: input.turnId, description, userItem }),
      });
    }
    if (!tracker || finishesLiveTurn) {
      emitTurnFinished(input.botId, input.turnId, "failed", tracker);
    }
    recordTurnSettled(input.botId, input.turnId, "failed", finishedAt, description);
  }

  /** A newer message went through, so open Error cards about earlier turns turn stale (decision 0122). */
  function supersedeStaleTurnCards(botId: string, answeredTurnId: string): void {
    for (const card of orchestrator.listDecisionCards(botId)) {
      if (card.status !== "pending" || !isTurnErrorCard(card)) continue;
      if (card.kind === "error" && card.payload.turnId === answeredTurnId) continue;
      orchestrator.expireDecisionCard(botId, card.id, "A newer message already went through");
    }
  }

  /** Recover the last durable reply before aborting work left by a Host daemon restart. */
  async function reconcileInterruptedTurns(): Promise<void> {
    const turns = options.store.listRunningTurns();
    if (turns.length === 0) return;
    const finishedAt = clock();
    for (const turn of turns) {
      const bot = options.store.getBot(turn.botId);
      if (!bot) continue;
      let text: string | undefined;
      try {
        text = await options.engine.readLiveReply?.(turn.botId, turn.operationId);
      } catch (error: unknown) {
        recoveryBlocked.add(turn.botId);
        options.onRecoveryFailure?.(turn.botId, "read", error);
      }
      // A second restart can occur after this write but before the engine abort or turn settlement.
      if (text && !options.store.findItemByTurnAndKind(turn.botId, turn.id, "assistant_message")) {
        options.store.appendItem(
          turn.botId,
          {
            kind: "assistant_message",
            id: `item_${randomUUID().slice(0, 12)}`,
            turnId: turn.id,
            parts: [{ id: "reply", kind: "text", text }],
            durationMs: Math.max(0, finishedAt - turn.startedAt),
            createdAt: finishedAt,
          },
          { preview: truncatePreview(text), activityAt: finishedAt },
        );
      }
    }

    const abortFailed = new Set<string>();
    const botIds = new Set(turns.map((turn) => turn.botId));
    function recordAbortFailure(botId: string, error: unknown): void {
      abortFailed.add(botId);
      recoveryBlocked.add(botId);
      options.onRecoveryFailure?.(botId, "abort", error);
    }
    if (options.engine.abortBotTurns) {
      for (const botId of botIds) {
        try {
          await options.engine.abortBotTurns([botId]);
        } catch (error: unknown) {
          recordAbortFailure(botId, error);
        }
      }
      // Waiting resumes the Pi scheduler. First mark every interrupted Bot's work,
      // then let successful cancellations drain before admitting another submission.
      await Promise.all(
        [...botIds].map(async (botId) => {
          if (abortFailed.has(botId)) return;
          try {
            await options.engine.waitForIdle(botId);
          } catch (error: unknown) {
            recordAbortFailure(botId, error);
          }
        }),
      );
    }
    for (const turn of turns) {
      // Keep the durable row eligible for recovery on the next startup.
      if (abortFailed.has(turn.botId)) continue;
      const bot = options.store.getBot(turn.botId);
      if (!bot) continue;
      const retryCard = turn.operationId.startsWith(RETRY_OPERATION_PREFIX)
        ? orchestrator
            .listDecisionCards(turn.botId)
            .find((card) => card.id === turn.operationId.slice(RETRY_OPERATION_PREFIX.length))
        : undefined;
      const userItem = userItemOfTurn(turn.botId, turn.id) ?? retryUserItem(retryCard);
      const uncertainActions =
        options.store.toolIdempotency
          .markInFlightUncertain?.(turn.botId, finishedAt)
          .map((record) => record.toolName) ?? [];
      const cardContext = {
        turnId: turn.id,
        botName: bot.name,
        computerName: options.environmentName || "this computer",
        ...(uncertainActions.length > 0 && { uncertainActions }),
      };
      orchestrator.openDecisionCard({
        botId: turn.botId,
        kind: "error",
        intentKey: `turn_interrupted:${turn.id}`,
        payload:
          turn.kind === "system"
            ? interruptedRoutineTurnCardPayload(cardContext)
            : interruptedTurnCardPayload({ ...cardContext, userItem }),
      });
      options.store.settleTurn(turn.id, "interrupted", finishedAt);
      turnMeta.set(turn.id, { kind: turn.kind, modelSlot: "brain", startedAt: turn.startedAt });
      recordTurnSettled(turn.botId, turn.id, "interrupted", finishedAt, {
        failureCode: "interrupted",
        summary: "The computer service restarted while the turn was running.",
      });
    }
  }
  async function drainPendingOutbox(): Promise<void> {
    const outbox = createEngineOutboxStore({
      store: options.store.sqlite,
      tablePrefix: BOTS_TABLE_PREFIX,
      now: clock,
    });
    const pending = outbox.listPending(50);
    if (pending.length === 0) return;
    for (const entry of pending) {
      if (entry.kind !== "submit_event") continue;
      const bot = options.store.getBot(entry.botId);
      if (!bot || recoveryBlocked.has(bot.id)) continue;
      try {
        await options.engine.ensureBotSession(bot.id, buildBrainConfig(bot));
      } catch (error: unknown) {
        options.onRecoveryFailure?.(bot.id, "outbox", error);
      }
    }
    const dispatcher = createEngineOutboxDispatcher({
      outbox,
      engine: options.engine,
      now: clock,
    });
    try {
      await dispatcher.drainOnce(50);
    } catch (error: unknown) {
      const botId = pending[0]?.botId ?? "";
      options.onRecoveryFailure?.(botId, "outbox", error);
    }
  }

  const reconciled = reconcileInterruptedTurns().then(() => drainPendingOutbox());

  function buildDocuments(bot: BotSummary): BotDocument[] {
    const soulContent = options.files.readDocument(bot.id, "soul") ?? "";
    const memoryContent = options.files.readDocument(bot.id, "memory") ?? "";
    return [
      {
        kind: "soul",
        fileName: "SOUL.md",
        content: soulContent,
        updatedAt: bot.soulUpdatedAt,
        updatedBy: bot.soulUpdatedBy,
      },
      {
        kind: "memory",
        fileName: "MEMORY.md",
        content: memoryContent,
        updatedAt: bot.memoryUpdatedAt,
        updatedBy: bot.memoryUpdatedBy,
      },
    ];
  }

  function buildBrainConfig(bot: BotSummary): BrainBotConfig {
    const soul = options.files.readDocument(bot.id, "soul") ?? "";
    const memory = options.files.readDocument(bot.id, "memory") ?? "";
    const sections: BrainPromptSection[] = [];
    if (soul.trim().length > 0) sections.push({ key: "soul", content: soul });
    if (memory.trim().length > 0) sections.push({ key: "memory", content: memory });
    if (options.getPromptSections) {
      for (const extra of options.getPromptSections(bot)) {
        if (extra.content.trim().length > 0) {
          sections.push(extra);
        }
      }
    }
    return {
      model: options.model,
      instructions: `You are ${bot.name}, a Sigo Bot operating in a single continuous conversation.`,
      sections,
      toolPackNames,
    };
  }

  function activeTurnSnapshot(botId: string): ActiveBotTurn | null {
    if (recoveryBlocked.has(botId)) return null;
    const tracker = activeTurns.get(botId);
    if (tracker) {
      return tracker.finished
        ? null
        : {
            turnId: tracker.turnId,
            startedAt: tracker.startedAt,
            parts: [...tracker.parts.values()],
          };
    }
    if (turnTrackers.has(botId)) return null;
    const running = options.store.getRunningTurn(botId);
    return running ? { turnId: running.id, startedAt: running.startedAt, parts: [] } : null;
  }

  function listBots(): BotSummary[] {
    return options.store.listBots();
  }

  function getBot(botId: string): GetBotResponse | undefined {
    const bot = options.store.getBot(botId);
    if (!bot) return undefined;
    return {
      bot,
      items: options.store.listItems(botId),
      documents: buildDocuments(bot),
      tasks: orchestrator.listTasks(botId),
      decisionCards: orchestrator.listDecisionCards(botId),
      delegatedAnswers: orchestrator.listDelegatedAnswers(botId),
      proofs: orchestrator.listDeliveryProofs(botId),
      activeTurn: activeTurnSnapshot(botId),
      ...(options.modelReadiness !== undefined && {
        modelReadiness: options.modelReadiness(botId),
      }),
    };
  }

  const publishedReadiness = new Map<string, string>();

  /**
   * Refuse a send while the Bot model is not `Ready` (ADR-0057), before any turn or conversation
   * item exists. Discovery runs once more first; the refusal re-streams the readiness so a client
   * that still showed `Ready` shows the fix card.
   */
  async function requireReadyModel(bot: BotSummary): Promise<void> {
    if (recoveryBlocked.has(bot.id)) {
      throw new BotServiceError(
        "bot_recovery_unavailable",
        "The previous Bot turn could not be recovered.",
      );
    }
    const readinessOf = options.modelReadiness;
    if (!readinessOf) return;
    if (options.prepareModelForTurn) {
      await options.prepareModelForTurn({ botId: bot.id, modelSlot: "brain" });
    }
    if (readinessOf(bot.id).state === "ready") return;
    await options.refreshModelReadiness?.().catch(() => undefined);
    const readiness = readinessOf(bot.id);
    if (readiness.state === "ready") return;
    publishedReadiness.delete(bot.id);
    publishModelReadiness([bot.id]);
    throw new BotModelNotReadyError(bot, readiness);
  }

  function publishModelReadiness(botIds?: readonly string[]): void {
    const readinessOf = options.modelReadiness;
    if (!readinessOf) return;
    for (const botId of botIds ?? listBots().map((bot) => bot.id)) {
      if (!options.store.getBot(botId)) {
        publishedReadiness.delete(botId);
        continue;
      }
      const modelReadiness = readinessOf(botId);
      const fingerprint = JSON.stringify(modelReadiness);
      if (publishedReadiness.get(botId) === fingerprint) continue;
      publishedReadiness.set(botId, fingerprint);
      emit({ kind: "model_readiness_updated", revision: nextRev(), botId, modelReadiness });
    }
  }

  async function createBot(input: CreateBotRequest): Promise<CreateBotResponse> {
    const timestamp = clock();
    const botId = `bot_${randomBytes(6).toString("hex")}`;
    const runtime = input.runtime ?? "local";
    const agentDriver = input.agentDriver ?? "claude-code";
    const responsibility = input.responsibility?.trim() ?? "";

    const soulContent = buildInitialSoulMarkdown({
      name: input.name,
      preset: input.preset,
      responsibility,
      importedSoul: input.imports?.soul,
      importedAgents: input.imports?.agents,
    });
    const memoryContent = buildInitialMemoryMarkdown(input.imports?.memory);
    const memoryNoteCount = countMemoryNotes(memoryContent);

    options.files.writeDocument(botId, "soul", soulContent);
    options.files.writeDocument(botId, "memory", memoryContent);

    const openingTurnId = `turn_${randomUUID().slice(0, 12)}`;
    const createdNoticeText = formatBotCreatedNotice(runtime, options.environmentName);
    const openingText = buildOpeningAssistantMessage(input.name);

    const { bot, items } = options.store.sqlite.transaction((tx) => {
      options.store.insertBot(
        {
          id: botId,
          environmentId: options.environmentId,
          name: input.name,
          preset: input.preset,
          avatar: input.avatar,
          responsibility,
          runtime,
          agentDriver,
          status: "active",
          now: timestamp,
          memoryNoteCount,
        },
        tx,
      );

      const notice = options.store.appendItem(
        botId,
        {
          kind: "system_notice",
          id: `item_${randomUUID().slice(0, 12)}`,
          code: "created",
          text: createdNoticeText,
          createdAt: timestamp,
        },
        { markRead: true, activityAt: timestamp },
        tx,
      );

      const greeting = options.store.appendItem(
        botId,
        {
          kind: "assistant_message",
          id: `item_${randomUUID().slice(0, 12)}`,
          turnId: openingTurnId,
          parts: [{ id: "reply", kind: "text", text: openingText }],
          createdAt: timestamp,
        },
        {
          preview: truncatePreview(openingText),
          markRead: true,
          activityAt: timestamp,
        },
        tx,
      );

      return { bot: greeting.bot, items: [notice.item, greeting.item] };
    });

    await options.onBotCreated?.(bot);
    await options.engine.ensureBotSession(botId, buildBrainConfig(bot)).catch(() => {
      // Model/CLI may not be ready yet; sendMessage validates and ensures the session before running turns.
    });

    emit({
      kind: "bots_updated",
      revision: nextRev(),
      bots: listBots(),
    });

    return {
      bot,
      items,
      documents: buildDocuments(bot),
      ...(options.modelReadiness !== undefined && {
        modelReadiness: options.modelReadiness(botId),
      }),
    };
  }

  function startReplyPart(botId: string, tracker: ActiveTurnTracker, part: BotReplyPart): void {
    tracker.parts.set(part.id, part);
    emit({
      kind: "part_started",
      revision: nextRev(),
      botId,
      turnId: tracker.turnId,
      startedAt: tracker.startedAt,
      part,
    });
  }

  function completeReplyPart(botId: string, tracker: ActiveTurnTracker, part: BotReplyPart): void {
    tracker.parts.set(part.id, part);
    emit({ kind: "part_completed", revision: nextRev(), botId, turnId: tracker.turnId, part });
  }

  function appendActivitySummary(
    botId: string,
    tracker: ActiveTurnTracker,
    finishedAt: number,
    tx?: SqliteExecutor,
  ) {
    const durationMs = Math.max(0, finishedAt - tracker.startedAt);
    return options.store.appendItem(
      botId,
      {
        kind: "activity_summary",
        id: `item_${randomUUID().slice(0, 12)}`,
        turnId: tracker.turnId,
        label: formatWorkedDuration(durationMs),
        durationMs,
        entries: [...tracker.parts.values()].flatMap((part) =>
          part.kind === "activity" ? part.entries : [],
        ),
        createdAt: finishedAt,
      },
      { activityAt: finishedAt },
      tx,
    );
  }

  function persistTerminalActivity(botId: string, tracker: ActiveTurnTracker, finishedAt: number) {
    const { item } = appendActivitySummary(botId, tracker, finishedAt);
    emit({ kind: "conversation_item", revision: nextRev(), botId, item });
  }

  function publishActivity(
    botId: string,
    tracker: ActiveTurnTracker,
    entry: BotActivityEntry,
  ): void {
    if (tracker.finished) return;
    const part = { kind: "activity", id: `activity_${randomUUID()}`, entries: [entry] } as const;
    completeReplyPart(botId, tracker, part);
  }

  function publishStatus(botId: string, tracker: ActiveTurnTracker): void {
    const toolName = [...tracker.activeTools.values()].at(-1);
    const status = toolName ? "tool" : tracker.phase;
    const current = tracker.parts.get("status");
    if (current?.kind === "status" && current.status === status && current.toolName === toolName) {
      return;
    }
    completeReplyPart(botId, tracker, {
      id: "status",
      kind: "status",
      status,
      ...(toolName && { toolName }),
    });
  }

  function updateTool(
    tracker: ActiveTurnTracker,
    { botId, callId, name, status }: Extract<BrainStreamEvent, { kind: "tool" }>,
  ): void {
    const toolName = name.slice(0, 128);
    if (!toolName) return;
    let part = tracker.tools.get(callId);
    if (!part) {
      const id = `tool_${randomUUID()}`;
      part = {
        kind: "activity",
        id,
        entries: [{ kind: "tool_activity", id, toolName, summary: toolName, createdAt: clock() }],
      };
      tracker.tools.set(callId, part);
      tracker.openToolParts.add(part.id);
      startReplyPart(botId, tracker, part);
      if (status !== "done") {
        tracker.phase = "thinking";
        tracker.activeTools.set(callId, toolName);
      }
    }
    if (status === "done" && tracker.openToolParts.delete(part.id)) {
      tracker.activeTools.delete(callId);
      completeReplyPart(botId, tracker, part);
    }
    publishStatus(botId, tracker);
  }

  function completeOpenToolParts(botId: string, tracker: ActiveTurnTracker): void {
    for (const id of tracker.openToolParts) {
      const part = tracker.parts.get(id);
      if (part) completeReplyPart(botId, tracker, part);
    }
    tracker.openToolParts.clear();
  }

  function setReplyPhase(botId: string, tracker: ActiveTurnTracker, phase: "thinking" | "writing") {
    tracker.activeTools.clear();
    tracker.phase = phase;
    publishStatus(botId, tracker);
  }

  function updateReplyText(
    tracker: ActiveTurnTracker,
    { botId, partId, attempt, text }: Extract<BrainStreamEvent, { kind: "partial" }>,
  ): void {
    const priorAttempt = tracker.partAttempts.get(partId);
    if (priorAttempt !== undefined && attempt < priorAttempt) return;
    const retried = priorAttempt !== undefined && attempt !== priorAttempt;
    if (retried) completeOpenToolParts(botId, tracker);
    tracker.partAttempts.set(partId, attempt);
    const existing = tracker.parts.get(partId);
    let previous = existing?.kind === "text" ? existing.text : "";
    if (text !== previous || retried) {
      setReplyPhase(botId, tracker, text ? "writing" : "thinking");
    }
    if (!existing) {
      if (!text) return;
      startReplyPart(botId, tracker, { id: partId, kind: "text", text: "" });
    }
    if (previous && (priorAttempt !== attempt || !text.startsWith(previous))) {
      previous = "";
      tracker.parts.set(partId, { id: partId, kind: "text", text: "" });
      emit({ kind: "part_reset", revision: nextRev(), botId, turnId: tracker.turnId, partId });
    }
    const delta = text.slice(previous.length);
    if (!delta) return;

    tracker.parts.set(partId, { id: partId, kind: "text", text });
    emit({
      kind: "part_delta",
      revision: nextRev(),
      botId,
      turnId: tracker.turnId,
      partId,
      offset: previous.length,
      delta,
    });
  }

  function applyBrainEvent(tracker: ActiveTurnTracker, event: BrainStreamEvent): void {
    if (event.kind === "partial") updateReplyText(tracker, event);
    if (event.kind === "tool") updateTool(tracker, event);
    if (event.kind === "thinking") setReplyPhase(event.botId, tracker, "thinking");
  }

  function activateTracker(botId: string, tracker: ActiveTurnTracker): void {
    tracker.started = true;
    activeTurns.set(botId, tracker);
    startReplyPart(botId, tracker, { id: "status", kind: "status", status: "thinking" });
    for (const entry of tracker.openingActivities.splice(0)) publishActivity(botId, tracker, entry);
    for (const event of tracker.bufferedEvents.splice(0)) applyBrainEvent(tracker, event);
    tracker.activate();
  }

  function activatePendingTracker(botId: string): void {
    const active = activeTurns.get(botId);
    if (active && !active.finished) return;
    const next = [...(turnTrackers.get(botId) ?? [])].find(
      (tracker) => !tracker.finished && tracker.started,
    );
    if (next) activateTracker(botId, next);
  }

  function createTracker(
    trackers: Set<ActiveTurnTracker>,
    turnId: string,
    startedAt: number,
    activityOnStart?: BotActivityEntry,
  ): ActiveTurnTracker {
    let activate: (() => void) | undefined;
    const activated = new Promise<void>((resolve) => {
      activate = resolve;
    });
    const tracker: ActiveTurnTracker = {
      turnId,
      startedAt,
      parts: new Map(),
      generationOwnerId: undefined,
      started: false,
      bufferedEvents: [],
      activated,
      activate: () => activate?.(),
      openingActivities: activityOnStart ? [activityOnStart] : [],
      partAttempts: new Map(),
      finished: undefined,
      stop: undefined,
      stoppedPartial: undefined,
      tools: new Map(),
      openToolParts: new Set(),
      activeTools: new Map(),
      phase: "thinking",
      handles: new Map(),
      admissions: new Set(),
      settledAnswerIds: new Set(),
    };
    trackers.add(tracker);
    return tracker;
  }

  function moveGenerationInputs(
    botId: string,
    tracker: ActiveTurnTracker,
    handles: readonly BrainSubmissionHandle[],
  ): void {
    for (const handle of handles) {
      const submission = trackedSubmissions.get(handle);
      if (!submission || submission.tracker === tracker) continue;
      const source = submission.tracker;
      const task = source.handles.get(handle);
      if (!task) continue;
      source.handles.delete(handle);
      tracker.handles.set(handle, task);
      submission.tracker = tracker;
      if (activeTurns.get(botId) === tracker) {
        for (const entry of source.openingActivities.splice(0))
          publishActivity(botId, tracker, entry);
      } else {
        tracker.openingActivities.push(...source.openingActivities.splice(0));
      }
      void releaseIdleTracker(botId, source);
    }
  }

  function acceptBrainEvent(botId: string, event: BrainStreamEvent, afterAdmission = false): void {
    const trackers = turnTrackers.get(botId);
    if (closed || !trackers) return;

    let tracker = activeTurns.get(botId);
    const ownerId = event.ownerSubmissionId;
    if (ownerId) {
      const handles = [...trackers].flatMap((candidate) => Array.from(candidate.handles.keys()));
      const byId = new Map(handles.map((handle) => [handle.submissionId, handle]));
      const ownerHandle = byId.get(ownerId);
      const owner = ownerHandle && trackedSubmissions.get(ownerHandle);
      const inputIds = event.kind === "generation_inputs" ? event.submissionIds : [ownerId];
      if (!afterAdmission && inputIds.some((id) => !byId.has(id))) {
        const admissions = [...trackers].flatMap((candidate) => Array.from(candidate.admissions));
        if (admissions.length) {
          // The watch can publish a placement before its submission handle reaches the service.
          void Promise.allSettled(admissions).then(() => acceptBrainEvent(botId, event, true));
          return;
        }
      }
      if (!owner) return;

      tracker = owner.tracker;
      if (tracker.generationOwnerId !== undefined && tracker.generationOwnerId !== ownerId) {
        // A steer placed at the final boundary can own the next run.
        tracker = createTracker(
          trackers,
          owner.turnId,
          turnMeta.get(owner.turnId)?.startedAt ?? clock(),
        );
      }
      tracker.generationOwnerId = ownerId;
      moveGenerationInputs(
        botId,
        tracker,
        inputIds.flatMap((id) => {
          const handle = byId.get(id);
          return handle ? [handle] : [];
        }),
      );
    }
    if (!tracker || tracker.finished) return;
    if (!tracker.started) {
      tracker.started = true;
      tracker.startedAt = clock();
    }
    if (activeTurns.get(botId) === tracker) applyBrainEvent(tracker, event);
    else {
      if (event.kind !== "generation_inputs") tracker.bufferedEvents.push(event);
      activatePendingTracker(botId);
    }
  }

  async function ensureTracker(
    botId: string,
    turnId: string,
    startedAt: number,
    followUp = false,
    activityOnStart?: BotActivityEntry,
  ): Promise<ActiveTurnTracker> {
    await waitForStop(botId);
    const existing = activeTurns.get(botId);
    const trackers = turnTrackers.get(botId) ?? new Set<ActiveTurnTracker>();
    if (!followUp) {
      if (existing && !existing.finished) return existing;
      // An already admitted follow-up has priority at the next engine boundary.
      const pending = [...trackers].find((tracker) => !tracker.finished);
      if (pending) return pending;
    }

    const canStart = !existing && trackers.size === 0;
    const tracker = createTracker(trackers, turnId, startedAt, activityOnStart);
    turnTrackers.set(botId, trackers);
    if (canStart) activateTracker(botId, tracker);

    if (options.engine.subscribeBotStream && !subscriptions.has(botId)) {
      subscriptions.set(
        botId,
        options.engine.subscribeBotStream(botId, (event) => acceptBrainEvent(botId, event)),
      );
    }
    await subscriptions.get(botId);
    return tracker;
  }

  async function submitTracked(
    turnId: string,
    tracker: ActiveTurnTracker,
    request: BrainSubmissionRequest,
  ): Promise<BrainSubmissionHandle> {
    if (tracker.stop || tracker.finished || !turnTrackers.get(request.botId)?.has(tracker)) {
      tracker = await ensureTracker(request.botId, turnId, clock());
    }
    const admission = options.engine.submitEvent(request).then((handle) => {
      if (tracker.turnId === turnId) tracker.generationOwnerId ??= handle.submissionId;
      trackSettlement(request.botId, turnId, tracker, handle);
      return handle;
    });
    tracker.admissions.add(admission);
    try {
      return await admission;
    } finally {
      tracker.admissions.delete(admission);
      await releaseIdleTracker(request.botId, tracker);
    }
  }

  async function removeTracker(botId: string, tracker: ActiveTurnTracker): Promise<void> {
    if (activeTurns.get(botId) === tracker) activeTurns.delete(botId);
    const trackers = turnTrackers.get(botId);
    trackers?.delete(tracker);
    tracker.activate();
    if (trackers?.size === 0) {
      turnTrackers.delete(botId);
      await unsubscribeBot(botId);
    }
  }

  async function releaseIdleTracker(botId: string, tracker: ActiveTurnTracker): Promise<void> {
    if (tracker.finished) activatePendingTracker(botId);
    if (tracker.handles.size !== 0 || tracker.admissions.size !== 0) return;
    await removeTracker(botId, tracker);
    activatePendingTracker(botId);
  }

  async function activateForSettlement(
    botId: string,
    submission: TrackedSubmission,
  ): Promise<void> {
    while (true) {
      if (closed) return;
      const { tracker } = submission;
      if (
        tracker.finished ||
        activeTurns.get(botId) === tracker ||
        !turnTrackers.get(botId)?.has(tracker)
      )
        return;
      // An engine can settle without publishing a live part.
      if (!tracker.started) {
        tracker.started = true;
        tracker.startedAt = clock();
      }
      activatePendingTracker(botId);
      await tracker.activated;
    }
  }

  function trackSettlement(
    botId: string,
    turnId: string,
    initial: ActiveTurnTracker,
    handle: BrainSubmissionHandle,
  ): void {
    const submission = { turnId, tracker: initial };
    trackedSubmissions.set(handle, submission);

    const task = (async () => {
      try {
        const outcome = await handle.wait();
        if (!submission.tracker.finished && activeTurns.get(botId) !== submission.tracker) {
          await activateForSettlement(botId, submission);
        }
        const { tracker } = submission;
        const finishedAt = clock();
        if (closed || !turnTrackers.get(botId)?.has(tracker) || !options.store.getBot(botId))
          return;

        if (outcome.status === "done") {
          const answerKey = outcome.answerId ?? `${turnId}:${outcome.answerText}`;
          const alreadyPersisted = tracker.settledAnswerIds.has(answerKey);
          tracker.settledAnswerIds.add(answerKey);

          if (!alreadyPersisted) {
            const elapsedMs = Math.max(0, finishedAt - tracker.startedAt);
            const replyText = outcome.answerText.trim();
            const textParts = [...tracker.parts.values()].filter((part) => part.kind === "text");
            const replyPart = {
              id: textParts.at(-1)?.id ?? "reply",
              kind: "text",
              text: replyText,
            } as const;
            const appendedItems: BotConversationItem[] = [];
            let latestBot = options.store.getBot(botId);

            options.store.sqlite.transaction((tx) => {
              if (!tracker.finished && activeTurns.get(botId) === tracker) {
                const activityResult = appendActivitySummary(botId, tracker, finishedAt, tx);
                appendedItems.push(activityResult.item);
                latestBot = activityResult.bot;
              }

              if (replyText.length > 0) {
                const assistantResult = options.store.appendItem(
                  botId,
                  {
                    kind: "assistant_message",
                    id: `item_${randomUUID().slice(0, 12)}`,
                    turnId: tracker.turnId,
                    parts: [replyPart],
                    durationMs: elapsedMs,
                    createdAt: finishedAt,
                  },
                  {
                    preview: truncatePreview(replyText),
                    activityAt: finishedAt,
                  },
                  tx,
                );
                appendedItems.push(assistantResult.item);
                latestBot = assistantResult.bot;
              }
              options.store.settleTurn(turnId, "done", finishedAt, tx);
            });

            if (
              !tracker.finished &&
              activeTurns.get(botId) === tracker &&
              (replyText || textParts.length)
            ) {
              for (const part of textParts.slice(0, -1)) {
                completeReplyPart(botId, tracker, { ...part, text: "" });
              }
              completeReplyPart(botId, tracker, replyPart);
            }
            for (const item of appendedItems) {
              emit({
                kind: "conversation_item",
                revision: nextRev(),
                botId,
                item,
              });
            }
            if (latestBot) {
              emitTurnFinished(botId, turnId, "done", tracker);
              emit({
                kind: "bots_updated",
                revision: nextRev(),
                bots: listBots(),
              });
            }
          } else {
            options.store.settleTurn(turnId, "done", finishedAt);
          }
          recordTurnSettled(botId, turnId, "done", finishedAt);
          supersedeStaleTurnCards(botId, turnId);
        } else if (isBenignUnansweredReason(outcome.reason)) {
          const status = outcome.reason === "aborted" ? "aborted" : "unanswered";
          if (outcome.partialText !== undefined) tracker.stoppedPartial = outcome.partialText;
          if (
            status === "aborted" &&
            tracker.handles.size === 1 &&
            !tracker.finished &&
            activeTurns.get(botId) === tracker
          ) {
            persistStoppedReply(botId, tracker, finishedAt, turnId);
            recordTurnSettled(botId, turnId, status, finishedAt);
          } else {
            finishTurnWithoutAnswer(botId, turnId, status, finishedAt, tracker);
          }
        } else {
          failTurn(
            {
              botId,
              turnId,
              reason: engineFailureReason(outcome.reason),
              ...(outcome.detail !== undefined && { detail: outcome.detail }),
            },
            tracker,
          );
        }
      } catch (error: unknown) {
        if (!closed && options.store.getBot(botId)) {
          failTurn({ botId, turnId, ...thrownFailure(error) }, submission.tracker);
        }
      } finally {
        const { tracker } = submission;
        tracker.handles.delete(handle);
        await releaseIdleTracker(botId, tracker);
      }
    })();

    initial.handles.set(handle, task);
    pendingSettlements.add(task);
    void task.finally(() => {
      pendingSettlements.delete(task);
    });
  }

  /**
   * Hand one user turn to the brain engine. Whatever happens after the turn row exists, the turn
   * ends: an engine call that throws (for example a typed `ModelAccessError`) settles it `failed`
   * with an `Error` card, which is how the owner learns about it. Sends whose Bot model is not
   * `Ready` never get here (`requireReadyModel`).
   */
  async function discardUnsubmittedTracker(botId: string, turnId: string): Promise<void> {
    const tracker = [...(turnTrackers.get(botId) ?? [])].find((turn) => turn.turnId === turnId);
    if (!tracker || tracker.handles.size > 0 || tracker.admissions.size > 0) return;
    await removeTracker(botId, tracker);
    activatePendingTracker(botId);
  }

  async function submitUserTurn(input: {
    readonly bot: BotSummary;
    readonly turnId: string;
    readonly operationId: string;
    readonly startedAt: number;
    readonly content: string;
    readonly steered: boolean;
    readonly tainted: boolean;
    readonly taintSource: string | undefined;
    readonly steerSummary: string;
    readonly retryItem?: BotConversationItem | undefined;
  }): Promise<void> {
    const botId = input.bot.id;
    try {
      await options.engine.ensureBotSession(botId, buildBrainConfig(input.bot));
      const tracker = await ensureTracker(botId, input.turnId, input.startedAt);
      if (input.steered) {
        publishActivity(botId, tracker, {
          kind: "turn_steered",
          id: `steer_${randomUUID().slice(0, 12)}`,
          summary: `Steered active turn with: ${truncatePreview(input.steerSummary, 80)}`,
          createdAt: input.startedAt,
        });
      }
      await submitTracked(input.turnId, tracker, {
        botId,
        operationId: input.operationId,
        content: input.content,
        whenBusy: "steer",
        metadata: {
          turnId: input.turnId,
          steered: input.steered,
          tainted: input.tainted,
          ...(input.taintSource !== undefined && { taintSource: input.taintSource }),
        },
      });
    } catch (error: unknown) {
      await discardUnsubmittedTracker(botId, input.turnId);
      failTurn({
        botId,
        turnId: input.turnId,
        ...thrownFailure(error),
        retryItem: input.retryItem,
      });
    }
  }

  /**
   * Retry from a turn `Error` card: run a new turn that sends the same user message again
   * (no duplicate bubble in the conversation). Never runs on its own; only the owner's Retry calls it.
   */
  async function retryTurnFromCard(card: BotDecisionCardView): Promise<void> {
    if (card.kind !== "error" || !card.payload.retryItemId) return;
    await reconciled;
    const bot = options.store.getBot(card.botId);
    if (!bot || bot.status !== "active") return;
    if (recoveryBlocked.has(bot.id)) return;
    await waitForStop(bot.id);
    const item = retryUserItem(card);
    if (!item) return;
    const operationId = `${RETRY_OPERATION_PREFIX}${card.id}`;
    if (options.store.getTurnByOperationId(operationId)) return;
    const timestamp = clock();
    const turnId = `turn_${randomUUID().slice(0, 12)}`;
    const processed = options.preprocessUserMessage?.({ bot, text: item.text, turnId });
    const runningTracker = activeTurns.get(card.botId);
    options.store.insertTurn({
      id: turnId,
      botId: card.botId,
      operationId,
      kind: "user",
      tainted: processed?.tainted === true,
      startedAt: timestamp,
    });
    startTurnMeta({
      botId: card.botId,
      turnId,
      kind: "user",
      modelSlot: "brain",
      startedAt: timestamp,
    });
    await submitUserTurn({
      bot,
      turnId,
      operationId,
      startedAt: timestamp,
      content: processed?.content ?? item.text,
      steered: runningTracker !== undefined,
      tainted: processed?.tainted === true,
      taintSource: processed?.taintSource,
      steerSummary: item.text,
      retryItem: item,
    });
  }

  /**
   * Retry runs a new turn, so it is refused like a send while the Bot model is not `Ready`
   * (ADR-0057): the card stays open and no turn is created.
   */
  async function requireReadyModelForRetry(input: {
    readonly botId: string;
    readonly cardId: string;
  }): Promise<void> {
    const card = orchestrator.listDecisionCards(input.botId).find((c) => c.id === input.cardId);
    if (card?.kind !== "error" || !isTurnErrorCard(card) || card.status !== "pending") return;
    if (card.payload.retryItemId === undefined) return;
    const bot = options.store.getBot(input.botId);
    if (bot) await requireReadyModel(bot);
  }

  async function sendMessage(input: SendBotMessageRequest): Promise<SendBotMessageResponse> {
    await reconciled;
    const bot = options.store.getBot(input.botId);
    if (!bot) {
      throw new BotServiceError("bot_not_found", `Bot "${input.botId}" not found.`);
    }
    if (bot.status === "paused" || bot.status === "quota_exhausted") {
      throw new BotServiceError("bot_paused", `Bot "${bot.name}" is paused.`);
    }

    // Idempotent replay on operationId.
    const existingTurn = options.store.getTurnByOperationId(input.operationId);
    if (existingTurn) {
      const existingItem = options.store.findItemByTurnAndKind(
        input.botId,
        existingTurn.id,
        "user_message",
      );
      if (existingItem) {
        return {
          bot,
          turnId: existingTurn.id,
          userItem: existingItem,
          steered: existingItem.kind === "user_message" && existingItem.steered === true,
        };
      }
    }

    await requireReadyModel(bot);

    const timestamp = clock();
    await waitForStop(input.botId);
    const candidate = activeTurns.get(input.botId);
    const runningTracker = candidate?.finished ? undefined : candidate;
    const steered = runningTracker !== undefined;
    const turnId = `turn_${randomUUID().slice(0, 12)}`;

    let submissionContent = input.text;
    let displayText = input.text;
    let isTainted = false;
    let taintSource: string | undefined;

    if (input.untrustedSource) {
      const wrapped = wrapUntrustedContent(input.text, { source: input.untrustedSource });
      submissionContent = wrapped.wrapped;
      isTainted = true;
      taintSource = wrapped.source;
    } else if (options.preprocessUserMessage) {
      const processed = options.preprocessUserMessage({
        bot,
        text: input.text,
        turnId,
      });
      if (processed) {
        submissionContent = processed.content;
        if (processed.displayText !== undefined) {
          displayText = processed.displayText;
        }
        isTainted = processed.tainted === true;
        taintSource = processed.taintSource;
      }
    }

    const { userItem, updatedBot } = options.store.sqlite.transaction((tx) => {
      options.store.insertTurn(
        {
          id: turnId,
          botId: input.botId,
          operationId: input.operationId,
          kind: "user",
          tainted: isTainted,
          startedAt: timestamp,
        },
        tx,
      );
      if (steered && runningTracker) {
        options.store.incrementTurnSteering(runningTracker.turnId, tx);
        if (isTainted) {
          options.store.markTurnTainted(runningTracker.turnId, tx);
        }
      }
      const appended = options.store.appendItem(
        input.botId,
        {
          kind: "user_message",
          id: `item_${randomUUID().slice(0, 12)}`,
          turnId,
          text: displayText,
          ...(steered && { steered: true }),
          createdAt: timestamp,
        },
        {
          preview: truncatePreview(displayText),
          markRead: true,
          activityAt: timestamp,
        },
        tx,
      );
      return { userItem: appended.item, updatedBot: appended.bot };
    });

    startTurnMeta({
      botId: input.botId,
      turnId,
      kind: "user",
      modelSlot: "brain",
      startedAt: timestamp,
    });
    emit({
      kind: "conversation_item",
      revision: nextRev(),
      botId: input.botId,
      item: userItem,
    });
    emit({
      kind: "bots_updated",
      revision: nextRev(),
      bots: listBots(),
    });

    await submitUserTurn({
      bot: updatedBot,
      turnId,
      operationId: input.operationId,
      startedAt: timestamp,
      content: submissionContent,
      steered,
      tainted: isTainted,
      taintSource,
      steerSummary: input.text,
    });

    return {
      bot: updatedBot,
      turnId,
      userItem,
      steered,
    };
  }

  function markRead(botId: string, readSeq: number): BotSummary | undefined {
    const updated = options.store.markRead(botId, readSeq);
    if (!updated) return undefined;
    emit({
      kind: "bots_updated",
      revision: nextRev(),
      bots: listBots(),
    });
    return updated;
  }

  function updateBot(input: UpdateBotRequest): BotSummary | undefined {
    const timestamp = clock();
    let updated: BotSummary | undefined;
    if (input.action === "pause") {
      updated = options.store.setStatus(input.botId, "paused", timestamp);
    } else if (input.action === "resume") {
      updated = options.store.setStatus(input.botId, "active", timestamp);
    } else if (input.action === "rename") {
      if (!input.name) {
        throw new BotServiceError("invalid_request", "Rename requires a non-empty name.");
      }
      updated = options.store.renameBot(input.botId, input.name, timestamp);
    }
    if (!updated) return undefined;
    emit({
      kind: "bots_updated",
      revision: nextRev(),
      bots: listBots(),
    });
    return updated;
  }

  function getDocument(botId: string, kind: BotDocumentKind): BotDocument | undefined {
    const bot = options.store.getBot(botId);
    if (!bot) return undefined;
    const docs = buildDocuments(bot);
    return docs.find((doc) => doc.kind === kind);
  }

  async function saveDocument(
    botId: string,
    kind: BotDocumentKind,
    content: string,
  ): Promise<SaveBotDocumentResponse | undefined> {
    const existing = options.store.getBot(botId);
    if (!existing) return undefined;
    const timestamp = clock();
    options.files.writeDocument(botId, kind, content);
    const noteCount = kind === "memory" ? countMemoryNotes(content) : undefined;
    const updated = options.store.recordDocumentSaved(botId, kind, "user", timestamp, noteCount);
    if (!updated) return undefined;

    await options.engine.ensureBotSession(botId, buildBrainConfig(updated)).catch(() => {
      // Best-effort prompt refresh; sendMessage validates and ensures the session before running turns.
    });

    const documents = buildDocuments(updated);
    const doc = documents.find((item) => item.kind === kind);
    if (!doc) return undefined;

    emit({
      kind: "documents_updated",
      revision: nextRev(),
      botId,
      documents,
      bot: updated,
    });
    emit({
      kind: "bots_updated",
      revision: nextRev(),
      bots: listBots(),
    });

    return { document: doc, bot: updated };
  }

  async function handleMemoryUpdated(
    botId: string,
    receipt: Extract<BotActivityEntry, { kind: "memory_receipt" }>,
  ): Promise<void> {
    const tracker = activeTurns.get(botId);
    if (tracker) {
      publishActivity(botId, tracker, receipt);
    }
    const bot = options.store.getBot(botId);
    if (!bot) return;

    // Refresh brain prompt sections so subsequent turns immediately see updated MEMORY.md.
    await options.engine.configureBotSession(botId, buildBrainConfig(bot)).catch(() => {
      // Session may not be initialized if called during recovery; ensureBotSession refreshes next turn.
    });

    emit({
      kind: "documents_updated",
      revision: nextRev(),
      botId,
      documents: buildDocuments(bot),
      bot,
    });
  }

  async function recordActivityEntry(botId: string, entry: BotActivityEntry): Promise<void> {
    const tracker = activeTurns.get(botId);
    if (tracker) {
      publishActivity(botId, tracker, entry);
    }
    await refreshBotPrompt(botId);
  }

  function markTurnTainted(botId: string): void {
    const tracker = activeTurns.get(botId);
    if (tracker) {
      options.store.markTurnTainted(tracker.turnId);
      return;
    }
    const running = options.store.getRunningTurn(botId);
    if (running) {
      options.store.markTurnTainted(running.id);
    }
  }

  function getActiveTurnId(botId: string): string | undefined {
    return activeTurns.get(botId)?.turnId ?? options.store.getRunningTurn(botId)?.id;
  }

  function isBotBusy(botId: string): boolean {
    return activeTurns.has(botId) || options.store.getRunningTurn(botId) !== undefined;
  }

  function getCompactionMirror(botId: string): CompactionMirrorRecord | undefined {
    return options.store.compactionMirror.getLatest(botId);
  }

  async function executeSystemTurn(
    input: ExecuteSystemTurnRequest,
  ): Promise<ExecuteSystemTurnResponse> {
    await reconciled;
    const bot = options.store.getBot(input.botId);
    if (!bot) return { executed: false, reason: "bot_not_found" };
    if (bot.status !== "active") return { executed: false, reason: "bot_paused" };
    if (recoveryBlocked.has(bot.id)) return { executed: false, reason: "bot_recovery_unavailable" };
    await waitForStop(input.botId);

    const existing = options.store.getTurnByOperationId(input.operationId);
    if (existing) {
      const existingReply = options.store.findItemByTurnAndKind(
        input.botId,
        existing.id,
        "assistant_message",
      );
      return {
        executed: true,
        turnId: existing.id,
        ...(existingReply?.kind === "assistant_message" && {
          outputText: botReplyText(existingReply.parts),
        }),
      };
    }

    const timestamp = clock();
    const turnId = `turn_${randomUUID().slice(0, 12)}`;
    const isTainted = input.tainted === true;

    options.store.insertTurn({
      id: turnId,
      botId: input.botId,
      operationId: input.operationId,
      kind: "system",
      tainted: isTainted,
      startedAt: timestamp,
    });
    startTurnMeta({
      botId: input.botId,
      turnId,
      kind: "system",
      modelSlot: input.modelSlot ?? "brain",
      startedAt: timestamp,
    });

    const baseConfig = buildBrainConfig(bot);
    const routineConfig: BrainBotConfig = {
      ...baseConfig,
      ...(input.modelSlot !== undefined && { modelSlot: input.modelSlot }),
      ...(input.promptSectionsOverride !== undefined && {
        sections: input.promptSectionsOverride,
      }),
    };
    let handle: BrainSubmissionHandle;
    try {
      if (options.prepareModelForTurn) {
        await options.prepareModelForTurn({
          botId: input.botId,
          modelSlot: input.modelSlot ?? "brain",
        });
      }
      await options.engine.ensureBotSession(input.botId, routineConfig);
      const tracker = await ensureTracker(
        input.botId,
        turnId,
        timestamp,
        true,
        input.activitySummary
          ? {
              kind: "tool_activity",
              id: `sys_${randomUUID().slice(0, 12)}`,
              toolName: "routine",
              summary: input.activitySummary,
              createdAt: timestamp,
            }
          : undefined,
      );
      handle = await submitTracked(turnId, tracker, {
        botId: input.botId,
        operationId: input.operationId,
        content: input.promptText,
        whenBusy: "followUp",
        metadata: {
          turnId,
          source: "routine",
          tainted: isTainted,
          ...(input.taintSource !== undefined && { taintSource: input.taintSource }),
        },
      });
    } catch (error: unknown) {
      await discardUnsubmittedTracker(input.botId, turnId);
      failTurn({ botId: input.botId, turnId, ...thrownFailure(error) });
      throw error;
    }

    const outcome = await handle.wait();
    await waitForTurnIdle(input.botId);

    // Restore normal interactive Bot brain configuration after narrow routine turn completes.
    const latestBot = options.store.getBot(input.botId);
    if (latestBot && !closed) {
      await options.engine
        .configureBotSession(input.botId, buildBrainConfig(latestBot))
        .catch(() => {
          // Best-effort restore; next interactive turn calls ensureBotSession anyway.
        });
    }

    if (outcome.status === "done") {
      return {
        executed: true,
        turnId,
        outputText: outcome.answerText,
      };
    }
    return {
      executed: false,
      turnId,
      reason: outcome.reason,
    };
  }

  async function refreshBotPrompt(botId: string): Promise<void> {
    const bot = options.store.getBot(botId);
    if (!bot) return;
    await options.engine.configureBotSession(botId, buildBrainConfig(bot)).catch(() => {
      // Session may not be initialized yet; ensureBotSession refreshes on next turn.
    });
  }

  async function deleteBot(botId: string): Promise<boolean> {
    const existing = options.store.getBot(botId);
    if (!existing) return false;

    await withdrawBotTrackers(botId);

    await options.engine.deleteBotSession(botId);
    options.store.deleteBot(botId);
    options.files.deleteBotFiles(botId);
    await options.onBotDeleted?.(botId);

    emit({
      kind: "bot_deleted",
      revision: nextRev(),
      botId,
    });
    emit({
      kind: "bots_updated",
      revision: nextRev(),
      bots: listBots(),
    });

    return true;
  }

  function subscribe(listener: (event: BotStreamEvent) => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  async function waitForTurnIdle(botId?: string): Promise<void> {
    await reconciled;
    if (pendingSettlements.size > 0) {
      await Promise.allSettled(pendingSettlements);
    }
    await options.engine.waitForIdle(botId).catch(() => undefined);
    if (pendingSettlements.size > 0) {
      await Promise.allSettled(pendingSettlements);
    }
  }

  async function unsubscribeBot(botId: string): Promise<void> {
    const subscription = subscriptions.get(botId);
    subscriptions.delete(botId);
    await subscription?.then((unsubscribe) => unsubscribe()).catch(() => undefined);
  }

  async function withdrawBotTrackers(botId: string): Promise<void> {
    const trackers = turnTrackers.get(botId);
    if (!trackers) return;
    turnTrackers.delete(botId);
    activeTurns.delete(botId);
    await unsubscribeBot(botId);
    await Promise.allSettled(
      [...trackers].map(async (tracker) => {
        await removeTracker(botId, tracker);
        await Promise.allSettled(
          [...tracker.handles.keys()].map(async (handle) => handle.abort({ queuedOnly: true })),
        );
      }),
    );
  }

  async function close(): Promise<void> {
    closed = true;
    await Promise.allSettled([...turnTrackers.keys()].map(withdrawBotTrackers));
    if (pendingSettlements.size > 0) {
      // A generation already in flight cannot be withdrawn and settles only once the engine closes.
      // Its turn stays `running` and is reconciled to `interrupted` on the next start (ADR-0057).
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.allSettled(pendingSettlements),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, CLOSE_SETTLEMENT_GRACE_MS);
        }),
      ]);
      clearTimeout(timer);
    }
    listeners.clear();
  }

  function listActiveRunningTasks(botId: string): BotTask[] {
    return taskStore.listTasks(botId).filter((task) => task.status === "in_progress");
  }

  async function interruptActiveTasksForMigration(botId: string): Promise<{
    readonly interruptedTaskIds: readonly string[];
    readonly preservedPendingAcceptanceCount: number;
  }> {
    await withdrawBotTrackers(botId);

    const now = clock();
    const tasks = taskStore.listTasks(botId);
    const interruptedTaskIds: string[] = [];
    let preservedPendingAcceptanceCount = 0;

    for (const task of tasks) {
      if (task.status === "needs_you") {
        preservedPendingAcceptanceCount += 1;
        continue;
      }
      if (task.status !== "in_progress") continue;
      for (const run of taskStore.listRunsForTask(task.id)) {
        if (run.status === "running" || run.status === "blocked") {
          taskStore.updateRun(run.id, {
            status: "canceled",
            finishedAt: now,
            exitSummary: "Interrupted for Bot migration",
          });
        }
      }
      taskStore.updateTask(task.id, {
        status: "canceled",
        activeTerminal: null,
        completedAt: now,
        updatedAt: now,
      });
      interruptedTaskIds.push(task.id);
    }

    emit({
      kind: "bots_updated",
      revision: nextRev(),
      bots: listBots(),
    });
    return { interruptedTaskIds, preservedPendingAcceptanceCount };
  }

  function exportBotCoreData(botId: string): BotCoreMigrationData | undefined {
    const detail = getBot(botId);
    if (!detail) return undefined;
    const soul = options.files.readDocument(botId, "soul") ?? "";
    const memory = options.files.readDocument(botId, "memory") ?? "";
    return {
      bot: detail.bot,
      nextTaskNumber: options.store.getNextTaskNumber(botId),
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
      options.store.appendItem(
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
      const imported = options.store.getBot(botId, ex);
      if (!imported) throw new Error(`Imported bot "${botId}" could not be reloaded.`);
      return imported;
    };

    return input.tx ? runInsert(input.tx) : options.store.sqlite.transaction(runInsert);
  }

  async function finalizeImportedBot(botId: string): Promise<void> {
    const bot = options.store.getBot(botId);
    if (!bot) return;
    await options.engine.ensureBotSession(botId, buildBrainConfig(bot)).catch(() => {
      // Destination environment may not have the configured CLI/model ready yet; sendMessage validates before running turns.
    });
    emit({
      kind: "bots_updated",
      revision: nextRev(),
      bots: listBots(),
    });
  }

  return {
    environmentId: options.environmentId,
    environmentName: options.environmentName,
    decisionRegistry,
    decisionStore,
    taskStore,
    proofStore,
    ready: () => reconciled,
    getRevision: () => revision,
    listBots,
    getBot,
    publishModelReadiness,
    createBot,
    sendMessage,
    stopTurn,
    markRead,
    updateBot,
    getDocument,
    saveDocument,
    deleteBot,
    handleMemoryUpdated,
    recordActivityEntry,
    markTurnTainted,
    getActiveTurnId,
    executeSystemTurn,
    isBotBusy,
    getCompactionMirror,
    refreshBotPrompt,
    listTasks: (botId) => orchestrator.listTasks(botId),
    listDecisionCards: (botId) => orchestrator.listDecisionCards(botId),
    listDelegatedAnswers: (botId) => orchestrator.listDelegatedAnswers(botId),
    listDeliveryProofs: (botId, taskId) => orchestrator.listDeliveryProofs(botId, taskId),
    getDeliveryProof: (proofId) => orchestrator.getDeliveryProof(proofId),
    submitDeliveryProof: (input) => orchestrator.submitDeliveryProof(input),
    updateProofPreviewState: (botId, proofId, patch) =>
      orchestrator.updateProofPreviewState(botId, proofId, patch),
    listInboxEntries: () => orchestrator.listInboxEntries(),
    createTask: (input) => orchestrator.createTask(input),
    updateTask: (input) => orchestrator.updateTask(input),
    startRunForTask: (taskId, options) => orchestrator.startRunForTask(taskId, options),
    openDecisionCard: (input) => orchestrator.openDecisionCard(input),
    answerDecisionCard: async (input, actorLabel = "This computer") => {
      if ("decision" in input.answer && input.answer.decision === "retry") {
        await requireReadyModelForRetry(input);
      }
      const result = await orchestrator.answerDecisionCard(input, actorLabel);
      if (
        result.ok &&
        result.card.kind === "error" &&
        isTurnErrorCard(result.card) &&
        result.card.answer?.decision === "retry"
      ) {
        await retryTurnFromCard(result.card);
      }
      return result;
    },
    expireDecisionCard: (botId, cardId, reason) =>
      orchestrator.expireDecisionCard(botId, cardId, reason),
    replyToDecisionCard: (input) => orchestrator.replyToDecisionCard(input),
    correctDelegatedAnswer: (input) => orchestrator.correctDelegatedAnswer(input),
    updatePolicy: (input) => orchestrator.updatePolicy(input),
    handleRunInterruption: (input) => orchestrator.handleRunInterruption(input),
    handleRunFailure: (input) => orchestrator.handleRunFailure(input),
    handleRunSucceeded: (runId) => orchestrator.handleRunSucceeded(runId),
    checkActiveRunDurations: () => orchestrator.checkActiveRunDurations(),
    subscribe,
    listActiveRunningTasks,
    interruptActiveTasksForMigration,
    exportBotCoreData,
    importBotCoreData,
    finalizeImportedBot,
    waitForTurnIdle,
    close,
  };
}
