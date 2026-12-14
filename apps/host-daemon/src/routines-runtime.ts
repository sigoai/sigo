import type { BotDecisionAnswer, BotDecisionCardView, BotSummary } from "@sigo/bots/contract";
import type { BotService, PreprocessedUserMessage } from "@sigo/bots/server";
import type { ConnectorService } from "@sigo/connectors/server";
import { subscriptionKeyForCli } from "@sigo/model-access/contract";
import type { ModelAccessService } from "@sigo/model-access/server";
import {
  buildWebhookHooksOrigin,
  scrubWebhookTokens,
  type RoutineSummary,
} from "@sigo/routines/contract";
import {
  createRoutineService,
  createRoutineStore,
  createRoutineVault,
  loadOrCreateRoutineVaultKey,
  type ConditionReading,
  type RepositoryConditionPort,
  type RoutineService,
} from "@sigo/routines/server";
import type { SkillService } from "@sigo/skills/server";
import type { SqliteStore } from "@sigo/sqlite-store";

import { createRelayWebhookBridge } from "./routines-relay-webhooks.ts";
import { createLocalRepositoryConditionPort } from "./routines-repository-conditions.ts";

export { createLocalRepositoryConditionPort } from "./routines-repository-conditions.ts";
export type { LocalRepositoryConditionPortOptions } from "./routines-repository-conditions.ts";

/** Optional overrides injected by Host daemon tests for deterministic clocks, probes, and push spies. */
export interface HostDaemonRoutinesTestOptions {
  readonly masterKey?: Uint8Array | undefined;
  readonly now?: (() => number) | undefined;
  readonly tickIntervalMs?: number | undefined;
  readonly repositoryConditions?: RepositoryConditionPort | undefined;
  readonly onRoutineNotification?: (input: {
    readonly botId: string;
    readonly routine: RoutineSummary;
    readonly triggerSummary: string;
    readonly outputText: string;
    readonly turnId?: string | undefined;
  }) => void;
  readonly fetchFn?: typeof globalThis.fetch | undefined;
}

export interface RoutinesRuntime {
  readonly service: RoutineService;
  /** Start the local background scheduler loop (due schedules, staggered condition checks, coalesced flush). */
  startScheduler(signal: AbortSignal): Promise<void>;
  /** Execute one scheduler pass immediately (due schedules, due conditions, queued webhook flush). */
  tickNow(): Promise<void>;
  /** True while a scheduler tick, webhook ingestion, route sync, or mailbox drain is in flight. */
  isBusy(): boolean;
  /** Called when Relay WebSocket becomes ready: drains queued sealed webhook deliveries and syncs routes. */
  onRelayReady(sendFrame: (frame: string) => void): void;
  /** Handle incoming Relay WebSocket control frames (`webhook:deliver `). Returns true if handled. */
  onRelayControlFrame(frame: string, sendFrame: (frame: string) => void): boolean;
  /** Pull and process pending sealed webhook deliveries via signed HTTP fallback. */
  drainRelayWebhookMailbox(): Promise<number>;
  /** Validate and apply an `automation` `SettingsCard` proposal before settlement (optimistic CAS). */
  beforeDecisionSettled(
    card: BotDecisionCardView,
    answer: BotDecisionAnswer,
  ): Promise<{ readonly ok: true } | { readonly ok: false; readonly staleReason: string }>;
  /** Handle `later` / cancel answers on `automation` `SettingsCard`s. */
  onDecisionSettled(card: BotDecisionCardView, answer: BotDecisionAnswer): void;
  /** Scrub accidental Webhook URLs or raw `wh_*` tokens pasted into chat before persistence or LLM submission. */
  scrubUserMessage(
    text: string,
    previous?: PreprocessedUserMessage,
  ): PreprocessedUserMessage | undefined;
}

function scrubUserMessageImpl(
  text: string,
  previous?: PreprocessedUserMessage,
): PreprocessedUserMessage | undefined {
  const scrubbedDisplay = scrubWebhookTokens(text);
  const scrubbedContent = previous ? scrubWebhookTokens(previous.content) : scrubbedDisplay;
  if (scrubbedDisplay.redactedCount === 0 && scrubbedContent.redactedCount === 0) {
    return previous;
  }
  return {
    content: scrubbedContent.scrubbedText,
    displayText: scrubbedDisplay.scrubbedText,
    ...(previous?.tainted !== undefined && { tainted: previous.tainted }),
    ...(previous?.taintSource !== undefined && { taintSource: previous.taintSource }),
  };
}

/**
 * Host daemon composition bridge wiring `@sigo/routines` with `@sigo/bots`, `@sigo/skills`,
 * `@sigo/connectors`, `@sigo/model-access`, and `apps/relay` `SealedWebhookMailbox` without
 * introducing horizontal imports between bounded contexts (ADR-0031).
 */
