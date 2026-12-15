import type { CompactionMirrorRecord } from "@sigo/bot-tooling";
import type { DecisionCardStore, DecisionKindRegistry } from "@sigo/decision-protocol";
import type { SqliteExecutor } from "@sigo/sqlite-store";

import type {
  AnswerDecisionCardRequest,
  AnswerDecisionCardResponse,
  BotActivityEntry,
  BotCoreMigrationData,
  BotDecisionCardView,
  BotDelegatedAnswer,
  BotDeliveryProof,
  BotDocument,
  BotDocumentKind,
  BotLivePreviewSpec,
  BotRuntimeTarget,
  BotStreamEvent,
  BotSummary,
  BotTask,
  BotTaskInboxEntry,
  CorrectDelegatedAnswerRequest,
  CorrectDelegatedAnswerResponse,
  CreateBotRequest,
  CreateBotResponse,
  CreateBotTaskRequest,
  CreateBotTaskResponse,
  GetBotResponse,
  ReplyDecisionCardRequest,
  ReplyDecisionCardResponse,
  SaveBotDocumentResponse,
  SendBotMessageRequest,
  SendBotMessageResponse,
  StopBotTurnRequest,
  StopBotTurnResponse,
  SubmitDeliveryProofRequest,
  SubmitDeliveryProofResponse,
  UpdateBotPolicyRequest,
  UpdateBotRequest,
  UpdateBotTaskRequest,
  UpdateBotTaskResponse,
} from "../contract.ts";
import type { BotProofStore } from "../infrastructure/bot-proof-store.ts";
import type { BotRunRow, BotTaskStore } from "../infrastructure/bot-task-store.ts";
import type { BotUpgradeDrainResult } from "./bot-service-reconcile.ts";
import type { ExecuteSystemTurnRequest, ExecuteSystemTurnResponse } from "./bot-service-types.ts";
import type {
  OpenDecisionCardInput,
  RunFailureEvent,
  RunInterruptionEvent,
} from "./bot-task-orchestrator.ts";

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
  replyToDecisionCard(
    input: ReplyDecisionCardRequest,
    actorLabel?: string,
  ): Promise<ReplyDecisionCardResponse>;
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
  /** Give active turns a bounded drain window before planned upgrade shutdown, interrupting overdue work on deadline. */
  drainForUpgrade(timeoutMs: number): Promise<BotUpgradeDrainResult>;
  close(): Promise<void>;
}
