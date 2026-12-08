import { createHash, randomBytes } from "node:crypto";

import type { BotDecisionAnswer, BotDecisionCardView, BotSummary } from "@sigo/bots/contract";
import type {
  BotService,
  DefaultBotResponderRequest,
  DefaultBotResponderStep,
  PreprocessedUserMessage,
} from "@sigo/bots/server";
import {
  environmentWebhookAckPath,
  environmentWebhookMailboxPath,
  RELAY_WEBHOOK_ACK,
  RELAY_WEBHOOK_DELIVER,
  RELAY_WEBHOOK_DRAIN,
  sealedWebhookDeliverySchema,
  WEBHOOK_ROUTES_PATH,
  webhookMailboxResponseSchema,
} from "@sigo/cloud-environments/contract";
import type { ConnectorService } from "@sigo/connectors/server";
import { createReadOnlyGitRunner, type ReadOnlyGitRunner } from "@sigo/environment/server";
import { subscriptionKeyForCli } from "@sigo/model-access/contract";
import type { ModelAccessService } from "@sigo/model-access/server";
import { ENVIRONMENT_REQUEST_SCHEME, environmentRequestMessage } from "@sigo/relay/contract";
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
  type RelayWebhookRegistryPort,
  type RepositoryConditionPort,
  type RoutineService,
} from "@sigo/routines/server";
import type { SkillService } from "@sigo/skills/server";
import type { SqliteStore } from "@sigo/sqlite-store";

const REPOSITORY_CONDITION_TIMEOUT_MS = 5_000;

