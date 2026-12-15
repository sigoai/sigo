import type { DecisionCardStore } from "@sigo/decision-protocol";

import type {
  AnswerDecisionCardRequest,
  AnswerDecisionCardResponse,
  BotDecisionAnswer,
  BotDecisionCardView,
  BotDecisionKind,
  BotDelegatedAnswer,
  BotDeliveryProof,
  BotLivePreviewSpec,
  BotStreamEvent,
  BotSummary,
  BotTask,
  BotTaskInboxEntry,
  CorrectDelegatedAnswerRequest,
  CorrectDelegatedAnswerResponse,
  CreateBotTaskRequest,
  CreateBotTaskResponse,
  DeliveryDecisionPayload,
  ErrorDecisionPayload,
  GuardrailDecisionPayload,
  QuestionDecisionPayload,
  SettingDecisionPayload,
  ReplyDecisionCardRequest,
  ReplyDecisionCardResponse,
  SubmitDeliveryProofRequest,
  SubmitDeliveryProofResponse,
  UpdateBotPolicyRequest,
  UpdateBotTaskRequest,
  UpdateBotTaskResponse,
} from "../contract.ts";
import type { BotProofStore } from "../infrastructure/bot-proof-store.ts";
import type { BotStore } from "../infrastructure/bot-store.ts";
import type { BotRunRow, BotTaskStore } from "../infrastructure/bot-task-store.ts";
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
  /**
   * What the agent asks as its adapter reports it, read from its conversation (decision 0141): its own options and
   * the keys that pick them. Absent (an agent Sigo cannot read), options are read from `promptText`.
   */
  readonly asked?: RunAsked | undefined;
}

/** A Run's prompt as its agent's adapter reports it: the question card's shape, keys on every option. */
export type RunAsked = Pick<
  QuestionDecisionPayload,
  "header" | "options" | "questions" | "start" | "next" | "submit"
>;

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
  recoverPendingDecisions(): void;
}
