import { randomBytes, randomUUID } from "node:crypto";

import {
  wrapUntrustedContent,
  type BrainBotConfig,
  type BrainEnginePort,
  type BrainModelRef,
  type BrainPromptSection,
  type BrainSubmissionHandle,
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
  interruptedTurnCardPayload,
  isBenignUnansweredReason,
  modelFailureCardPayload,
  type BotTurnFailureDescription,
  type BotTurnFailureInput,
  type BotTurnSettledRecord,
} from "./bot-turn-failure.ts";

export { BotModelNotReadyError, BotServiceError, type BotServiceErrorCode };

const CLOSE_SETTLEMENT_GRACE_MS = 1_000;
export type { BotTurnFailureDescription, BotTurnFailureInput, BotTurnSettledRecord };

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
  /** Optional extra system prompt sections contributed by sibling contexts via Companion (e.g., SkillCatalog). */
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
  /** Called once for every Bot turn that leaves `running` (structured turn log). */
  readonly onTurnSettled?: (record: BotTurnSettledRecord) => void;
  /** Model readiness of a Bot, computed by Companion from Model access (ADR-0057). */
  readonly modelReadiness?: (botId: string) => BotModelReadiness;
  /**
   * Run host runtime discovery again before a send is refused for a Bot model that is not
   * `Ready`, so an agent installed or signed in outside Sigo is noticed by that send (ADR-0057).
   */
  readonly refreshModelReadiness?: () => Promise<void>;
  /**
   * Transitional: let sends through for a Bot with `No model`, which the scripted responder still
   * answers in the production assembly (removed by SIGO-640, which refuses them like any other
   * readiness that is not `Ready`).
   */
  readonly sendWithoutModel?: boolean;
  readonly now?: () => number;
}

