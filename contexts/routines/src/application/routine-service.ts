import { randomBytes, randomUUID } from "node:crypto";

import type { CompactionMirrorRecord } from "@sigo/bot-tooling";
import {
  generateIngressKeyPair,
  openWebhookPayload,
  sha256Hex,
  type SealedWebhookDelivery,
} from "@sigo/cloud-environments/contract";
import type { SqliteExecutor } from "@sigo/sqlite-store";
import { z } from "zod";

import {
  buildAutomationSettingPayload,
  buildMaskedWebhookUrl,
  buildWebhookHooksOrigin,
  buildWebhookIngressUrl,
  createRoutineRequestSchema,
  DEFAULT_ROUTINE_COOLDOWN_MS,
  formatTriggerSummary,
  ROUTINE_VIEW_OUTPUT_LIMIT,
  updateRoutineRequestSchema,
  WEBHOOK_DELIVERY_MAX_AGE_MS,
  type AutomationSettingCardPayload,
  type BotRoutinesMigrationBundle,
  type CheckConditionsRequest,
  type CheckConditionsResponse,
  type ConditionCheckOutcome,
  type CreateRoutineRequest,
  type CreateRoutineResponse,
  type DeleteRoutineRequest,
  type DeleteRoutineResponse,
  type IngestSealedWebhookResponse,
  type RepointWebhookTarget,
  type RoutineMigrationEntry,
  type RoutineModelSlot,
  type RoutineOutputRecord,
  type RoutineSummary,
  type RoutineTrigger,
  type RoutineTriggerInput,
  type RunRoutineNowResponse,
  type ToggleRoutineRequest,
  type UpdateRoutineRequest,
  type UpdateRoutineResponse,
} from "../contract.ts";
import {
  createUninitializedConditionState,
  evaluateConditionStep,
  type ConditionReading,
} from "../domain/condition.ts";
import {
  buildRoutineView,
  type ActiveDecisionSummary,
  type RecentUserMessageSummary,
  type RoutineViewResult,
} from "../domain/routine-view.ts";
import {
  computeNextScheduleAt,
  computeStaggerOffsetMs,
  validateScheduleTrigger,
} from "../domain/schedule.ts";
import {
  extractWebhookDedupKey,
  formatUntrustedWebhookPayload,
  verifyWebhookHmac,
} from "../domain/webhook.ts";
import type { RoutineStore, WebhookEndpointRecord } from "../infrastructure/routine-store.ts";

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

const proposalPayloadSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create"), input: createRoutineRequestSchema }),
  z.object({ action: z.literal("update"), input: updateRoutineRequestSchema }),
  z.object({
    action: z.literal("toggle"),
    routineId: z.string(),
    enabled: z.boolean(),
    expectedVersion: z.number().int().positive(),
  }),
  z.object({
    action: z.literal("delete"),
    routineId: z.string(),
    expectedVersion: z.number().int().positive(),
  }),
]);

async function generateWebhookCryptoMaterial(): Promise<{
  readonly rawToken: string;
  readonly tokenHash: string;
  readonly ingressPublicKey: string;
  readonly ingressPrivateKeyPkcs8Base64: string;
}> {
  const rawToken = `wh_${randomBytes(24).toString("base64url")}`;
  const tokenHash = await sha256Hex(rawToken);
  const keyPair = await generateIngressKeyPair();
  const pkcs8 = await crypto.subtle.exportKey("pkcs8", keyPair.privateKey);
  return {
    rawToken,
    tokenHash,
    ingressPublicKey: keyPair.publicKey,
    ingressPrivateKeyPkcs8Base64: Buffer.from(pkcs8).toString("base64"),
  };
}

async function importX25519PrivateKey(pkcs8Base64: string): Promise<CryptoKey> {
  const bytes = Buffer.from(pkcs8Base64, "base64");
  return crypto.subtle.importKey("pkcs8", bytes, { name: "X25519" }, false, ["deriveBits"]);
}

function initialNextRunAt(
  routineId: string,
  trigger: RoutineTrigger,
  enabled: boolean,
  now: number,
): number | null {
  if (!enabled) return null;
  if (trigger.kind === "schedule") {
    return computeNextScheduleAt(trigger, now);
  }
  if (trigger.kind === "condition") {
    const stagger = computeStaggerOffsetMs(routineId, trigger.pollIntervalMs);
    return now + stagger;
  }
  return null;
}

async function prepareBotRoutinesImport(
  bundle: BotRoutinesMigrationBundle,
): Promise<PreparedBotRoutinesImport> {
  // Pre-generate destination X25519 key pairs outside the synchronous SQLite transaction.
  const generatedKeysByRoutineId = new Map<
    string,
    { readonly ingressPublicKey: string; readonly ingressPrivateKeyPkcs8Base64: string }
  >();
  for (const entry of bundle.routines) {
    if (entry.webhookRoute) {
      const keyPair = await generateIngressKeyPair();
      const pkcs8 = await crypto.subtle.exportKey("pkcs8", keyPair.privateKey);
      generatedKeysByRoutineId.set(entry.id, {
        ingressPublicKey: keyPair.publicKey,
        ingressPrivateKeyPkcs8Base64: Buffer.from(pkcs8).toString("base64"),
      });
    }
  }
  return { bundle, generatedKeysByRoutineId };
}

