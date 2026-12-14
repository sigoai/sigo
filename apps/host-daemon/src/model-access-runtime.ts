import { wrapUntrustedContent, type BrainModelRef } from "@sigo/bot-tooling";
import type { BotService } from "@sigo/bots/server";
import {
  getModelProvider,
  getProviderEndpoint,
  subscriptionKeyForCli,
  type CliSubscriptionKind,
  type ConsolidatedWakeBatch,
  type ListedModelProviderId,
  type ModelCredentialSummary,
  type ModelProviderProtocol,
  type QuotaWindowState,
} from "@sigo/model-access/contract";
import {
  ModelAccessError,
  buildProviderProbeError,
  classifyRuntimeCredentialFailure,
  isCredentialProviderId,
  isQuotaExhaustionMessage,
  parseQuotaResetTimestamp,
  providerIdForCredential,
  type ModelAccessService,
} from "@sigo/model-access/server";
import type { BrainModelDescriptor, BrainProviderRegistryHandle } from "@sigo/pi-brain-adapter";

function effectiveProtocolForCredential(summary: ModelCredentialSummary): ModelProviderProtocol {
  if (summary.protocol !== undefined) return summary.protocol;
  if (summary.mode === "byok_api" && !summary.baseUrl) {
    return getModelProvider(summary.provider).protocol;
  }
  return "openai-completions";
}

function collectSlotModelsByCredential(
  modelAccess: ModelAccessService,
): ReadonlyMap<string, ReadonlySet<string>> {
  const byCredential = new Map<string, Set<string>>();
  for (const config of modelAccess.listBotModels()) {
    for (const target of [config.brain, config.routineCheap]) {
      if (target.credentialId === undefined) continue;
      const modelId = target.modelId.trim();
      if (!modelId) continue;
      const set = byCredential.get(target.credentialId) ?? new Set<string>();
      set.add(modelId);
      byCredential.set(target.credentialId, set);
    }
  }
  return byCredential;
}

function buildModelsForCredential(
  summary: ModelCredentialSummary,
  slotModelIds: ReadonlySet<string> | undefined,
): readonly BrainModelDescriptor[] {
  const seen = new Set<string>();
  const models: BrainModelDescriptor[] = [];
  const add = (descriptor: BrainModelDescriptor) => {
    const id = descriptor.id.trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    models.push({ ...descriptor, id });
  };
  for (const curated of getModelProvider(summary.provider).models) {
    add({
      id: curated.id,
      name: curated.displayName,
      contextWindow: curated.contextWindow,
      maxTokens: curated.maxTokens,
    });
  }
  for (const slotModelId of slotModelIds ?? []) {
    add({ id: slotModelId });
  }
  return models;
}

function normalizeAnthropicSdkBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  if (trimmed.endsWith("/v1/messages")) return trimmed.slice(0, -"/v1/messages".length);
  if (trimmed.endsWith("/v1")) return trimmed.slice(0, -"/v1".length);
  return trimmed;
}

/**
 * Synchronize decrypted environment credentials from `@sigo/model-access` into the live
 * `@sigo/pi-brain-adapter` provider registry without restarting Host daemon.
 */
export function syncCredentialsIntoBrainRegistry(
  modelAccess: ModelAccessService,
  registry: BrainProviderRegistryHandle,
  fetchFn?: typeof globalThis.fetch,
  providerBaseUrls?: Partial<Record<ListedModelProviderId, string>>,
): void {
  const slotModelsByCredential = collectSlotModelsByCredential(modelAccess);
  const activeIds = new Set<string>();
  for (const { summary, apiKey } of modelAccess.listDecryptedCredentials()) {
    const providerId = providerIdForCredential(summary.id);
    const protocol = effectiveProtocolForCredential(summary);
    const models = buildModelsForCredential(summary, slotModelsByCredential.get(summary.id));
    // Custom endpoints without any Bot slot referencing them yet have no curated models to register;
    // selecting the endpoint on a Bot slot re-runs syncCredentialsIntoBrainRegistry via onCredentialsChanged.
    if (models.length === 0) continue;
    activeIds.add(providerId);
    const overrideBaseUrl =
      summary.provider !== "custom" ? providerBaseUrls?.[summary.provider] : undefined;
    const endpointBaseUrl =
      summary.baseUrl ??
      overrideBaseUrl ??
      getProviderEndpoint(summary.provider, summary.region)?.baseUrl;
    const effectiveApiKey = apiKey.trim().length > 0 ? apiKey : "sigo-no-key";

    if (protocol === "anthropic-messages") {
      const anthropicBaseUrl =
        endpointBaseUrl !== undefined ? normalizeAnthropicSdkBaseUrl(endpointBaseUrl) : undefined;
      registry.registerAnthropicByokProvider({
        providerId,
        apiKey: effectiveApiKey,
        models,
        ...(anthropicBaseUrl !== undefined && { baseUrl: anthropicBaseUrl }),
        ...(fetchFn !== undefined && { fetchFn }),
      });
    } else {
      registry.registerOpenAiCompatibleProvider({
        providerId,
        baseUrl: endpointBaseUrl ?? "https://api.openai.com/v1",
        apiKey: effectiveApiKey,
        models,
        ...(fetchFn !== undefined && { fetchFn }),
      });
    }
  }

  for (const existing of registry.listProviderIds()) {
    if (isCredentialProviderId(existing) && !activeIds.has(existing)) {
      registry.unregisterProvider(existing);
    }
  }
}