interface ActiveTurnTracker {
  readonly turnId: string;
  readonly startedAt: number;
  partialText: string;
  readonly activities: BotActivityEntry[];
  readonly handles: Set<BrainSubmissionHandle>;
  readonly settledAnswerIds: Set<string>;
  inFlightCount: number;
  unsubscribeStream: (() => Promise<void>) | undefined;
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

/**
 * Pure request shape accepted by `createDefaultBotResponder`, mirroring `FauxRecordedRequest`
 * without importing `@sigo/pi-brain-adapter` (preserving ADR-0031 package boundaries).
 */
export interface DefaultBotResponderRequest {
  readonly systemPrompt: string;
  readonly messages: readonly {
    readonly role: "user" | "assistant" | "toolResult" | "system";
    readonly text: string;
    readonly toolName?: string;
    readonly toolCallId?: string;
  }[];
  readonly toolNames: readonly string[];
}

export type DefaultBotResponderStep =
  | { readonly kind: "text"; readonly text: string }
  | {
      readonly kind: "tool_call";
      readonly id?: string;
      readonly name: string;
      readonly args: Record<string, unknown>;
      readonly text?: string;
    };

/**
 * Deterministic default responder for Stage 2 Companion runtime before real provider drivers (Stage 5).
 * Calls `bot_update_memory` when the user asks the Bot to remember something, and otherwise replies
 * concisely referencing the Bot's identity and the user's message(s) (including steered interjections).
 */
export function createDefaultBotResponder(): (
  request: DefaultBotResponderRequest,
) => DefaultBotResponderStep {
  return (request) => {
    const soulMatch = /<soul>[\s\S]*?^#\s+([^\n]+)/m.exec(request.systemPrompt);
    const botName = soulMatch?.[1]?.trim() || "Bot";

    const lastMsg = request.messages[request.messages.length - 1];
    if (lastMsg?.role === "toolResult" && lastMsg.toolName === "bot_update_memory") {
      if (
        lastMsg.text.toLowerCase().includes("declined") ||
        lastMsg.text.toLowerCase().includes("refused")
      ) {
        return {
          kind: "text",
          text: lastMsg.text,
        };
      }
      return {
        kind: "text",
        text: `Got it — I saved that to MEMORY.md and will apply it going forward.`,
      };
    }
    if (lastMsg?.role === "toolResult" && lastMsg.toolName === "save_skill") {
      return {
        kind: "text",
        text: lastMsg.text,
      };
    }
    if (lastMsg?.role === "toolResult" && lastMsg.toolName === "read_skill") {
      const priorUser = request.messages.toReversed().find((m) => m.role === "user");
      if (
        priorUser &&
        /save\s+skill\s+([a-z0-9-]+)\s*:\s*(.+)/i.test(priorUser.text) &&
        request.toolNames.includes("save_skill")
      ) {
        const match = /save\s+skill\s+([a-z0-9-]+)\s*:\s*(.+)/i.exec(priorUser.text);
        if (match?.[1] && match[2]) {
          const slug = match[1].toLowerCase();
          const body = match[2].trim();
          return {
            kind: "tool_call",
            id: `skill_save_${randomBytes(4).toString("hex")}`,
            name: "save_skill",
            args: {
              slug,
              name: slug,
              description: body.slice(0, 140),
              body: `# ${slug}\n\n${body}`,
            },
          };
        }
      }
      return {
        kind: "text",
        text: `${botName} loaded the requested skill and is ready to apply it.`,
      };
    }
    if (lastMsg?.role === "toolResult" && lastMsg.toolName === "bot_create_task") {
      return {
        kind: "text",
        text: `Got it — ${lastMsg.text}. I am working on it now and will surface any decisions here.`,
      };
    }

    // Collect trailing user messages since the last assistant/tool message (captures steered interjections too).
    const trailingUserTexts: string[] = [];
    for (let i = request.messages.length - 1; i >= 0; i -= 1) {
      const msg = request.messages[i];
      if (!msg) continue;
      if (msg.role === "user") trailingUserTexts.unshift(msg.text.trim());
      else break;
    }
    const combinedUser = trailingUserTexts.join(" / ").trim();
    const lastUser = trailingUserTexts[trailingUserTexts.length - 1] ?? "";

    const rememberMatch =
      /(?:^|\n)(?:please\s+)?(?:remember|save to memory|note in memory)[:\s-]+([^\n<]+)/i.exec(
        lastUser,
      );
    if (rememberMatch?.[1] && request.toolNames.includes("bot_update_memory")) {
      const entry = rememberMatch[1].trim();
      return {
        kind: "tool_call",
        id: `mem_call_${randomBytes(4).toString("hex")}`,
        name: "bot_update_memory",
        args: {
          entry,
          summary: `Saved to MEMORY.md: ${entry}`,
        },
      };
    }

    const readSkillMatch = /^read\s+skill\s+([a-z0-9-]+)\b/i.exec(lastUser);
    if (readSkillMatch?.[1] && request.toolNames.includes("read_skill")) {
      return {
        kind: "tool_call",
        id: `skill_read_${randomBytes(4).toString("hex")}`,
        name: "read_skill",
        args: { slug: readSkillMatch[1].toLowerCase() },
      };
    }

    const saveSkillMatch =
      /(?:^|\n|User request:\s*)save\s+skill\s+([a-z0-9-]+)\s*:\s*([^\n<]+)/i.exec(lastUser);
    if (saveSkillMatch?.[1] && saveSkillMatch[2] && request.toolNames.includes("save_skill")) {
      const slug = saveSkillMatch[1].toLowerCase();
      const body = saveSkillMatch[2].trim();
      return {
        kind: "tool_call",
        id: `skill_save_${randomBytes(4).toString("hex")}`,
        name: "save_skill",
        args: {
          slug,
          name: slug,
          description: body.slice(0, 140),
          body: `# ${slug}\n\n${body}`,
        },
      };
    }

    const slashSkillMatch = /^\[Invoked skill \/([a-z0-9-]+) \((.+)\)\]/i.exec(lastUser);
    if (slashSkillMatch?.[1] && slashSkillMatch[2]) {
      const slug = slashSkillMatch[1];
      const skillName = slashSkillMatch[2];
      const requestLine = /User request:\s*([^\n]+)/i.exec(lastUser)?.[1]?.trim();
      return {
        kind: "text",
        text: requestLine
          ? `${botName} applied /${slug} (${skillName}) to: "${requestLine}".`
          : `${botName} loaded /${slug} (${skillName}) and is ready to proceed.`,
      };
    }

    const taskMatch = /^(?:task|fix|implement|investigate|upgrade|work on):\s*(.+)$/i.exec(
      lastUser,
    );
    if (taskMatch?.[1] && request.toolNames.includes("bot_create_task")) {
      const title = taskMatch[1].trim().slice(0, 180);
      return {
        kind: "tool_call",
        id: `task_call_${randomBytes(4).toString("hex")}`,
        name: "bot_create_task",
        args: {
          title,
          acceptanceCriteria: [`Complete: ${title}`],
        },
      };
    }

    if (trailingUserTexts.length > 1) {
      return {
        kind: "text",
        text: `${botName} updated course with your follow-up: "${combinedUser}".`,
      };
    }

    return {
      kind: "text",
      text: `${botName} received: "${lastUser || "your message"}". Ready for the next step.`,
    };
  };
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
  const pendingSettlements = new Set<Promise<void>>();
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
      if (!bot || bot.status !== "active") return;
      await options.onBotCreated?.(bot);
      await options.engine.ensureBotSession(botId, buildBrainConfig(bot));
      const timestamp = clock();
      const turnId = `turn_${randomUUID().slice(0, 12)}`;
      turnMeta.set(turnId, { kind: "system", startedAt: timestamp });
      const tracker = await ensureTracker(botId, turnId, timestamp);
      const handle = await options.engine.submitEvent({
        botId,
        operationId,
        content: text,
        whenBusy: "steer",
        metadata: { turnId, steered: false },
      });
      trackSettlement(botId, turnId, tracker, handle);
    },
  });
  orchestrator.recoverPendingDecisions();

  /** Start time and kind of every turn this service started, for the turn log. */
  const turnMeta = new Map<
    string,
    { readonly kind: "user" | "system"; readonly startedAt: number }
  >();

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
        status,
        startedAt: meta?.startedAt ?? finishedAt,
        finishedAt,
        ...(failure !== undefined && { failure }),
      });
    } catch {
      // The turn log is best-effort; a failing sink must not break turn settlement.
    }
  }

  function emitTurnFinished(botId: string, turnId: string, status: BotTurnTerminalStatus): void {
    const bot = options.store.getBot(botId);
    if (!bot || closed) return;
    emit({ kind: "turn_finished", revision: nextRev(), botId, turnId, status, bot });
  }

  function finishTurnWithoutAnswer(
    botId: string,
    turnId: string,
    status: "aborted" | "unanswered",
    finishedAt: number,
  ): void {
    options.store.settleTurn(turnId, status, finishedAt);
    emitTurnFinished(botId, turnId, status);
    recordTurnSettled(botId, turnId, status, finishedAt);
  }

  function userItemOfTurn(botId: string, turnId: string) {
    const item = options.store.findItemByTurnAndKind(botId, turnId, "user_message");
    return item?.kind === "user_message" ? item : undefined;
  }

  /**
   * End a turn whose Bot model could not answer (ADR-0057): settle it `failed` and open an `Error`
   * card with the cause and Retry. The error never becomes an assistant message.
   */
  function failTurn(input: {
    readonly botId: string;
    readonly turnId: string;
    readonly startedAt: number;
    readonly failure: BotTurnFailureInput;
    /** Item Retry sends again when it differs from the turn's own user message (a retried turn). */
    readonly retryItem?: BotConversationItem | undefined;
  }): void {
    const finishedAt = clock();
    const description =
      options.describeTurnFailure?.(input.failure) ?? defaultTurnFailureDescription(input.failure);
    options.store.settleTurn(input.turnId, "failed", finishedAt);
    const meta = turnMeta.get(input.turnId);
    const userItem = input.retryItem ?? userItemOfTurn(input.botId, input.turnId);
    // A reached coding plan limit shows as `Limit reached` readiness with its reset time, not as a card.
    const opensCard = meta?.kind !== "system" && description.failureCode !== "limit_reached";
    if (opensCard && options.store.getBot(input.botId) && !closed) {
      orchestrator.openDecisionCard({
        botId: input.botId,
        kind: "error",
        intentKey: `turn_failed:${input.turnId}`,
        payload: modelFailureCardPayload({ turnId: input.turnId, description, userItem }),
      });
    }
    emitTurnFinished(input.botId, input.turnId, "failed");
    recordTurnSettled(input.botId, input.turnId, "failed", finishedAt, description);
  }

  /** A newer message went through, so open Error cards about earlier turns turn stale (decision 0119). */
  function supersedeStaleTurnCards(botId: string, answeredTurnId: string): void {
    for (const card of orchestrator.listDecisionCards(botId)) {
      if (card.status !== "pending" || !isTurnErrorCard(card)) continue;
      if (card.kind === "error" && card.payload.turnId === answeredTurnId) continue;
      orchestrator.expireDecisionCard(botId, card.id, "A newer message already went through");
    }
  }

  /**
   * Restart reconciliation (ADR-0057): a turn still `running` in `bots.sqlite` was cut off by a
   * Companion or computer restart. Mark it `interrupted`, open an `Error` card with Retry for user
   * turns, and abort the engine's leftover work so nothing reruns on its own.
   */
  function reconcileInterruptedTurns(): Promise<void> {
    const interruptedBots = new Set<string>();
    for (const turn of options.store.listRunningTurns()) {
      const finishedAt = clock();
      options.store.settleTurn(turn.id, "interrupted", finishedAt);
      interruptedBots.add(turn.botId);
      const bot = options.store.getBot(turn.botId);
      const userItem = userItemOfTurn(turn.botId, turn.id);
      if (bot && turn.kind === "user" && userItem) {
        orchestrator.openDecisionCard({
          botId: turn.botId,
          kind: "error",
          intentKey: `turn_interrupted:${turn.id}`,
          payload: interruptedTurnCardPayload({
            turnId: turn.id,
            botName: bot.name,
            computerName: options.environmentName || "this computer",
            userItem,
          }),
        });
      }
      turnMeta.set(turn.id, { kind: turn.kind, startedAt: turn.startedAt });
      recordTurnSettled(turn.botId, turn.id, "interrupted", finishedAt, {
        failureCode: "interrupted",
        summary: "Companion restarted while the turn was running.",
      });
    }
    const abortBotTurns = options.engine.abortBotTurns?.bind(options.engine);
    if (!abortBotTurns || interruptedBots.size === 0) return Promise.resolve();
    return Promise.allSettled([...interruptedBots].map((botId) => abortBotTurns(botId))).then(
      () => undefined,
    );
  }
  const reconciled = reconcileInterruptedTurns();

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
    const tracker = activeTurns.get(botId);
    if (!tracker) return null;
    return {
      turnId: tracker.turnId,
      startedAt: tracker.startedAt,
      partialText: tracker.partialText,
    };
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
    const readinessOf = options.modelReadiness;
    const canSend = (state: BotModelReadiness["state"]) =>
      state === "ready" || (state === "no_model" && options.sendWithoutModel === true);
    if (!readinessOf || canSend(readinessOf(bot.id).state)) return;
    await options.refreshModelReadiness?.().catch(() => undefined);
    const readiness = readinessOf(bot.id);
    if (canSend(readiness.state)) return;
    publishedReadiness.delete(bot.id);
    publishModelReadiness([bot.id]);
    throw new BotModelNotReadyError(bot.name, readiness);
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
    const runtimeLabel =
      runtime === "cloud" ? "cloud environment" : options.environmentName || "this computer";
    const openingText = buildOpeningAssistantMessage({
      name: input.name,
      preset: input.preset,
      responsibility,
    });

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
          text: `Just created · running on ${runtimeLabel}`,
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
          text: openingText,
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

  async function ensureTracker(
    botId: string,
    turnId: string,
    startedAt: number,
  ): Promise<ActiveTurnTracker> {
    const existing = activeTurns.get(botId);
    if (existing) return existing;

    const tracker: ActiveTurnTracker = {
      turnId,
      startedAt,
      partialText: "",
      activities: [],
      handles: new Set(),
      settledAnswerIds: new Set(),
      inFlightCount: 0,
      unsubscribeStream: undefined,
    };
    activeTurns.set(botId, tracker);

    if (options.engine.subscribeBotStream) {
      tracker.unsubscribeStream = await options.engine.subscribeBotStream(botId, (streamEvent) => {
        if (activeTurns.get(botId) !== tracker) return;
        if (streamEvent.kind === "partial") {
          tracker.partialText = streamEvent.text;
          emit({
            kind: "turn_delta",
            revision: nextRev(),
            botId,
            turnId: tracker.turnId,
            text: streamEvent.text,
          });
        }
      });
    }
    return tracker;
  }

  function trackSettlement(
    botId: string,
    turnId: string,
    tracker: ActiveTurnTracker,
    handle: BrainSubmissionHandle,
  ): void {
    tracker.handles.add(handle);
    tracker.inFlightCount += 1;

    const task = (async () => {
      try {
        const outcome = await handle.wait();
        const finishedAt = clock();
        if (closed || !options.store.getBot(botId)) return;

        if (outcome.status === "done") {
          const answerKey = outcome.answerId ?? `${turnId}:${outcome.answerText}`;
          const alreadyPersisted = tracker.settledAnswerIds.has(answerKey);
          tracker.settledAnswerIds.add(answerKey);

          if (!alreadyPersisted) {
            const elapsedMs = Math.max(0, finishedAt - tracker.startedAt);
            const activitiesToPersist = tracker.activities.splice(0, tracker.activities.length);
            const appendedItems: BotConversationItem[] = [];
            let latestBot = options.store.getBot(botId);

            options.store.sqlite.transaction((tx) => {
              if (activitiesToPersist.length > 0) {
                const activityResult = options.store.appendItem(
                  botId,
                  {
                    kind: "activity_summary",
                    id: `item_${randomUUID().slice(0, 12)}`,
                    turnId,
                    label: formatWorkedDuration(elapsedMs),
                    durationMs: elapsedMs,
                    entries: activitiesToPersist,
                    createdAt: finishedAt,
                  },
                  { activityAt: finishedAt },
                  tx,
                );
                appendedItems.push(activityResult.item);
                latestBot = activityResult.bot;
              }

              const replyText = outcome.answerText.trim();
              if (replyText.length > 0) {
                const assistantResult = options.store.appendItem(
                  botId,
                  {
                    kind: "assistant_message",
                    id: `item_${randomUUID().slice(0, 12)}`,
                    turnId,
                    text: replyText,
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

            for (const item of appendedItems) {
              emit({
                kind: "conversation_item",
                revision: nextRev(),
                botId,
                item,
              });
            }
            if (latestBot) {
              emit({
                kind: "turn_finished",
                revision: nextRev(),
                botId,
                turnId,
                status: "done",
                bot: latestBot,
              });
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
        } else if (outcome.reason === "aborted" || isBenignUnansweredReason(outcome.reason)) {
          const status = outcome.reason === "aborted" ? "aborted" : "unanswered";
          finishTurnWithoutAnswer(botId, turnId, status, finishedAt);
        } else {
          failTurn({
            botId,
            turnId,
            startedAt: tracker.startedAt,
            failure: { botId, turnId, reason: outcome.reason, detail: outcome.detail },
          });
        }
      } catch (error: unknown) {
        if (!closed && options.store.getBot(botId)) {
          failTurn({
            botId,
            turnId,
            startedAt: tracker.startedAt,
            failure: {
              botId,
              turnId,
              reason: "exception",
              detail: error instanceof Error ? error.message : String(error),
              error,
            },
          });
        }
      } finally {
        tracker.handles.delete(handle);
        tracker.inFlightCount -= 1;
        if (tracker.inFlightCount <= 0 && activeTurns.get(botId) === tracker) {
          activeTurns.delete(botId);
          const unsub = tracker.unsubscribeStream;
          tracker.unsubscribeStream = undefined;
          if (unsub) {
            await unsub().catch(() => undefined);
          }
        }
      }
    })();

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
    let submitted = false;
    try {
      await options.engine.ensureBotSession(botId, buildBrainConfig(input.bot));
      const tracker = await ensureTracker(botId, input.turnId, input.startedAt);
      if (input.steered) {
        tracker.activities.push({
          kind: "turn_steered",
          id: `steer_${randomUUID().slice(0, 12)}`,
          summary: `Steered active turn with: ${truncatePreview(input.steerSummary, 80)}`,
          createdAt: input.startedAt,
        });
      }
      const handle = await options.engine.submitEvent({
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
      submitted = true;
      trackSettlement(botId, input.turnId, tracker, handle);
    } catch (error: unknown) {
      if (submitted) throw error;
      const tracker = activeTurns.get(botId);
      if (tracker && tracker.inFlightCount <= 0 && tracker.turnId === input.turnId) {
        activeTurns.delete(botId);
        await tracker.unsubscribeStream?.().catch(() => undefined);
      }
      failTurn({
        botId,
        turnId: input.turnId,
        startedAt: input.startedAt,
        failure: {
          botId,
          turnId: input.turnId,
          reason: "exception",
          detail: error instanceof Error ? error.message : String(error),
          error,
        },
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
    const item = options.store
      .listItems(card.botId)
      .find((candidate) => candidate.id === card.payload.retryItemId);
    if (item?.kind !== "user_message") return;
    const operationId = `retry_${card.id}`;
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
    turnMeta.set(turnId, { kind: "user", startedAt: timestamp });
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
    const runningTracker = activeTurns.get(input.botId);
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

    turnMeta.set(turnId, { kind: "user", startedAt: timestamp });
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
      tracker.activities.push(receipt);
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
      tracker.activities.push(entry);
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
        ...(existingReply?.kind === "assistant_message" && { outputText: existingReply.text }),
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
    turnMeta.set(turnId, { kind: "system", startedAt: timestamp });

    const baseConfig = buildBrainConfig(bot);
    const routineConfig: BrainBotConfig = {
      ...baseConfig,
      ...(input.modelSlot !== undefined && { modelSlot: input.modelSlot }),
      ...(input.promptSectionsOverride !== undefined && {
        sections: input.promptSectionsOverride,
      }),
    };
    let tracker: ActiveTurnTracker;
    let handle: BrainSubmissionHandle;
    try {
      await options.engine.ensureBotSession(input.botId, routineConfig);
      tracker = await ensureTracker(input.botId, turnId, timestamp);
      if (input.activitySummary) {
        tracker.activities.push({
          kind: "tool_activity",
          id: `sys_${randomUUID().slice(0, 12)}`,
          toolName: "routine",
          summary: input.activitySummary,
          createdAt: timestamp,
        });
      }
      handle = await options.engine.submitEvent({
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
      failTurn({
        botId: input.botId,
        turnId,
        startedAt: timestamp,
        failure: {
          botId: input.botId,
          turnId,
          reason: "exception",
          detail: error instanceof Error ? error.message : String(error),
          error,
        },
      });
      throw error;
    }

    trackSettlement(input.botId, turnId, tracker, handle);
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

    const tracker = activeTurns.get(botId);
    if (tracker) {
      activeTurns.delete(botId);
      const unsub = tracker.unsubscribeStream;
      tracker.unsubscribeStream = undefined;
      if (unsub) {
        await unsub().catch(() => undefined);
      }
      for (const handle of tracker.handles) {
        await handle.abort().catch(() => undefined);
      }
    }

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
    if (pendingSettlements.size > 0) {
      await Promise.allSettled(pendingSettlements);
    }
    await options.engine.waitForIdle(botId).catch(() => undefined);
    if (pendingSettlements.size > 0) {
      await Promise.allSettled(pendingSettlements);
    }
  }

  async function close(): Promise<void> {
    closed = true;
    const handlesToAbort: BrainSubmissionHandle[] = [];
    for (const tracker of activeTurns.values()) {
      const unsub = tracker.unsubscribeStream;
      tracker.unsubscribeStream = undefined;
      if (unsub) {
        await unsub().catch(() => undefined);
      }
      for (const handle of tracker.handles) {
        handlesToAbort.push(handle);
      }
    }
    activeTurns.clear();
    await Promise.allSettled(handlesToAbort.map((handle) => handle.abort()));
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
    const tracker = activeTurns.get(botId);
    if (tracker) {
      activeTurns.delete(botId);
      const unsub = tracker.unsubscribeStream;
      tracker.unsubscribeStream = undefined;
      if (unsub) {
        await unsub().catch(() => undefined);
      }
      for (const handle of tracker.handles) {
        await handle.abort().catch(() => undefined);
      }
    }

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
    getRevision: () => revision,
    listBots,
    getBot,
    publishModelReadiness,
    createBot,
    sendMessage,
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
