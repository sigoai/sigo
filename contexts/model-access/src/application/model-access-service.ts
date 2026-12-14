import type { SqliteStore } from "@sigo/sqlite-store";

import {
  autoPickedCodingPlan,
  codingPlanTarget,
  getModelProvider,
  pickRecommendedCodingCli,
  subscriptionKeyForCli,
  type CoalescedQuotaEvent,
  type CodingCliChoice,
  type ConnectCustomEndpointRequest,
  type ConnectCustomEndpointResponse,
  type ConnectModelCredentialRequest,
  type ConnectModelCredentialResponse,
  type ConsolidatedWakeBatch,
  type CredentialBalanceResult,
  type DetectedCliAgent,
  type DisconnectModelCredentialRequest,
  type DisconnectModelCredentialResponse,
  type DiscoverCustomModelsRequest,
  type DiscoverCustomModelsResponse,
  type GetCredentialBalanceRequest,
  type GetQuotaResponse,
  type ListedModelProviderId,
  type ModelAccessOverviewResponse,
  type ModelCredentialStatus,
  type ModelCredentialSummary,
  type ModelReadiness,
  type ModelSlotConfig,
  type ModelSlotKind,
  type ProviderEndpointRegion,
  type QuotaWindowState,
  type RecheckModelCredentialRequest,
  type RecheckModelCredentialResponse,
  type ReplaceModelCredentialRequest,
  type ReplaceModelCredentialResponse,
  type UpdateModelSlotsRequest,
  type UpsertModelCredentialRequest,
} from "../contract.ts";
import { resolveBotModel, type BotModelResolution } from "../domain/bot-model-resolution.ts";
import type { HostLookupFn } from "../domain/endpoint-guard.ts";
import { ModelAccessError } from "../domain/model-access-error.ts";
import { botModelReadiness, codingPlanReadiness } from "../domain/model-readiness.ts";
import { fetchCredentialBalance } from "../infrastructure/balance-fetch.ts";
import {
  discoverCustomEndpointModels,
  probeCustomEndpoint,
} from "../infrastructure/custom-discovery.ts";
import { probeCustomOpenAiEndpoint } from "../infrastructure/endpoint-probe.ts";
import { loadOrCreateMasterKey } from "../infrastructure/envelope-crypto.ts";
import {
  probeHostRuntimes,
  undiscoveredHostRuntimes,
  type HostRuntime,
  type HostRuntimeProbe,
  type LoginShellPort,
} from "../infrastructure/host-runtime-discovery.ts";
import {
  createModelAccessStore,
  type ModelAccessStore,
} from "../infrastructure/model-access-store.ts";
import { probeModelProvider } from "../infrastructure/provider-probe.ts";
import {
  createQuotaManager,
  type EnqueueQuotaEventInput,
  type QuotaManager,
  type QuotaTimerScheduler,
  type ReportQuotaExhaustedInput,
} from "./quota-manager.ts";

export interface ModelAccessServiceOptions {
  readonly sqlite: SqliteStore;
  readonly environmentId: string;
  readonly stateDirectory: string;
  /** Optional injected 32-byte master key (defaults to `$SIGO_STATE_DIR/model-master.key`). */
  readonly masterKey?: Uint8Array | undefined;
  /** The environment's login shell, which host runtime discovery runs in (ADR-0057). */
  readonly loginShell: LoginShellPort;
  /** Injectable fetch function for provider and custom endpoint tool-call probes. */
  readonly fetchFn?: typeof globalThis.fetch | undefined;
  /** Optional base URL overrides per listed provider (for local HTTP endpoint overrides). */
  readonly providerBaseUrls?: Partial<Record<ListedModelProviderId, string>> | undefined;
  /** Injectable DNS lookup for SSRF guard testing. */
  readonly lookupHost?: HostLookupFn | undefined;
  /** Strictly for automated loopback HTTPS provider stub tests. */
  readonly allowLoopbackForTests?: boolean | undefined;
  readonly timerScheduler?: QuotaTimerScheduler | undefined;
  readonly onQuotaExhausted?: ((window: QuotaWindowState) => void | Promise<void>) | undefined;
  readonly onQuotaResume?:
    | ((batches: readonly ConsolidatedWakeBatch[]) => void | Promise<void>)
    | undefined;
  readonly onCredentialsChanged?: (() => void) | undefined;
  /**
   * Called after anything Model readiness depends on changed: discovery ran, a Bot model or
   * credential was saved or removed, or a quota window was reported or cleared.
   */
  readonly onReadinessInputsChanged?: (() => void) | undefined;
  readonly now?: (() => number) | undefined;
}

