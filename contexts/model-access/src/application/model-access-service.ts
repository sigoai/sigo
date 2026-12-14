import {
  autoPickedCodingPlan,
  codingPlanTarget,
  pickRecommendedCodingCli,
  subscriptionKeyForCli,
  type CoalescedQuotaEvent,
  type DetectedCliAgent,
  type GetQuotaResponse,
  type ModelAccessOverviewResponse,
  type ModelReadiness,
  type ModelSlotConfig,
  type QuotaWindowState,
  type UpdateModelSlotsRequest,
} from "../contract.ts";
import { resolveBotModel } from "../domain/bot-model-resolution.ts";
import { ModelAccessError } from "../domain/model-access-error.ts";
import { botModelReadiness, codingPlanReadiness } from "../domain/model-readiness.ts";
import { loadOrCreateMasterKey } from "../infrastructure/envelope-crypto.ts";
import {
  probeHostRuntimes,
  undiscoveredHostRuntimes,
  type HostRuntime,
  type HostRuntimeProbe,
} from "../infrastructure/host-runtime-discovery.ts";
import { createModelAccessStore } from "../infrastructure/model-access-store.ts";
import { createCustomEndpointOperations } from "./model-access-credential-probe.ts";
import { createCredentialOperations } from "./model-access-credentials.ts";
import type {
  DecryptedModelCredential,
  ModelAccessService,
  ModelAccessServiceOptions,
} from "./model-access-service-types.ts";
import {
  createQuotaManager,
  type EnqueueQuotaEventInput,
  type ReportQuotaExhaustedInput,
} from "./quota-manager.ts";

export type { DecryptedModelCredential, ModelAccessService, ModelAccessServiceOptions };