/** Optional overrides injected by Companion tests for deterministic clocks, probes, and push spies. */
export interface CompanionRoutinesTestOptions {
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

export interface LocalRepositoryConditionPortOptions {
  readonly git?: ReadOnlyGitRunner | undefined;
  readonly timeoutMs?: number | undefined;
}

function isNoUpstreamGitError(stderr: string): boolean {
  return /no upstream|does not point to a branch|unknown revision/i.test(stderr);
}

function unavailableConditionReading(
  metric: string,
  repoPath: string,
  reason: string,
  checkedAt: number,
): ConditionReading {
  return {
    value: null,
    fingerprint: null,
    summary: `Repository ${metric} unavailable (${reason}) in ${repoPath}`,
    details: { unavailable: true, reason },
    checkedAt,
  };
}

/** Default local read-only Git condition reader (zero LLM calls, zero writes, hardened runner). */
export function createLocalRepositoryConditionPort(
  now: () => number,
  options: LocalRepositoryConditionPortOptions = {},
): RepositoryConditionPort {
  const git =
    options.git ??
    createReadOnlyGitRunner({ timeoutMs: options.timeoutMs ?? REPOSITORY_CONDITION_TIMEOUT_MS });
  return {
    async readRepositoryCondition({ repoPath, metric }): Promise<ConditionReading> {
      const checkedAt = now();
      if (metric === "dirty_files") {
        const result = await git.run(["status", "--porcelain"], repoPath);
        if (!result.ok) {
          return unavailableConditionReading(metric, repoPath, result.reason, checkedAt);
        }
        const count = result.stdout.split("\n").filter((line) => line.trim().length > 0).length;
        return {
          value: count,
          fingerprint: String(count),
          summary: `${count} modified ${count === 1 ? "file" : "files"} in ${repoPath}`,
          checkedAt,
        };
      }
      if (metric === "behind_count") {
        const result = await git.run(["rev-list", "--count", "HEAD..@{u}"], repoPath);
        let count = 0;
        if (result.ok) {
          const parsed = Number.parseInt(result.stdout.trim(), 10);
          if (Number.isFinite(parsed) && parsed >= 0) count = parsed;
        } else if (result.reason === "failed" && isNoUpstreamGitError(result.stderr)) {
          // Branch may not have an upstream tracking branch configured yet.
          count = 0;
        } else {
          return unavailableConditionReading(metric, repoPath, result.reason, checkedAt);
        }
        return {
          value: count,
          fingerprint: String(count),
          summary: `${count} commits behind upstream in ${repoPath}`,
          checkedAt,
        };
      }
      if (metric === "branch_changed") {
        const result = await git.run(["rev-parse", "--abbrev-ref", "HEAD"], repoPath);
        if (!result.ok) {
          return unavailableConditionReading(metric, repoPath, result.reason, checkedAt);
        }
        const branch = result.stdout.trim();
        if (branch.length === 0) {
          return unavailableConditionReading(metric, repoPath, "failed", checkedAt);
        }
        return {
          value: null,
          fingerprint: branch,
          summary: `Current branch is ${branch}`,
          checkedAt,
        };
      }
      // `ci_failed` / `open_prs` fall back to 0 locally when no remote status probe is attached.
      return {
        value: 0,
        fingerprint: "0",
        summary: `${metric} = 0`,
        checkedAt,
      };
    },
  };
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
 * Companion composition bridge wiring `@sigo/routines` with `@sigo/bots`, `@sigo/skills`,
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
  readonly testOptions?: CompanionRoutinesTestOptions | undefined;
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

  async function buildSignedEnvAuthHeader(
    method: string,
    path: string,
    body: string,
  ): Promise<string> {
    const timestamp = clock();
    const bodyDigest = createHash("sha256").update(body).digest("base64url");
    const msg = environmentRequestMessage({ method, path, timestamp, bodyDigest });
    const sig = await deps.signEnvironmentMessage(msg);
    return `${ENVIRONMENT_REQUEST_SCHEME} ${timestamp}.${sig}`;
  }

  const relayRegistry: RelayWebhookRegistryPort = {
    async registerRoute(input): Promise<boolean> {
      const origin = deps.serviceOrigin();
      if (!origin) return false;
      const body = JSON.stringify(input);
      const auth = await buildSignedEnvAuthHeader("POST", WEBHOOK_ROUTES_PATH, body);
      const res = await fetchFn(new URL(WEBHOOK_ROUTES_PATH, origin), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: auth,
        },
        body,
      });
      return res.ok;
    },
    async deleteRoute(): Promise<void> {
      // Relay route deletion requires an account session or environment cleanup; local endpoint removal stops intake immediately.
    },
  };

  const repositoryConditions =
    deps.testOptions?.repositoryConditions ?? createLocalRepositoryConditionPort(clock);

  const service = createRoutineService({
    store,
    now: clock,
    relayRegistry,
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
        const slots = deps.modelAccess.getEffectiveSlots(botId);
        const target = modelSlot === "routineCheap" ? slots.routineCheap : slots.brain;
        if (target.mode !== "subscription_cli") return { exhausted: false };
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

  // On Companion startup/wake, reset all Condition routines to `uninitialized` so the first check
  // establishes a fresh `Armed` baseline without spuriously firing on wake (SIGO-377).
  service.resetConditionBaselinesOnWake();

  async function drainRelayWebhookMailbox(): Promise<number> {
    const origin = deps.serviceOrigin();
    if (!origin) return 0;
    const path = environmentWebhookMailboxPath(deps.environmentId);
    const auth = await buildSignedEnvAuthHeader("GET", path, "");
    const res = await fetchFn(new URL(path, origin), {
      method: "GET",
      headers: { Authorization: auth },
    });
    if (!res.ok) return 0;
    const parsed = webhookMailboxResponseSchema.safeParse(await res.json());
    if (!parsed.success) return 0;

    let processed = 0;
    for (const delivery of parsed.data.deliveries) {
      const result = await service.ingestSealedWebhook(delivery);
      if (result.ack) {
        const ackPath = environmentWebhookAckPath(deps.environmentId, delivery.deliveryId);
        const ackAuth = await buildSignedEnvAuthHeader("POST", ackPath, "");
        await fetchFn(new URL(ackPath, origin), {
          method: "POST",
          headers: { Authorization: ackAuth },
        }).catch(() => undefined);
      }
      processed += 1;
    }
    return processed;
  }

  function onRelayReady(sendFrame: (frame: string) => void): void {
    void service.syncUnregisteredWebhookRoutes().catch(() => undefined);
    sendFrame(RELAY_WEBHOOK_DRAIN);
    void drainRelayWebhookMailbox().catch(() => undefined);
  }

  function onRelayControlFrame(frame: string, sendFrame: (frame: string) => void): boolean {
    if (!frame.startsWith(RELAY_WEBHOOK_DELIVER)) return false;
    const rawJson = frame.slice(RELAY_WEBHOOK_DELIVER.length);
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawJson);
    } catch {
      return true;
    }
    const parsed = sealedWebhookDeliverySchema.safeParse(parsedJson);
    if (!parsed.success) return true;

    void service
      .ingestSealedWebhook(parsed.data)
      .then((res) => {
        if (res.ack) {
          sendFrame(`${RELAY_WEBHOOK_ACK}${parsed.data.deliveryId}`);
        }
      })
      .catch(() => {
        // Leave unacked so the next reconnect/drain retries delivery safely.
      });
    return true;
  }

  async function startScheduler(signal: AbortSignal): Promise<void> {
    const tickMs = deps.testOptions?.tickIntervalMs ?? 5_000;
    let ticking = false;

    const runTick = async () => {
      if (ticking || signal.aborted) return;
      ticking = true;
      try {
        await service.tickDueSchedules();
        await service.checkConditions();
        const bots = deps.getBots();
        if (bots) {
          for (const routine of service.listRoutines()) {
            if (!routine.enabled) continue;
            if (!bots.isBotBusy(routine.botId)) {
              await service.flushCoalescedDeliveries(routine.id);
            }
          }
        }
      } catch {
        // Scheduler ticks are best-effort and isolate transient errors.
      } finally {
        ticking = false;
      }
    };

    return new Promise<void>((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      const timer = setInterval(() => {
        void runTick();
      }, tickMs);
      timer.unref();
      signal.addEventListener(
        "abort",
        () => {
          clearInterval(timer);
          resolve();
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
    onRelayReady,
    onRelayControlFrame,
    drainRelayWebhookMailbox,
    beforeDecisionSettled,
    onDecisionSettled,
    scrubUserMessage: scrubUserMessageImpl,
  };
}

/**
 * Wrap the default Bot responder so conversational prompts like `"create a daily routine"` or
 * `"set up a webhook routine"` invoke `propose_routine_create` and open an inline `SettingsCard`.
 */
export function createRoutineAwareBotResponder(
  baseResponder: (request: DefaultBotResponderRequest) => DefaultBotResponderStep,
): (request: DefaultBotResponderRequest) => DefaultBotResponderStep {
  return (request) => {
    const lastMsg = request.messages[request.messages.length - 1];
    if (
      lastMsg?.role === "toolResult" &&
      (lastMsg.toolName === "propose_routine_create" ||
        lastMsg.toolName === "propose_routine_update" ||
        lastMsg.toolName === "propose_routine_delete" ||
        lastMsg.toolName === "list_routines")
    ) {
      return {
        kind: "text",
        text: lastMsg.text,
      };
    }

    if (lastMsg?.role === "user") {
      const text = lastMsg.text.trim();
      if (/\blist\s+routines\b/i.test(text) && request.toolNames.includes("list_routines")) {
        return {
          kind: "tool_call",
          id: `rtn_list_${randomBytes(4).toString("hex")}`,
          name: "list_routines",
          args: {},
        };
      }
      if (
        /\b(create|set up|schedule|add)\b.*\b(webhook)\b.*\b(routine|trigger|automation)?\b/i.test(
          text,
        ) &&
        request.toolNames.includes("propose_routine_create")
      ) {
        return {
          kind: "tool_call",
          id: `rtn_wh_${randomBytes(4).toString("hex")}`,
          name: "propose_routine_create",
          args: {
            name: "Inbound webhook triage",
            instructions: text,
            trigger: { kind: "webhook" },
            modelSlot: "routineCheap",
          },
        };
      }
      if (
        /\b(create|set up|schedule|add)\b.*\b(routine|cron|daily|hourly|automation)\b/i.test(
          text,
        ) &&
        request.toolNames.includes("propose_routine_create")
      ) {
        const isHourly = /\bhourly\b/i.test(text);
        return {
          kind: "tool_call",
          id: `rtn_sched_${randomBytes(4).toString("hex")}`,
          name: "propose_routine_create",
          args: {
            name: isHourly ? "Hourly check-in" : "Daily triage",
            instructions: text,
            trigger: {
              kind: "schedule",
              scheduleKind: "cron",
              cron: isHourly ? "0 * * * *" : "0 9 * * 1-5",
              timezone: "UTC",
            },
            modelSlot: "routineCheap",
          },
        };
      }
    }

    return baseResponder(request);
  };
}

export type { BotSummary };