/** Resolved live credential secret + metadata for adapter registration inside Host daemon. */
export interface DecryptedModelCredential {
  readonly summary: ModelCredentialSummary;
  readonly apiKey: string;
}

/** Authoritative `@sigo/model-access` application service hosted inside Host daemon. */
export interface ModelAccessService {
  readonly environmentId: string;
  readonly store: ModelAccessStore;
  readonly quota: QuotaManager;

  /**
   * Run host runtime discovery again and store its coding plans, so Bot settings, the Create menu,
   * and the Chat bridge read one result (ADR-0057). Undefined when the login shell fails.
   */
  refreshHostRuntimes(options?: {
    /**
     * Only a probe that starts after this call: wait out one already running, which may have read the agent before
     * the change the caller knows about (a sign-in terminal that just exited).
     */
    readonly fresh?: boolean;
  }): Promise<readonly HostRuntime[] | undefined>;

  detectCliAgents(): Promise<{
    readonly detectedClis: readonly DetectedCliAgent[];
    readonly recommendedCodingCli: CodingCliChoice;
  }>;
  /** The last stored host runtime discovery result (no probe runs). */
  listCliDetections(): readonly DetectedCliAgent[];
  /** Every host runtime the last probe in this process found, or `undefined` before one ran. */
  latestHostRuntimes(): readonly HostRuntime[] | undefined;
  getOverview(botId?: string): ModelAccessOverviewResponse;
  /** The Bot's Model readiness on this environment (ADR-0057). */
  botModelReadiness(botId: string): ModelReadiness;
  /**
   * Update a saved credential's health status from runtime or verification outcomes (ADR-0070).
   * Fires `onReadinessInputsChanged` whenever the status transitions.
   */
  updateCredentialStatus(
    credentialId: string,
    status: ModelCredentialStatus,
    checkedAt?: number,
  ): boolean;
  /** Record that a provider rejected a saved credential (for example HTTP 401 during a turn). */
  markCredentialRejected(credentialId: string): void;
  listCredentials(): ModelCredentialSummary[];
  listDecryptedCredentials(): DecryptedModelCredential[];
  readDecryptedSecret(credentialId: string): string | undefined;
  /** Verify a listed provider API key against the provider before saving, optionally switching a Bot to its model. */
  connectCredential(
    request: ConnectModelCredentialRequest,
  ): Promise<ConnectModelCredentialResponse>;
  // Custom endpoint (SIGO-806)
  /** Fetch live `/models` from an SSRF-validated custom OpenAI- or Anthropic-compatible HTTPS endpoint. */
  discoverCustomModels(request: DiscoverCustomModelsRequest): Promise<DiscoverCustomModelsResponse>;
  /** Verify tool-call capability on a custom HTTPS endpoint before saving, optionally switching a Bot. */
  connectCustomEndpoint(
    request: ConnectCustomEndpointRequest,
  ): Promise<ConnectCustomEndpointResponse>;
  // Credential management (SIGO-805)
  /** Probe a new API key first and atomically swap it into an existing credential only on success. */
  replaceCredential(
    request: ReplaceModelCredentialRequest,
  ): Promise<ReplaceModelCredentialResponse>;
  /** Re-probe a stored credential and refresh its status and `checkedAt`. */
  recheckCredential(
    request: RecheckModelCredentialRequest,
  ): Promise<RecheckModelCredentialResponse>;
  /** Rewire affected Bots (when required) and delete a credential in one SQLite transaction. */
  disconnectCredential(
    request: DisconnectModelCredentialRequest,
  ): DisconnectModelCredentialResponse;
  /** Live on-demand remaining balance query for OpenRouter, DeepSeek, or Kimi (never persisted). */
  getCredentialBalance(request: GetCredentialBalanceRequest): Promise<CredentialBalanceResult>;
  upsertCredential(request: UpsertModelCredentialRequest): Promise<ModelCredentialSummary>;
  deleteCredential(credentialId: string): boolean;