export function createModelAccessService(options: ModelAccessServiceOptions): ModelAccessService {
  const clock = options.now ?? (() => Date.now());
  const masterKey = options.masterKey ?? loadOrCreateMasterKey(options.stateDirectory);
  const store = createModelAccessStore(options.sqlite, options.environmentId, masterKey);

  const quota = createQuotaManager({
    store,
    now: clock,
    ...(options.timerScheduler !== undefined && { timerScheduler: options.timerScheduler }),
    ...(options.onQuotaExhausted !== undefined && { onQuotaExhausted: options.onQuotaExhausted }),
    ...(options.onQuotaResume !== undefined && { onQuotaResume: options.onQuotaResume }),
  });

  function currentDetectedClis(): DetectedCliAgent[] {
    const stored = store.listCliDetections();
    return stored.length > 0 ? stored : undiscoveredHostRuntimes(clock());
  }

  function readinessInputsChanged(): void {
    options.onReadinessInputsChanged?.();
  }

  function readinessOf(botId: string): ModelReadiness {
    return botModelReadiness({
      selection: store.getBotModel(botId),
      discovery: store.listCliDetections(),
      credentials: store.listCredentials(),
      quotaWindows: store.listQuotaWindows(),
    });
  }

  const serviceCtx = {
    store,
    options,
    clock,
    readinessOf,
    readinessInputsChanged,
  };

  /** Concurrent callers (Bot runtime load, the Create menu) share one login shell probe. */
  let probing: Promise<HostRuntimeProbe | undefined> | undefined;
  let latestRuntimes: readonly HostRuntime[] | undefined;
  function probe(): Promise<HostRuntimeProbe | undefined> {
    probing ??= probeHostRuntimes({ shell: options.loginShell, now: clock })
      .then((result) => {
        if (result) {
          latestRuntimes = result.runtimes;
          store.saveCliDetections(result.codingPlans);
          readinessInputsChanged();
        }
        return result;
      })
      .finally(() => {
        probing = undefined;
      });
    return probing;
  }

  return {
    environmentId: options.environmentId,
    store,
    quota,
    ...createCredentialOperations(serviceCtx),
    ...createCustomEndpointOperations(serviceCtx),

    async refreshHostRuntimes(refresh) {
      if (refresh?.fresh && probing) await probing.catch(() => undefined);
      return (await probe())?.runtimes;
    },

    async detectCliAgents() {
      const detectedClis = (await probe())?.codingPlans ?? currentDetectedClis();
      return {
        detectedClis,
        recommendedCodingCli: pickRecommendedCodingCli(detectedClis),
      };
    },

    getOverview(botId?: string): ModelAccessOverviewResponse {
      const discovery = store.listCliDetections();
      const credentials = store.listCredentials();
      const quotaWindows = store.listQuotaWindows();
      const botModels = store.listBotModels();
      const botModel = botId ? store.getBotModel(botId) : undefined;
      return {
        environmentId: options.environmentId,
        credentials,
        detectedClis: currentDetectedClis(),
        codingPlans: codingPlanReadiness({ discovery, credentials, quotaWindows }),
        ...(botModel !== undefined && { botModel }),
        botModels,
        ...(botId !== undefined && { readiness: readinessOf(botId) }),
        quotaWindows,
      };
    },

    botModelReadiness: readinessOf,

    getBotModel(botId: string): ModelSlotConfig | undefined {
      return store.getBotModel(botId);
    },

    listBotModels(): ModelSlotConfig[] {
      return store.listBotModels();
    },

    updateSlots(request: UpdateModelSlotsRequest) {
      const existing = store.getBotModel(request.botId);
      const brain = request.brain ?? existing?.brain;
      if (!brain) {
        throw new ModelAccessError({
          kind: "invalid_request",
          code: "bot_model_required",
          message: "Choose a Bot model before setting the Routine model.",
          retryable: false,
        });
      }
      // Routines follow the Bot model unless the owner set a Routine model on its own (ADR-0057).
      const routineCheap = request.routineCheap ?? store.getRoutineModelOverride(request.botId);
      const slots = store.upsertBotModel({
        botId: request.botId,
        brain,
        ...(routineCheap !== undefined && { routineCheap }),
        now: clock(),
      });
      if (
        brain.mode === "byok_api" ||
        brain.mode === "custom_https" ||
        routineCheap?.mode === "byok_api" ||
        routineCheap?.mode === "custom_https"
      ) {
        options.onCredentialsChanged?.();
      }
      readinessInputsChanged();
      return { slots, readiness: readinessOf(request.botId) };
    },

    deleteBotModel(botId: string): void {
      store.deleteBotModel(botId);
    },

    pickModelForNewBot(botId: string): ModelReadiness {
      if (store.getBotModel(botId) === undefined) {
        const picked = autoPickedCodingPlan(
          codingPlanReadiness({
            discovery: store.listCliDetections(),
            credentials: store.listCredentials(),
            quotaWindows: store.listQuotaWindows(),
          }),
        );
        if (picked) {
          store.upsertBotModel({ botId, brain: codingPlanTarget(picked.codingPlan), now: clock() });
          readinessInputsChanged();
        }
      }
      return readinessOf(botId);
    },

    listCliDetections() {
      return store.listCliDetections();
    },

    latestHostRuntimes() {
      return latestRuntimes;
    },

    resolveBotModel({ botId, slot, registeredProviders }) {
      return resolveBotModel({
        selection: store.getBotModel(botId),
        slot,
        discovery: store.listCliDetections(),
        credentials: store.listCredentials(),
        exhaustedSubscriptions: quota.exhaustedSubscriptionKeys(),
        registeredProviders,
      });
    },

    getQuotaSnapshot(): GetQuotaResponse {
      return quota.getSnapshot();
    },

    reportQuotaExhausted(input: ReportQuotaExhaustedInput): QuotaWindowState {
      const window = quota.reportExhausted(input);
      readinessInputsChanged();
      return window;
    },

    enqueueQuotaEvent(input: EnqueueQuotaEventInput): CoalescedQuotaEvent {
      return quota.enqueueEvent(input);
    },

    async clearQuotaWindow(subscriptionKey: string) {
      const result = await quota.clearWindow(subscriptionKey);
      readinessInputsChanged();
      return { window: result.window, flushedBatches: result.batches.length };
    },

    getNextWakeAt(): number | undefined {
      return quota.getNextWakeAt();
    },

    waitForPendingWake(): Promise<void> {
      return quota.waitForPendingWake();
    },

    close(): void {
      quota.close();
    },
  };
}

/** Convenience helper returning the subscription quota key for a slot if backed by a personal CLI subscription. */
export function subscriptionKeyForSlot(slots: ModelSlotConfig): string | undefined {
  if (slots.brain.mode !== "subscription_cli") return undefined;
  return subscriptionKeyForCli(slots.brain.cliKind ?? "claude-code");
}
