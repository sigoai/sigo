import type { CompactionMirrorRecord } from "@sigo/bot-tooling";
import type { SealedWebhookDelivery } from "@sigo/cloud-environments/contract";
import type { SqliteExecutor } from "@sigo/sqlite-store";

import type {
  AutomationSettingCardPayload,
  BotRoutinesMigrationBundle,
  CheckConditionsRequest,
  CheckConditionsResponse,
  CreateRoutineRequest,
  CreateRoutineResponse,
  DeleteRoutineRequest,
  DeleteRoutineResponse,
  IngestSealedWebhookResponse,
  RepointWebhookTarget,
  RoutineModelSlot,
  RoutineOutputRecord,
  RoutineSummary,
  RunRoutineNowResponse,
  ToggleRoutineRequest,
  UpdateRoutineRequest,
  UpdateRoutineResponse,
} from "../contract.ts";
import type { ConditionReading } from "../domain/condition.ts";
import type {
  ActiveDecisionSummary,
  RecentUserMessageSummary,
  RoutineViewResult,
} from "../domain/routine-view.ts";
import type { RoutineStore } from "../infrastructure/routine-store.ts";

export type RoutineServiceErrorCode =
  | "routine_not_found"
  | "version_conflict"
  | "invalid_schedule"
  | "invalid_request"
  | "proposal_not_found";

/** Typed domain error surfaced by `RoutineService` for stable HTTP status mapping. */
export class RoutineServiceError extends Error {
  readonly code: RoutineServiceErrorCode;

  constructor(code: RoutineServiceErrorCode, message: string) {
    super(message);
    this.name = "RoutineServiceError";
    this.code = code;
  }
}

export interface RoutineContextSnapshot {
  readonly botActive: boolean;
  readonly botBusy: boolean;
  readonly soul?: string | undefined;
  readonly memory?: string | undefined;
  readonly compactionMirror?: CompactionMirrorRecord | undefined;
  readonly activeDecisions: readonly ActiveDecisionSummary[];
  readonly recentUserMessages: readonly RecentUserMessageSummary[];
  readonly skillCatalogPrompt?: string | undefined;
}

export interface RoutineTurnExecutionResult {
  readonly executed: boolean;
  readonly turnId?: string | undefined;
  readonly outputText?: string | undefined;
  readonly reason?: string | undefined;
}

/** Narrow port wired in `apps/host-daemon` connecting `@sigo/routines` to `@sigo/bots` and `@sigo/skills`. */
export interface RoutineExecutionPort {
  loadRoutineContext(botId: string): Promise<RoutineContextSnapshot> | RoutineContextSnapshot;
  executeRoutineTurn(input: {
    readonly botId: string;
    readonly routine: RoutineSummary;
    readonly view: RoutineViewResult;
    readonly operationId: string;
    readonly triggerSummary: string;
  }): Promise<RoutineTurnExecutionResult>;
  onNotifyRoutineHit?(input: {
    readonly botId: string;
    readonly routine: RoutineSummary;
    readonly triggerSummary: string;
    readonly outputText: string;
    readonly turnId?: string | undefined;
  }): Promise<void> | void;
  isBotNotificationsMuted?(botId: string): boolean;
}

/** Narrow port wired in `apps/host-daemon` for deterministic repository Condition checks (zero LLM calls). */
export interface RepositoryConditionPort {
  readRepositoryCondition(input: {
    readonly repoPath: string;
    readonly metric: "behind_count" | "dirty_files" | "branch_changed" | "ci_failed" | "open_prs";
  }): Promise<ConditionReading>;
}

/** Narrow port wired in `apps/host-daemon` to `ConnectorService.readCondition` (zero LLM calls). */
export interface ConnectorConditionPort {
  readConnectorCondition(input: {
    readonly botId: string;
    readonly connectionId: string;
    readonly toolName: string;
    readonly args: Record<string, unknown>;
    readonly metric: string;
  }): Promise<ConditionReading>;
}

/** Narrow port wired in `apps/host-daemon` to `ModelAccessService.quota` for anti-storm coalescing. */
export interface RoutineQuotaPort {
  checkSlotQuota(
    botId: string,
    modelSlot: RoutineModelSlot,
  ): { readonly exhausted: boolean; readonly subscriptionKey?: string | undefined };
  enqueueQuotaEvent(input: {
    readonly subscriptionKey: string;
    readonly botId: string;
    readonly routineId: string;
    readonly source: string;
    readonly entityKey: string;
    readonly payload: Record<string, unknown>;
  }): void;
}

/** Narrow port wired in `apps/host-daemon` to register/delete sealed webhook routes on the API Worker (`apps/server`). */
export interface RelayWebhookRegistryPort {
  registerRoute(input: {
    readonly routeId: string;
    readonly botId: string;
    readonly environmentId: string;
    readonly ingressPublicKey: string;
    readonly tokenHash: string;
  }): Promise<boolean>;
  deleteRoute(routeId: string): Promise<void>;
}

export interface RoutineServiceOptions {
  readonly store: RoutineStore;
  readonly execution: RoutineExecutionPort;
  readonly repositoryConditions?: RepositoryConditionPort | undefined;
  readonly connectorConditions?: ConnectorConditionPort | undefined;
  readonly quota?: RoutineQuotaPort | undefined;
  readonly relayRegistry?: RelayWebhookRegistryPort | undefined;
  readonly defaultHooksOrigin?: (() => string) | undefined;
  readonly isEnvironmentOffline?: (() => boolean) | undefined;
  readonly onOpenAutomationSettingCard?: (input: {
    readonly botId: string;
    readonly proposalId: string;
    readonly payload: AutomationSettingCardPayload;
  }) => { readonly cardId: string } | undefined;
  readonly onExpireStaleProposalCard?: (input: {
    readonly botId: string;
    readonly cardId: string;
    readonly staleReason: string;
  }) => void;
  readonly onBotMuteChanged?: ((botId: string, muted: boolean) => void) | undefined;
  readonly now?: (() => number) | undefined;
}