export function createRoutinesRuntime(deps: {
  readonly sqlite: SqliteStore;
  readonly stateDirectory: string;
  readonly environmentId: string;
  readonly getBots: () => BotService | undefined;
  readonly skills: SkillService;
  readonly connectors: ConnectorService;
  readonly modelAccess: ModelAccessService;
  readonly serviceOrigin: () => URL | undefined;
  readonly signEnvironmentMessage: (message: string) => Promise<string>;
  readonly onRoutineHitNotification?: (input: {
    readonly botId: string;
    readonly routine: RoutineSummary;
    readonly triggerSummary: string;
    readonly outputText: string;
    readonly turnId?: string | undefined;
  }) => void;
  readonly onBotMuteChanged?: ((botId: string, muted: boolean) => void) | undefined;
  readonly resetConditionBaselines?: boolean | undefined;
  readonly onActivityChanged?: (() => void) | undefined;
  readonly testOptions?: HostDaemonRoutinesTestOptions | undefined;
}): RoutinesRuntime {
  const clock = deps.testOptions?.now ?? (() => Date.now());
  const fetchFn = deps.testOptions?.fetchFn ?? globalThis.fetch;
  const masterKey = deps.testOptions?.masterKey ?? loadOrCreateRoutineVaultKey(deps.stateDirectory);
  const vault = createRoutineVault(masterKey);
  const store = createRoutineStore({
    sqlite: deps.sqlite,
    vault,
    environmentId: deps.environmentId,
  });

  const repositoryConditions =
    deps.testOptions?.repositoryConditions ?? createLocalRepositoryConditionPort(clock);

  let inFlightCount = 0;
  function trackActivity<T>(run: () => Promise<T>): Promise<T> {
    inFlightCount += 1;
    deps.onActivityChanged?.();
    return run().finally(() => {
      inFlightCount = Math.max(0, inFlightCount - 1);
      deps.onActivityChanged?.();
    });
  }

  const webhooks = createRelayWebhookBridge({
    service: () => service,
    environmentId: deps.environmentId,
    serviceOrigin: deps.serviceOrigin,
    signEnvironmentMessage: deps.signEnvironmentMessage,
    now: clock,
    fetch: fetchFn,
    trackActivity,
  });
  const service = createRoutineService({
    store,
    now: clock,
    relayRegistry: webhooks.registry,
    repositoryConditions,
    defaultHooksOrigin: () => buildWebhookHooksOrigin(deps.serviceOrigin()?.origin),
    connectorConditions: {
      async readConnectorCondition(input): Promise<ConditionReading> {
        const reading = await deps.connectors.readCondition({
          botId: input.botId,
          connectionId: input.connectionId,
          toolName: input.toolName,
          args: input.args,
          metric: input.metric,
        });
        return {
          value: reading.value,
          fingerprint: String(reading.value),
          summary: `${reading.connectorId} ${reading.metric}: ${reading.value}`,
          details: { items: reading.items.slice(0, 10) },
          checkedAt: reading.checkedAt,
        };
      },
    },
    quota: {
      checkSlotQuota(botId, modelSlot) {
        const slots = deps.modelAccess.getBotModel(botId);
        const target = modelSlot === "routineCheap" ? slots?.routineCheap : slots?.brain;
        if (target?.mode !== "subscription_cli") return { exhausted: false };
        const subscriptionKey = subscriptionKeyForCli(target.cliKind ?? "claude-code");
        return {
          exhausted: deps.modelAccess.quota.isExhausted(subscriptionKey),
          subscriptionKey,
        };
      },
      enqueueQuotaEvent(input) {
        deps.modelAccess.enqueueQuotaEvent({
          subscriptionKey: input.subscriptionKey,
          botId: input.botId,
          routineId: input.routineId,
          source: input.source,
          entityKey: input.entityKey,
          payload: input.payload,
        });
      },
    },
    execution: {
      loadRoutineContext(botId) {
        const bots = deps.getBots();
        const detail = bots?.getBot(botId);
        if (!bots || !detail) {
          return {
            botActive: false,
            botBusy: false,
            activeDecisions: [],
            recentUserMessages: [],
          };
        }
        const mirror = bots.getCompactionMirror(botId);
        const afterSeq = mirror?.compactedThroughSeq ?? 0;
        const recentUserMessages = detail.items
          .filter(
            (item): item is Extract<(typeof detail.items)[number], { kind: "user_message" }> =>
              item.kind === "user_message" && item.seq > afterSeq,
          )
          .map((item) => ({
            seq: item.seq,
            text: item.text,
            createdAt: item.createdAt,
          }));
        const activeDecisions: Array<{
          readonly id: string;
          readonly kind: string;
          readonly title: string;
          readonly taskNumber?: number | undefined;
          readonly createdAt: number;
        }> = [];
        for (const card of detail.decisionCards) {
          if (card.status !== "pending") continue;
          activeDecisions.push({
            id: card.id,
            kind: card.kind,
            title: card.payload.title,
            ...(card.taskNumber !== undefined && { taskNumber: card.taskNumber }),
            createdAt: card.createdAt,
          });
        }
        const soul = detail.documents.find((d) => d.kind === "soul")?.content;
        const memory = detail.documents.find((d) => d.kind === "memory")?.content;
        const catalog = deps.skills.getSkillCatalog({ botId });
        return {
          botActive: detail.bot.status === "active",
          botBusy: bots.isBotBusy(botId),
          ...(soul !== undefined && { soul }),
          ...(memory !== undefined && { memory }),
          ...(mirror !== undefined && { compactionMirror: mirror }),
          activeDecisions,
          recentUserMessages,
          ...(catalog.promptText ? { skillCatalogPrompt: catalog.promptText } : {}),
        };
      },
      async executeRoutineTurn({ botId, routine, view, operationId, triggerSummary }) {
        const bots = deps.getBots();
        if (!bots) return { executed: false, reason: "bots_unavailable" };
        return bots.executeSystemTurn({
          botId,
          operationId,
          promptText: view.promptText,
          activitySummary: `Routine "${routine.name}": ${triggerSummary}`,
          modelSlot: routine.modelSlot,
          promptSectionsOverride: view.sections,
          tainted: view.tainted,
          ...(view.tainted && { taintSource: `routine:${routine.name}` }),
        });
      },
      onNotifyRoutineHit(input) {
        deps.onRoutineHitNotification?.(input);
        deps.testOptions?.onRoutineNotification?.(input);
      },
    },
    ...(deps.onBotMuteChanged !== undefined && { onBotMuteChanged: deps.onBotMuteChanged }),
    onOpenAutomationSettingCard({ botId, proposalId, payload }) {
      const bots = deps.getBots();
      if (!bots) return undefined;
      const opened = bots.openDecisionCard({
        botId,
        kind: "setting",
        intentKey: `routine:proposal:${proposalId}`,
        payload,
      });
      return { cardId: opened.card.id };
    },
    onExpireStaleProposalCard({ botId, cardId, staleReason }) {
      deps.getBots()?.expireDecisionCard(botId, cardId, staleReason);
    },
  });

  // On Host daemon cold boot, reset all Condition routines to `uninitialized` so the first check
  // establishes a fresh `Armed` baseline without spuriously firing after downtime (SIGO-377).
  // On-demand Runtime wakes within the same Host daemon pass `resetConditionBaselines: false`
  // so armed baselines survive idle exit and fire when thresholds cross (SIGO-767).
  if (deps.resetConditionBaselines !== false) {
    service.resetConditionBaselinesOnWake();
  }

  let activeTick: Promise<void> | undefined;

  async function runTick(signal?: AbortSignal): Promise<void> {
    if (activeTick || signal?.aborted) return activeTick ?? Promise.resolve();
    const run = trackActivity(async () => {
      try {
        await service.tickDueSchedules();
        if (signal?.aborted) return;
        await service.checkConditions();
        if (signal?.aborted) return;
        const bots = deps.getBots();
        if (bots) {
          for (const routine of service.listRoutines()) {
            if (signal?.aborted) break;
            if (!routine.enabled) continue;
            if (!bots.isBotBusy(routine.botId)) {
              await service.flushCoalescedDeliveries(routine.id);
            }
          }
        }
      } catch {
        // Scheduler ticks are best-effort and isolate transient errors.
      }
    }).finally(() => {
      activeTick = undefined;
    });
    activeTick = run;
    return run;
  }

  async function startScheduler(signal: AbortSignal): Promise<void> {
    const tickMs = deps.testOptions?.tickIntervalMs ?? 5_000;
    if (!signal.aborted) {
      void runTick(signal);
    }

    return new Promise<void>((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      const timer = setInterval(() => {
        void runTick(signal);
      }, tickMs);
      timer.unref();
      signal.addEventListener(
        "abort",
        () => {
          clearInterval(timer);
          void (activeTick ?? Promise.resolve()).finally(resolve);
        },
        { once: true },
      );
    });
  }

  async function beforeDecisionSettled(
    card: BotDecisionCardView,
    answer: BotDecisionAnswer,
  ): Promise<{ readonly ok: true } | { readonly ok: false; readonly staleReason: string }> {
    if (card.kind !== "setting" || card.payload.settingKind !== "automation") {
      return { ok: true };
    }
    if (!("decision" in answer) || answer.decision !== "confirm") {
      return { ok: true };
    }
    const applied = await service.applyProposalByCardId(card.id);
    if (applied.ok) {
      return { ok: true };
    }
    if (applied.reason === "not_found") {
      return { ok: true };
    }
    return { ok: false, staleReason: applied.staleReason };
  }

  function onDecisionSettled(card: BotDecisionCardView, answer: BotDecisionAnswer): void {
    if (card.kind !== "setting" || card.payload.settingKind !== "automation") return;
    if ("decision" in answer && answer.decision === "later") {
      service.rejectProposalByCardId(card.id);
    }
  }

  return {
    service,
    startScheduler,
    tickNow: () => runTick(),
    isBusy: () => inFlightCount > 0,
    onRelayReady: (sendFrame) => webhooks.onRelayReady(sendFrame),
    onRelayControlFrame: (frame, sendFrame) => webhooks.onControlFrame(frame, sendFrame),
    drainRelayWebhookMailbox: () => webhooks.drainMailbox(),
    beforeDecisionSettled,
    onDecisionSettled,
    scrubUserMessage: scrubUserMessageImpl,
  };
}

export type { BotSummary };
