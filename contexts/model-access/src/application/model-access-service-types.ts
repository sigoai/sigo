import type { SqliteStore } from "@sigo/sqlite-store";

import type {
  CoalescedQuotaEvent,
  CodingCliChoice,
  ConnectCustomEndpointRequest,
  ConnectCustomEndpointResponse,
  ConnectModelCredentialRequest,
  ConnectModelCredentialResponse,
  ConsolidatedWakeBatch,
  CredentialBalanceResult,
  DetectedCliAgent,
  DisconnectModelCredentialRequest,
  DisconnectModelCredentialResponse,
  DiscoverCustomModelsRequest,
  DiscoverCustomModelsResponse,
  GetCredentialBalanceRequest,
  GetQuotaResponse,
  ListedModelProviderId,
  ModelAccessOverviewResponse,
  ModelCredentialStatus,
  ModelCredentialSummary,
  ModelReadiness,
  ModelSlotConfig,
  ModelSlotKind,
  QuotaWindowState,
  RecheckModelCredentialRequest,
  RecheckModelCredentialResponse,
  ReplaceModelCredentialRequest,
  ReplaceModelCredentialResponse,
  UpdateModelSlotsRequest,
} from "../contract.ts";
import type { BotModelResolution } from "../domain/bot-model-resolution.ts";
import type { HostLookupFn } from "../domain/endpoint-guard.ts";
import type { HostRuntime, LoginShellPort } from "../infrastructure/host-runtime-discovery.ts";
import type { ModelAccessStore } from "../infrastructure/model-access-store.ts";
import type {
  EnqueueQuotaEventInput,
  QuotaManager,
  QuotaTimerScheduler,
  ReportQuotaExhaustedInput,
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