/**
 * Resolve the model for one Bot turn through the single `resolveBotModel` entry (ADR-0057).
 * Any unavailable selection, `No model` included, throws its typed `ModelAccessError`; there is no
 * fallback across billing modes and no scripted model.
 */
export function resolveBotBrainModelRef(options: {
  readonly botId: string;
  readonly slot?: "brain" | "routineCheap" | undefined;
  readonly modelAccess: ModelAccessService;
  readonly registry: BrainProviderRegistryHandle;
}): BrainModelRef {
  const resolution = options.modelAccess.resolveBotModel({
    botId: options.botId,
    slot: options.slot ?? "brain",
    registeredProviders: new Set(options.registry.listProviderIds()),
  });
  if (resolution.ok) return resolution.model;
  throw resolution.error;
}

function findCredentialForSlot(
  modelAccess: ModelAccessService,
  botId: string,
  modelSlot: "brain" | "routineCheap" = "brain",
): ModelCredentialSummary | undefined {
  const selection = modelAccess.getBotModel(botId);
  const target = modelSlot === "routineCheap" ? selection?.routineCheap : selection?.brain;
  if (target?.mode !== "byok_api" && target?.mode !== "custom_https") return undefined;
  const credentials = modelAccess.listCredentials();
  return target.credentialId !== undefined
    ? credentials.find((item) => item.id === target.credentialId)
    : credentials.find((item) => item.mode === target.mode && item.provider === target.provider);
}

/**
 * Update the credential's health status (`invalid_key` or `out_of_credit`) when a Bot or Routine
 * turn fails with an auth or billing/quota error from the provider (ADR-0070).
 */
export function updateCredentialStatusFromTurnFailure(
  modelAccess: ModelAccessService,
  failure: {
    readonly botId: string;
    readonly modelSlot?: "brain" | "routineCheap" | undefined;
    readonly detail?: string | undefined;
    readonly error?: unknown;
  },
): void {
  const credential = findCredentialForSlot(modelAccess, failure.botId, failure.modelSlot);
  if (!credential) return;
  const nextStatus = classifyRuntimeCredentialFailure({
    provider: credential.provider,
    error: failure.error,
    detail: failure.detail,
  });
  if (nextStatus !== null) {
    modelAccess.updateCredentialStatus(credential.id, nextStatus);
  }
}

/**
 * Automatically recover a credential's status back to `ok` after a Bot or Routine turn completes
 * successfully (ADR-0070).
 */
export function recoverCredentialFromTurnSuccess(
  modelAccess: ModelAccessService,
  record: {
    readonly botId: string;
    readonly modelSlot?: "brain" | "routineCheap" | undefined;
    readonly status: string;
    readonly finishedAt?: number | undefined;
  },
): void {
  if (record.status !== "done") return;
  const credential = findCredentialForSlot(modelAccess, record.botId, record.modelSlot);
  if (!credential) return;
  if (credential.status !== "ok") {
    modelAccess.updateCredentialStatus(credential.id, "ok", record.finishedAt);
  }
}

/**
 * Re-probe a migrated `unverified` credential on first use or an `out_of_credit` credential
 * before a Bot or Routine turn executes (ADR-0070):
 * - Migrated `unverified` keys run the 1-token dummy-tool probe (including Kimi region detection)
 *   and transition to `ok`, `invalid_key`, or `out_of_credit`, failing cleanly if tool calling or
 *   the model is unsupported.
 * - `out_of_credit` keys re-check once so topped-up accounts automatically recover to `ok` and
 *   proceed on the next Bot or Routine run.
 */
export async function prepareCredentialForTurn(
  modelAccess: ModelAccessService,
  botId: string,
  modelSlot: "brain" | "routineCheap" = "brain",
): Promise<void> {
  const credential = findCredentialForSlot(modelAccess, botId, modelSlot);
  if (!credential) return;
  if (credential.status !== "unverified" && credential.status !== "out_of_credit") return;

  const result = await modelAccess.recheckCredential({ credentialId: credential.id });
  if (
    credential.status === "unverified" &&
    !result.ok &&
    result.errorCode !== undefined &&
    result.errorCode !== "invalid_key" &&
    result.errorCode !== "out_of_credit"
  ) {
    throw new ModelAccessError(buildProviderProbeError(result.errorCode, credential.mode));
  }
}

/**
 * Determine which Bots on this environment currently share a given subscription key.
 */