  /** The Bot's saved model selection, or `undefined` when it has none. */
  getBotModel(botId: string): ModelSlotConfig | undefined;
  /** All saved Bot model selections on this environment. */
  listBotModels(): ModelSlotConfig[];
  /** Save a Bot's model selection, ready or not, and return it with its new readiness. */
  updateSlots(request: UpdateModelSlotsRequest): {
    readonly slots: ModelSlotConfig;
    readonly readiness: ModelReadiness;
  };
  /** Forget a deleted Bot's model selection. */
  deleteBotModel(botId: string): void;
  /**
   * Give a new Bot without a model the first `Ready` coding plan (Claude Code, Codex, Antigravity)
   * from the stored discovery result, or leave it with `No model`; returns its readiness.
   */
  pickModelForNewBot(botId: string): ModelReadiness;
  /**
   * Resolve the model a Bot turn uses from the Bot's persisted selection, the stored discovery
   * result, and saved credentials (ADR-0057). Without `registeredProviders` it only checks
   * whether the selection can answer on this computer (the typed error behind a refused send).
   */
  resolveBotModel(request: {
    readonly botId: string;
    readonly slot: ModelSlotKind;
    readonly registeredProviders?: ReadonlySet<string> | undefined;
  }): BotModelResolution;

  getQuotaSnapshot(): GetQuotaResponse;
  reportQuotaExhausted(input: ReportQuotaExhaustedInput): QuotaWindowState;
  enqueueQuotaEvent(input: EnqueueQuotaEventInput): CoalescedQuotaEvent;
  clearQuotaWindow(subscriptionKey: string): Promise<{
    readonly window: QuotaWindowState;
    readonly flushedBatches: number;
  }>;
  getNextWakeAt(): number | undefined;
  waitForPendingWake(): Promise<void>;

