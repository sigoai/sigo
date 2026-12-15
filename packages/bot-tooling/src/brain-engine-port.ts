import type { BotToolResult } from "./tool-pack.ts";

/** Pi-free provider/model reference. */
export interface BrainModelRef {
  readonly provider: string;
  readonly modelId: string;
  /** A coding plan's thinking level; absent runs the coding agent's own setting. */
  readonly effort?: string | undefined;
}

/** Named static or dynamic prompt section rendered into the Bot brain's system prompt. */
export interface BrainPromptSection {
  readonly key: string;
  readonly content: string;
}

/** Verbatim-verified constraint persisted into `bots.sqlite` during compaction. */
export interface ConstraintLedgerEntry {
  readonly id: string;
  readonly text: string;
  /** Exact verbatim substring verified against compacted source messages. */
  readonly sourceQuote: string;
  readonly recordedAt: number;
  readonly verified: true;
}

/** Domain-side compaction snapshot mirrored from the brain engine into `bots.sqlite`. */
export interface CompactionMirrorRecord {
  readonly botId: string;
  readonly compactionEpoch: number;
  readonly summary: string;
  readonly constraints: readonly ConstraintLedgerEntry[];
  readonly compactedThroughSeq?: number;
  readonly updatedAt: number;
}

/** Normalized BotConversation message persisted in `bots.sqlite` for lossless engine rebuilds. */
export interface BotNormalizedMessage {
  readonly seq: number;
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly createdAt: number;
}

/** Complete authoritative domain seed used to rebuild a Bot session if `pi-engine.sqlite` is deleted. */
export interface BotRecoverySeed {
  readonly botId: string;
  readonly soul?: string;
  readonly memory?: string;
  readonly compactionMirror?: CompactionMirrorRecord;
  readonly recentMessages: readonly BotNormalizedMessage[];
}

/** Idempotency receipt persisted in `bots.sqlite` keyed by `(botId, piToolCallId)`. */
export interface ToolIdempotencyRecord {
  readonly botId: string;
  readonly piToolCallId: string;
  readonly toolName: string;
  readonly status: "committed" | "parked" | "in_flight" | "uncertain";
  readonly result?: BotToolResult;
  readonly taskId?: string;
  readonly signalKey?: string;
  readonly updatedAt: number;
}

/** Port for `(botId, piToolCallId)` tool execution idempotency backed by `bots.sqlite`. */
export interface ToolIdempotencyPort {
  get(botId: string, piToolCallId: string): ToolIdempotencyRecord | undefined;
  recordInFlight?(record: ToolIdempotencyRecord): void;
  markInFlightUncertain?(botId: string, updatedAt: number): readonly ToolIdempotencyRecord[];
  recordCommitted(record: ToolIdempotencyRecord): void;
  recordParked(record: ToolIdempotencyRecord): void;
}

/** Port mirroring compaction summaries and verified `ConstraintLedger` entries into `bots.sqlite`. */
export interface CompactionMirrorPort {
  getLatest(botId: string): CompactionMirrorRecord | undefined;
  save(record: CompactionMirrorRecord): void;
}

/** Port loading authoritative domain truth (`SOUL.md`, `MEMORY.md`, mirror, recent messages) for rebuilds. */
export interface BotRecoverySeedPort {
  loadSeed(botId: string): BotRecoverySeed | undefined;
}

/** Configuration applied when ensuring or updating a Bot's brain session. */
export interface BrainBotConfig {
  readonly model: BrainModelRef;
  /** Optional model slot hint (`"brain"` or `"routineCheap"`) forwarded to dynamic slot resolvers. */
  readonly modelSlot?: "brain" | "routineCheap" | undefined;
  readonly instructions?: string;
  readonly sections?: readonly BrainPromptSection[];
  readonly toolPackNames?: readonly string[];
  readonly enableToolSearch?: boolean;
  readonly maxTurns?: number;
}

/** Idempotent event submission into a Bot's brain session. */
export interface BrainSubmissionRequest {
  readonly botId: string;
  /** Deterministic idempotency key (prevents duplicate turns across retries or crashes). */
  readonly operationId: string;
  readonly content: string;
  readonly whenBusy?: "steer" | "followUp" | "reject";
  readonly metadata?: Record<string, unknown>;
}