/** Construct the authoritative `@sigo/routines` application service. */
export function createRoutineService(options: RoutineServiceOptions): RoutineService {
  const { store, execution } = options;
  const clock = options.now ?? (() => Date.now());
  const defaultHooksOrigin = options.defaultHooksOrigin ?? (() => buildWebhookHooksOrigin());
  // Transient in-memory cache of one-time Webhook URLs generated when confirming a Bot proposal card.
  const pendingProposalUrls = new Map<
    string,
    { readonly oneTimeWebhookUrl: string; readonly routineId: string }
  >();

  function invalidatePendingProposalsForRoutine(routineId: string, now: number): void {
    const pending = store.listPendingProposalsForRoutine(routineId);
    for (const proposal of pending) {
      const reason = "Stale request · already changed in Bot settings";
      store.settleProposal(proposal.id, "stale", now, reason);
      if (proposal.cardId) {
        options.onExpireStaleProposalCard?.({
          botId: proposal.botId,
          cardId: proposal.cardId,
          staleReason: reason,
        });
      }
    }
  }

  function isBotNotificationsMuted(botId: string): boolean {
    if (store.isBotMuted(botId)) return true;
    return execution.isBotNotificationsMuted?.(botId) === true;
  }

  function setBotNotificationsMuted(botId: string, muted: boolean): boolean {
    const next = store.setBotMuted(botId, muted, clock());
    options.onBotMuteChanged?.(botId, next);
    return next;
  }

  async function executeRoutineHit(input: {
    readonly routine: RoutineSummary;
    readonly triggerSummary: string;
    readonly triggerInput: string;
    readonly operationId: string;
    readonly tainted: boolean;
    readonly now: number;
    readonly nextRunAtAfter?: number | null | undefined;
  }): Promise<RunRoutineNowResponse> {
    const { routine, triggerSummary, triggerInput, operationId, tainted, now } = input;

    // Respect subscription quota window -> coalesce instead of failing or spamming.
    if (options.quota) {
      const quotaStatus = options.quota.checkSlotQuota(routine.botId, routine.modelSlot);
      if (quotaStatus.exhausted && quotaStatus.subscriptionKey) {
        options.quota.enqueueQuotaEvent({
          subscriptionKey: quotaStatus.subscriptionKey,
          botId: routine.botId,
          routineId: routine.id,
          source: `routine_${routine.trigger.kind}`,
          entityKey: `routine:${routine.id}`,
          payload: {
            routineId: routine.id,
            routineName: routine.name,
            triggerKind: routine.trigger.kind,
            triggerSummary,
            triggerInput: triggerInput.slice(0, 1200),
          },
        });
        if (input.nextRunAtAfter !== undefined) {
          store.setNextRunAt(routine.id, input.nextRunAtAfter, now);
        }
        return {
          executed: false,
          queued: true,
          reason: "quota_exhausted_coalesced",
        };
      }
    }

    const context = await execution.loadRoutineContext(routine.botId);
    if (!context.botActive) {
      if (input.nextRunAtAfter !== undefined) {
        store.setNextRunAt(routine.id, input.nextRunAtAfter, now);
      }
      return { executed: false, queued: false, reason: "bot_paused" };
    }

    const recentOutputs = store.listRecentOutputs(routine.id, ROUTINE_VIEW_OUTPUT_LIMIT);
    const view = buildRoutineView({
      routine,
      soul: context.soul,
      memory: context.memory,
      compactionMirror: context.compactionMirror,
      activeDecisions: context.activeDecisions,
      recentUserMessages: context.recentUserMessages,
      recentRoutineOutputs: recentOutputs,
      skillCatalogPrompt: context.skillCatalogPrompt,
      triggerSummary,
      triggerInput,
      tainted,
    });

    const result = await execution.executeRoutineTurn({
      botId: routine.botId,
      routine,
      view,
      operationId,
      triggerSummary,
    });

    const outputText = (result.outputText ?? "").trim();

    // Evaluate push notification suppression (Cooldown & per-Bot mute) WITHOUT suppressing execution.
    let pushSuppressedReason: "cooldown" | "bot_muted" | "paused" | null = null;
    if (!result.executed) {
      pushSuppressedReason = "paused";
    } else if (isBotNotificationsMuted(routine.botId)) {
      pushSuppressedReason = "bot_muted";
    } else if (
      routine.cooldownMs > 0 &&
      routine.lastNotifiedAt !== null &&
      now - routine.lastNotifiedAt < routine.cooldownMs
    ) {
      pushSuppressedReason = "cooldown";
    }

    const notifiedAt = result.executed && pushSuppressedReason === null ? now : undefined;

    const outputRecord: RoutineOutputRecord = {
      id: `rout_${randomBytes(6).toString("hex")}`,
      routineId: routine.id,
      botId: routine.botId,
      turnId: result.turnId ?? null,
      triggerKind: routine.trigger.kind,
      triggerSummary,
      outputText: outputText || "(no output)",
      modelSlot: routine.modelSlot,
      tainted: view.tainted,
      pushSuppressedReason,
      createdAt: now,
    };

    store.sqlite.transaction((tx) => {
      if (result.executed) {
        store.recordOutput(outputRecord, tx);
        store.markRoutineFired(
          routine.id,
          {
            firedAt: now,
            ...(notifiedAt !== undefined && { notifiedAt }),
            ...(input.nextRunAtAfter !== undefined && { nextRunAt: input.nextRunAtAfter }),
          },
          tx,
        );
      } else if (input.nextRunAtAfter !== undefined) {
        store.setNextRunAt(routine.id, input.nextRunAtAfter, now, tx);
      }
    });

    if (result.executed && pushSuppressedReason === null && execution.onNotifyRoutineHit) {
      await execution.onNotifyRoutineHit({
        botId: routine.botId,
        routine,
        triggerSummary,
        outputText,
        ...(result.turnId !== undefined && { turnId: result.turnId }),
      });
    }

    return {
      executed: result.executed,
      queued: false,
      ...(result.turnId !== undefined && { turnId: result.turnId }),
      ...(result.executed && { output: outputRecord }),
      ...(result.reason !== undefined && { reason: result.reason }),
    };
  }

  async function createRoutine(input: CreateRoutineRequest): Promise<CreateRoutineResponse> {
    const now = clock();
    const routineId = `rtn_${randomBytes(6).toString("hex")}`;
    const enabled = input.enabled ?? true;
    const modelSlot: RoutineModelSlot = input.modelSlot ?? "routineCheap";
    const cooldownMs = input.cooldownMs ?? DEFAULT_ROUTINE_COOLDOWN_MS;

    if (input.trigger.kind === "schedule") {
      const err = validateScheduleTrigger(input.trigger);
      if (err) throw new RoutineServiceError("invalid_schedule", err);
    }

    let resolvedTrigger: RoutineTrigger;
    let oneTimeWebhookUrl: string | undefined;
    let webhookMaterial:
      | {
          readonly routeId: string;
          readonly tokenHash: string;
          readonly urlOrigin: string;
          readonly ingressPublicKey: string;
          readonly ingressPrivateKeyPkcs8Base64: string;
          readonly hmacSecret?: string | undefined;
          readonly hmacHeader?: string | undefined;
          readonly hmacAlgorithm: "sha256";
          readonly relayRegistered: boolean;
        }
      | undefined;

    if (input.trigger.kind === "webhook") {
      const routeId = randomUUID();
      const urlOrigin = input.trigger.urlOrigin ?? defaultHooksOrigin();
      const cryptoMat = await generateWebhookCryptoMaterial();
      oneTimeWebhookUrl = buildWebhookIngressUrl(urlOrigin, cryptoMat.rawToken);

      let relayRegistered = false;
      if (options.relayRegistry) {
        relayRegistered = await options.relayRegistry
          .registerRoute({
            routeId,
            botId: input.botId,
            environmentId: store.environmentId,
            ingressPublicKey: cryptoMat.ingressPublicKey,
            tokenHash: cryptoMat.tokenHash,
          })
          .catch(() => false);
      }

      resolvedTrigger = {
        kind: "webhook",
        routeId,
        maskedUrl: buildMaskedWebhookUrl(urlOrigin),
        ...(input.trigger.hmacHeader !== undefined && { hmacHeader: input.trigger.hmacHeader }),
        hmacAlgorithm: "sha256",
        hasHmacSecret:
          input.trigger.hmacSecret !== undefined && input.trigger.hmacSecret.length > 0,
        relayRegistered,
      };
      webhookMaterial = {
        routeId,
        tokenHash: cryptoMat.tokenHash,
        urlOrigin,
        ingressPublicKey: cryptoMat.ingressPublicKey,
        ingressPrivateKeyPkcs8Base64: cryptoMat.ingressPrivateKeyPkcs8Base64,
        ...(input.trigger.hmacSecret !== undefined && { hmacSecret: input.trigger.hmacSecret }),
        ...(input.trigger.hmacHeader !== undefined && { hmacHeader: input.trigger.hmacHeader }),
        hmacAlgorithm: "sha256",
        relayRegistered,
      };
    } else {
      resolvedTrigger = input.trigger;
    }

    const nextRunAt = initialNextRunAt(routineId, resolvedTrigger, enabled, now);

    const routine = store.sqlite.transaction((tx) => {
      const inserted = store.insertRoutine(
        {
          id: routineId,
          environmentId: store.environmentId,
          botId: input.botId,
          name: input.name,
          instructions: input.instructions,
          trigger: resolvedTrigger,
          modelSlot,
          enabled,
          cooldownMs,
          nextRunAt,
          now,
        },
        tx,
      );
      if (webhookMaterial) {
        store.upsertWebhookEndpoint(
          {
            routeId: webhookMaterial.routeId,
            routineId,
            botId: input.botId,
            environmentId: store.environmentId,
            tokenHash: webhookMaterial.tokenHash,
            urlOrigin: webhookMaterial.urlOrigin,
            ingressPublicKey: webhookMaterial.ingressPublicKey,
            ingressPrivateKeyPkcs8Base64: webhookMaterial.ingressPrivateKeyPkcs8Base64,
            ...(webhookMaterial.hmacSecret !== undefined && {
              hmacSecret: webhookMaterial.hmacSecret,
            }),
            ...(webhookMaterial.hmacHeader !== undefined && {
              hmacHeader: webhookMaterial.hmacHeader,
            }),
            hmacAlgorithm: webhookMaterial.hmacAlgorithm,
            relayRegistered: webhookMaterial.relayRegistered,
            now,
          },
          tx,
        );
      }
      return inserted;
    });

    return {
      routine,
      ...(oneTimeWebhookUrl !== undefined && { oneTimeWebhookUrl }),
    };
  }

  async function updateRoutine(input: UpdateRoutineRequest): Promise<UpdateRoutineResponse> {
    const now = clock();
    const existing = store.getRoutine(input.routineId);
    if (!existing) {
      throw new RoutineServiceError("routine_not_found", `Routine "${input.routineId}" not found.`);
    }
    if (input.expectedVersion !== undefined && existing.version !== input.expectedVersion) {
      throw new RoutineServiceError(
        "version_conflict",
        `Routine "${input.routineId}" changed concurrently (expected v${input.expectedVersion}, actual v${existing.version}).`,
      );
    }

    let nextTrigger: RoutineTrigger | undefined;
    let oneTimeWebhookUrl: string | undefined;
    let updatedEndpoint:
      | {
          readonly routeId: string;
          readonly tokenHash: string;
          readonly urlOrigin: string;
          readonly ingressPublicKey: string;
          readonly ingressPrivateKeyPkcs8Base64: string;
          readonly hmacSecret?: string | undefined;
          readonly hmacHeader?: string | undefined;
          readonly hmacAlgorithm: "sha256";
          readonly relayRegistered: boolean;
        }
      | undefined;
    let routeToDeleteFromRelay: string | undefined;

    if (input.trigger !== undefined) {
      if (input.trigger.kind === "schedule") {
        const err = validateScheduleTrigger(input.trigger);
        if (err) throw new RoutineServiceError("invalid_schedule", err);
        nextTrigger = input.trigger;
        if (existing.trigger.kind === "webhook") {
          routeToDeleteFromRelay = existing.trigger.routeId;
        }
      } else if (input.trigger.kind === "condition") {
        nextTrigger = input.trigger;
        if (existing.trigger.kind === "webhook") {
          routeToDeleteFromRelay = existing.trigger.routeId;
        }
      } else {
        // Updating or converting to Webhook.
        const prevEndpoint = store.getWebhookEndpointByRoutineId(existing.id);
        const rotate = input.rotateWebhookToken === true || !prevEndpoint;
        const urlOrigin =
          input.trigger.urlOrigin ?? prevEndpoint?.urlOrigin ?? defaultHooksOrigin();

        if (rotate) {
          if (prevEndpoint) routeToDeleteFromRelay = prevEndpoint.routeId;
          const routeId = randomUUID();
          const cryptoMat = await generateWebhookCryptoMaterial();
          oneTimeWebhookUrl = buildWebhookIngressUrl(urlOrigin, cryptoMat.rawToken);
          let relayRegistered = false;
          if (options.relayRegistry) {
            relayRegistered = await options.relayRegistry
              .registerRoute({
                routeId,
                botId: existing.botId,
                environmentId: store.environmentId,
                ingressPublicKey: cryptoMat.ingressPublicKey,
                tokenHash: cryptoMat.tokenHash,
              })
              .catch(() => false);
          }
          const hmacSecret = input.trigger.hmacSecret ?? prevEndpoint?.hmacSecret;
          const hmacHeader = input.trigger.hmacHeader ?? prevEndpoint?.hmacHeader;
          nextTrigger = {
            kind: "webhook",
            routeId,
            maskedUrl: buildMaskedWebhookUrl(urlOrigin),
            ...(hmacHeader !== undefined && { hmacHeader }),
            hmacAlgorithm: "sha256",
            hasHmacSecret: hmacSecret !== undefined && hmacSecret.length > 0,
            relayRegistered,
          };
          updatedEndpoint = {
            routeId,
            tokenHash: cryptoMat.tokenHash,
            urlOrigin,
            ingressPublicKey: cryptoMat.ingressPublicKey,
            ingressPrivateKeyPkcs8Base64: cryptoMat.ingressPrivateKeyPkcs8Base64,
            ...(hmacSecret !== undefined && { hmacSecret }),
            ...(hmacHeader !== undefined && { hmacHeader }),
            hmacAlgorithm: "sha256",
            relayRegistered,
          };
        } else {
          const hmacSecret = input.trigger.hmacSecret ?? prevEndpoint.hmacSecret;
          const hmacHeader = input.trigger.hmacHeader ?? prevEndpoint.hmacHeader;
          nextTrigger = {
            kind: "webhook",
            routeId: prevEndpoint.routeId,
            maskedUrl: buildMaskedWebhookUrl(urlOrigin),
            ...(hmacHeader !== undefined && { hmacHeader }),
            hmacAlgorithm: "sha256",
            hasHmacSecret: hmacSecret !== undefined && hmacSecret.length > 0,
            relayRegistered: prevEndpoint.relayRegistered,
          };
          updatedEndpoint = {
            routeId: prevEndpoint.routeId,
            tokenHash: prevEndpoint.tokenHash,
            urlOrigin,
            ingressPublicKey: prevEndpoint.ingressPublicKey,
            ingressPrivateKeyPkcs8Base64: prevEndpoint.ingressPrivateKeyPkcs8Base64,
            ...(hmacSecret !== undefined && { hmacSecret }),
            ...(hmacHeader !== undefined && { hmacHeader }),
            hmacAlgorithm: "sha256",
            relayRegistered: prevEndpoint.relayRegistered,
          };
        }
      }
    }

    const effectiveTrigger = nextTrigger ?? existing.trigger;
    const effectiveEnabled = input.enabled ?? existing.enabled;
    const nextRunAt =
      input.trigger !== undefined || input.enabled !== undefined
        ? initialNextRunAt(existing.id, effectiveTrigger, effectiveEnabled, now)
        : undefined;

    const updated = store.sqlite.transaction((tx) => {
      const res = store.updateRoutine(
        existing.id,
        {
          expectedVersion: input.expectedVersion ?? existing.version,
          ...(input.name !== undefined && { name: input.name }),
          ...(input.instructions !== undefined && { instructions: input.instructions }),
          ...(nextTrigger !== undefined && { trigger: nextTrigger }),
          ...(input.modelSlot !== undefined && { modelSlot: input.modelSlot }),
          ...(input.enabled !== undefined && { enabled: input.enabled }),
          ...(input.cooldownMs !== undefined && { cooldownMs: input.cooldownMs }),
          ...(nextRunAt !== undefined && { nextRunAt }),
          now,
        },
        tx,
      );
      if (!res.ok) {
        throw new RoutineServiceError(
          res.reason === "not_found" ? "routine_not_found" : "version_conflict",
          res.reason === "not_found"
            ? `Routine "${existing.id}" not found.`
            : `Routine "${existing.id}" changed concurrently.`,
        );
      }
      if (updatedEndpoint) {
        store.upsertWebhookEndpoint(
          {
            routeId: updatedEndpoint.routeId,
            routineId: existing.id,
            botId: existing.botId,
            environmentId: store.environmentId,
            tokenHash: updatedEndpoint.tokenHash,
            urlOrigin: updatedEndpoint.urlOrigin,
            ingressPublicKey: updatedEndpoint.ingressPublicKey,
            ingressPrivateKeyPkcs8Base64: updatedEndpoint.ingressPrivateKeyPkcs8Base64,
            ...(updatedEndpoint.hmacSecret !== undefined && {
              hmacSecret: updatedEndpoint.hmacSecret,
            }),
            ...(updatedEndpoint.hmacHeader !== undefined && {
              hmacHeader: updatedEndpoint.hmacHeader,
            }),
            hmacAlgorithm: updatedEndpoint.hmacAlgorithm,
            relayRegistered: updatedEndpoint.relayRegistered,
            now,
          },
          tx,
        );
      } else if (nextTrigger && nextTrigger.kind !== "webhook") {
        store.deleteWebhookEndpointByRoutineId(existing.id, tx);
      }
      return res.routine;
    });

    if (routeToDeleteFromRelay && options.relayRegistry) {
      await options.relayRegistry.deleteRoute(routeToDeleteFromRelay).catch(() => undefined);
    }

    invalidatePendingProposalsForRoutine(updated.id, now);

    return {
      routine: updated,
      ...(oneTimeWebhookUrl !== undefined && { oneTimeWebhookUrl }),
    };
  }

  function toggleRoutine(input: ToggleRoutineRequest): RoutineSummary {
    const now = clock();
    const existing = store.getRoutine(input.routineId);
    if (!existing) {
      throw new RoutineServiceError("routine_not_found", `Routine "${input.routineId}" not found.`);
    }
    const nextRunAt = initialNextRunAt(existing.id, existing.trigger, input.enabled, now);
    const res = store.updateRoutine(existing.id, {
      ...(input.expectedVersion !== undefined && { expectedVersion: input.expectedVersion }),
      enabled: input.enabled,
      nextRunAt,
      now,
    });
    if (!res.ok) {
      throw new RoutineServiceError(
        res.reason === "not_found" ? "routine_not_found" : "version_conflict",
        res.reason === "not_found"
          ? `Routine "${existing.id}" not found.`
          : `Routine "${existing.id}" changed concurrently.`,
      );
    }
    invalidatePendingProposalsForRoutine(res.routine.id, now);
    return res.routine;
  }

  async function deleteRoutine(input: DeleteRoutineRequest): Promise<DeleteRoutineResponse> {
    const now = clock();
    const existing = store.getRoutine(input.routineId);
    if (!existing) {
      throw new RoutineServiceError("routine_not_found", `Routine "${input.routineId}" not found.`);
    }
    const endpoint =
      existing.trigger.kind === "webhook"
        ? store.getWebhookEndpointByRoutineId(existing.id)
        : undefined;

    invalidatePendingProposalsForRoutine(existing.id, now);

    const res = store.deleteRoutine(existing.id, input.expectedVersion);
    if (!res.ok) {
      throw new RoutineServiceError(
        res.reason === "not_found" ? "routine_not_found" : "version_conflict",
        res.reason === "not_found"
          ? `Routine "${existing.id}" not found.`
          : `Routine "${existing.id}" changed concurrently.`,
      );
    }

    if (endpoint && options.relayRegistry) {
      await options.relayRegistry.deleteRoute(endpoint.routeId).catch(() => undefined);
    }

    return { deleted: true, routineId: existing.id };
  }

  async function deleteRoutinesForBot(botId: string): Promise<void> {
    const routes = store.deleteRoutinesForBot(botId);
    if (options.relayRegistry) {
      for (const routeId of routes) {
        await options.relayRegistry.deleteRoute(routeId).catch(() => undefined);
      }
    }
  }

  async function tickDueSchedules(nowOverride?: number): Promise<readonly RunRoutineNowResponse[]> {
    const now = nowOverride ?? clock();
    const due = store.listDueRoutines("schedule", now);
    const results: RunRoutineNowResponse[] = [];
    for (const routine of due) {
      if (routine.trigger.kind !== "schedule") continue;
      const nextAt = computeNextScheduleAt(routine.trigger, now);
      const summary = `Scheduled tick (${formatTriggerSummary(routine.trigger)})`;
      const res = await executeRoutineHit({
        routine,
        triggerSummary: summary,
        triggerInput: `Scheduled execution at ${new Date(now).toISOString()}.`,
        operationId: `rtn_sched_${routine.id}_${routine.nextRunAt ?? now}`,
        tainted: false,
        now,
        nextRunAtAfter: nextAt,
      });
      results.push(res);
    }
    return results;
  }

  async function readConditionForRoutine(routine: RoutineSummary): Promise<ConditionReading> {
    if (routine.trigger.kind !== "condition") {
      throw new RoutineServiceError("invalid_request", "Not a condition routine.");
    }
    const source = routine.trigger.source;
    if (source.sourceKind === "repository") {
      if (!options.repositoryConditions) {
        throw new Error("RepositoryConditionPort is not configured.");
      }
      return options.repositoryConditions.readRepositoryCondition({
        repoPath: source.repoPath,
        metric: source.metric,
      });
    }
    if (!options.connectorConditions) {
      throw new Error("ConnectorConditionPort is not configured.");
    }
    return options.connectorConditions.readConnectorCondition({
      botId: routine.botId,
      connectionId: source.connectionId,
      toolName: source.toolName,
      args: source.args,
      metric: source.metric,
    });
  }

  async function checkConditions(
    input?: CheckConditionsRequest & { readonly now?: number },
  ): Promise<CheckConditionsResponse> {
    const now = input?.now ?? clock();
    let targets: RoutineSummary[];
    if (input?.routineId) {
      const one = store.getRoutine(input.routineId);
      targets = one && one.trigger.kind === "condition" && one.enabled ? [one] : [];
    } else if (input?.force) {
      targets = store
        .listRoutines(input.botId)
        .filter((r) => r.enabled && r.trigger.kind === "condition");
    } else {
      targets = store
        .listDueRoutines("condition", now)
        .filter((r) => (input?.botId ? r.botId === input.botId : true));
    }

    const outcomes: ConditionCheckOutcome[] = [];

    for (const routine of targets) {
      if (routine.trigger.kind !== "condition") continue;
      const previous = store.getConditionState(routine.id);
      const nextCheckAt = now + routine.trigger.pollIntervalMs;

      let reading: ConditionReading;
      try {
        reading = await readConditionForRoutine(routine);
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : "Condition check failed.";
        store.saveConditionState(
          routine.id,
          {
            ...previous,
            lastCheckedAt: now,
            consecutiveErrors: previous.consecutiveErrors + 1,
            lastError: message.slice(0, 1000),
          },
          now,
        );
        store.setNextRunAt(routine.id, nextCheckAt, now);
        outcomes.push({
          routineId: routine.id,
          state: previous.state,
          fired: false,
          rearmed: false,
          value: previous.lastValue,
          fingerprint: previous.lastFingerprint,
          error: message,
        });
        continue;
      }

      const evaluation = evaluateConditionStep(routine.trigger, previous, reading, now);
      store.saveConditionState(routine.id, evaluation.nextState, now);

      if (evaluation.fired) {
        const summary = `Condition met: ${evaluation.reason ?? reading.summary}`;
        const triggerInput = JSON.stringify(
          {
            summary: reading.summary,
            reason: evaluation.reason,
            value: reading.value,
            fingerprint: reading.fingerprint,
            ...(reading.details !== undefined && { details: reading.details }),
            checkedAt: reading.checkedAt,
          },
          null,
          2,
        );
        await executeRoutineHit({
          routine,
          triggerSummary: summary,
          triggerInput,
          operationId: `rtn_cond_${routine.id}_${now}`,
          tainted: false,
          now,
          nextRunAtAfter: nextCheckAt,
        });
      } else {
        // Zero LLM calls when condition did not hit (initial baseline, armed below threshold, or deadband)!
        store.setNextRunAt(routine.id, nextCheckAt, now);
      }

      outcomes.push({
        routineId: routine.id,
        state: evaluation.nextState.state,
        fired: evaluation.fired,
        rearmed: evaluation.rearmed,
        value: evaluation.nextState.lastValue,
        fingerprint: evaluation.nextState.lastFingerprint,
      });
    }

    return { checked: outcomes };
  }

  async function ingestSealedWebhook(
    delivery: SealedWebhookDelivery,
    ingestOptions?: { readonly now?: number | undefined; readonly offline?: boolean | undefined },
  ): Promise<IngestSealedWebhookResponse> {
    const now = ingestOptions?.now ?? clock();
    const endpoint = store.getWebhookEndpointByRouteId(delivery.routeId);
    if (!endpoint) {
      return { outcome: "ignored", ack: true };
    }
    const routine = store.getRoutine(endpoint.routineId);
    if (!routine || !routine.enabled) {
      return { outcome: "ignored", ack: true, routineId: endpoint.routineId };
    }

    // 1. Expire deliveries queued older than 5 minutes before triggering work.
    if (now - delivery.receivedAt > WEBHOOK_DELIVERY_MAX_AGE_MS) {
      store.recordDelivery({
        deliveryId: delivery.deliveryId,
        routineId: routine.id,
        routeId: delivery.routeId,
        botId: routine.botId,
        dedupKey: `expired:${delivery.deliveryId}`,
        status: "expired",
        receivedAt: delivery.receivedAt,
        processedAt: now,
        now,
      });
      return { outcome: "expired", ack: true, routineId: routine.id };
    }

    // 2. Decrypt X25519 sealed box inside Host daemon.
    let privateKey: CryptoKey;
    try {
      privateKey = await importX25519PrivateKey(endpoint.ingressPrivateKeyPkcs8Base64);
    } catch {
      return { outcome: "ignored", ack: false, routineId: routine.id };
    }

    let plaintext;
    try {
      plaintext = await openWebhookPayload({
        privateKey,
        ingressPublicKey: endpoint.ingressPublicKey,
        routeId: endpoint.routeId,
        box: delivery.box,
      });
    } catch {
      return { outcome: "rejected_hmac", ack: true, routineId: routine.id };
    }

    const rawBodyBytes = Buffer.from(plaintext.bodyBase64, "base64");
    const rawBodyText = rawBodyBytes.toString("utf8");

    // 3. Verify optional HMAC signature inside Host daemon (fail closed).
    if (endpoint.hmacSecret) {
      const hmacCheck = verifyWebhookHmac({
        rawBody: rawBodyBytes,
        headers: plaintext.headers,
        secret: endpoint.hmacSecret,
        headerName: endpoint.hmacHeader,
        algorithm: endpoint.hmacAlgorithm,
      });
      if (!hmacCheck.ok) {
        store.recordDelivery({
          deliveryId: delivery.deliveryId,
          routineId: routine.id,
          routeId: delivery.routeId,
          botId: routine.botId,
          dedupKey: `rejected:${delivery.deliveryId}`,
          status: "rejected_hmac",
          receivedAt: delivery.receivedAt,
          processedAt: now,
          now,
        });
        return { outcome: "rejected_hmac", ack: true, routineId: routine.id };
      }
    }

    // 4. Deduplicate retries (by provider delivery header or deliveryId).
    const dedupKey = extractWebhookDedupKey(delivery.deliveryId, plaintext.headers, rawBodyBytes);
    const existingDelivery = store.findDeliveryByDedupKey(routine.id, dedupKey);
    if (existingDelivery) {
      return { outcome: "duplicate", ack: true, routineId: routine.id };
    }

    // 5. Wrap free-form webhook payload as untrusted content (marks turn tainted!).
    const entityKey = `routine:${routine.id}`;
    const offline = ingestOptions?.offline ?? options.isEnvironmentOffline?.() ?? false;
    const quotaStatus = options.quota?.checkSlotQuota(routine.botId, routine.modelSlot);
    const quotaExhausted = quotaStatus?.exhausted === true;
    const context = await execution.loadRoutineContext(routine.botId);

    // 6. Anti-storm coalescing when busy, offline, paused, or paused on quota.
    if (offline || quotaExhausted || context.botBusy || !context.botActive) {
      const compactSummary = JSON.stringify({
        method: plaintext.method,
        path: "/wh/redacted",
        headers: plaintext.headers,
        body: rawBodyText.slice(0, 4000),
      });
      const queued = store.coalesceQueuedDelivery({
        deliveryId: delivery.deliveryId,
        routineId: routine.id,
        routeId: delivery.routeId,
        botId: routine.botId,
        dedupKey,
        entityKey,
        receivedAt: delivery.receivedAt,
        payloadSummary: compactSummary,
        now,
      });

      if (quotaExhausted && quotaStatus?.subscriptionKey && options.quota) {
        const wrappedForQuota = formatUntrustedWebhookPayload({
          routineName: routine.name,
          method: plaintext.method,
          path: "/wh/redacted",
          headers: plaintext.headers,
          bodyText: rawBodyText,
          coalescedCount: queued.coalescedCount,
        });
        options.quota.enqueueQuotaEvent({
          subscriptionKey: quotaStatus.subscriptionKey,
          botId: routine.botId,
          routineId: routine.id,
          source: "webhook",
          entityKey,
          payload: {
            routineId: routine.id,
            routineName: routine.name,
            coalescedCount: queued.coalescedCount,
            untrustedPayload: wrappedForQuota.wrappedText.slice(0, 3000),
          },
        });
      }

      return {
        outcome: "coalesced",
        ack: true,
        routineId: routine.id,
        coalescedCount: queued.coalescedCount,
      };
    }

    // 7. Immediate untrusted execution: persist as `queued` first so a mid-turn crash recovers cleanly without losing the delivery.
    const compactSummary = JSON.stringify({
      method: plaintext.method,
      path: "/wh/redacted",
      headers: plaintext.headers,
      body: rawBodyText.slice(0, 4000),
    });
    store.recordDelivery({
      deliveryId: delivery.deliveryId,
      routineId: routine.id,
      routeId: delivery.routeId,
      botId: routine.botId,
      dedupKey,
      status: "queued",
      receivedAt: delivery.receivedAt,
      processedAt: null,
      payloadSummary: compactSummary,
      entityKey,
      now,
    });

    const wrapped = formatUntrustedWebhookPayload({
      routineName: routine.name,
      method: plaintext.method,
      path: "/wh/redacted",
      headers: plaintext.headers,
      bodyText: rawBodyText,
    });

    const runResult = await executeRoutineHit({
      routine,
      triggerSummary: `Inbound webhook (${plaintext.method})`,
      triggerInput: wrapped.wrappedText,
      operationId: `rtn_wh_${delivery.deliveryId}`,
      tainted: true,
      now,
    });

    if (runResult.executed || runResult.queued) {
      store.markDeliveryStatus(delivery.deliveryId, "processed", now);
    }

    return {
      outcome: runResult.queued ? "coalesced" : "processed",
      ack: true,
      routineId: routine.id,
      ...(runResult.turnId !== undefined && { turnId: runResult.turnId }),
    };
  }

  async function flushCoalescedDeliveries(
    routineId?: string,
    nowOverride?: number,
  ): Promise<number> {
    const now = nowOverride ?? clock();
    const queued = store.listQueuedDeliveries(routineId);
    let flushedCount = 0;

    for (const item of queued) {
      // Skip deliveries that expired while sitting in the local queue beyond 5 minutes.
      if (now - item.receivedAt > WEBHOOK_DELIVERY_MAX_AGE_MS) {
        store.markDeliveryStatus(item.deliveryId, "expired", now);
        continue;
      }
      const routine = store.getRoutine(item.routineId);
      if (!routine || !routine.enabled) continue;

      let parsedBody = item.payloadSummary ?? "";
      let method = "POST";
      let headers: Record<string, string> = {};
      try {
        const parsed = z
          .object({
            method: z.string(),
            headers: z.record(z.string(), z.string()),
            body: z.string(),
          })
          .safeParse(JSON.parse(item.payloadSummary ?? "{}"));
        if (parsed.success) {
          method = parsed.data.method;
          headers = parsed.data.headers;
          parsedBody = parsed.data.body;
        }
      } catch {
        // Keep raw payload summary string if not structured JSON.
      }

      const wrapped = formatUntrustedWebhookPayload({
        routineName: routine.name,
        method,
        path: "/wh/redacted",
        headers,
        bodyText: parsedBody,
        coalescedCount: item.coalescedCount,
      });

      const summary =
        item.coalescedCount > 1
          ? `Inbound webhook (${item.coalescedCount} coalesced deliveries)`
          : `Inbound webhook (${method})`;

      const runResult = await executeRoutineHit({
        routine,
        triggerSummary: summary,
        triggerInput: wrapped.wrappedText,
        operationId: `rtn_wh_${item.deliveryId}`,
        tainted: true,
        now,
      });
      if (runResult.executed || runResult.queued) {
        store.markDeliveryStatus(item.deliveryId, "processed", now);
        flushedCount += 1;
      }
    }

    return flushedCount;
  }

  async function runRoutineNow(
    routineId: string,
    triggerSummary?: string,
  ): Promise<RunRoutineNowResponse> {
    const now = clock();
    const routine = store.getRoutine(routineId);
    if (!routine) {
      throw new RoutineServiceError("routine_not_found", `Routine "${routineId}" not found.`);
    }
    const summary = triggerSummary ?? `Manual trigger (${formatTriggerSummary(routine.trigger)})`;
    return executeRoutineHit({
      routine,
      triggerSummary: summary,
      triggerInput: `Manual run requested at ${new Date(now).toISOString()}.`,
      operationId: `rtn_manual_${routine.id}_${now}`,
      tainted: false,
      now,
    });
  }

  async function syncUnregisteredWebhookRoutes(): Promise<number> {
    if (!options.relayRegistry) return 0;
    const now = clock();
    let synced = 0;
    for (const routine of store.listRoutines()) {
      if (routine.trigger.kind !== "webhook") continue;
      const endpoint = store.getWebhookEndpointByRoutineId(routine.id);
      if (!endpoint || endpoint.relayRegistered) continue;
      const ok = await options.relayRegistry
        .registerRoute({
          routeId: endpoint.routeId,
          botId: endpoint.botId,
          environmentId: endpoint.environmentId,
          ingressPublicKey: endpoint.ingressPublicKey,
          tokenHash: endpoint.tokenHash,
        })
        .catch(() => false);
      if (ok) {
        store.setWebhookRelayRegistered(endpoint.routeId, true, now);
        synced += 1;
      }
    }
    return synced;
  }

  function getWebhookEndpointPublicMeta(routineId: string) {
    const endpoint = store.getWebhookEndpointByRoutineId(routineId);
    if (!endpoint) return undefined;
    return {
      routeId: endpoint.routeId,
      ingressPublicKey: endpoint.ingressPublicKey,
      tokenHash: endpoint.tokenHash,
      relayRegistered: endpoint.relayRegistered,
    };
  }

  // ---- Bot-proposed routine mutations (require explicit SettingsCard confirmation) ----

  function proposeCreate(input: CreateRoutineRequest): {
    readonly proposalId: string;
    readonly cardId?: string | undefined;
  } {
    if (input.trigger.kind === "schedule") {
      const err = validateScheduleTrigger(input.trigger);
      if (err) throw new RoutineServiceError("invalid_schedule", err);
    }
    const now = clock();
    const proposalId = `rprop_${randomBytes(6).toString("hex")}`;
    const payload = buildAutomationSettingPayload({
      proposalId,
      action: "create",
      name: input.name,
      triggerKind: input.trigger.kind,
      triggerSummary: formatTriggerSummary(input.trigger),
      instructions: input.instructions,
      modelSlot: input.modelSlot ?? "routineCheap",
      cooldownMs: input.cooldownMs ?? DEFAULT_ROUTINE_COOLDOWN_MS,
      enabled: input.enabled ?? true,
    });

    store.insertProposal({
      id: proposalId,
      botId: input.botId,
      cardId: null,
      action: "create",
      targetRoutineId: null,
      expectedVersion: null,
      proposalJson: JSON.stringify({ action: "create", input }),
      now,
    });

    const opened = options.onOpenAutomationSettingCard?.({
      botId: input.botId,
      proposalId,
      payload,
    });
    if (opened?.cardId) {
      store.attachProposalCardId(proposalId, opened.cardId);
    }
    return { proposalId, ...(opened?.cardId !== undefined && { cardId: opened.cardId }) };
  }

  function proposeUpdate(input: UpdateRoutineRequest): {
    readonly proposalId: string;
    readonly cardId?: string | undefined;
  } {
    const existing = store.getRoutine(input.routineId);
    if (!existing) {
      throw new RoutineServiceError("routine_not_found", `Routine "${input.routineId}" not found.`);
    }
    if (input.trigger?.kind === "schedule") {
      const err = validateScheduleTrigger(input.trigger);
      if (err) throw new RoutineServiceError("invalid_schedule", err);
    }
    const expectedVersion = input.expectedVersion ?? existing.version;
    const now = clock();
    const proposalId = `rprop_${randomBytes(6).toString("hex")}`;
    const previewTrigger: RoutineTrigger | RoutineTriggerInput = input.trigger ?? existing.trigger;

    const payload = buildAutomationSettingPayload({
      proposalId,
      action: "update",
      routineId: existing.id,
      expectedVersion,
      name: input.name ?? existing.name,
      triggerKind: previewTrigger.kind,
      triggerSummary: formatTriggerSummary(previewTrigger),
      instructions: input.instructions ?? existing.instructions,
      modelSlot: input.modelSlot ?? existing.modelSlot,
      cooldownMs: input.cooldownMs ?? existing.cooldownMs,
      enabled: input.enabled ?? existing.enabled,
    });

    store.insertProposal({
      id: proposalId,
      botId: existing.botId,
      cardId: null,
      action: "update",
      targetRoutineId: existing.id,
      expectedVersion,
      proposalJson: JSON.stringify({
        action: "update",
        input: { ...input, expectedVersion },
      }),
      now,
    });

    const opened = options.onOpenAutomationSettingCard?.({
      botId: existing.botId,
      proposalId,
      payload,
    });
    if (opened?.cardId) {
      store.attachProposalCardId(proposalId, opened.cardId);
    }
    return { proposalId, ...(opened?.cardId !== undefined && { cardId: opened.cardId }) };
  }

  function proposeDelete(input: {
    readonly routineId: string;
    readonly expectedVersion?: number | undefined;
  }): { readonly proposalId: string; readonly cardId?: string | undefined } {
    const existing = store.getRoutine(input.routineId);
    if (!existing) {
      throw new RoutineServiceError("routine_not_found", `Routine "${input.routineId}" not found.`);
    }
    const expectedVersion = input.expectedVersion ?? existing.version;
    const now = clock();
    const proposalId = `rprop_${randomBytes(6).toString("hex")}`;

    const payload = buildAutomationSettingPayload({
      proposalId,
      action: "delete",
      routineId: existing.id,
      expectedVersion,
      name: existing.name,
      triggerKind: existing.trigger.kind,
      triggerSummary: formatTriggerSummary(existing.trigger),
      instructions: existing.instructions,
      modelSlot: existing.modelSlot,
      cooldownMs: existing.cooldownMs,
      enabled: existing.enabled,
    });

    store.insertProposal({
      id: proposalId,
      botId: existing.botId,
      cardId: null,
      action: "delete",
      targetRoutineId: existing.id,
      expectedVersion,
      proposalJson: JSON.stringify({
        action: "delete",
        routineId: existing.id,
        expectedVersion,
      }),
      now,
    });

    const opened = options.onOpenAutomationSettingCard?.({
      botId: existing.botId,
      proposalId,
      payload,
    });
    if (opened?.cardId) {
      store.attachProposalCardId(proposalId, opened.cardId);
    }
    return { proposalId, ...(opened?.cardId !== undefined && { cardId: opened.cardId }) };
  }

  async function applyProposalByCardId(cardId: string): Promise<ApplyProposalResult> {
    const now = clock();
    const proposal = store.getProposalByCardId(cardId);
    if (!proposal) {
      return { ok: false, reason: "not_found", staleReason: "Automation proposal not found." };
    }
    if (proposal.status !== "pending") {
      return {
        ok: false,
        reason: "stale",
        staleReason: proposal.staleReason ?? "Stale request · already changed in Bot settings",
      };
    }

    const parsed = proposalPayloadSchema.safeParse(JSON.parse(proposal.proposalJson));
    if (!parsed.success) {
      store.settleProposal(proposal.id, "stale", now, "Invalid automation proposal.");
      return { ok: false, reason: "stale", staleReason: "Invalid automation proposal." };
    }

    const data = parsed.data;
    if (data.action === "create") {
      const created = await createRoutine(data.input);
      store.settleProposal(proposal.id, "applied", now);
      if (created.oneTimeWebhookUrl) {
        pendingProposalUrls.set(cardId, {
          oneTimeWebhookUrl: created.oneTimeWebhookUrl,
          routineId: created.routine.id,
        });
      }
      return {
        ok: true,
        action: "create",
        routine: created.routine,
        routineId: created.routine.id,
        ...(created.oneTimeWebhookUrl !== undefined && {
          oneTimeWebhookUrl: created.oneTimeWebhookUrl,
        }),
      };
    }

    if (data.action === "update") {
      const current = store.getRoutine(data.input.routineId);
      if (
        !current ||
        (proposal.expectedVersion !== null && current.version !== proposal.expectedVersion)
      ) {
        const staleReason = "Stale request · already changed in Bot settings";
        store.settleProposal(proposal.id, "stale", now, staleReason);
        return { ok: false, reason: "stale", staleReason };
      }
      try {
        const updated = await updateRoutine({
          ...data.input,
          ...(proposal.expectedVersion !== null && { expectedVersion: proposal.expectedVersion }),
        });
        store.settleProposal(proposal.id, "applied", now);
        return {
          ok: true,
          action: "update",
          routine: updated.routine,
          routineId: updated.routine.id,
          ...(updated.oneTimeWebhookUrl !== undefined && {
            oneTimeWebhookUrl: updated.oneTimeWebhookUrl,
          }),
        };
      } catch (error: unknown) {
        if (
          error instanceof RoutineServiceError &&
          (error.code === "version_conflict" || error.code === "routine_not_found")
        ) {
          const staleReason = "Stale request · already changed in Bot settings";
          store.settleProposal(proposal.id, "stale", now, staleReason);
          return { ok: false, reason: "stale", staleReason };
        }
        throw error;
      }
    }

    if (data.action === "toggle") {
      const current = store.getRoutine(data.routineId);
      if (!current || current.version !== data.expectedVersion) {
        const staleReason = "Stale request · already changed in Bot settings";
        store.settleProposal(proposal.id, "stale", now, staleReason);
        return { ok: false, reason: "stale", staleReason };
      }
      const toggled = toggleRoutine({
        routineId: data.routineId,
        enabled: data.enabled,
        expectedVersion: data.expectedVersion,
      });
      store.settleProposal(proposal.id, "applied", now);
      return { ok: true, action: "toggle", routine: toggled, routineId: toggled.id };
    }

    const current = store.getRoutine(data.routineId);
    if (!current || current.version !== data.expectedVersion) {
      const staleReason = "Stale request · already changed in Bot settings";
      store.settleProposal(proposal.id, "stale", now, staleReason);
      return { ok: false, reason: "stale", staleReason };
    }
    await deleteRoutine({ routineId: data.routineId, expectedVersion: data.expectedVersion });
    store.settleProposal(proposal.id, "applied", now);
    return { ok: true, action: "delete", routineId: data.routineId };
  }

  function rejectProposalByCardId(cardId: string): boolean {
    const proposal = store.getProposalByCardId(cardId);
    if (!proposal || proposal.status !== "pending") return false;
    store.settleProposal(proposal.id, "rejected", clock());
    return true;
  }

  function claimProposalWebhookUrl(cardId: string): {
    readonly oneTimeWebhookUrl: string | null;
    readonly routineId: string | null;
  } {
    const entry = pendingProposalUrls.get(cardId);
    if (!entry) return { oneTimeWebhookUrl: null, routineId: null };
    pendingProposalUrls.delete(cardId);
    return {
      oneTimeWebhookUrl: entry.oneTimeWebhookUrl,
      routineId: entry.routineId,
    };
  }

  // ---- Stage 6 Migration Helpers (`SIGO-379` `BotMigrationBundle`) ----

  function exportBotRoutines(botId: string): BotRoutinesMigrationBundle {
    const routines = store.listRoutines(botId);
    const entries: RoutineMigrationEntry[] = [];
    for (const routine of routines) {
      let endpoint: WebhookEndpointRecord | undefined;
      if (routine.trigger.kind === "webhook") {
        endpoint = store.getWebhookEndpointByRoutineId(routine.id);
      }
      entries.push({
        id: routine.id,
        name: routine.name,
        instructions: routine.instructions,
        trigger: routine.trigger,
        modelSlot: routine.modelSlot,
        enabled: routine.enabled,
        cooldownMs: routine.cooldownMs,
        ...(endpoint !== undefined && {
          webhookRoute: {
            routeId: endpoint.routeId,
            tokenHash: endpoint.tokenHash,
            urlOrigin: endpoint.urlOrigin,
            ...(endpoint.hmacHeader !== undefined && { hmacHeader: endpoint.hmacHeader }),
            hmacAlgorithm: endpoint.hmacAlgorithm,
            ...(endpoint.hmacSecret !== undefined && { hmacSecret: endpoint.hmacSecret }),
          },
        }),
      });
    }

    return {
      version: 1,
      botId,
      notificationsMuted: store.isBotMuted(botId),
      routines: entries,
    };
  }

  function applyPreparedBotRoutinesImport(
    prepared: PreparedBotRoutinesImport,
    importOptions?: {
      readonly targetBotId?: string | undefined;
      readonly tx?: SqliteExecutor | undefined;
    },
  ): ImportBotRoutinesResult {
    const { bundle, generatedKeysByRoutineId } = prepared;
    const now = clock();
    const botId = importOptions?.targetBotId ?? bundle.botId;
    const webhookRoutesToRepoint: RepointWebhookTarget[] = [];

    const applyImport = (tx: SqliteExecutor) => {
      store.setBotMuted(botId, bundle.notificationsMuted, now, tx);

      for (const entry of bundle.routines) {
        const existing = store.getRoutine(entry.id, tx);
        if (existing) {
          store.deleteRoutine(entry.id, undefined, tx);
        }

        const nextRunAt = initialNextRunAt(entry.id, entry.trigger, entry.enabled, now);
        store.insertRoutine(
          {
            id: entry.id,
            environmentId: store.environmentId,
            botId,
            name: entry.name,
            instructions: entry.instructions,
            trigger: entry.trigger,
            modelSlot: entry.modelSlot,
            enabled: entry.enabled,
            cooldownMs: entry.cooldownMs,
            nextRunAt,
            now,
          },
          tx,
        );

        if (entry.trigger.kind === "condition") {
          // Ensure migrated Condition routines start uninitialized so wake sets baseline without firing.
          store.saveConditionState(entry.id, createUninitializedConditionState(), now, tx);
        }

        if (entry.webhookRoute) {
          const keys = generatedKeysByRoutineId.get(entry.id);
          if (!keys) throw new Error(`Missing destination ingress key for routine "${entry.id}".`);
          store.upsertWebhookEndpoint(
            {
              routeId: entry.webhookRoute.routeId,
              routineId: entry.id,
              botId,
              environmentId: store.environmentId,
              tokenHash: entry.webhookRoute.tokenHash,
              urlOrigin: entry.webhookRoute.urlOrigin,
              ingressPublicKey: keys.ingressPublicKey,
              ingressPrivateKeyPkcs8Base64: keys.ingressPrivateKeyPkcs8Base64,
              ...(entry.webhookRoute.hmacSecret !== undefined && {
                hmacSecret: entry.webhookRoute.hmacSecret,
              }),
              ...(entry.webhookRoute.hmacHeader !== undefined && {
                hmacHeader: entry.webhookRoute.hmacHeader,
              }),
              hmacAlgorithm: entry.webhookRoute.hmacAlgorithm,
              relayRegistered: true,
              now,
            },
            tx,
          );
          webhookRoutesToRepoint.push({
            routeId: entry.webhookRoute.routeId,
            routineId: entry.id,
            botId,
            targetEnvironmentId: store.environmentId,
            targetIngressPublicKey: keys.ingressPublicKey,
          });
        }
      }
    };

    if (importOptions?.tx) {
      applyImport(importOptions.tx);
    } else {
      store.sqlite.transaction(applyImport);
    }

    return {
      importedCount: bundle.routines.length,
      webhookRoutesToRepoint,
    };
  }

  async function importBotRoutines(
    bundle: BotRoutinesMigrationBundle,
    importOptions?: {
      readonly targetBotId?: string | undefined;
      readonly tx?: SqliteExecutor | undefined;
    },
  ): Promise<ImportBotRoutinesResult> {
    const prepared = await prepareBotRoutinesImport(bundle);
    return applyPreparedBotRoutinesImport(prepared, importOptions);
  }

  return {
    store,
    environmentId: store.environmentId,
    listRoutines: (botId) => store.listRoutines(botId),
    getRoutine: (routineId) => store.getRoutine(routineId),
    listRecentOutputs: (routineId, limit) => store.listRecentOutputs(routineId, limit),
    createRoutine,
    updateRoutine,
    toggleRoutine,
    deleteRoutine,
    deleteRoutinesForBot,
    isBotNotificationsMuted,
    setBotNotificationsMuted,
    getNextScheduledWakeAt: () => store.getNextScheduledWakeAt(),
    resetConditionBaselinesOnWake: () => store.resetAllConditionBaselines(clock()),
    tickDueSchedules,
    checkConditions,
    ingestSealedWebhook,
    flushCoalescedDeliveries,
    runRoutineNow,
    syncUnregisteredWebhookRoutes,
    getWebhookEndpointPublicMeta,
    proposeCreate,
    proposeUpdate,
    proposeDelete,
    applyProposalByCardId,
    rejectProposalByCardId,
    claimProposalWebhookUrl,
    exportBotRoutines,
    prepareBotRoutinesImport,
    applyPreparedBotRoutinesImport,
    importBotRoutines,
  };
}