export type ApplyProposalResult =
  | {
      readonly ok: true;
      readonly action: "create" | "update" | "toggle" | "delete";
      readonly routine?: RoutineSummary | undefined;
      readonly routineId: string;
      readonly oneTimeWebhookUrl?: string | undefined;
    }
  | {
      readonly ok: false;
      readonly reason: "not_found" | "stale";
      readonly staleReason: string;
    };

export interface PreparedBotRoutinesImport {
  readonly bundle: BotRoutinesMigrationBundle;
  readonly generatedKeysByRoutineId: ReadonlyMap<
    string,
    { readonly ingressPublicKey: string; readonly ingressPrivateKeyPkcs8Base64: string }
  >;
}

export interface ImportBotRoutinesResult {
  readonly importedCount: number;
  readonly webhookRoutesToRepoint: readonly RepointWebhookTarget[];
}

export interface RoutineService {
  readonly store: RoutineStore;
  readonly environmentId: string;

  listRoutines(botId?: string): RoutineSummary[];
  getRoutine(routineId: string): RoutineSummary | undefined;
  listRecentOutputs(routineId: string, limit?: number): RoutineOutputRecord[];
  createRoutine(input: CreateRoutineRequest): Promise<CreateRoutineResponse>;
  updateRoutine(input: UpdateRoutineRequest): Promise<UpdateRoutineResponse>;
  toggleRoutine(input: ToggleRoutineRequest): RoutineSummary;
  deleteRoutine(input: DeleteRoutineRequest): Promise<DeleteRoutineResponse>;
  deleteRoutinesForBot(botId: string): Promise<void>;

  isBotNotificationsMuted(botId: string): boolean;
  setBotNotificationsMuted(botId: string, muted: boolean): boolean;

  /** Returns the earliest `nextRunAt` epoch ms across enabled scheduled/condition Routines (for `CloudEnvironmentDO` alarms). */
  getNextScheduledWakeAt(): number | null;
  /** Reset all Condition routines to `uninitialized` so wake captures fresh `Armed` baselines without firing. */
  resetConditionBaselinesOnWake(): number;

  tickDueSchedules(now?: number): Promise<readonly RunRoutineNowResponse[]>;
  checkConditions(
    input?: CheckConditionsRequest & { readonly now?: number },
  ): Promise<CheckConditionsResponse>;
  ingestSealedWebhook(
    delivery: SealedWebhookDelivery,
    options?: { readonly now?: number | undefined; readonly offline?: boolean | undefined },
  ): Promise<IngestSealedWebhookResponse>;
  flushCoalescedDeliveries(routineId?: string, now?: number): Promise<number>;
  runRoutineNow(routineId: string, triggerSummary?: string): Promise<RunRoutineNowResponse>;

  /** Sync any locally created webhook routes that were not yet registered with Relay. */
  syncUnregisteredWebhookRoutes(): Promise<number>;
  /** Expose a Routine's X25519 ingress public key (public metadata only, for tests/migration). */
  getWebhookEndpointPublicMeta(routineId: string):
    | {
        readonly routeId: string;
        readonly ingressPublicKey: string;
        readonly tokenHash: string;
        readonly relayRegistered: boolean;
      }
    | undefined;

  // Bot-proposed mutation lifecycle (requires explicit SettingsCard confirmation + CAS version check).
  proposeCreate(input: CreateRoutineRequest): {
    readonly proposalId: string;
    readonly cardId?: string | undefined;
  };
  proposeUpdate(input: UpdateRoutineRequest): {
    readonly proposalId: string;
    readonly cardId?: string | undefined;
  };
  proposeDelete(input: {
    readonly routineId: string;
    readonly expectedVersion?: number | undefined;
  }): {
    readonly proposalId: string;
    readonly cardId?: string | undefined;
  };
  applyProposalByCardId(cardId: string): Promise<ApplyProposalResult>;
  rejectProposalByCardId(cardId: string): boolean;
  claimProposalWebhookUrl(cardId: string): {
    readonly oneTimeWebhookUrl: string | null;
    readonly routineId: string | null;
  };

  /** Export all Routines + webhook route metadata for Stage 6 (`SIGO-379` `BotMigrationBundle`). */
  exportBotRoutines(botId: string): BotRoutinesMigrationBundle;
  /** Pre-generate destination X25519 keys asynchronously so the subsequent SQLite write can join a single sync transaction. */
  prepareBotRoutinesImport(bundle: BotRoutinesMigrationBundle): Promise<PreparedBotRoutinesImport>;
  /** Synchronously apply a prepared Routine migration bundle inside an existing or standalone SQLite transaction. */
  applyPreparedBotRoutinesImport(
    prepared: PreparedBotRoutinesImport,
    options?: {
      readonly targetBotId?: string | undefined;
      readonly tx?: SqliteExecutor | undefined;
    },
  ): ImportBotRoutinesResult;
  /** Import Routines + regenerate destination X25519 ingress keys for Stage 6 (`SIGO-379` `BotMigrationBundle`). */
  importBotRoutines(
    bundle: BotRoutinesMigrationBundle,
    options?: {
      readonly targetBotId?: string | undefined;
      readonly tx?: SqliteExecutor | undefined;
    },
  ): Promise<ImportBotRoutinesResult>;
}
