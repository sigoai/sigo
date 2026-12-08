import { wrapUntrustedContent, type BrainModelRef } from "@sigo/bot-tooling";
import type { BotService } from "@sigo/bots/server";
import {
  brainAdapterForCliKind,
  subscriptionKeyForCli,
  type CliSubscriptionKind,
  type ConsolidatedWakeBatch,
  type QuotaWindowState,
} from "@sigo/model-access/contract";
import {
  isQuotaExhaustionMessage,
  ModelAccessError,
  parseQuotaResetTimestamp,
  type ModelAccessService,
} from "@sigo/model-access/server";
import type { BrainProviderRegistryHandle } from "@sigo/pi-brain-adapter";

const CREDENTIAL_PROVIDER_PREFIX = "cred:";

/** Build the registered provider ID for a stored environment credential inside `BrainProviderRegistry`. */
export function providerIdForCredential(credentialId: string): string {
  return `${CREDENTIAL_PROVIDER_PREFIX}${credentialId}`;
}

function defaultBaseUrlForByokProvider(provider: string): string {
  switch (provider) {
    case "openai":
      return "https://api.openai.com/v1";
    case "openrouter":
      return "https://openrouter.ai/api/v1";
    case "google":
      return "https://generativelanguage.googleapis.com/v1beta/openai";
    case "anthropic":
      return "https://api.anthropic.com";
    default:
      return "https://api.openai.com/v1";
  }
}

/**
 * Synchronize decrypted environment credentials from `@sigo/model-access` into the live
 * `@sigo/pi-brain-adapter` provider registry without restarting Companion.
 */
export function syncCredentialsIntoBrainRegistry(
  modelAccess: ModelAccessService,
  registry: BrainProviderRegistryHandle,
  fetchFn?: typeof globalThis.fetch,
): void {
  const activeIds = new Set<string>();
  for (const { summary, apiKey } of modelAccess.listDecryptedCredentials()) {
    const providerId = providerIdForCredential(summary.id);
    activeIds.add(providerId);
    if (summary.mode === "byok_api" && summary.provider === "anthropic" && !summary.baseUrl) {
      registry.registerAnthropicByokProvider({
        providerId,
        apiKey,
        modelId: summary.modelId,
        ...(fetchFn !== undefined && { fetchFn }),
      });
    } else {
      registry.registerOpenAiCompatibleProvider({
        providerId,
        baseUrl: summary.baseUrl ?? defaultBaseUrlForByokProvider(summary.provider),
        apiKey,
        modelId: summary.modelId,
        ...(fetchFn !== undefined && { fetchFn }),
      });
    }
  }

  for (const existing of registry.listProviderIds()) {
    if (existing.startsWith(CREDENTIAL_PROVIDER_PREFIX) && !activeIds.has(existing)) {
      registry.unregisterProvider(existing);
    }
  }
}

/**
 * Resolve the effective `BrainModelRef` for a Bot from `@sigo/model-access` slots:
 * - Honors explicitly configured BYOK, custom HTTPS, and personal subscription CLI slots.
 * - Keeps the injected/default faux provider as explicit fallback only when no live slot is explicitly persisted.
 * - Never silently falls back across billing modes once a live credential or subscription slot is configured.
 */
export function resolveBotBrainModelRef(options: {
  readonly botId: string;
  readonly defaultModel: BrainModelRef;
  readonly slot?: "brain" | "routineCheap" | undefined;
  readonly modelAccess: ModelAccessService;
  readonly registry: BrainProviderRegistryHandle;
  readonly explicitTestProvider: boolean;
  readonly hasLiveCliSubprocess: boolean;
}): BrainModelRef {
  const {
    botId,
    defaultModel,
    slot = "brain",
    modelAccess,
    registry,
    explicitTestProvider,
    hasLiveCliSubprocess,
  } = options;
  const persistedBotSlot = modelAccess.store.getSlots(botId);
  const persistedEnvSlot = modelAccess.store.getSlots("environment");
  const activeSlot = persistedBotSlot ?? persistedEnvSlot;

  // Keep deterministic faux responder when no explicit live slot has been configured yet.
  if (!activeSlot) {
    if (explicitTestProvider) return defaultModel;
    return defaultModel;
  }

  const target = slot === "routineCheap" ? activeSlot.routineCheap : activeSlot.brain;
  if (target.mode === "byok_api" || target.mode === "custom_https") {
    const resolution = modelAccess.resolveSlot(slot, botId);
    if (!resolution.ok) {
      // Never silently fall back across billing modes: surface explicit NormalizedModelError.
      throw new ModelAccessError(resolution.error);
    }
    const credId = resolution.credential?.id ?? target.credentialId;
    if (credId) {
      const providerId = providerIdForCredential(credId);
      if (registry.hasProvider(providerId)) {
        return { provider: providerId, modelId: resolution.credential?.modelId ?? target.modelId };
      }
    }
    throw new ModelAccessError({
      kind: "credential_missing",
      code: "credential_provider_missing",
      message: `Configured ${target.mode} credential is not registered in the live brain provider registry.`,
      retryable: false,
      billingMode: target.mode,
      detail: "Re-save your model credential in Settings -> Model access.",
    });
  }

  if (target.mode === "subscription_cli") {
    const cliKind = target.cliKind ?? "claude-code";
    const adapterId = brainAdapterForCliKind(cliKind);
    if (hasLiveCliSubprocess && registry.hasProvider(adapterId)) {
      return { provider: adapterId, modelId: target.modelId };
    }
    if (explicitTestProvider) {
      return defaultModel;
    }
    const resolution = modelAccess.resolveSlot(slot, botId);
    if (!resolution.ok) {
      // Never silently fall back to faux/default when subscription_cli is explicitly configured.
      throw new ModelAccessError(resolution.error);
    }
    if (registry.hasProvider(adapterId)) {
      return { provider: adapterId, modelId: target.modelId };
    }
    throw new ModelAccessError({
      kind: "cli_unavailable",
      code: "cli_runner_unavailable",
      message: `Subscription CLI adapter "${adapterId}" is not available to run "${target.modelId}".`,
      retryable: false,
      billingMode: "subscription_cli",
      detail: `Verify that the ${cliKind} CLI is installed and signed in, or select another model access mode.`,
    });
  }

  return defaultModel;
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
    const slots = modelAccess.getEffectiveSlots(bot.id);
    const brainSubKey =
      slots.brain.mode === "subscription_cli"
        ? subscriptionKeyForCli(slots.brain.cliKind ?? "claude-code")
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