  close(): void;
}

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

    listCredentials(): ModelCredentialSummary[] {
      return store.listCredentials();
    },

    listDecryptedCredentials(): DecryptedModelCredential[] {
      const out: DecryptedModelCredential[] = [];
      for (const summary of store.listCredentials()) {
        const apiKey = store.readDecryptedSecret(summary.id);
        if (apiKey !== undefined) {
          out.push({ summary, apiKey });
        }
      }
      return out;
    },

    readDecryptedSecret(credentialId: string): string | undefined {
      return store.readDecryptedSecret(credentialId);
    },

    async connectCredential(
      request: ConnectModelCredentialRequest,
    ): Promise<ConnectModelCredentialResponse> {
      const existingForProvider = store
        .listCredentials()
        .find((item) => item.provider === request.provider);
      if (existingForProvider) {
        throw new ModelAccessError({
          kind: "invalid_request",
          code: "provider_already_connected",
          message: `A credential for "${request.provider}" is already connected on this computer.`,
          retryable: false,
          billingMode: "byok_api",
        });
      }

      const providerDef = getModelProvider(request.provider);
      const modelId = request.modelId?.trim() || providerDef.recommendedModel;
      const baseUrlOverride = options.providerBaseUrls?.[request.provider];
      const probe = await probeModelProvider({
        provider: request.provider,
        apiKey: request.apiKey,
        modelId,
        ...(options.fetchFn !== undefined && { fetchFn: options.fetchFn }),
        ...(baseUrlOverride !== undefined && { baseUrlOverride }),
      });
      if (!probe.ok) {
        throw new ModelAccessError(probe.error);
      }

      const verifiedAt = clock();
      let saved: ModelCredentialSummary;
      try {
        saved = store.upsertCredential({
          label: providerDef.displayName,
          provider: request.provider,
          mode: "byok_api",
          apiKey: request.apiKey,
          modelId: probe.modelId,
          status: "ok",
          checkedAt: verifiedAt,
          ...(probe.region !== undefined && { region: probe.region }),
          protocol: providerDef.protocol,
          verifiedAt,
          now: verifiedAt,
        });
      } catch (error: unknown) {
        if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
          throw new ModelAccessError({
            kind: "invalid_request",
            code: "provider_already_connected",
            message: `A credential for "${request.provider}" is already connected on this computer.`,
            retryable: false,
            billingMode: "byok_api",
          });
        }
        throw error;
      }

      let slots: ModelSlotConfig | undefined;
      let readiness: ModelReadiness | undefined;
      if (request.botId !== undefined) {
        const brain = {
          mode: "byok_api" as const,
          provider: request.provider,
          modelId: probe.modelId,
          credentialId: saved.id,
        };
        const routineCheap = store.getRoutineModelOverride(request.botId);
        slots = store.upsertBotModel({
          botId: request.botId,
          brain,
          ...(routineCheap !== undefined && { routineCheap }),
          now: verifiedAt,
        });
        readiness = readinessOf(request.botId);
      }

      options.onCredentialsChanged?.();
      readinessInputsChanged();
      return {
        credential: saved,
        ...(slots !== undefined && { slots }),
        ...(readiness !== undefined && { readiness }),
      };
    },

    // Custom endpoint (SIGO-806)
    async discoverCustomModels(
      request: DiscoverCustomModelsRequest,
    ): Promise<DiscoverCustomModelsResponse> {
      const result = await discoverCustomEndpointModels({
        baseUrl: request.baseUrl,
        protocol: request.protocol,
        ...(request.apiKey !== undefined && { apiKey: request.apiKey }),
        ...(options.fetchFn !== undefined && { fetchFn: options.fetchFn }),
        ...(options.lookupHost !== undefined && { lookupHost: options.lookupHost }),
        ...(options.allowLoopbackForTests !== undefined && {
          allowLoopbackForTests: options.allowLoopbackForTests,
        }),
      });
      if (!result.ok) {
        throw new ModelAccessError(result.error);
      }
      return {
        normalizedBaseUrl: result.normalizedUrl,
        models: result.models,
      };
    },

    async connectCustomEndpoint(
      request: ConnectCustomEndpointRequest,
    ): Promise<ConnectCustomEndpointResponse> {
      const apiKey = request.apiKey?.trim() ?? "";
      const probe = await probeCustomEndpoint({
        baseUrl: request.baseUrl,
        protocol: request.protocol,
        ...(apiKey.length > 0 && { apiKey }),
        modelId: request.modelId,
        ...(options.fetchFn !== undefined && { fetchFn: options.fetchFn }),
        ...(options.lookupHost !== undefined && { lookupHost: options.lookupHost }),
        ...(options.allowLoopbackForTests !== undefined && {
          allowLoopbackForTests: options.allowLoopbackForTests,
        }),
      });
      if (!probe.ok) {
        throw new ModelAccessError(probe.error);
      }

      const verifiedAt = clock();
      const saved = store.upsertCredential({
        label: probe.displayName,
        provider: "custom",
        mode: "custom_https",
        apiKey,
        baseUrl: probe.normalizedUrl,
        modelId: request.modelId,
        status: "ok",
        checkedAt: verifiedAt,
        protocol: request.protocol,
        verifiedAt,
        now: verifiedAt,
      });

      let slots: ModelSlotConfig | undefined;
      let readiness: ModelReadiness | undefined;
      if (request.botId !== undefined) {
        const brain = {
          mode: "custom_https" as const,
          provider: "custom",
          modelId: request.modelId,
          credentialId: saved.id,
        };
        const routineCheap = store.getRoutineModelOverride(request.botId);
        slots = store.upsertBotModel({
          botId: request.botId,
          brain,
          ...(routineCheap !== undefined && { routineCheap }),
          now: verifiedAt,
        });
        readiness = readinessOf(request.botId);
      }

      options.onCredentialsChanged?.();
      readinessInputsChanged();
      return {
        credential: saved,
        ...(slots !== undefined && { slots }),
        ...(readiness !== undefined && { readiness }),
      };
    },

    // Credential management (SIGO-805)
    async replaceCredential(
      request: ReplaceModelCredentialRequest,
    ): Promise<ReplaceModelCredentialResponse> {
      const existing = store.getCredential(request.credentialId);
      if (!existing) {
        throw new ModelAccessError({
          kind: "credential_missing",
          code: "credential_not_found",
          message: "That credential was not found on this computer.",
          retryable: false,
        });
      }

      let resolvedRegion = existing.region;
      if (existing.provider === "custom" || existing.baseUrl) {
        if (!existing.baseUrl) {
          throw new ModelAccessError({
            kind: "invalid_request",
            code: "base_url_required",
            message: "Custom endpoints require a base URL.",
            retryable: false,
            billingMode: existing.mode,
          });
        }
        const probe = await probeCustomOpenAiEndpoint({
          baseUrl: existing.baseUrl,
          apiKey: request.apiKey,
          modelId: request.modelId?.trim() || existing.modelId,
          ...(options.fetchFn !== undefined && { fetchFn: options.fetchFn }),
          ...(options.lookupHost !== undefined && { lookupHost: options.lookupHost }),
          ...(options.allowLoopbackForTests !== undefined && {
            allowLoopbackForTests: options.allowLoopbackForTests,
          }),
        });
        if (!probe.ok) throw new ModelAccessError(probe.error);
      } else {
        const providerDef = getModelProvider(existing.provider);
        const baseUrlOverride = options.providerBaseUrls?.[existing.provider];
        const probe = await probeModelProvider({
          provider: existing.provider,
          apiKey: request.apiKey,
          modelId: request.modelId?.trim() || existing.modelId || providerDef.recommendedModel,
          ...(options.fetchFn !== undefined && { fetchFn: options.fetchFn }),
          ...(baseUrlOverride !== undefined && { baseUrlOverride }),
        });
        if (!probe.ok) throw new ModelAccessError(probe.error);
        resolvedRegion = probe.region ?? existing.region;
      }

      const now = clock();
      const updated = store.replaceCredentialSecret({
        id: existing.id,
        apiKey: request.apiKey,
        status: "ok",
        checkedAt: now,
        verifiedAt: now,
        ...(resolvedRegion !== undefined && { region: resolvedRegion }),
        now,
      });
      if (!updated) {
        throw new ModelAccessError({
          kind: "credential_missing",
          code: "credential_not_found",
          message: "That credential was not found on this computer.",
          retryable: false,
        });
      }

      options.onCredentialsChanged?.();
      readinessInputsChanged();
      return { credential: updated };
    },

    async recheckCredential(
      request: RecheckModelCredentialRequest,
    ): Promise<RecheckModelCredentialResponse> {
      const existing = store.getCredential(request.credentialId);
      const apiKey = existing ? store.readDecryptedSecret(existing.id) : undefined;
      if (!existing || apiKey === undefined) {
        throw new ModelAccessError({
          kind: "credential_missing",
          code: "credential_not_found",
          message: "That credential was not found on this computer.",
          retryable: false,
        });
      }

      let probeOk = false;
      let errorCode: RecheckModelCredentialResponse["errorCode"];
      let resolvedRegion = existing.region;

      if (existing.provider === "custom" || existing.baseUrl) {
        if (!existing.baseUrl) {
          errorCode = "network_error";
        } else {
          const probe = await probeCustomOpenAiEndpoint({
            baseUrl: existing.baseUrl,
            apiKey,
            modelId: existing.modelId,
            ...(options.fetchFn !== undefined && { fetchFn: options.fetchFn }),
            ...(options.lookupHost !== undefined && { lookupHost: options.lookupHost }),
            ...(options.allowLoopbackForTests !== undefined && {
              allowLoopbackForTests: options.allowLoopbackForTests,
            }),
          });
          probeOk = probe.ok;
          if (!probe.ok) {
            errorCode =
              probe.error.kind === "auth_failed"
                ? "invalid_key"
                : probe.error.kind === "tool_probe_failed"
                  ? "tool_unsupported"
                  : "network_error";
          }
        }
      } else {
        const providerDef = getModelProvider(existing.provider);
        const baseUrlOverride = options.providerBaseUrls?.[existing.provider];
        const probe = await probeModelProvider({
          provider: existing.provider,
          apiKey,
          modelId: existing.modelId || providerDef.recommendedModel,
          ...(options.fetchFn !== undefined && { fetchFn: options.fetchFn }),
          ...(baseUrlOverride !== undefined && { baseUrlOverride }),
        });
        probeOk = probe.ok;
        if (probe.ok) {
          resolvedRegion = probe.region ?? existing.region;
        } else {
          errorCode = probe.errorCode;
        }
      }

      const now = clock();
      const nextStatus = probeOk
        ? "ok"
        : errorCode === "invalid_key"
          ? "invalid_key"
          : errorCode === "out_of_credit"
            ? "out_of_credit"
            : existing.status;
      const nextVerifiedAt = probeOk ? now : errorCode === "invalid_key" ? null : undefined;

      const updated = store.updateCredentialCheckStatus({
        id: existing.id,
        status: nextStatus,
        checkedAt: now,
        ...(nextVerifiedAt !== undefined && { verifiedAt: nextVerifiedAt }),
        ...(resolvedRegion !== undefined && { region: resolvedRegion }),
        now,
      });
      if (!updated) {
        throw new ModelAccessError({
          kind: "credential_missing",
          code: "credential_not_found",
          message: "That credential was not found on this computer.",
          retryable: false,
        });
      }

      if (updated.status !== existing.status || updated.region !== existing.region) {
        options.onCredentialsChanged?.();
      }
      readinessInputsChanged();
      return {
        credential: updated,
        ok: probeOk,
        ...(errorCode !== undefined && { errorCode }),
      };
    },

    disconnectCredential(
      request: DisconnectModelCredentialRequest,
    ): DisconnectModelCredentialResponse {
      if (request.replacement?.credentialId === request.credentialId) {
        throw new ModelAccessError({
          kind: "invalid_request",
          code: "invalid_replacement_model",
          message: "Choose a different model than the credential being disconnected.",
          retryable: false,
        });
      }

      const outcome = store.disconnectCredential({
        credentialId: request.credentialId,
        ...(request.replacement !== undefined && { replacement: request.replacement }),
        now: clock(),
      });

      if (outcome.kind === "not_found") {
        throw new ModelAccessError({
          kind: "credential_missing",
          code: "credential_not_found",
          message: "That credential was not found on this computer.",
          retryable: false,
        });
      }
      if (outcome.kind === "in_use") {
        throw new ModelAccessError({
          kind: "invalid_request",
          code: "credential_in_use",
          message: "Choose a replacement model for the Bots using this key before disconnecting.",
          retryable: false,
        });
      }

      options.onCredentialsChanged?.();
      readinessInputsChanged();
      return {
        deleted: true,
        credentialId: request.credentialId,
        updatedBotIds: outcome.updatedBotIds,
      };
    },

    async getCredentialBalance(
      request: GetCredentialBalanceRequest,
    ): Promise<CredentialBalanceResult> {
      const existing = store.getCredential(request.credentialId);
      const apiKey = existing ? store.readDecryptedSecret(existing.id) : undefined;
      if (!existing || apiKey === undefined) {
        throw new ModelAccessError({
          kind: "credential_missing",
          code: "credential_not_found",
          message: "That credential was not found on this computer.",
          retryable: false,
        });
      }
      const baseUrlOverride =
        existing.provider === "custom" ? undefined : options.providerBaseUrls?.[existing.provider];
      return fetchCredentialBalance({
        credentialId: existing.id,
        provider: existing.provider,
        apiKey,
        ...(existing.region !== undefined && { region: existing.region }),
        ...(options.fetchFn !== undefined && { fetchFn: options.fetchFn }),
        ...(baseUrlOverride !== undefined && { baseUrlOverride }),
      });
    },
    async upsertCredential(request: UpsertModelCredentialRequest): Promise<ModelCredentialSummary> {
      const now = clock();
      let normalizedBaseUrl = request.baseUrl;
      let resolvedRegion: ProviderEndpointRegion | undefined = request.region;
      let resolvedProtocol = request.protocol;
      let verifiedAt: number | null = null;

      if (request.mode === "custom_https") {
        if (!request.baseUrl) {
          throw new ModelAccessError({
            kind: "invalid_request",
            code: "base_url_required",
            message: "Custom HTTPS endpoints require a base URL.",
            retryable: false,
            billingMode: "custom_https",
          });
        }
        const probe = await probeCustomOpenAiEndpoint({
          baseUrl: request.baseUrl,
          apiKey: request.apiKey,
          modelId: request.modelId,
          ...(options.fetchFn !== undefined && { fetchFn: options.fetchFn }),
          ...(options.lookupHost !== undefined && { lookupHost: options.lookupHost }),
          ...(options.allowLoopbackForTests !== undefined && {
            allowLoopbackForTests: options.allowLoopbackForTests,
          }),
        });
        if (!probe.ok) {
          throw new ModelAccessError(probe.error);
        }
        normalizedBaseUrl = probe.normalizedUrl;
        verifiedAt = clock();
      } else if (request.baseUrl) {
        // Optional custom base URL on BYOK still goes through SSRF/HTTPS validation.
        const probe = await probeCustomOpenAiEndpoint({
          baseUrl: request.baseUrl,
          apiKey: request.apiKey,
          modelId: request.modelId,
          ...(options.fetchFn !== undefined && { fetchFn: options.fetchFn }),
          ...(options.lookupHost !== undefined && { lookupHost: options.lookupHost }),
          ...(options.allowLoopbackForTests !== undefined && {
            allowLoopbackForTests: options.allowLoopbackForTests,
          }),
        });
        if (!probe.ok) {
          throw new ModelAccessError(probe.error);
        }
        normalizedBaseUrl = probe.normalizedUrl;
        verifiedAt = clock();
      } else {
        if (request.provider === "custom") {
          throw new ModelAccessError({
            kind: "invalid_request",
            code: "base_url_required",
            message: "Custom endpoints require a base URL.",
            retryable: false,
            billingMode: request.mode,
          });
        }
        const providerDef = getModelProvider(request.provider);
        const baseUrlOverride = options.providerBaseUrls?.[request.provider];
        const probe = await probeModelProvider({
          provider: request.provider,
          apiKey: request.apiKey,
          modelId: request.modelId || providerDef.recommendedModel,
          ...(options.fetchFn !== undefined && { fetchFn: options.fetchFn }),
          ...(baseUrlOverride !== undefined && { baseUrlOverride }),
        });
        if (!probe.ok) {
          throw new ModelAccessError(probe.error);
        }
        resolvedRegion = probe.region ?? request.region;
        resolvedProtocol = request.protocol ?? providerDef.protocol;
        verifiedAt = clock();
      }

      let saved: ModelCredentialSummary;
      try {
        saved = store.upsertCredential({
          ...(request.id !== undefined && { id: request.id }),
          label: request.label,
          provider: request.provider,
          mode: request.mode,
          apiKey: request.apiKey,
          ...(normalizedBaseUrl !== undefined && { baseUrl: normalizedBaseUrl }),
          modelId: request.modelId,
          status: "ok",
          checkedAt: verifiedAt,
          ...(resolvedRegion !== undefined && { region: resolvedRegion }),
          ...(resolvedProtocol !== undefined && { protocol: resolvedProtocol }),
          verifiedAt,
          now,
        });
      } catch (error: unknown) {
        if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
          throw new ModelAccessError({
            kind: "invalid_request",
            code: "provider_already_connected",
            message: `A credential for "${request.provider}" is already connected on this computer.`,
            retryable: false,
            billingMode: request.mode,
          });
        }
        throw error;
      }
      options.onCredentialsChanged?.();
      readinessInputsChanged();
      return saved;
    },

    deleteCredential(credentialId: string): boolean {
      const deleted = store.deleteCredential(credentialId);
      if (deleted) {
        options.onCredentialsChanged?.();
        readinessInputsChanged();
      }
      return deleted;
    },

    botModelReadiness: readinessOf,

    updateCredentialStatus(
      credentialId: string,
      status: ModelCredentialStatus,
      checkedAt?: number,
    ): boolean {
      const effectiveCheckedAt = checkedAt ?? clock();
      const result = store.updateCredentialStatus(credentialId, status, effectiveCheckedAt);
      if (result.changed) readinessInputsChanged();
      return result.updated;
    },

    markCredentialRejected(credentialId: string): void {
      this.updateCredentialStatus(credentialId, "invalid_key");
    },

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