/** Terminal outcome of a submitted Bot brain turn. */
export type BrainSubmissionOutcome =
  | { readonly status: "done"; readonly answerText: string; readonly answerId?: string }
  | {
      readonly status: "unanswered";
      readonly reason: string;
      readonly detail?: string;
      /** Last reply text recovered from the generation's durable abort record. */
      readonly partialText?: string;
    };

/** Handle returned when an event is durably admitted into the brain engine. */
export interface BrainSubmissionHandle {
  readonly submissionId: string;
  readonly operationId: string;
  wait(): Promise<BrainSubmissionOutcome>;
  /** Cancel the owning generation, or only withdraw the input if it is still queued. */
  abort(options?: { readonly queuedOnly?: boolean }): Promise<string>;
}

/** Signal delivery payload waking a parked Bot tool task. */
export interface BrainSignalRequest {
  readonly taskId: string;
  readonly signalKey: string;
  readonly payload: Record<string, unknown>;
}

/** Result of delivering a wake signal to a parked tool task. */
export type BrainSignalResult = "delivered" | "duplicate" | "invalid" | "closed" | "not_found";

/** Engine wake state used to schedule Host daemon timers or CloudEnvironmentDO alarms. */
export interface BrainWakeState {
  readonly active: boolean;
  readonly nextWakeAt?: number;
}

/** Live metadata for one parked tool awaiting an external signal or timeout. */
export interface BrainParkedToolInfo {
  readonly botId: string;
  readonly taskId: string;
  readonly callId: string;
  readonly toolName: string;
  readonly signalKey: string;
  readonly until?: number;
}

/** Diagnostic snapshot of a Bot's execution state inside the brain engine. */
export interface BrainBotInspection {
  readonly botId: string;
  readonly activeTasks: number;
  readonly parkedTools: readonly BrainParkedToolInfo[];
  readonly compactionEpoch: number;
}

/** Live streaming update emitted while a Bot brain turn is running. */
export type BrainStreamEvent = {
  /** The first placed input owns the current run, including subsequent steers. */
  readonly ownerSubmissionId?: string;
} & (
  | {
      readonly kind: "partial";
      readonly botId: string;
      readonly partId: string;
      readonly attempt: number;
      readonly text: string;
    }
  | { readonly kind: "thinking"; readonly botId: string }
  | {
      readonly kind: "tool";
      readonly botId: string;
      readonly callId: string;
      readonly name: string;
      readonly status: "pending" | "running" | "sleeping" | "waiting" | "done";
    }
  | {
      readonly kind: "generation_inputs";
      readonly botId: string;
      readonly ownerSubmissionId: string;
      readonly submissionIds: readonly string[];
    }
);

/**
 * Pi-free brain engine port (ADR-0031).
 * Bounded contexts depend exclusively on this interface; `@sigo/pi-brain-adapter` is its sole implementation.
 */
export interface BrainEnginePort {
  ensureBotSession(
    botId: string,
    config: BrainBotConfig,
  ): Promise<{ readonly rebuiltFromSeed: boolean }>;
  configureBotSession(botId: string, config: BrainBotConfig): Promise<void>;
  deleteBotSession(botId: string): Promise<void>;
  /**
   * Mark unfinished work for cancellation without resuming engine scheduling.
   * After every interrupted Bot has been marked, wait for each Bot to become idle.
   */
  abortBotTurns?(botIds: readonly string[]): Promise<void>;
  /** Read the durable partial reply for the operation that owns the current generation. */
  readLiveReply?(botId: string, operationId: string): Promise<string | undefined>;
  submitEvent(request: BrainSubmissionRequest): Promise<BrainSubmissionHandle>;
  subscribeBotStream?(
    botId: string,
    listener: (event: BrainStreamEvent) => void,
  ): Promise<() => Promise<void>>;
  deliverSignal(request: BrainSignalRequest): Promise<BrainSignalResult>;
  compact(botId: string, instructions?: string): Promise<CompactionMirrorRecord | undefined>;
  getWakeState(): BrainWakeState;
  inspectBot(botId: string): Promise<BrainBotInspection>;
  resume(): void;
  waitForIdle(botId?: string): Promise<void>;
  close(): Promise<void>;
}