export function findBotsUsingSubscription(
  bots: BotService,
  modelAccess: ModelAccessService,
  subscriptionKey: string,
  extraBotIds: readonly string[] = [],
): string[] {
  const ids = new Set<string>(extraBotIds);
  for (const bot of bots.listBots()) {
    const brain = modelAccess.getBotModel(bot.id)?.brain;
    const brainSubKey =
      brain?.mode === "subscription_cli"
        ? subscriptionKeyForCli(brain.cliKind ?? "claude-code")
        : undefined;
    const driverSubKey =
      bot.agentDriver === "claude-code" || bot.agentDriver === "codex"
        ? subscriptionKeyForCli(bot.agentDriver)
        : undefined;
    if (brainSubKey === subscriptionKey || driverSubKey === subscriptionKey) {
      ids.add(bot.id);
    }
  }
  return Array.from(ids);
}

/**
 * Transition active `in_progress` `BotTask`s on all affected Bots to `Waiting` (`quota`)
 * without creating false Error decision cards (ADR-0032).
 */
export async function suspendTasksForQuotaWindow(
  window: QuotaWindowState,
  bots: BotService,
  modelAccess: ModelAccessService,
  now: number = Date.now(),
): Promise<void> {
  const affectedBots = findBotsUsingSubscription(
    bots,
    modelAccess,
    window.subscriptionKey,
    window.affectedBotIds,
  );
  for (const botId of affectedBots) {
    for (const task of bots.listTasks(botId)) {
      if (task.status !== "in_progress") continue;
      bots.taskStore.updateTask(task.id, {
        status: "waiting",
        waitingReason: "quota",
        updatedAt: now,
      });
      await bots.updateTask({
        botId,
        taskId: task.id,
        action: "set_status",
        status: "waiting",
      });
    }
  }
}

/** Format a consolidated resume prompt summarizing coalesced events with untrusted data isolation for a single `BotTurn`. */
export function formatConsolidatedQuotaWakeMessage(batch: ConsolidatedWakeBatch): string {
  const lines: string[] = [
    `Subscription quota window (${batch.subscriptionKey}) has reset. Resuming with ${batch.totalEventCount} coalesced ${batch.totalEventCount === 1 ? "event" : "events"}:`,
  ];
  for (const event of batch.events) {
    const countSuffix = event.eventCount > 1 ? ` (×${event.eventCount}, latest payload)` : "";
    const wrappedPayload = wrapUntrustedContent(JSON.stringify(event.latestPayload), {
      source: `quota-resume:${event.source}:${event.entityKey}`,
    });
    lines.push(`- [${event.source}] ${event.entityKey}${countSuffix}:\n${wrappedPayload.wrapped}`);
  }
  return lines.join("\n");
}

/**
 * On quota reset, resume `Waiting (quota)` tasks and wake at most ONE consolidated `BotTurn`
 * per coalesced target `(botId, routineId | taskId)` (ADR-0032).
 * Always passes `untrustedSource` so resumed turns are marked tainted and cannot silently mutate
 * `MEMORY.md`, overwrite trusted skills, or run unapproved `external_send` actions.
 */
export async function resumeCoalescedQuotaBatches(
  batches: readonly ConsolidatedWakeBatch[],
  bots: BotService,
  now: number = Date.now(),
): Promise<void> {
  const resumedBots = new Set<string>();
  for (const batch of batches) {
    if (!resumedBots.has(batch.botId)) {
      resumedBots.add(batch.botId);
      for (const task of bots.listTasks(batch.botId)) {
        if (task.status === "waiting" && task.waitingReason === "quota") {
          bots.taskStore.updateTask(task.id, {
            status: "in_progress",
            waitingReason: null,
            updatedAt: now,
          });
          await bots.updateTask({
            botId: batch.botId,
            taskId: task.id,
            action: "set_status",
            status: "in_progress",
          });
        }
      }
    }

    const bot = bots.getBot(batch.botId)?.bot;
    if (!bot || bot.status !== "active") continue;

    await bots
      .sendMessage({
        botId: batch.botId,
        text: formatConsolidatedQuotaWakeMessage(batch),
        operationId: `quota_resume_${batch.subscriptionKey}_${batch.targetKey}_${batch.resumedAt}`,
        untrustedSource: `quota_resume:${batch.subscriptionKey}:${batch.targetKey}`,
      })
      .catch(() => {
        // Best-effort resume; bot may have been paused or deleted before wake fired.
      });
  }
}

/**
 * Inspect coding `Run` error/exit text to determine whether the coding CLI hit a subscription quota cap.
 */
export function matchRunQuotaExhaustion(
  reasonText: string,
  agentDriver: string,
  now: number = Date.now(),
): {
  readonly subscriptionKey: string;
  readonly resetsAt?: number | undefined;
} | null {
  if (!isQuotaExhaustionMessage(reasonText)) return null;
  const cliKind: CliSubscriptionKind =
    agentDriver === "codex"
      ? "codex"
      : agentDriver === "antigravity"
        ? "antigravity"
        : "claude-code";
  const resetsAt = parseQuotaResetTimestamp(reasonText, now);
  return {
    subscriptionKey: subscriptionKeyForCli(cliKind),
    ...(resetsAt !== undefined && { resetsAt }),
  };
}
