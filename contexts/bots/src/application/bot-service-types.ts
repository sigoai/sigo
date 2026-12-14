import type { BrainEnginePort, BrainModelRef, BrainPromptSection } from "@sigo/bot-tooling";
import type { DecisionKindRegistry } from "@sigo/decision-protocol";

import type {
  BotDecisionAnswer,
  BotDecisionCardView,
  BotModelReadiness,
  BotSummary,
} from "../contract.ts";
import type { BotFileStore } from "../infrastructure/bot-file-store.ts";
import type { BotStore } from "../infrastructure/bot-store.ts";
import type { BotRunPort } from "./bot-run-port.ts";
import type {
  BotTurnFailureDescription,
  BotTurnFailureInput,
  BotTurnSettledRecord,
  BotTurnStartedRecord,
} from "./bot-turn-failure.ts";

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
